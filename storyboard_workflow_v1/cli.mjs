import {cliProject} from './cli-project.mjs';
import { runWorkflow } from './workflow-service.mjs';
import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { stdin as inputStream, stdout as outputStream } from 'node:process';
import {
  createOutlineSession,
  stepOutlineTurn,
} from './pipeline.mjs';
import { createWorkflowModels } from './gateway.mjs';
import {approvalText,creativeNode,isCreative} from './creative-outline.mjs';
import {jobCheckpoint} from './state/checkpointer.mjs';
import {guardedModel} from './state/model-calls.mjs';
import {saveJson} from './state/exports.mjs';

const media = process.env.WORKFLOW_ENABLE_MEDIA === '1'
  ? {
      enable_art_assets: true,
      enable_camera_setup: true,
      enable_keyframe: true,
      ...(process.env.WORKFLOW_ATLAS_STYLE ? { scene_atlas_style: process.env.WORKFLOW_ATLAS_STYLE } : {}),
      ...(process.env.WORKFLOW_ATLAS_ALLOW_ANY_STYLE === '1' ? { scene_atlas_allow_any_style: true } : {}),
    }
  : {};
const goal = media.enable_keyframe ? '美术、分镜、机位和首帧' : '分镜表';

function parseTerminalReply(raw, optionGroups) {
  const trimmed = raw.trim();
  const selected_options = [];
  const tokenRegex = /(?:^|\s)(\d+)\.(\d+)(?=\s|$|[，,])/g;
  let remaining = trimmed;

  for (const match of trimmed.matchAll(tokenRegex)) {
    const gIdx = Number(match[1]) - 1;
    const oIdx = Number(match[2]) - 1;
    const group = optionGroups[gIdx];
    const opt = group?.options?.[oIdx];
    if (group && opt) {
      selected_options.push({
        group_id: group.group_id,
        option_id: opt.option_id,
        label: opt.label,
        payload: opt.payload,
      });
    }
  }
  remaining = remaining.replace(tokenRegex, ' ').replace(/^[，,\s]+|[，,\s]+$/g, '').trim();

  if (selected_options.length === 0 && optionGroups.length === 1 && /^\d+$/.test(trimmed)) {
    const opt = optionGroups[0].options[Number(trimmed) - 1];
    if (opt) {
      selected_options.push({
        group_id: optionGroups[0].group_id,
        option_id: opt.option_id,
        label: opt.label,
        payload: opt.payload,
      });
      remaining = '';
    }
  }
  return { selected_options, user_text: remaining };
}

function logEvent(ev) {
  if(ev.type==='graph_step' && ev.reused) console.log('  复用 '+ev.node);
  if(ev.type==='increment_target') console.log('  生成 '+ev.node+' '+(ev.target.shot_ids??ev.target.scene_ids??ev.target.asset_ids??[]).join('、'));
  switch (ev.type) {
    case 'scene_repair':
      console.log(`  ${ev.scene_id} · 第 ${ev.round}/${ev.max_rounds} 轮场次修复`);
      break;
    case 'scene_repair_step':
      if(ev.next==='begin_round' && ev.reason)console.log(`  ${ev.scene_id} · 回退检查 · ${ev.reason}`);
      break;
    case 'scene_repair_done':
      console.log(`  ${ev.scene_id} · ${ev.status==='ready'?'修复通过':ev.status==='needs_input'?'需要人工处理':'修复失败'} · ${ev.calls}/${ev.max_calls} 次请求 · ${ev.reason}`);
      break;
    case 'graph_retry':
      console.log(`  ${ev.node} · 第 ${ev.attempt} 次重试 · ${ev.delay_ms} ms · ${ev.reason}`);
      break;
    case 'graph_correction':
      console.log(`  ${ev.node} · 条件纠错 · ${ev.scene_id || ev.shot_id || ''} ${ev.reason || ''}`);
      break;
    case 'graph_recovery_done':
      console.log(`  ${ev.node} · ${ev.recovered?'本次请求已恢复':'自动处理未成功'}`);
      break;
    case 'graph_step':
      console.log(`  LangGraph · ${ev.node} · ${ev.status} · ${ev.duration_ms} ms`);
      break;
    case 'stage_start':
      console.log(`\n▶ [${ev.stage}] ${ev.label}`);
      break;
    case 'script_planned':
      console.log(`  ✓ 拆场完成：共 ${ev.total_scenes} 场 (${ev.scene_ids.join(', ')})`);
      break;
    case 'script_scene_done':
      console.log(`  ✓ 扩写完成：第 ${ev.scene_index}/${ev.total_scenes} 场 ${ev.scene_id} (${ev.location})`);
      break;
    case 'action_scene_done':
      console.log(`  ✓ 动作拆解：${ev.scene_id} → ${ev.action_count} 个动作单元`);
      break;
    case 'storyboard_scene_done':
      console.log(`  ✓ 分镜规划：${ev.scene_id} → ${ev.shot_count} 个镜头`);
      break;
    case 'storyboard_attempt':
      if (ev.status !== 'ready') console.error(`  ${ev.scene_id} 第 ${ev.attempt} 次：${ev.issues.join('；')}`);
      break;
    case 'stage_error':
      console.error('  ✗ ' + ev.error);
      break;
    case 'workflow_complete':
      console.log(`\n★ 完整分镜表已生成！共 ${ev.total_scenes} 场 / ${ev.total_shots} 镜 / 估算总时长 ${ev.estimated_total_duration_seconds} 秒。`);
      break;
    default:
      break;
  }
}

