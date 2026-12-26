import {isDeepStrictEqual as equal} from 'node:util';
import {auditDraft} from './quality.mjs';
import {consistencyFindings} from './consistency.mjs';
import {constraintKinds,productionFields} from '../shared/creative-fields.mjs';
import {requirementFindings} from './requirements.mjs';
export {auditDraft};

export function ensure(ok, message) {
  if (!ok) throw new Error(message);
}
export function object(value, keys, path) {
  ensure(value && Object.getPrototypeOf(value) === Object.prototype, path + ' 应为对象');
  for (const key of Object.keys(value)) ensure(keys.includes(key), path + ' 不允许字段 ' + key);
}
export function text(value, path, max = 4000) {
  ensure(typeof value === 'string' && value.trim() && value.length <= max, path + ' 应为非空文本，最长 ' + max);
  return value;
}
export function list(value, path, max = 200) {
  ensure(Array.isArray(value) && value.length <= max, path + ' 应为数组，最多 ' + max + ' 项');
  return value;
}
export function id(value) {
  ensure(typeof value === 'string' && /^[a-z][a-z_0-9]{0,63}$/.test(value), 'ID 格式错误');
  return value;
}
export function uniqueIds(ids) {
  list(ids, 'ID 列表').forEach(id);
  ensure(new Set(ids).size === ids.length, 'ID 重复');
  return ids;
}
const briefFields = ['theme','goal','audience','format','tone','language','target_duration_sec','dialogue_mode'];
const limits = ['max_subtitle_hanzi','max_narration_hanzi','dialogue_count'];
const acceptedBrief=[...briefFields,...limits,...Object.keys(productionFields)];
const collections = ['story_beats','characters','locations','props','constraints','open_questions','suggestions'];
const scalars = ['title','logline','visual_style','camera_feel'];
export function emptyDraft() {
  return {
    brief: Object.fromEntries(briefFields.map(k => [k,null])),
    outline: {...Object.fromEntries(scalars.map(k => [k,null])),
      ...Object.fromEntries(collections.map(k => [k,[]]))},
    locked_dialogue: []
  };
}

function checkItem(key, row) {
  if (key === 'story_beats') {
    object(row,['id','summary','purpose','line_ids','entity_ids','duration_sec','subtitle','narration','dialogue_slots','action_order','reveal_terms','reveal_after','forbidden_terms'],key);
    text(row.summary,'summary');
    if (row.purpose!=null) text(row.purpose,'段落目的',500);
    if (row.duration_sec!=null) ensure(Number.isSafeInteger(row.duration_sec) && row.duration_sec>0,'段落时长须为正整数秒');
    for (const k of ['subtitle','narration']) if (row[k]!=null) text(row[k],k);
    for (const k of ['line_ids','entity_ids']) if (k in row) uniqueIds(row[k]);
    for (const k of ['action_order','reveal_terms','forbidden_terms']) if (row[k]!=null) {
      for (const term of list(row[k],k,40)) text(term,k,160);
    }
    if (row.reveal_after!=null) text(row.reveal_after,'首次揭示前的动作',160);
    if (row.dialogue_slots!=null) for (const slot of list(row.dialogue_slots,'对白安排')) {
      object(slot,['speaker_id','text','language','after_action'],'对白安排');
      if (slot.after_action!=null) text(slot.after_action,'发言前的动作',160);
      if (slot.language!=null) text(slot.language,'单句语言',40);
      id(slot.speaker_id);
      if (slot.text!=null) {
        text(slot.text,'指定对白',20000);
        ensure(!/[\r\n]/.test(slot.text),'指定对白必须单行');
      }
    }
  } else if (['characters','locations','props'].includes(key)) {
    object(row,['id','name','description','visibility'],key);
    if (row.visibility!=null) ensure(['on_screen','mentioned_only'].includes(row.visibility),'出镜状态无效');
    text(row.name,'name',100);
    if ('description' in row) text(row.description,'description');
  } else {
    object(row,key==='constraints'?['id','text','required_text','beat_id','kind','entity_ids']:['id','text'],key);
    if (row.kind!=null) ensure(constraintKinds.includes(row.kind),'未知约束类型 '+row.kind);
    if ('entity_ids' in row) uniqueIds(row.entity_ids);
    text(row.text,key);
    if (row.required_text!=null) text(row.required_text,'required_text');
    if (row.beat_id!=null) id(row.beat_id);
  }
  id(row.id);
}

