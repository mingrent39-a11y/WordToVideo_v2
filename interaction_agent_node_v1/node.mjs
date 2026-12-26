import {replaceCopy} from './consistency.mjs';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import {ensure, object, text, id, list, emptyDraft, validateDraft, applyPatch, diffDraft, inspectReadiness} from './contracts.mjs';
import {editScope,enforceScope} from './scope.mjs';
import {consult, remember} from './agent.mjs';
import {alignQuotedDialogue} from './quoted-dialogue.mjs';
import {reviewDraft,reviewReply,carryReview} from './review.mjs';
import {topicKey} from './memory.mjs';
import {turnMode,conversationPhase,looksLikeOutline,withoutDraftPrompt} from './conversation.mjs';
import {saveGuidance,resumeQuestion,inspectGuidance} from './guidance.mjs';
import {prepareScriptHandoff} from './script-handoff.mjs';
import {buildWorkflowInput} from './handoff.mjs';
import {linkRequirements,preserveExclusions,updateRequirements,validateRequirements} from './requirements.mjs';

export {inspectReadiness};
export {conversationPhase};
export {inspectGuidance,guidedReply} from './guidance.mjs';
export {inspectHandoff,buildDownstreamPackages,buildWorkflowInput,validateWorkflowInput,inspectReturnedScript,productionResources} from './handoff.mjs';
export {creativeMemory} from './memory.mjs';
export function createSession() {
  return {schema_version:1,session_id:randomUUID(),turn_number:0,revision:0,approved_revision:null,
    draft:emptyDraft(),sources:[],messages:[],versions:[],proposals:[],decisions:[],preferences:[],requirement_checks:[]};
}

export function validateSession(s) {
  ensure(s?.schema_version === 1 && s.session_id && s.turn_number === s.messages.length &&
    s.revision === s.versions.length,'会话格式或版本错误');
  validateDraft(s.draft);
  ensure(equal(s.draft,s.versions.at(-1)?.draft ?? emptyDraft()),'草稿与版本记录不一致');
  validateRequirements(s);
  ensure(s.approved_revision === null || (s.approved_revision > 0 && s.approved_revision <= s.revision),'确认版本无效');
  ensure(equal(s.draft.locked_dialogue,s.sources.flatMap(linesFor)),'锁定台词与材料不一致');
  return s;
}

export async function inspectScriptHandoff(session,settings) {
  return (await prepareScriptHandoff(validateSession(session),settings)).report;
}

export async function buildScriptInput(session,settings) {
  const {report,script_input}=await prepareScriptHandoff(validateSession(session),settings);
  ensure(report.ready,report.issues.join('；'));
  return script_input;
}

// Persist only the style selection. The approved snapshot is already in versions.
async function publishScript(result,settings,required=false) {
  const s=result.session;
  const rememberStyle=settings?.style_id!=null;
  const {report,script_input}=await prepareScriptHandoff(s,settings);
  if (required) ensure(report.ready,report.issues.join('；'));
  if (report.ready) {
    report.turn=s.turn_number;
    if (rememberStyle) s.script_style_id=report.settings.style_id;
    s.script_delivery={revision:s.revision,turn:s.turn_number,style_id:report.settings.style_id};
    result.script_input=script_input;
  }
  result.script_handoff=report;
  result.reply+=report.ready?'剧本输入包 V3 已就绪。':'剧本输入待补充。'+report.issues.join('；');
  s.messages.at(-1).reply=result.reply;
  result.guidance=inspectGuidance(s,result.readiness);
  return result;
}

// Never interpret chat messages or reference prose as speaking parts.
function linesFor(source) {
  if (source.kind !== 'dialogue') return [];
  return source.text.split(/\r\n?|\n/).flatMap((raw,i)=>{
    if (!raw.trim()) return [];
    const match = /^([^:：\n]{1,100})[:：][ \t]?(.*)$/.exec(raw);
    ensure(match?.[1].trim() && match[2].trim(),'锁定材料第 '+(i+1)+' 行需写成“说话人: 台词”');
    return [{id:source.id+'_l'+(i+1),speaker:match[1].trim(),text:match[2],source_id:source.id,line:i+1}];
  });
}

