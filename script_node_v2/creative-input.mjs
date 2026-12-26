import {dialogueLanguage} from './language.mjs';
export {dialogueLanguage};
import {validateRules} from './story-rules.mjs';
import {constraintKinds,productionFields,hasMuteRule,isSilent} from '../shared/creative-fields.mjs';
import {check,packages,validateStoryFields} from '../outline_node_v2/contracts.mjs';

// V3 只扩展剧本入口。复制 V2 的字段定义，避免修改大纲发布端和下游共享的对象。
const base = structuredClone(packages.script_input.properties);
const object = (properties,optional=[]) => ({
  type:'object',properties,required:Object.keys(properties).filter(k=>!optional.includes(k)),additionalProperties:false
});
const list = (items,minItems=0) => ({type:'array',items,minItems,maxItems:1000});
const text = {type:'string',pattern:'\\S'};
const maybe = def => ({...def,type:[def.type,'null']});
const choice = (...values) => ({type:'string',enum:values});
const seconds = {type:'integer',minimum:1};
const limit = {type:'integer',minimum:0};
const id = base.characters.items.properties.id;
export const referenceId = {type:'string',pattern:'^[a-zA-Z][a-zA-Z0-9_]{0,63}$'};
const optionalText = keys => Object.fromEntries(keys.map(k=>[k,maybe(text)]));
const briefKeys = ['title','theme','goal','audience','format','tone','language','visual_style','camera_feel'];
const slot=object({speaker_id:id,text:maybe(text),language:maybe(text),after_action:maybe(text)},['text','language','after_action']);
const beat = object({
  id:referenceId, summary:text, purpose:maybe({...text,maxLength:500}), duration_sec:maybe(seconds),
  entity_ids:list(id),line_ids:list(referenceId),narration:maybe(text),subtitle:maybe(text),
  dialogue_slots:maybe(list(slot)),action_order:maybe(list(text)),reveal_terms:maybe(list(text)),reveal_after:maybe(text),forbidden_terms:maybe(list(text))
},['purpose','duration_sec','entity_ids','line_ids','narration','subtitle','dialogue_slots','action_order','reveal_terms','reveal_after','forbidden_terms']);
const constraint = object({
  id:referenceId,text,beat_id:maybe(referenceId),required_text:maybe(text),
  kind:{type:['string','null'],enum:[...constraintKinds,null]},entity_ids:list(id)
},['beat_id','required_text','kind','entity_ids']);
const production=object(Object.fromEntries(Object.entries(productionFields).map(([key,values])=>
  [key,choice(...values)])),Object.keys(productionFields));
const policy = object({
  mode:choice('allowed','locked_only','none'),language:maybe(text),
  allow_narration:{type:'boolean'},allow_subtitles:{type:'boolean'},
  max_subtitle_hanzi:limit,max_narration_hanzi:limit,exact_lines:limit
},['max_subtitle_hanzi','max_narration_hanzi','exact_lines']);
const timing = object({mode:choice('exact','range','flexible'),target_duration_sec:seconds},['target_duration_sec']);

// 无角色的科普或产品短片可以不登记演员。地点允许编剧据大纲补全，成稿仍必须绑定地点。
base.characters.minItems = base.locations.minItems = 0;
for (const key of ['characters','locations','props']) base[key].items.properties.description = text;
base.locked_dialogue.items.properties.id = referenceId;
export const creativeInputSchema = {
  ...object({
    schema_version:{type:'integer',const:3}, ...base,
    creative_brief:object(optionalText(briefKeys),briefKeys),
    story_beats:list(beat,1), dialogue_policy:policy, timing, constraints:list(constraint),production_settings:production
  },['schema_version','target_duration_range','constraints','production_settings']),
  // check 只解析简单类型。相同的条件在 validateCreativeInput 中执行。
  allOf:[
    {if:{properties:{timing:{properties:{mode:{const:'exact'}}}}},
      then:{properties:{timing:{required:['target_duration_sec']}}},
      else:{properties:{timing:{not:{required:['target_duration_sec']}}}}},
    {if:{properties:{timing:{properties:{mode:{const:'range'}}}}},then:{required:['target_duration_range']}},
    {if:{properties:{timing:{properties:{mode:{const:'flexible'}}}}},then:{not:{required:['target_duration_range']}}}
  ]
};

