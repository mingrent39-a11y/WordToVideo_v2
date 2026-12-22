import {z} from 'zod';
import {approvalText,isCreative} from './creative-outline.mjs';
import {conflict,hash,withPublicationBase} from './state/manager.mjs';
import {SQLiteCheckpointer,readStages} from './state/checkpointer.mjs';
import {localTarget} from './workflow-service.mjs';
import {checkIncrementalBase,syncProjectView} from './incremental-plan.mjs';
import {badInput,parseDirectorCall} from './director-tools.mjs';
import {inspectDirectorProject,jobSummary,projectState,publicResult} from './director-state.mjs';

const envelope=z.strictObject({session_id:z.string().regex(/^outline-[a-f0-9]{8}$/),
  name:z.string(),args:z.unknown().optional()});
const missing=message=>Object.assign(Error(message),{statusCode:404});
const stale=()=>conflict('项目状态已变化，请重新读取 get_project_state');
const digest=value=>hash(JSON.stringify(value));

function outlineInput(session,{source_text,user_text,selected_options}) {
  if(session.turn_count && session.schema_version!==2) throw badInput('旧版大纲请在工作台处理');
  if(source_text!==undefined && session.turn_count) throw badInput('不能覆盖已保存的原文');
  if(approvalText(user_text)) throw badInput('大纲定稿需要用户确认');
  const choices=Object.entries(selected_options??{});
  if(isCreative(session) && choices.length) throw badInput('请在对话中说明所选创作方向');
  for(const [field,idx] of choices) {
    const group=session.last_result?.option_groups?.find(g=>g.group_id===field);
    if(!group?.options?.[idx]) throw badInput('选项已变化或不存在，请再次读取大纲');
  }
  if(!source_text?.trim() && !user_text?.trim() && !choices.length) throw badInput('请提供原文、创作需求或用户选择');
  return session.turn_count ? {turn_number:session.turn_count+1,turn_input:{
    ...(user_text!==undefined && {user_text}),...(choices.length && {selected_options}),
  }} : {source_text:source_text??session.source_text,initial_user_text:user_text};
}

// 范围先交给统一的局部路由规范化，再按当前项目校验。错误或漏传范围绝不回退到全量。
function resolveTarget(ctx,node,args) {
  const {all,scene_id,asset_id,asset_kind,shot_ids}=args;
  const local={...(scene_id && {scene_id}),...(asset_id && {asset_id}),...(asset_kind && {asset_kind}),
    ...(shot_ids && {shot_ids})};
  const target=localTarget(node,local);
  if(!['outline','script','atlas'].includes(node) && (target.scope==='node')!==!!all)
    throw badInput('请指定一个局部范围，整节点执行须单独传 all=true');
  if(scene_id && (!ctx.view.script_stage?.script?.packages || !ctx.scenes.some(s=>s.scene_id===scene_id)))
    throw badInput('当前剧本没有指定的可执行场次');
  if(shot_ids && (shot_ids.length!==target.shot_ids.length || shot_ids.some(id=>!ctx.shots.some(s=>s.shot_id===id))))
    throw badInput('镜号重复或不属于当前分镜');
  if(asset_id && !ctx.assets.some(a=>a.asset_id===asset_id && a.asset_kind===asset_kind && a.can_redraw))
    throw badInput('没有指定的可单独重画的资产，请核对类型和设计方案');
  if(node==='outline') Object.assign(local,outlineInput(ctx.view.session,args));
  if(node==='atlas') {
    const saved=ctx.view.atlas_stage?.input;
    Object.assign(local,{scene_atlas_style:saved?.style,scene_atlas_variant:saved?.variant,
      scene_atlas_allow_any_style:saved?.allowAnyStyle,scene_atlas_by_location:saved?.atlasByLocation});
  }
  return {target,local};
}

function matchesTarget(target,row) {
  return row.node===target.node && (!target.shot_ids || target.shot_ids.includes(row.shot_id)) &&
    (!target.scene_id || target.scene_id===row.scene_id) && (!target.asset_id || !row.asset_id || target.asset_id===row.asset_id);
}