function addSources(s,sources) {
  list(sources,'材料',10);
  for (const raw of sources) {
    object(raw,['name','kind','text'],'材料');
    const key = 's'+(s.sources.length+1);
    const source = {id:key,kind:raw.kind ?? 'reference',name:text(raw.name ?? key,'材料名称',200),
      text:text(raw.text,'材料正文',200000),turn:s.turn_number+1};
    ensure(['reference','dialogue'].includes(source.kind),'未知材料用途');
    s.draft.locked_dialogue.push(...linesFor(source));
    s.sources.push(source);
  }
  validateDraft(s.draft);
}

function manageLines(s,edit) {
  object(edit,['source_id','text','unlock'],'台词修订');
  const src=s.sources.find(src=>src.id===id(edit.source_id));
  ensure(src?.kind==='dialogue','请指定已锁定的材料');
  const old=linesFor(src);
  const unlock=edit.unlock===true;
  ensure(unlock ? !('text' in edit) : !('unlock' in edit) && 'text' in edit,'请选择解锁或修订原文');
  if (unlock) src.kind='reference';
  else src.text=text(edit.text,'台词原文',200000);
  const next=linesFor(src);
  ensure(!equal(old,next),'台词内容没有变化');
  const retain=old.length===next.length && next.every((line,i)=>
    line.id===old[i].id && line.speaker===old[i].speaker &&
    (line.text===old[i].text || !old.some(prev=>prev.text===line.text)));
  if (!retain) {
    const affected=new Set(old.map(l=>l.id));
    for (const b of s.draft.outline.story_beats) {
      if (b.line_ids?.some(k=>affected.has(k))) b.line_ids=b.line_ids.filter(k=>!affected.has(k));
    }
  }
  src.turn=s.turn_number+1;
  s.draft.locked_dialogue=s.sources.flatMap(linesFor);
  if (!s.draft.locked_dialogue.length && s.draft.brief.dialogue_mode==='locked_only') s.draft.brief.dialogue_mode=null;
  validateDraft(s.draft);
  return unlock?'已将这份原文改为参考材料，移除其台词绑定。请核对原有的创作限制。':
    retain?'已修订原句，保留原来的段落绑定。':'台词行数、顺序或说话人有变。请重新安排这份材料的台词，其他材料未受影响。';
}

function restore(s,request) {
  object(request,['revision','beat_id'],'restore');
  const version = s.versions.find(v=>v.revision === request.revision);
  ensure(version,'找不到指定版本');
  if (request.beat_id !== undefined) {
    const key = id(request.beat_id);
    const rows = s.draft.outline.story_beats;
    const old = version.draft.outline.story_beats.find(b=>b.id === key);
    const index = rows.findIndex(b=>b.id === key);
    ensure(old && index >= 0,'指定段落必须在两个版本中都存在');
    if (old.line_ids?.length) {
      for (const line of old.line_ids) {
        ensure(equal(s.draft.locked_dialogue.find(l=>l.id===line),version.draft.locked_dialogue.find(l=>l.id===line)),
          '该段引用的锁定台词已变化，无法直接恢复');
      }
    }
    rows[index] = structuredClone(old);
  } else {
    ensure(equal(s.draft.locked_dialogue,version.draft.locked_dialogue),'该版本的锁定台词不同，不能整稿覆盖');
    s.draft = structuredClone(version.draft);
  }
  validateDraft(s.draft);
}

function selection(s,user) {
  const options = s.proposals;
  if (!options.length) return [];
  if (/^(?:好[的啊]?|可以|同意|就这个|没问题|采用)[。！!]*$/.test(user)) {
    return options.length === 1 && options[0].turn === s.turn_number ? [options[0].id] : null;
  }
  const compact=user.replace(/\s+/g,'');
  const match = /^(?:用|采用|选|就用|选择)?第?([一二三四五六七八1-8A-H])(?:个|种|项|方案)?[。！!]*$/i.exec(compact)
    ?? (!/(?:比较|对比|讨论|暂不|先别|先不|如果|怎么样|[？?]|融合|混合|合并|不要用|不想要)/.test(compact) &&
      /^(?:(?:用|采用|选|就用|选择)(?:方案)?第?|第)([一二三四五六七八1-8A-H])(?:个|种|项|方案)?[，,。！!；;]/i.exec(compact));
  if (!match) return [];
  const key = match[1].toUpperCase();
  const index = Math.max('一二三四五六七八'.indexOf(key),'12345678'.indexOf(key),'ABCDEFGH'.indexOf(key));
  // A rejection must not renumber the remaining alternatives.
  const option = options.find(p=>p.id.endsWith('_'+(index+1)));
  return option ? [option.id] : null;
}

