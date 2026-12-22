import {enforceRules} from './story-rules.mjs';
import {matchesLanguage} from './language.mjs';

export function checkNewLine(policy,key,text) {
  if (policy.mode==='none') throw Error(key+' 无对白作品不能新增台词');
  if (policy.mode==='locked_only') throw Error(key+' 只允许锁定台词，不得新增或改写');
  if (!matchesLanguage(policy.language,text))
    throw Error(key+' 新增对白不符合指定语言 '+policy.language);
}

export function checkNarrative(key,line) {
  if (/[。！？]\s*[^:：。！？\r\n]{1,60}[:：]/.test(line))
    throw Error(key+' 请将对白独立成行，不得夹在叙述中');
  if (/^\s*[【\[(（]?(?:旁白|画外音|字幕|解说词|字幕卡|narration|subtitle|voice[- ]?over)[】\])）\s:：]/i.test(line))
    throw Error(key+' 旁白和字幕不能写入剧情或冒充角色');
  if (/(?:说|喊|问|答|道|低语|开口|叫|回应|念)(?:着|道|了句)?\s*[：:]?\s*[“「『"]|^\s*[“「『"]/.test(line))
    throw Error(key+' 请勿把对白藏在叙述中');
}

function groupScenes(beats,scenes) {
  const groups=beats.map(()=>[]);
  let i=0;
  for (const [key,scene] of Object.entries(scenes)) {
    if (scene.beat_id!==beats[i].id) {
      if (!groups[i].length || scene.beat_id!==beats[i+1]?.id)
        throw Error(key+' 未知、跳过或乱序的段落 '+scene.beat_id+'，当前段落 '+beats[i].id);
      i++;
    }
    groups[i].push(key);
  }
  if (i!==beats.length-1) throw Error('缺少段落 '+beats[i+1].id);
  return groups;
}

// entity_ids 表示关联对象，允许仅提及。地点绑定和台词归属可精确核验，
// 人物与道具是否被代词指代需要人工审阅，不能据名称匹配自动改写剧情。
function reviewEntities(beat,keys,scenes,entities,text,warnings) {
  const locations=[];
  for (const id of beat.entity_ids??[]) {
    const item=entities.get(id);
    if (item.visibility==='mentioned_only') continue;
    if (item.kind==='locations') locations.push(id);
    else if (!text.includes(item.name)) warnings.push('待审阅 '+beat.id+' 未找到关联对象全名 '+item.name+'（'+id+'）');
  }
  if (!locations.length) return;
  const used=new Set(keys.map(k=>scenes[k].location_id));
  for (const id of locations) if (!used.has(id)) throw Error(beat.id+' 缺少指定出镜地点 '+id);
  for (const id of used) if (!locations.includes(id)) throw Error(beat.id+' 场次偏离指定地点 '+id);
  if (used.size<2) return;
  // A multi-site comparison may be correct even when a pronoun replaces the
  // prop name. Flag missing location evidence for the reader, not a hard veto.
  for (const id of beat.entity_ids??[]) {
    const item=entities.get(id);
    if (item?.kind!=='props' || item.visibility!=='on_screen') continue;
    if (!/(两处|两地|两个地点|两端|各地|各处|多处|不同地点)/.test(item.story_function)) continue;
    if (!/(?:记下|记录|标记|测量|测定|初测|复测|采集|取样|测出|对照|采样|比对)/.test(beat.summary)
      || /(?:准备|打算|计划|等候)(?:[^。；]{0,12})(?:测|比较|记录|取样)/.test(beat.summary)) continue;
    const named=new Set(keys.filter(k=>scenes[k].script.includes(item.name)).map(k=>scenes[k].location_id));
    const other=locations.filter(k=>!named.has(k)).map(k=>entities.get(k)?.name??k);
    if (named.size && other.length) warnings.push('待审阅 '+beat.id+' 请核对「'+item.name+'」是否完成多地操作，'+other.join('、')+'的场次未写出该道具全名。');
  }
}

export function reviewOutline(input,scenes,lineScenes,warnings) {
  const {story_beats:beats,timing,target_duration_range:range}=input;
  const groups=groupScenes(beats,scenes);
  const entities=new Map();
  for (const kind of ['locations','characters','props'])
    for (const row of input[kind]) entities.set(row.id,{...row,kind});
  let total=0;
  const content=new Map();
  const review=beats.map((b,i)=>{
    const keys=groups[i];
    const start=total;
    for (const key of keys) total+=scenes[key].estimated_duration_sec;
    if (!Number.isSafeInteger(total)) throw Error('全片估时超出安全整数范围');
    const duration=total-start;
    if (b.duration_sec!=null && duration!==b.duration_sec)
      throw Error(b.id+' 场次合计 '+duration+' 秒，应为 '+b.duration_sec+' 秒');
    for (const id of b.line_ids??[]) {
      const key=lineScenes.get(id);
      if (scenes[key]?.beat_id!==b.id) throw Error(key+' 锁定台词 '+id+' 应位于段落 '+b.id);
    }
    const text=keys.map(k=>scenes[k].script).join('\n');
    reviewEntities(b,keys,scenes,entities,text,warnings);
    content.set(b.id,[text,b.narration,b.subtitle].filter(Boolean));
    // 已定稿的旁白、字幕按段落原样保存，不能被模型重写或混入动作包。
    return {...structuredClone(b),scene_ids:keys,start_sec:start,end_sec:total,duration_sec:duration};
  });
  if (timing.mode==='exact' && total!==timing.target_duration_sec)
    throw Error('全片合计 '+total+' 秒，应为 '+timing.target_duration_sec+' 秒');
  if (range && (total<range.min_sec || total>range.max_sec))
    throw Error('全片合计 '+total+' 秒，超出 '+range.min_sec+'–'+range.max_sec+' 秒区间');
  for (const {id,beat_id,required_text} of input.constraints??[]) {
    if (!required_text) continue;
    const target=beat_id?content.get(beat_id):[...content.values()].flat();
    if (!target.some(s=>s.includes(required_text))) throw Error((beat_id??'全片')+' 缺少约束 '+id+' 要求的原文 '+required_text);
  }
  enforceRules(input,scenes,groups);
  return {total_duration_sec:total,beats:review};
}