function inspectTarget(ctx,node,target,args,items) {
  const {overview,view,plan}=ctx;
  const blocked=reason=>({decision:'blocked',reason});
  const missingInput=reason=>({...blocked(reason),can_replan:true});
  if(ctx.jobs.some(job=>job.status==='running')) return blocked('项目已有任务运行，请稍后读取任务状态');
  if(overview.warning) return blocked(overview.warning);
  if(ctx.pending.some(r=>!r.accepted && (!r.shot_id || node==='seedance' && target.shot_ids.includes(r.shot_id))))
    return blocked('付费请求回执未确认，请先在工作台核对');
  if(node==='outline') return {decision:'run'};
  if(view.session.stage!=='confirmed') return {...blocked('等待用户确认大纲定稿'),waiting_for:'outline'};
  if(node!=='script' && (!view.script_stage || overview.script_pending)) return missingInput('请先生成或更新剧本');
  if(node==='storyboard' && !view.atlas_stage?.all_ready) return missingInput('请先补齐场景图集');
  if(['camera','keyframe','seedance'].includes(node) && !view.storyboard_stage?.all_ready)
    return missingInput('请先完成当前版本的分镜');
  if(node==='keyframe' && !view.art_stage?.all_ready) return missingInput('请先补齐美术资产');
  if(node==='keyframe' && plan.items.some(i=>i.node==='camera' && i.decision!=='reuse' &&
      (!target.shot_ids || target.shot_ids.includes(i.shot_id)))) return missingInput('请先完成所选镜头的机位');
  const invalid=items.find(row=>['blocked','recheck'].includes(row.decision));
  if(invalid || !items.length) return blocked(invalid?.reason??'当前节点没有可用的上游输入');
  if(node==='seedance' && overview.video.awaiting_confirmation.length &&
      digest(overview.video.awaiting_confirmation)!==digest(target.shot_ids))
    return blocked('已有其他镜头等待用户确认，请先处理该次预审');
  const reuse=items.filter(i=>i.decision==='reuse');
  if(!args.regenerate && reuse.length===items.length) return {decision:'reuse',reason:'当前范围可复用，未调用模型'};
  if(!args.regenerate && reuse.length && !(node==='art' && view.art_stage?.pending_assets?.length))
    return missingInput('范围内有可复用的成果，请缩小范围。如需整批重做，请明确指定 regenerate=true');
  if(!args.regenerate && ctx.incremental.items.some(i=>matchesTarget(target,i) && i.historical))
    return blocked('存在可复用的历史版本，请用增量执行采用，或明确要求重做');
  return {decision:node==='seedance'?'review':'run'};
}

// 保存接收回执而非模型输入。已占用但没有结果的请求不可因超时或重启而再次提交。
function receiptStore(ws,fn) {
  const saver=new SQLiteCheckpointer(ws.run_dir);
  try {return fn(saver.stages('director/'+ws.session_id));}
  finally {saver.close();}
}
function readReceipt(ws,key) {
  return readStages(ws.run_dir,'director/'+ws.session_id,[key])[key];
}
function status(ws,id,liveJob) {
  const live=liveJob(id);
  const job=live?.session_id===ws.session_id ? live :
    [ws.latest_job,ws.art_job,ws.workflow_job].find(j=>j?.job_id===id);
  if(job) return jobSummary(job);
  const saved=readReceipt(ws,'job/'+id);
  if(!saved) throw missing('当前项目没有该任务');
  return saved;
}