// Resolve only unambiguous restore commands locally. Questions, comparisons,
// mixed edits and unspecified references stay with the conversational agent.
function restoreRequest(s,user,scope) {
  const command=user.trim().replace(/[！!。]+$/,'').replace(/\s+/g,'');
  const version='(上一版|上个版本|上一版本|上版|[vV]\\d+|第\\d+版)';
  const part='(开头|开场|结尾|片尾|最后一段|第[一二三四五六七八九十\\d]+段)';
  const verb='(?:恢复到|恢复|改回|回到|还原到|还原|用回)';
  const prefix='^(?:请|帮我|请帮我)?(?:只)?';
  const direct=command.match(new RegExp(prefix+verb+version+'(?:的?'+part+')?$'));
  const inverse=command.match(new RegExp(prefix+'(?:把)?'+part+verb+version+'$'));
  const undo=/^(?:请)?(?:撤销|撤回)(?:上次|上一次|刚才的)(?:改动|修改|改稿)$/.test(command);
  if (!direct && !inverse && !undo) return null;
  const token=direct?.[1]??inverse?.[2]??'上一版';
  const revision=token.startsWith('上')?s.revision-1:Number(token.replace(/\D/g,''));
  ensure(revision>0 && revision<=s.revision,'没有可恢复的对应版本');
  const target=direct?.[2]??inverse?.[1];
  const section=target?editScope(s,'只改'+target):null;
  ensure(!section?.missing,'找不到要恢复的段落');
  ensure(!scope?.beat || !section || section.beat===scope.beat,'恢复范围与已选段落不一致');
  const beat_id=section?.beat??scope?.beat;
  return {revision,...(beat_id?{beat_id}:{})};
}

function saveTurn(s, before, user, reply, action, guideOptions) {
  const changes = diffDraft(before,s.draft);
  const changed = changes.map(c=>c.field);
  const turn = ++s.turn_number;
  if (changes.length) {
    if (before.outline.visual_style!==s.draft.outline.visual_style) delete s.script_style_id;
    s.revision++;
    s.versions.push({revision:s.revision,turn,changed,draft:structuredClone(s.draft)});
    carryReview(s);
  }
  s.messages.push({turn,user,reply,action,changed,revision:s.revision,
    offered:s.proposals.filter(p=>p.turn === turn)});
  updateRequirements(s,guideOptions?.addedRules);
  if(changes.length) s.versions.at(-1).requirement_checks=structuredClone(s.requirement_checks.filter(c=>c.status!=='superseded'));
  const readiness = inspectReadiness(s);
  if (readiness.stage!=='approved') delete s.script_delivery;
  const guidance=saveGuidance(s,readiness,guideOptions);
  return {session:s,reply,changes,readiness,guidance,phase:conversationPhase(s)};
}