function printStoryboardSummary(sheet) {
  console.log('\n==================== 完整分镜表概览 ====================');
  for (const scene of sheet.scenes) {
    console.log(`\n【第 ${scene.scene_index} 场】${scene.scene_id} · ${scene.location.name}（${scene.shot_count} 镜 / ${scene.duration_seconds}s）`);
    for (const shot of scene.shots) {
      console.log(`  ${shot.shot_id} (${shot.duration_seconds}s) | ${shot.opening_camera.shot_size} | 运镜：${shot.camera_movement}`);
      for (const act of shot.action_sequence) {
        console.log(`     [${act.start_seconds}-${act.end_seconds}s] ${act.action}${act.props ? `（道具：${act.props}）` : ''}`);
      }
    }
  }
  console.log('\n========================================================\n');
}

async function runFromOutlineFile(filePath, runDirArg,flags) {
  const data = filePath && JSON.parse(await readFile(filePath, 'utf8'));
  const runDir = resolve(runDirArg || join(process.cwd(), 'workflow-run-'+Date.now()));
  if(!flags.preview)console.log('运行目录：' + runDir);
  const outline = data && (data.outline || data.draft_outline || (data.story_beats ? data : null));
  const input = data && {
    ...(outline ? { outline } : { script_outline: data.script_outline }),
    ...(data.script_input ? { script_input: data.script_input } : data.logline ? {script_input:data} : {}),
    ...(data.direction_spec ? { direction_spec: data.direction_spec } : {}),
    ...(data.art_input ? { art_input: data.art_input } : {}),
    ...(data.scene_atlas && { scene_atlas: data.scene_atlas }),
  };

  let result;
  if(!input || input.script_input?.logline) {
    result=await cliProject(input,{runDir,media,...flags,onEvent:logEvent});
    if(flags.preview)return console.log(JSON.stringify(result,null,2));
    reportPlan(result);
  } else {
    if(flags.preview || flags.plan_id) throw Error('增量计划需要 V2 或 V3 定稿输入');
    await mkdir(runDir,{recursive:true});
    result=await runWorkflow(input,createWorkflowModels(),{runDir,autoRepair:flags.autoRepair,resume:process.env.WORKFLOW_RESUME==='1',
      shotConstraints:{max_duration_seconds:15},media,onEvent:logEvent});
  }
  printStoryboardSummary(result.storyboard_sheet);
  if (!result.visual_all_ready) process.exitCode = 1;
  console.log('完整分镜表 JSON：' + join(runDir, '05_final_storyboard_sheet.json'));
  console.log('完整分镜表 Markdown：' + join(runDir, '05_final_storyboard_sheet.md'));
}