export function createDirectorService({workspace,settings,liveJob,local,outline,video}) {
  const pending=new Map();
  async function dispatch(ws,ctx,command,scope) {
    const {name,node,args}=command;
    const {target,local:inputs}=scope;
    // CLI 可能在工作台打开后发布了新版本。按预检的当前发布同步，不采用增量计划里的历史候选。
    checkIncrementalBase(ws);
    if([ws.workflow_job,ws.latest_job,ws.art_job].some(j=>j?.status==='running')) throw stale();
    if(ctx.header.base_id) syncProjectView(ws,ctx.view,ctx.settings);
    const request_id=args.request_id;
    const body={session_id:ws.session_id,request_id:'director/'+request_id,...inputs};
    const result={name,node,engine:'langgraph',target,request_id,session_id:ws.session_id};
    if(node==='outline') {
      const turn=await outline(body,!ctx.header.turn_number);
      return {...result,status:'waiting',waiting_for:'outline',stage:turn.session.stage,
        turn_number:turn.session.turn_count,reply:turn.assistant_reply};
    }
    if(node==='seedance') {
      // 只能建立审核等待点。模型工具没有“批准”、提交、取消及取回批准凭证的能力。
      const preview=await video({session_id:ws.session_id,shot_ids:target.shot_ids,dry_run:true});
      return {...result,status:'waiting',waiting_for:'frame_review',review_ref:digest(preview.review_id),
        shots:preview.shots.map(({shot_id,mode,duration_seconds})=>({shot_id,mode,duration_seconds}))};
    }
    const response=await local(node,body,job=>receiptStore(ws,db=>db.write('job/'+job.job_id,publicResult(jobSummary(job)))));
    if(node==='atlas') return {...result,status:response.atlas_stage.all_ready?'completed':'needs_input',
      unmatched:response.atlas_stage.unmatched?.map(row=>row.location_id)};
    return {...result,job_id:response.job_id,status:response.status};
  }

  async function invoke(command,sid) {
    const {node,name,args}=command;
    const execute=args.mode==='execute';
    if(execute && (!args.state_id || !args.request_id)) throw badInput('执行前须提供 state_id 和 request_id');
    const ws=await workspace(sid,{readOnly:!execute});
    if(!ws || ws.session_id!==sid) throw missing('找不到对应的导演项目');
    if(name==='get_job_status') return status(ws,args.job_id,liveJob);
    const key=execute && 'request/'+args.request_id;
    const fingerprint=execute && digest([name,args]);
    if(execute) {
      const previous=readReceipt(ws,key);
      if(previous) {
        if(previous.fingerprint!==fingerprint) throw conflict('请求 ID 已用于不同的工具或参数');
        if(!previous.result) throw conflict('该请求已登记，请先核对项目任务，禁止自动重发');
        const {result}=previous;
        return {...result,...(result.job_id && status(ws,result.job_id,liveJob)),replayed:true};
      }
      if(pending.has(sid)) throw conflict('项目正在接收其他导演请求');
    }
    const {options,...metadata}=await settings(ws);
    const ctx=await inspectDirectorProject(ws,options,metadata);
    if(!node) return projectState(ctx,args);
    if(args.state_id && args.state_id!==ctx.header.state_id) throw stale();
    const scope=resolveTarget(ctx,node,args);
    const units=ctx.plan.items.filter(row=>matchesTarget(scope.target,row));
    const check=inspectTarget(ctx,node,scope.target,args,units);
    const preview={...ctx.header,name,node,target:scope.target,...check};
    if(!execute) return {...preview,status:'preview',units:units.slice(0,50),total:units.length};
    if(check.decision==='blocked') throw conflict(check.reason);
    if(pending.has(sid)) throw conflict('项目正在接收其他导演请求');
    if(ws.session!==ctx.view.session) throw stale();
    const claim={fingerprint};
    if(!receiptStore(ws,db=>db.claim(key,null,claim))) throw conflict('该请求已登记，请读取原任务');
    pending.set(sid,key);
    try {
      const result=check.decision==='reuse'?{...preview,status:'skipped',request_id:args.request_id}:
        await withPublicationBase(ws.run_dir,ctx.header.base_id,()=>dispatch(ws,ctx,command,scope));
      receiptStore(ws,db=>db.write(key,{fingerprint,result:publicResult(result)}));
      return result;
    } finally {pending.delete(sid);}
  }
  return async input=>{
    const parsed=envelope.safeParse(input);
    if(!parsed.success) throw badInput('请指定有效项目 session_id、工具 name 和参数 args');
    const {session_id,name,args}=parsed.data;
    return publicResult(await invoke(parseDirectorCall(name,args),session_id));
  };
}