// One atomic turn. Never expose the caller's live state to tools or model adapters.
async function applyTurn(previous, input, model, options = {}) {
  const s = previous ? structuredClone(validateSession(previous)) : createSession();
  if (typeof input === 'string') input = {user_text:input};
  object(input,['user_text','sources','approve','restore','patch','base_revision','base_turn','scope_beat','discuss_only',
    'source_edit','review','acknowledge_review','forget_preference','confirm_handoff','script_handoff','script_settings','sync_copies'],'本轮输入');
  ensure(input.base_revision === undefined || input.base_revision === s.revision,'大纲版本已变化，请重新读取');
  ensure(input.base_turn === undefined || input.base_turn === s.turn_number,'会话已变化，请重新读取');
  const before = structuredClone(s.draft);
  const user = input.user_text === undefined ? '' : text(input.user_text,'user_text',30000).trim();
  const actions = ['approve','restore','patch','source_edit','review','acknowledge_review','forget_preference','confirm_handoff','script_handoff','sync_copies'].filter(k=>Object.hasOwn(input,k));
  ensure(actions.length <= 1 && !(actions.length && (user || input.sources || input.discuss_only)), '请分别提交确认、修改、恢复或对话');
  ensure(!actions.length || !input.scope_beat || ['restore','patch'].includes(actions[0]),'该操作不能指定局部范围');
  ensure(input.discuss_only===undefined || typeof input.discuss_only==='boolean','仅讨论参数无效');
  if ('script_settings' in input) {
    ensure(input.approve===true,'只能在确认大纲时指定制作设置');
    object(input.script_settings,['style_id'],'制作设置');
  }
  if ('sync_copies' in input) {
    ensure(input.sync_copies===s.revision && s.revision>0,'大纲版本已变化，请重新核对文案');
    const findings=inspectReadiness(s).findings.filter(f=>f.code==='stale_copy');
    const targets=['title','logline'];
    for (const fld of targets) {
      const replacements=findings.filter(f=>f.paths.includes(fld));
      if (!replacements.length) continue;
      ensure(replacements.length===1,'有多个旧文案，请分别修改标题和梗概');
      s.draft.outline[fld]=replaceCopy(s.draft.outline[fld],replacements[0]);
    }
    ensure(!equal(before,s.draft),'标题和梗概中没有可同步的旧文案');
    validateDraft(s.draft);
    return saveTurn(s,before,'同步标题和梗概中的旧文案','已按现行文案同步标题和梗概，请核对新版本。','sync_copies');
  }
  if ('script_handoff' in input) {
    const request=input.script_handoff;
    object(request,['revision','settings'],'准备剧本输入');
    ensure(request.revision===s.revision,'请核对要交付的大纲版本');
    const result=saveTurn(s,before,'准备剧本输入 v'+s.revision,'已核对大纲 v'+s.revision+'。','script_handoff');
    return publishScript(result,request.settings,true);
  }
  if ('confirm_handoff' in input) {
    const request=input.confirm_handoff;
    object(request,['revision','settings'],'确认交付');
    ensure(request.revision===s.revision,'请核对要交付的大纲版本');
    const settings=structuredClone(request.settings??{});
    const workflow_input=await buildWorkflowInput(s,settings);
    s.delivery={revision:s.revision,turn:s.turn_number+1,settings,input:workflow_input};
    s.proposals=[];
    return {...saveTurn(s,before,'确认交付 v'+s.revision,
      '已保存 v'+s.revision+' 的工作流输入包，可下载复核。未启动下游生成。','handoff'),workflow_input:structuredClone(workflow_input)};
  }
  if ('source_edit' in input) {
    const answer=manageLines(s,input.source_edit);
    s.proposals=[];
    return saveTurn(s,before,(input.source_edit.unlock?'解锁':'修订')+'台词 '+input.source_edit.source_id,answer,'source_edit');
  }
  if ('forget_preference' in input) {
    const topic=topicKey(text(input.forget_preference,'偏好主题',60));
    ensure(s.preferences.some(p=>topicKey(p.topic)===topic),'该偏好不存在');
    s.preferences=s.preferences.filter(p=>topicKey(p.topic)!==topic);
    return saveTurn(s,before,'忘记偏好「'+topic+'」','已从本项目的有效偏好中移除。历史记录和大纲原文保留。','forget');
  }
  if ('review' in input) {
    ensure(input.review===true,'审稿参数无效');
    s.review=await reviewDraft(s,model);
    if (s.review.findings.some(f=>f.kind==='conflict') && s.approved_revision===s.revision) s.approved_revision=null;
    return saveTurn(s,before,'审阅当前大纲',reviewReply(s.review),'review');
  }
  if ('acknowledge_review' in input) {
    const r=s.review;
    ensure(r && r.revision===s.revision && r.turn===input.acknowledge_review && !r.acknowledged &&
      r.findings.some(f=>f.kind==='conflict'),'请核对最新版审稿意见');
    r.acknowledged=true;
    return saveTurn(s,before,'已核对审稿意见，保留当前表达','已记录你的判断。定稿前仍会核对时长、原文和其他硬性限制。','review_ack');
  }
  if ('approve' in input || (/^确认(?:(?:大纲|最终)?定稿|大纲)[。！!]*$/.test(user) && !input.sources && !input.discuss_only && !input.scope_beat)) {
    ensure(!input.scope_beat,'确认大纲不能指定局部范围');
    ensure(!('approve' in input) || input.approve === true,'确认参数无效');
    const status = inspectReadiness(s);
    ensure(status.can_approve,status.issues.join('；') || '当前版本已确认');
    if (input.script_settings) {
      const {report}=await prepareScriptHandoff(s,input.script_settings);
      ensure(report.preflight_ok,report.issues.filter(i=>!i.startsWith('请先确认')).join('；')||'剧本交付预检未通过');
    }
    s.approved_revision = s.revision;
    s.proposals = [];
    return publishScript(saveTurn(s,before,user || '确认定稿','已确认创作大纲 v'+s.revision+'。','approve'),input.script_settings,Boolean(input.script_settings));
  }
  const scope = editScope(s,user,input.scope_beat);
  ensure(!(scope?.missing && input.sources?.length),'指定段落还不存在，请先单独添加材料');
  if (scope?.missing) return saveTurn(s,before,user,'当前稿中还没有“'+scope.missing+'”。请指明已有段落，或先起草一版。','discuss');
  const directRestore=user && !input.sources && !input.discuss_only && restoreRequest(s,user,scope);
  let reply, action, message = user;
  if ('restore' in input || directRestore) {
    const request=directRestore||input.restore;
    restore(s,request);
    s.proposals = [];
    action = 'restore';
    const index=s.draft.outline.story_beats.findIndex(b=>b.id===request.beat_id);
    const label='恢复 v'+request.revision+' 的'+(index<0?'整稿':'第 '+(index+1)+' 段');
    message = user||label;
    reply = equal(before,s.draft)?'该版本与当前选择的内容一致，大纲未改变。':'已'+label+'。';
  } else if ('patch' in input) {
    applyPatch(s.draft,structuredClone(input.patch));
    s.proposals = [];
    action = 'manual';
    message = '手动编辑大纲';
    reply = '已应用手动修改。';
  } else {
    resumeQuestion(s);
    addSources(s,input.sources ?? []);
    ensure(user || input.sources?.length,'请提供消息或材料');
    if (!user) {
      const names = s.sources.slice(-input.sources.length).map(src=>src.name).join('、');
      return saveTurn(s,before,'添加材料 '+names,'已保存材料，可继续说明创作要求。','source');
    }
    const {mode,strict,discuss,defer,confirmation}=turnMode(s,user,input.discuss_only);
    const explicit = confirmation?[]:selection(s,user);
    if (!explicit) return saveTurn(s,before,user,'请用编号明确选择方案。'+s.proposals.map(p=>p.id.split('_')[1]+' '+p.label).join('，'),'discuss');
    const selectionIds=strict && mode!=='clarify'?[]:explicit;
    return consult(s,user,model,{resources:options.resources,scope_beat:scope?.beat,creation_mode:mode,
      scope_fields:scope?[scope.only,...scope.also]:undefined,discuss_only:discuss,
      explicit_selection:selectionIds},result=>{
      // An overeager model cannot unlock writing. Keep quoted requirements
      // and explicit choices, never the premature patch or an invented draft.
      if (mode==='clarify' && result.intent==='discuss')
        result={...result,reply:withoutDraftPrompt(result.reply)};
      if (mode==='clarify' && ((!strict && result.intent==='edit') || (result.intent==='discuss' && (!result.reply || looksLikeOutline(result.reply))))) {
        ensure(!result.selected?.length || selectionIds.length,'无效或过期的提案，尚未选择创作方向');
        const selected=s.proposals.find(p=>p.id===selectionIds[0]);
        result={intent:'discuss',reply:selected?'记下了，我们按「'+selected.label+'」这个方向继续聊。':'我们先把最影响内容的选择聊清楚，等你确定后再写大纲。',
          notes:result.notes,selected:result.selected,rejected:result.rejected};
      }
      ensure(!discuss || result.intent === 'discuss','本轮仅讨论，拒绝修改');
      ensure(mode!=='compose' || result.intent==='edit',
        '用户已要求生成第一版大纲，请直接返回 intent=edit 以及包含梗概和内容段落的完整 patch，无需再次确认');
      ensure(!explicit.length || discuss || result.intent === 'edit','未正确处理用户选择');
      // Validation and one possible correction must start from the same clean snapshot.
      const next=structuredClone(s);
      if (result.intent === 'restore') restore(next,result.restore);
      if (result.intent === 'edit') {
        ensure(result.patch || result.selected?.length || explicit.length,'缺少修改内容');
        if (result.patch) applyPatch(next.draft,result.patch);
        if (model?.correctInvalidOutput===true && mode==='compose' && !scope && !before.outline.story_beats.length)
          alignQuotedDialogue(next.draft,user);
        if (mode==='compose') ensure(next.draft.outline.logline && next.draft.outline.story_beats.length,
          '第一版大纲需要完整的梗概和内容段落，请同时填写 outline.logline 与 story_beats');
      }
      const synced=enforceScope(before,next.draft,scope,user);
      remember(next,result,user,selectionIds,next.turn_number+1);
      if(scope?.beat) for(const p of next.preferences) if(p.turn===next.turn_number+1) p.scope_beat=scope.beat;
      if(result.intent==='edit')linkRequirements(next,result.requirement_links,scope);
      const addedRules=result.intent==='edit'?preserveExclusions(next,user,scope):[];
      validateDraft(next.draft);
      const suffix=synced?.length?'\n已按你的原句同步关联的创作限制。':'';
      const added=addedRules?.length?'\n已将以下原话补入创作限制，请核对。「'+addedRules.map(r=>r.text).join('」「')+'」':'';
      return saveTurn(next,before,user,result.reply+suffix+added,result.intent,
        {follow_up:result.follow_up,scope,discussOnly:strict || defer,mode,addedRules});
    });
  }
  const synced=enforceScope(before,s.draft,scope,user);
  if (synced?.length) reply+='\n已按你的原句同步关联的创作限制。';
  return saveTurn(s,before,message,reply,action);
}

