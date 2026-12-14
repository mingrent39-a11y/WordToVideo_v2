import {readFile, writeFile, mkdir, rename, rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import {check,draftSchema,emptyDraft,turn,project,assetInputs,validateStoryFields,normalizeName,hasTypedLocations} from './contracts.mjs';
import {upgrade,apply,normalizeUpdates,removeEntities} from './state.mjs';
import {registry,resourceIssues} from './registry.mjs';
export {assetInputs};
export {relationsFor} from './state.mjs';

export const system = await readFile(new URL('./prompts/system.txt',import.meta.url),'utf8');
const requireThat = (ok,message) => { if (!ok) throw new Error(message); };
const own = (o,k) => Object.hasOwn(o,k);

export function createSession(source_text) {
  requireThat(typeof source_text==='string' && source_text.trim(),'缺少原始课文');
  return {session_id:'outline-v2-'+randomUUID(), source_text, turn_number:0, stage:'collecting',
    schema_version:2, draft:emptyDraft(), provenance:{}, option_groups:[], assistant_reply:''};
}

// 有标签的台词从冒号后截取。未标注行必须明确绑定到人物或 narrator。
export function sourceLines(text) {
  return text.split(/\r\n?|\n/).flatMap((raw,i)=>{
    if (!raw.trim()) return [];
    const match = /^\s*([^:：\n]{1,60}?)[ \t]*[:：][ \t]*(\S.*)$/u.exec(raw);
    return [{line:i+1, label:match?.[1].trim() ?? null, text:match?.[2] ?? raw}];
  });
}

function inspect(session) {
  const d = session.draft;
  check(draftSchema,d);
  const missing=[];
  if(!d.logline)missing.push('logline');
  if(!d.characters.length)missing.push('characters');
  if(!hasTypedLocations(d.locations))missing.push('locations');
  if(!d.visual_style.style_id || !d.visual_style.label)missing.push('visual_style');
  if(!d.camera_feel.label)missing.push('camera_feel');
  for(const k of ['characters','locations','props']){
    if(d[k].some(x=>x.visibility==='undetermined'))missing.push(k);
  }
  const resource_issues=resourceIssues(d);
  if(resource_issues.length)missing.push('visual_style');
  const {names,cast} = validateStoryFields(d);
  if (!d.target_duration_range.min_sec || !d.target_duration_range.max_sec) missing.push('target_duration_range');
  const lines = sourceLines(session.source_text);
  const bindings = new Map();
  for (const b of d.bindings??[]) {
    const row = lines.find(l=>l.line===b.line);
    requireThat(row && !row.label && !bindings.has(b.line),'行号无效、重复或原文已经标明说话人');
    requireThat(b.speaker==='narrator'||cast.has(b.speaker),'未知说话人');
    bindings.set(b.line,b.speaker);
  }
  const locked_dialogue = [], narration = [], unresolved = [];
  for (const row of lines) {
    const speaker = row.label ? names.get(normalizeName(row.label)) : bindings.get(row.line);
    if (!speaker) {
      unresolved.push(row);
      missing.push(row.label?'characters':'bindings');
    } else if (speaker==='narrator') narration.push(row);
    else locked_dialogue.push({id:'L'+String(row.line).padStart(2,'0'),speaker,text:row.text});
  }
  const mentioned=new Set(d.characters.filter(c=>c.visibility==='mentioned_only').map(c=>c.id));
  requireThat(!locked_dialogue.some(l=>mentioned.has(l.speaker)),'有原文台词的人物不能标为仅提及');
  return {missing:[...new Set(missing)],locked_dialogue,narration,unresolved,resource_issues};
}

// 审阅只展示实际变更，不要求用户理解更新格式。
function changesBetween(before,after) {
  const changes=[];
  function compare(a,b,path){
    if(equal(a,b))return;
    if(Array.isArray(a)&&Array.isArray(b)&&['characters','props','locations'].includes(path)){
      const left=new Map(a.map(x=>[x.id,x])), right=new Map(b.map(x=>[x.id,x]));
      for(const id of new Set([...left.keys(),...right.keys()]))
        compare(left.get(id),right.get(id),path+'['+id+']');
    }else if(a && b && typeof a==='object' && typeof b==='object' && !Array.isArray(a)){
      for(const k of Object.keys(b))compare(a[k],b[k],path?path+'.'+k:k);
    }else changes.push({field:path,before:a??null,after:b??null});
  }
  compare(before,after,'');
  return changes;
}

function response(s) {
  const view = inspect(s);
  return {session:s, ...view, can_confirm:s.stage==='ready_to_confirm',
    packages:s.stage==='confirmed'?buildDownstreamPackages(s):null};
}

export function buildDownstreamPackages(previous) {
  const s=upgrade(previous);
  requireThat(s.stage==='confirmed' && !s.option_groups.length,'尚未确认定稿');
  const view = inspect(s);
  requireThat(!view.missing.length,'交付字段不完整');
  return project(s.draft,view.locked_dialogue);
}

// 仅供旧版四路消费者显式使用，标准定稿仍只保存两包。
export function buildLegacyPackages(session){
  const {script_input, direction_spec}=buildDownstreamPackages(session);
  const {logline,characters,relationships,locations,props,locked_dialogue,target_duration_range}=script_input;
  return {script_input:{logline,characters:characters.map(({id,name,role,visibility})=>({id,name,role,visibility})),
    relationships,locations:locations.map(({id,name,time_of_day,visibility})=>({id,name,time_of_day,visibility})),
    props:props.map(({id,name,story_function,visibility})=>({id,name,story_function,visibility})),
    locked_dialogue,target_duration_range},direction_spec,...assetInputs(script_input)};
}

export async function runTurn(previous, input={}, model) {
  const s=previous?upgrade(previous):createSession(input.source_text);
  requireThat(s.stage!=='confirmed','已经定稿');
  requireThat(input.source_text===undefined||input.source_text===s.source_text,'禁止替换原始课文');
  for (const key of Object.keys(input)) requireThat(['source_text','selected_options','manual_outline_patch','user_text','confirm','remove_ids'].includes(key),'未知输入 '+key);
  const {selected_options={},manual_outline_patch={},remove_ids=[],user_text='',confirm=false} = input;
  requireThat(typeof user_text==='string' && typeof confirm==='boolean' && Array.isArray(remove_ids),'用户输入格式错误');
  requireThat(selected_options && Object.getPrototypeOf(selected_options)===Object.prototype,'选项应为对象');
  normalizeUpdates(s.draft,manual_outline_patch);
  if (confirm) {
    requireThat(!remove_ids.length && !user_text.trim() && !Object.keys(selected_options).length && !Object.keys(manual_outline_patch).length,'修改后请先审阅再确认');
    requireThat(s.stage==='ready_to_confirm' && !inspect(s).missing.length && !s.option_groups.length,'仍有待确认事项');
    for (const k of Object.keys(s.draft)) {
      if (s.provenance[k]==='proposed') s.provenance[k]='confirmed';
    }
    s.stage='confirmed';
    s.turn_number++;
    s.assistant_reply='大纲已定稿，已生成剧本和导演两份交付包。';
    return response(s);
  }
  const selected = {};
  for (const [field,index] of Object.entries(selected_options)) {
    const group = s.option_groups.find(g=>g.field===field);
    requireThat(group && Number.isInteger(index) && index>=0 && index<group.options.length,'无效选项 '+field);
    requireThat(!own(manual_outline_patch,field),'同一字段不能同时手填和选择');
    selected[field]=group.options[index].value;
  }
  const before=structuredClone(s.draft);
  const locked=inspect(s).locked_dialogue;
  requireThat(!locked.some(x=>remove_ids.includes(x.speaker)),'禁止删除原文说话人');
  removeEntities(s,remove_ids);
  apply(s,selected,'user');
  apply(s,manual_outline_patch,'user');
  const answered = new Set([...Object.keys(selected),...Object.keys(manual_outline_patch)]);
  const pending = s.option_groups.filter(g=>!answered.has(g.field));
  const view = inspect(s);
  const needsModel = !!user_text.trim() || (!s.turn_number && !answered.size)
    || (view.missing.length && !pending.length && !view.resource_issues.length && !!model?.complete);
  let result={updates:{},option_groups:[],assistant_reply:pending.length?'请继续选择待确认项。':'请审阅当前大纲并确认。'};
  if(needsModel){
    requireThat(typeof model?.complete==='function','本轮需要提供模型适配器');
    const payload = {turn_number:s.turn_number+1,current_outline:s.draft,registry,
      user_text, confirmed_fields:[...answered], missing:view.missing,pending_decisions:pending,
      ...(s.turn_number===0 ? {source_lines:sourceLines(s.source_text)} : {unresolved_lines:view.unresolved})};
    const raw = await model.complete({system,input:structuredClone(payload)});
    result = typeof raw==='string'?JSON.parse(raw):structuredClone(raw);
    result.updates=normalizeUpdates(s.draft,result.updates);
    check(turn,result);
    for(const [k,v] of Object.entries(result.updates)){
      if(equal(s.draft[k],v))continue;
      requireThat(!answered.has(k),'模型不能覆盖本轮用户选择 '+k);
      requireThat(s.turn_number===0 || user_text.trim(),'无用户要求，禁止改写 '+k);
      apply(s,{[k]:v},'proposed');
    }
  }
  const after=inspect(s);
  requireThat(locked.every(line=>after.locked_dialogue.some(x=>equal(x,line))),'禁止改变已绑定的原文台词');
  const groups=new Map(pending.filter(g=>!own(result.updates,g.field)).map(g=>[g.field,g]));
  const seen=new Set();
  for(const g of result.option_groups){
    requireThat(!seen.has(g.field)&&!answered.has(g.field)&&!own(result.updates,g.field),'重复提问 '+g.field);
    requireThat(after.missing.includes(g.field)||s.turn_number===0||user_text.trim(),'禁止重复询问已确定字段');
    requireThat(new Set(g.options.map(o=>o.label)).size===g.options.length,'选项名称重复');
    seen.add(g.field);
    for(const o of g.options){
      const trial=structuredClone(s);
      apply(trial,{[g.field]:o.value},'model');
      requireThat(!inspect(trial).resource_issues.length,'候选画风与出镜地点无可用图集');
      o.value=trial.draft[g.field];
    }
    groups.set(g.field,g);
  }
  s.option_groups=[...groups.values()];
  requireThat(s.option_groups.length<=2,'每轮最多两项决策');
  s.turn_number++;
  s.stage=after.missing.length||groups.size?'collecting':'ready_to_confirm';
  s.assistant_reply=after.resource_issues[0] || (after.missing.length && !groups.size && !needsModel
    ? '当前修改已保存，请补齐待确认项。' : result.assistant_reply);
  return {...response(s),changes:changesBetween(before,s.draft)};
}

// 目录必须是新版本目录，写完两份再整体发布。
export async function savePackages(session,target) {
  const packets=buildDownstreamPackages(session);
  const dir=resolve(target), tmp=dir+'.tmp-'+randomUUID();
  await mkdir(tmp,{recursive:true});
  try {
    for (const [k,v] of Object.entries(packets)) {
      await writeFile(join(tmp,k+'.json'),JSON.stringify(v,null,2)+'\n',{flag:'wx'});
    }
    await rename(tmp,dir);
  } finally { await rm(tmp,{recursive:true,force:true}); }
}