function checkTiming({timing,story_beats,locations,target_duration_range:range}) {
  const {mode,target_duration_sec:target}=timing;
  if (mode==='exact' && target==null) throw Error('timing.exact 需要 target_duration_sec');
  if (mode!=='exact' && target!=null) throw Error('仅 timing.exact 可指定 target_duration_sec');
  if (mode==='range' && !range) throw Error('timing.range 需要 target_duration_range');
  if (mode==='flexible' && range) throw Error('timing.flexible 不能同时指定时长区间');
  if (range && target!=null && (target<range.min_sec || target>range.max_sec))
    throw Error('target_duration_sec 超出 target_duration_range');
  const min=target??range?.min_sec??1, max=target??range?.max_sec??Number.MAX_SAFE_INTEGER;
  // 一场只能绑定一个地点，且估时至少一秒。提前拒绝无法实现的拆场。
  const places=new Set(locations.filter(x=>x.visibility==='on_screen').map(x=>x.id));
  let minimum=0;
  for (const b of story_beats) {
    const scenes=Math.max(1,(b.entity_ids??[]).filter(id=>places.has(id)).length);
    if (b.duration_sec!=null && b.duration_sec<scenes) throw Error(b.id+' 多地点拆场至少需要 '+scenes+' 秒');
    minimum+=b.duration_sec??scenes;
  }
  if (minimum>max || (minimum<min && story_beats.every(b=>b.duration_sec!=null)))
    throw Error('段落时长与目标不符，已指定秒数和必需场次合计至少 '+minimum+' 秒');
}

export function checkCues(policy,beats) {
  const hanzi = s => s.match(/\p{Script=Han}/gu)?.length??0;
  let total=0;
  for (const b of beats) {
    if (b.narration) {
      if (!policy.allow_narration || policy.max_narration_hanzi===0) throw Error(b.id+' 禁止旁白');
      total+=hanzi(b.narration);
    }
    if (b.subtitle) {
      if (!policy.allow_subtitles || policy.max_subtitle_hanzi===0) throw Error(b.id+' 禁止字幕');
      if (policy.max_subtitle_hanzi!=null && b.subtitle.split(/\r?\n/).some(line=>hanzi(line)>policy.max_subtitle_hanzi))
        throw Error(b.id+' 字幕超过每行汉字上限');
    }
  }
  if (policy.max_narration_hanzi!=null && total>policy.max_narration_hanzi) throw Error('旁白超过全片汉字上限');
}

export function validateCreativeInput(input) {
  if (typeof input?.logline==='string' && [...input.logline].length>base.logline.maxLength)
    throw Error('logline 只接收 '+base.logline.maxLength+' 字符以内的短梗概，请将完整内容保留在 story_beats');
  check(creativeInputSchema,input,'creative_script_input');
  if (input.schema_version!==undefined && input.schema_version!==3) throw Error('不支持的 script_input.schema_version');
  const {cast} = validateStoryFields({...input,target_duration_range:input.target_duration_range??{}});
  const {dialogue_policy:policy,story_beats:beats,locked_dialogue:lines}=input;
  if(input.production_settings?.audio_mode==='auto' && hasMuteRule(input))
    throw Error('声音设为自动，但仍有全片静音限制，请同步修改。');
  if(isSilent(input) && (policy.mode!=='none' || policy.allow_narration || beats.some(b=>b.narration)))
    throw Error('全片静音不能安排对白或旁白');
  if (policy.mode==='allowed' && !dialogueLanguage(policy.language))
    throw Error('新增对白请指定 dialogue_policy.language 为 zh-CN、en 或 zh-en');
  if (policy.mode==='none' && lines.length) throw Error('无对白与锁定台词冲突');
  if (policy.mode==='locked_only' && !lines.length) throw Error('仅保留原句需要锁定台词');
  const entities=new Set([...input.characters,...input.locations,...input.props].map(row=>row.id));
  const ids=new Set(entities);
  function register(id) {
    if (ids.has(id)) throw Error('重复 ID '+id);
    ids.add(id);
  }
  for (const {id,speaker,text} of lines) {
    register(id);
    if (cast.get(speaker)?.visibility!=='on_screen') throw Error(id+' 的说话人无出镜权限');
    if (/[\r\n]/.test(text)) throw Error(id+' 必须是单行锁定台词');
  }
  for (const c of input.characters) {
    if (/[:：。！？\r\n]/.test(c.name)) throw Error('人物名不能包含对白分隔符 '+c.id);
  }
  let cursor=0;
  const beatIds=new Set();
  for (const b of beats) {
    register(b.id);
    beatIds.add(b.id);
    const refs=new Set();
    for (const id of b.entity_ids??[]) {
      if (!entities.has(id) || refs.has(id)) throw Error(b.id+' 引用未知或重复实体 '+id);
      refs.add(id);
    }
    for (const id of b.line_ids??[]) {
      if (lines[cursor]?.id!==id) throw Error(b.id+' 锁定台词未知、缺失、重复或乱序 '+id);
      cursor++;
    }
  }
  if (cursor<lines.length) throw Error('锁定台词未分配段落 '+lines[cursor].id);
  for (const rule of input.constraints??[]) {
    register(rule.id);
    const refs=new Set();
    for(const id of rule.entity_ids??[]) {
      if (!entities.has(id) || refs.has(id)) throw Error(rule.id+' 约束引用未知或重复实体 '+id);
      refs.add(id);
    }
    if (rule.beat_id && !beatIds.has(rule.beat_id)) throw Error(rule.id+' 约束指向未知段落 '+rule.beat_id);
  }
  validateRules(input);
  checkTiming(input);
  checkCues(policy,beats);
}