// Expose blockers and production choices before the author confirms. Keep
// standalone approval available when the optional receiver is not installed.
export async function runTurn(previous,input,model,options={}) {
  let calls=0;
  const autoReview=options.reviewEdits??model?.reviewEdits;
  const counted=autoReview && typeof model?.complete==='function' ? {
    correctInvalidOutput:model.correctInvalidOutput,
    complete:args=>{calls++; return model.complete(args);}
  }:model;
  const result=await applyTurn(previous,input,counted,options);
  const s=result.session, message=s.messages.at(-1);
  if (autoReview && message.action==='edit' && result.changes.length && previous?.draft.outline.story_beats.length &&
    result.phase==='drafted' && !result.readiness.issues.length) {
    let note;
    if (calls>=3) note='本轮已用完模型调用次数，已完成规则检查，可单独审阅全稿。';
    else {
      try {
        const review=await reviewDraft(s,counted);
        s.review={...review,turn:s.turn_number};
        result.readiness=inspectReadiness(s);
        result.guidance=inspectGuidance(s,result.readiness);
        const conflicts=review.findings.filter(f=>f.kind==='conflict');
        if (conflicts.length) note='全稿审阅发现待核对的冲突。'+conflicts.map(f=>f.issue+' '+f.fix).join(' ');
      } catch {
        note='本轮规则检查已完成，全稿模型审阅未完成，可点击审阅重试。';
      }
    }
    if (note) message.reply=result.reply+='\n'+note;
  }
  if (result.phase==='drafted' && !result.script_handoff && result.readiness.stage!=='approved') {
    result.script_preflight=(await prepareScriptHandoff(s)).report;
  }
  return result;
}