export function validateDraft(draft) {
  object(draft,['brief','outline','locked_dialogue'],'draft');
  const {brief,outline,locked_dialogue} = draft;
  object(brief,acceptedBrief,'brief');
  for(const [k,values] of Object.entries(productionFields))
    if(brief[k]!=null) ensure(values.includes(brief[k]),'未知制作设置 '+k);
  for (const k of limits) if (brief[k]!=null) ensure(Number.isSafeInteger(brief[k]) && brief[k]>=0,k+' 必须为非负整数');
  for (const k of briefFields) {
    if (brief[k] === null) continue;
    if (k === 'target_duration_sec') ensure(Number.isSafeInteger(brief[k]) && brief[k] > 0,'时长须为正整数秒');
    else if (k === 'dialogue_mode') ensure(['none','allowed','locked_only'].includes(brief[k]),'对白模式无效');
    else text(brief[k],k,500);
  }
  object(outline,[...scalars,...collections],'outline');
  for (const k of scalars) if (outline[k] !== null) text(outline[k],k);
  const seen = new Set();
  for (const k of collections) {
    for (const row of list(outline[k],k)) {
      checkItem(k,row);
      ensure(!seen.has(row.id),'重复 ID ' + row.id);
      seen.add(row.id);
    }
  }
  for (const line of list(locked_dialogue,'锁定台词')) {
    object(line,['id','speaker','text','source_id','line'],'锁定台词');
    id(line.source_id);
    ensure(Number.isSafeInteger(line.line) && line.line > 0,'行号无效');
    text(line.speaker,'说话人',100);
    text(line.text,'原句',20000);
    ensure(!seen.has(id(line.id)),'重复台词 ID');
    seen.add(line.id);
  }
  const entities = new Set([...outline.characters,...outline.locations,...outline.props].map(r=>r.id));
  for(const rule of outline.constraints) for(const ref of rule.entity_ids??[])
    ensure(entities.has(ref),'约束引用未知人物、地点或道具 '+ref);
  let last = -1;
  for (const beat of outline.story_beats) {
    for (const ref of beat.entity_ids ?? []) ensure(entities.has(ref),'未知人物、地点或道具 ' + ref);
    for (const ref of beat.line_ids ?? []) {
      const index = locked_dialogue.findIndex(l=>l.id === ref);
      ensure(index > last,'锁定台词未知、重复或乱序 ' + ref);
      last = index;
    }
  }
}

// Apply an ID-based patch to a private copy. Omitted rows and properties survive.
function mergeRows(key, rows, patch) {
  object(patch,['upsert','remove','order'],key);
  const changes = list(patch.upsert ?? [],key);
  const remove = uniqueIds(patch.remove ?? []);
  uniqueIds(changes.map(row=>row.id));
  const byId = new Map(rows.map(row=>[row.id,row]));
  for (const k of remove) ensure(byId.delete(k),'不能删除未知 ID ' + k);
  for (const row of changes) {
    ensure(!remove.includes(row.id),'同一 ID 不能同时删除和更新');
    byId.set(row.id,{...byId.get(row.id),...row});
  }
  if (!('order' in patch)) return [...byId.values()];
  const order = uniqueIds(patch.order);
  ensure(order.length === byId.size && order.every(k=>byId.has(k)), '排序必须列出全部 ID');
  return order.map(k=>byId.get(k));
}

export function applyPatch(draft, patch) {
  object(patch,['brief','outline'],'patch');
  if ('brief' in patch) {
    object(patch.brief,acceptedBrief,'brief');
    Object.assign(draft.brief,patch.brief);
  }
  if ('outline' in patch) {
    object(patch.outline,[...scalars,...collections],'outline');
    for (const [k,v] of Object.entries(patch.outline)) {
      draft.outline[k] = collections.includes(k) ? mergeRows(k,draft.outline[k],v) : v;
    }
  }
  validateDraft(draft);
}

export function diffDraft(before, after) {
  const changes = [];
  function check(field, a, b) {
    if (!equal(a,b)) changes.push({field,before:a ?? null,after:b ?? null});
  }
  for (const k of acceptedBrief) check('brief.'+k,before.brief[k],after.brief[k]);
  for (const k of scalars) check(k,before.outline[k],after.outline[k]);
  for (const k of collections) {
    const a = new Map(before.outline[k].map(r=>[r.id,r]));
    const b = new Map(after.outline[k].map(r=>[r.id,r]));
    for (const key of new Set([...a.keys(),...b.keys()])) check(k+'['+key+']',a.get(key),b.get(key));
    check(k+'.order',[...a.keys()].filter(i=>b.has(i)),[...b.keys()].filter(i=>a.has(i)));
  }
  check('locked_dialogue',before.locked_dialogue,after.locked_dialogue);
  return changes;
}

export function inspectReadiness(session) {
  const audit = auditDraft(session.draft);
  for (const finding of [...consistencyFindings(session),...requirementFindings(session)]) {
    audit.findings.push(finding);
    if (finding.severity==='error') audit.issues.push(finding.message);
    else audit.warnings.push(finding.message);
  }
  const review = session.review?.revision === session.revision ? session.review : null;
  if (review && !review.acknowledged) {
    for (const f of review.findings.filter(f=>f.kind==='conflict')) {
      audit.findings.push({code:'review_conflict',field:'review',severity:'error',message:f.issue});
      audit.issues.push('审稿待核对 · '+f.issue);
    }
  }
  const stage = audit.issues.length ? 'draft' : session.approved_revision === session.revision ? 'approved' : 'review';
  return {stage,...audit,can_approve:stage === 'review',review};
}
