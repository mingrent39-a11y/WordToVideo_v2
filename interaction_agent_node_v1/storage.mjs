import {mkdir, mkdtemp, readFile, rename, rm, writeFile, open} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {ensure,inspectReadiness} from './contracts.mjs';
import {validateSession} from './node.mjs';
import {prepareScriptHandoff} from './script-handoff.mjs';

export async function loadSession(root) {
  try { return validateSession(JSON.parse(await readFile(join(root,'session.json'),'utf8'))); }
  catch (e) { if (e.code !== 'ENOENT') throw e; return null; }
}

export async function saveSession(root,s) {
  validateSession(s);
  await mkdir(root,{recursive:true,mode:0o700});
  const lock = join(root,'.saving');
  const handle = await open(lock,'wx',0o600).catch(e=>{
    if (e.code === 'EEXIST') throw Error('会话正在保存，请稍后重试');
    throw e;
  });
  const tmp = join(root,'.session-'+randomUUID());
  try {
    const current = await loadSession(root);
    ensure(!current || (current.session_id === s.session_id && current.turn_number+1 === s.turn_number),
      '其他进程已更新会话，请重新打开');
    await writeFile(tmp,JSON.stringify(s,null,2)+'\n',{flag:'wx',mode:0o600});
    await rename(tmp,join(root,'session.json'));
  } finally {
    await handle.close();
    await rm(tmp,{force:true});
    await rm(lock,{force:true});
  }
}

export function outlineDocument(s) {
  const {stage,issues,warnings,metrics} = inspectReadiness(s);
  return {schema_version:1,revision:s.revision,stage,issues,warnings,metrics,...structuredClone(s.draft)};
}

export function markdown(s) {
  const {revision,stage,issues,warnings,metrics,brief,outline:o,locked_dialogue} = outlineDocument(s);
  const lines = ['# '+(o.title || '未命名大纲'),'','版本 v'+revision+' · '+({draft:'草稿',review:'待审阅',approved:'已确认'})[stage]];
  const labels = {theme:'主题',goal:'目标',audience:'受众',format:'形式',tone:'基调',language:'语言',
    audio_mode:'声音',aspect_ratio:'画幅',
    target_duration_sec:'目标时长',dialogue_mode:'对白',dialogue_count:'全片对白句数',visual_style:'画风',camera_feel:'镜头气质',
    max_subtitle_hanzi:'每行字幕汉字上限',max_narration_hanzi:'旁白总汉字上限'};
  const values = {...brief,visual_style:o.visual_style,camera_feel:o.camera_feel};
  for (const [k,v] of Object.entries(values)) {
    if (v === null) continue;
    const value = k === 'target_duration_sec' ? v+' 秒' : k === 'dialogue_mode'
      ? {none:'无对白',allowed:'可以创作',locked_only:'只保留指定原句'}[v]
      : k==='audio_mode' ? {auto:'按制作设置',silent:'全片静音'}[v] : v;
    lines.push('','- **'+labels[k]+'**　'+value);
  }
  if (o.logline) lines.push('','## 梗概','',o.logline);
  const used = new Set();
  function dialogue(line) {
    lines.push('','> '+line.speaker+'　'+line.text);
    used.add(line.id);
  }
  if (o.story_beats.length) lines.push('','## 内容大纲');
  for (const [index,b] of o.story_beats.entries()) {
    const seg=metrics.segments[index];
    const time=b.duration_sec && seg.start_sec!=null?'（'+seg.start_sec+'–'+seg.end_sec+' 秒）':'';
    lines.push('',(index+1)+'. '+time+b.summary);
    if(b.purpose)lines.push('','   **段落目的**　'+b.purpose);
    for (const [field,label] of [['subtitle','字幕'],['narration','旁白']]) {
      if (b[field]) lines.push('','   **'+label+' · '+seg[field+'_hanzi']+' 个汉字**　'+b[field].replaceAll('\n','  \n   '));
    }
    if (b.dialogue_slots) {
      const rows=b.dialogue_slots.map(slot=>(o.characters.find(c=>c.id===slot.speaker_id)?.name??slot.speaker_id)+(slot.language?'（'+slot.language+'）':'')+(slot.after_action?'〔'+slot.after_action+'后〕':'')+(slot.text?'「'+slot.text+'」':''));
      lines.push('','   **发言顺序**　'+(rows.join(' → ')||'无对白'));
    }
    for (const [field,label] of [['action_order','动作顺序'],['reveal_terms',b.reveal_after?'「'+b.reveal_after+'」后首次揭示':'首次揭示'],['forbidden_terms','本段禁用']])
      if (b[field]?.length) lines.push('','   **'+label+'**　'+b[field].join(field==='action_order'?' → ':'、'));
    for (const key of b.line_ids ?? []) dialogue(locked_dialogue.find(l=>l.id === key));
  }
  if (used.size < locked_dialogue.length) {
    lines.push('','## 尚未安排的原句');
    locked_dialogue.filter(l=>!used.has(l.id)).forEach(dialogue);
  }
  for (const [k,label] of Object.entries({characters:'人物',locations:'地点',props:'道具',constraints:'创作限制',suggestions:'暂定建议'})) {
    if (!o[k].length) continue;
    lines.push('','## '+label,'');
    for (const row of o[k]) {
      const assets=[...o.characters,...o.locations,...o.props];
      const scope=row.beat_id?'第 '+(o.story_beats.findIndex(b=>b.id===row.beat_id)+1)+' 段':'全片';
      const target=row.entity_ids?.map(id=>assets.find(x=>x.id===id)?.name??id).join('、');
      const prefix=k==='constraints'?'〔'+[scope,target].filter(Boolean).join(' · ')+'〕':'';
      lines.push('- '+prefix+(row.text ?? [row.name,row.visibility==='mentioned_only'?'仅提及':null,row.description].filter(Boolean).join('　')));
    }
  }
  if (issues.length) lines.push('','## 待解决','',...issues.map(t=>'- '+t));
  if (warnings.length) lines.push('','## 核对建议','',...warnings.map(t=>'- '+t));
  return lines.join('\n')+'\n';
}

export async function exportOutline(s,root,{legacyWorkflow=false,requireScript=false}={}) {
  s=structuredClone(validateSession(s));
  ensure(s.revision > 0,'还没有可导出的大纲');
  const approved=inspectReadiness(s).stage==='approved';
  const handoff=!legacyWorkflow && approved?await prepareScriptHandoff(s):null;
  if (requireScript) ensure(handoff?.report.ready,handoff?.report.issues.join('；')||'请先确认当前版本的大纲');
  await mkdir(root,{recursive:true,mode:0o700});
  const tmp = await mkdtemp(join(root,'.export-'));
  const target = join(root,'outline-v'+s.revision+'-'+randomUUID().slice(0,8));
  try {
    await writeFile(join(tmp,'outline.json'),JSON.stringify(outlineDocument(s),null,2)+'\n',{mode:0o600});
    await writeFile(join(tmp,'outline.md'),markdown(s),{mode:0o600});
    if (handoff?.script_input) {
      await writeFile(join(tmp,'script_input.json'),JSON.stringify(handoff.script_input,null,2)+'\n',{mode:0o600});
    }
    if (legacyWorkflow && s.delivery?.revision===s.revision && approved) {
      await writeFile(join(tmp,'workflow_input.json'),JSON.stringify(s.delivery.input,null,2)+'\n',{mode:0o600});
    }
    await rename(tmp,target);
    return target;
  } catch (e) {
    await rm(tmp,{recursive:true,force:true});
    throw e;
  }
}