async function creativeReply(rl,res) {
  for(;;) {
    const text=(await rl.question('\n输入想法或「确认定稿」（/quit 退出）> ')).trim();
    if(text==='/quit')return;
    if(!text)continue;
    if(text==='/review' && res.phase==='drafted')return {review:true};
    if(text==='/sync' && res.readiness?.findings?.some(f=>f.code==='stale_copy'))
      return {sync_copies:res.session.node_state.revision};
    if(text==='/ack' && res.readiness?.findings?.some(f=>f.code==='review_conflict'))
      return {acknowledge_review:res.session.node_state.review.turn};
    if(text.startsWith('/')) {
      console.log('这条命令当前不可用。请按照本轮提示操作，或输入 /quit 退出。');
      continue;
    }
    if(!approvalText(text))return {user_text:text};
    const pre=res.script_preflight;
    if(res.stage!=='ready_to_confirm' || !pre?.preview) {
      console.log(res.missing_items?.join('、') || '请先完成大纲并核对预检提示。');
      continue;
    }
    const script_settings={};
    if(pre.needs_style) {
      const styles=Object.entries(pre.styles);
      styles.forEach(([id,label],i)=>console.log('  '+(i+1)+' '+label+' ('+id+')'));
      const choice=(await rl.question('请选择制作画风编号（/quit 退出）> ')).trim();
      if(choice==='/quit')return;
      const style=styles.find(([id],i)=>choice===id || choice===String(i+1));
      if(!style) {
        console.log('没有选择有效画风，大纲仍待确认。');
        continue;
      }
      script_settings.style_id=style[0];
    }
    return {confirm:true,base_revision:res.session.node_state.revision,script_settings};
  }
}

async function runFullInteractiveCli(inputPath, runDirArg, autoRepair) {
  const models = createWorkflowModels();
  const runDir = resolve(runDirArg || join(process.cwd(), `workflow-run-${Date.now()}`));
  await mkdir(runDir, { recursive: true });
  console.log('运行目录：' + runDir);

  const rl = createInterface({ input: inputStream, output: outputStream });
  try {
    const snapshot=join(runDir,'outline-session.json');
    const saved=process.env.WORKFLOW_RESUME==='1'
      ? await readFile(snapshot,'utf8').then(JSON.parse).catch(error=>{if(error.code!=='ENOENT')throw error;}) : null;
    let sourceText = saved?.source_text ?? '';
    let initialUserText = '';
    let engine=saved?.outline_engine??(!saved && !inputPath?creativeNode:undefined);
    let sources;
    if (inputPath) {
      const data = JSON.parse(await readFile(inputPath, 'utf8'));
      if(saved && data.source_text && saved.source_text!==data.source_text) throw Error('恢复目录中的课文与输入不匹配');
      if(saved && data.outline_engine && data.outline_engine!==(engine??'outline_node_v2'))
        throw Error('恢复目录与输入指定的大纲节点不一致');
      sourceText = data.source_text || sourceText;
      initialUserText = data.initial_user_text || data.user_text || '';
      sources=data.sources;
      if(!saved)engine=data.outline_engine ?? (!sourceText.trim() || sources?.length?creativeNode:undefined);
    }
    if (engine===creativeNode) {
      if(!saved?.turn_count && !sources?.length && !sourceText.trim() && !initialUserText.trim()) {
        initialUserText=await rl.question('请描述创作想法（/quit 退出）> ');
        if(initialUserText.trim()==='/quit')return;
      }
    } else if (!sourceText.trim()) {
      sourceText = await rl.question('请粘贴约 60 词英语课文（回车提交）：\n> ');
    }

    let session = saved ?? createOutlineSession({ source_text: sourceText,outline_engine:engine });
    let nextTurnInput = { source_text: sourceText, user_text: initialUserText,...(sources && {sources}) };
    // 首轮响应丢失时也必须能找回同一线程，避免恢复时重新提交。
    if(!saved && isCreative(session))await saveJson(snapshot,session);

    let restored=saved?.last_result;
    while (true) {
      if(!restored)console.log(`\n正在进行第 ${session.turn_count + 1} 轮大纲对话...`);
      const res = restored ? {...restored,session} : await runWorkflow(null,null,{outline:{
        root:runDir,session,input:nextTurnInput,execute:async()=>{
          const turnModels=isCreative(session)?{interactionModel:guardedModel(models.interactionModel,
            jobCheckpoint(runDir,'outline/'+session.session_id+'/'+(session.turn_count+1)),'interaction')}:models;
          const result=await stepOutlineTurn(session,nextTurnInput,turnModels);
          await saveJson(snapshot,result.session);
          return result;
        },
      }});
      restored=null;
      session = res.session;

      const d = res.draft_outline;
      console.log(`\n--- 实时大纲（第 ${res.turn_number} 轮 · ${res.stage}）---`);
      console.log(JSON.stringify(d,null,2));
      if (res.stage==='ready_to_confirm') console.log('输入「确认定稿」继续。');
      console.log((isCreative(session)?'\n【灵稿】\n':'\n【导演引导】\n') + res.assistant_reply + '\n');
      if(isCreative(session) && res.stage!=='confirmed') {
        const next=res.guidance;
        if(next?.question && !res.assistant_reply.includes(next.question))console.log(next.question);
        if(next?.options?.length)console.log(next.options.join(' · '));
        if(res.phase==='drafted') {
          if(res.missing_items.length)console.log(res.missing_items.join('\n'));
          console.log('输入 /review 审阅全稿。');
          if(res.readiness.findings.some(f=>f.code==='stale_copy'))console.log('输入 /sync 同步标题和梗概中的旧文案。');
          if(res.readiness.findings.some(f=>f.code==='review_conflict'))console.log('如已核对冲突并决定保留原稿，输入 /ack。');
        }
      }

      for (const [gIdx, g] of res.option_groups.entries()) {
        console.log(`▸ ${g.title}`);
        for (const [oIdx, o] of g.options.entries()) {
          console.log(`   [${gIdx + 1}.${oIdx + 1}] ${o.label} — ${o.description}`);
        }
      }

      if (res.stage === 'confirmed') {
        console.log('\n大纲已确认，开始生成' + goal + '。');
        const pipelineRes=await cliProject({outline:session.draft_outline,script_input:res.script_input,
          direction_spec:res.direction_spec},{runDir,media,session,models,onEvent:logEvent,autoRepair});
        reportPlan(pipelineRes);
        printStoryboardSummary(pipelineRes.storyboard_sheet);
        if (!pipelineRes.visual_all_ready) process.exitCode = 1;
        console.log('完整分镜表 JSON：' + join(runDir, '05_final_storyboard_sheet.json'));
        console.log('完整分镜表 Markdown：' + join(runDir, '05_final_storyboard_sheet.md'));
        break;
      }

      if(isCreative(session)) {
        nextTurnInput=await creativeReply(rl,res);
        if(!nextTurnInput)return;
        continue;
      }
      const answer = await rl.question('\n输入编号（如 1.1 2.2）或想法（输入 /quit 退出）> ');
      if (answer.trim() === '/quit') return;
      nextTurnInput = parseTerminalReply(answer, res.option_groups);
    }
  } finally {
    rl.close();
  }
}

function reportWaiting(waiting) {
  const actions={revise_scene:'核对剧本与分镜反馈',select_atlas:'补选场景图集',adjust_frame:'调整取景',review_frame:'核对首帧候选并人工采用或重画',
    configure_model:'检查模型配置',provide_input:'补充输入',verify_receipt:'先核对供应商回执，避免重复提交'};
  for(const item of waiting?.items??[]){
    const scope=[item.node,item.scene_id,item.shot_id,item.location_id,item.asset_id].filter(Boolean).join(' / ');
    console.error('等待人工处理 · '+scope+' · '+(actions[item.kind]??item.code));
  }
}

function reportPlan(result) {
  reportWaiting(result.waiting);
  if(!result.remaining_plan)return;
  const {counts,review_shot_ids}=result.remaining_plan;
  console.log('发布版本 '+result.publication_id+' · 可复用 '+counts.reuse+' 项，待复核 '+counts.recheck+' 项，受阻 '+counts.blocked+' 项');
  if(review_shot_ids.length)console.log('等待视频审核：'+review_shot_ids.join('、')+'（未提交视频）');
}

try {
  const args=process.argv.slice(2);
  const off=args.indexOf('--no-auto-repair');
  if(off>=0) args.splice(off,1);
  const autoRepair=off<0;
  const flags={};
  for(const [key,field] of [['--plan','preview'],['--restart','restart'],['--plan-id','plan_id']]){
    const index=args.indexOf(key);
    if(index<0)continue;
    flags[field]=field==='plan_id'?args.splice(index,2)[1]:Boolean(args.splice(index,1));
    if(!flags[field])throw Error(key+' 需要计划编号');
  }
  if(args[0]==='--project' || args[0]==='--from-outline') {
    flags.autoRepair=autoRepair;
    if(!args[1] || args.length>(args[0]==='--project'?2:3)) throw Error('用法：node cli.mjs --project 项目目录 或 --from-outline 大纲.json [运行目录] [--plan] [--no-auto-repair]');
    if(args[0]==='--project')await runFromOutlineFile(null,args[1],flags);
    else await runFromOutlineFile(args[1],args[2],flags);
  } else {
    if(Object.keys(flags).length)throw Error('请配合 --project 或 --from-outline 使用增量选项');
    await runFullInteractiveCli(args[0],args[1],autoRepair);
  }
} catch (error) {
  reportWaiting(error.waiting);
  console.error('运行失败：' + error.message);
  process.exitCode = 1;
}
