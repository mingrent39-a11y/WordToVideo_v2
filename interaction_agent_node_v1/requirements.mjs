import {createHash} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';

// Bind requirements to authored IDs, never to array positions. Only fields that can
// reach production may satisfy a requirement. Suggestions and open questions cannot.
const briefMap={主题:'theme',形式:'format',受众:'audience',创作目标:'goal',基调:'tone',语言:'language',
  画幅:'aspect_ratio',声音:'audio_mode',时长:'target_duration_sec',对白:'dialogue_mode'};
const subjectFields=['characters','locations','props','story_beats','constraints'];
const keyFor=p=>'r'+p.turn+'_'+createHash('sha256').update(p.topic+'\n'+p.quote).digest('hex').slice(0,10);

function valuesOf(draft) {
  const fields=new Map();
  for (const [key,v] of Object.entries(draft.brief)) if(v!=null) fields.set('brief.'+key,v);
  for (const key of ['title','logline','visual_style','camera_feel'])
    if(draft.outline[key]) fields.set('outline.'+key,draft.outline[key]);
  for (const key of subjectFields)
    for (const item of draft.outline[key]) fields.set('outline.'+key+'['+item.id+']',item);
  if(draft.locked_dialogue.length) fields.set('locked_dialogue',draft.locked_dialogue);
  return fields;
}

function prohibition(p,user) {
  // Only carry a complete, unqualified prohibition. Never broaden a scoped
  // instruction, feedback on a suggestion or a rejection of an editing operation.
  if(p.kind!=='rejection' || p.scope_beat || /第.{1,4}[段幕场镜]|开头|结尾|片[头尾]|前.{1,3}段|后.{1,3}段|如果|假如|假设|要不要|只改|[?？]/u.test(user)) return;
  const m=p.quote.trim().match(/^(?:请|我|我们|也|还|同时|全片)*(?:不要|不想用|不想要|禁止|禁用|不准|不要出现|别用)([\p{Script=Han}a-zA-Z0-9]{1,16})[。！!]?$/u);
  if(!m || /和|或|再|而|先|后|暂|改|稿|问|说|写|保留|取消|采用|用第|这种|这个|那个|让我|帮我|选项|方案|对话|时间|秒|前|段|其他|建议|解释|生成|继续|增加|开场|开头|按|靠|换|除了|只|等到|镜头里|那样|给我|这么|自动|直接|处理|讨论|提供|确认|刚才|重来/u.test(m[1]))return;
  if(/太|过于|过度|那么|显得|看起来|感觉|尽量|一些|一点/u.test(m[1]))return;
  return m[1].replace(/^出现/,'') || undefined;
}

const pathOf=id=>'outline.constraints['+id+']';
const compact=v=>v.replace(/[\s。！!，,]/gu,'');
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function inScope(p,key,fields) {
  if(!fields.has(key))return false;
  const field=fields.get(key);
  if(p.scope_beat && !(key==='outline.story_beats['+p.scope_beat+']' ||
      key.startsWith('outline.constraints[') && field.beat_id===p.scope_beat))return false;
  if(p.kind!=='rejection')return true;
  if(key==='brief.audio_mode')return field==='silent';
  if(key==='brief.dialogue_mode')return field==='none';
  if(key==='brief.max_subtitle_hanzi' || key==='brief.max_narration_hanzi') {
    const term=key==='brief.max_subtitle_hanzi'?'字幕':'旁白';
    const group=p.quote.trim().match(/^(?:全片|全程|请)*(?:不加|不要|禁止|不允许|不出现|不用|无)((?:(?:翻译|旁白|字幕|对白|台词)(?:、|或|和|，)?)+)[。！!]?$/u);
    return field===0 && !!group?.[1].includes(term);
  }
  if(!key.startsWith('outline.constraints['))return false;
  if(!p.scope_beat && /全片|全程|整片/.test(p.quote) && field.beat_id)return false;
  return true;
}

// The model may point back to a real active requirement but may never supply
// another turn's quote, status, strength or a guessed reference on the user's behalf.
export function linkRequirements(s,links=[],scope) {
  const fields=valuesOf(s.draft);
  const seen=new Set();
  for(const {id,targets} of links){
    const p=s.preferences.find(p=>keyFor(p)===id && p.turn<=s.turn_number);
    if(!p || !s.messages[p.turn-1]?.user?.includes(p.quote) || seen.has(id))
      throw Error('要求编号不存在、已撤销或重复，请只引用有效的 requirement_checks');
    if(targets.some(k=>!inScope(p,k,fields) || (scope?.beat && !inScope({...p,scope_beat:scope.beat},k,fields))))
      throw Error('历史要求 '+id+' 对应字段不存在或超出修改范围');
    seen.add(id);
    p.targets=targets;
    delete p.target_hashes;
  }
}

// A single note can describe several production fields. Only resolve a
// compound note when every part has literal evidence in the correct scope.
function excludedItems(clause) {
  const list=clause.trim().match(/^(?:全片|全程|整片)?(?:不出现|不加|不得出现|禁止出现)(.+)$/u)?.[1];
  if(!list || /除外|例外|允许|仅限|可以|只在|如果|但|除了|替换|改为|改用/.test(list))return;
  const items=list.split(/[、或]/u).map(s=>s.trim());
  if(items.every(s=>/^[\p{Script=Han}A-Za-z0-9]{1,16}$/u.test(s)))return items;
}

function compoundTargets(p,fields){
  if(p.scope_beat)return;
  if(p.kind==='preference' && p.topic==='形式'){
    const format=compact(p.quote).match(/^(\d+)秒(横屏|竖屏|方形)([\p{Script=Han}]{1,12})$/u);
    if(!format)return;
    const [,seconds,shape,genre]=format;
    const ratio={横屏:'16:9',竖屏:'9:16',方形:'1:1'}[shape];
    const name=compact(fields.get('brief.format')??'');
    if(fields.get('brief.target_duration_sec')!==Number(seconds) || fields.get('brief.aspect_ratio')!==ratio ||
       ![genre,shape+genre,shape+'视频'+genre,shape+'短视频'+genre].includes(name))return [];
    return ['brief.format','brief.target_duration_sec','brief.aspect_ratio'];
  }
  if(p.kind!=='rejection')return;
  const clauses=p.quote.trim().replace(/[。！!]$/u,'').split(/[,，；;]/u).map(excludedItems);
  if(clauses.length<2 || clauses.some(items=>!items))return;
  const remaining=new Set(clauses.flat());
  const targets=[];
  for(const [key,rule] of fields){
    if(!key.startsWith('outline.constraints[') || rule.beat_id || rule.required_text)continue;
    if(compact(rule.text)===compact(p.quote))return [key];
    if(!['visibility','text','content'].includes(rule.kind) || !/^(全片|全程|整片)/.test(rule.text) ||
        /除外|例外|允许|可以|只在|如果|但|除了/.test(rule.text))continue;
    const terms=excludedItems(rule.text.split(/[，,。；;]/u)[0]);
    if(!terms?.some(term=>remaining.has(term)))continue;
    for(const term of terms)remaining.delete(term);
    targets.push(key);
  }
  return remaining.size?[]:targets;
}

function matches(p,fields,user) {
  if(p.targets?.length) return p.targets.filter(key=>inScope(p,key,fields) &&
    (!p.target_hashes?.[key] || p.target_hashes[key]===digest(fields.get(key))));
  const compound=compoundTargets(p,fields);
  if(compound!==undefined)return compound;
  const q=compact(p.quote);
  const t=prohibition(p,user);
  const targets=[];
  for(const [k,v] of fields) {
    if(!inScope(p,k,fields))continue;
    const body=typeof v==='object'?v.text??v.summary??v.description??'':String(v);
    if(p.kind==='rejection' && (!k.startsWith('outline.constraints[') || (v.beat_id??null)!==(p.scope_beat??null)))continue;
    if(q && (compact(body).includes(q) || (t && new RegExp('(?:不要|不出现|禁止|禁用|不得|不使用|避免|不想用|不想要)[^。；，]{0,8}'+t,'u').test(body)))) targets.push(k);
  }
  const key=p.topic==='画风'?'outline.visual_style':'brief.'+briefMap[p.topic];
  const value=fields.get(key);
  if(p.kind!=='rejection' && !p.scope_beat && value!=null && (q.includes(compact(String(value))) ||
     (key==='brief.dialogue_mode' && value==='none' && /无对白|无台词/.test(q)))) targets.push(key);
  return [...new Set(targets)];
}

// Called only on a model edit in scope. Quoted exclusions become ordinary,
// visible constraints, so they are checked, approved and published like user edits.
export function preserveExclusions(s,user,scope) {
  if(scope || !s.draft.outline.story_beats.length)return;
  const o=s.draft.outline;
  const previous=s.requirement_checks??[];
  for(const check of previous) {
    if(!check.added_rule || s.preferences.some(p=>keyFor(p)===check.id))continue;
    // Only remove the exact generated copy on an explicit withdrawal. Preserve author edits.
    if(/取消|撤销|撤回|解除|不再|允许|作废|改为|改成/u.test(user))
      o.constraints=o.constraints.filter(c=>!equal(c,check.added_rule));
  }
  const added=[];
  const existing=new Set([...subjectFields,'suggestions','open_questions'].flatMap(k=>o[k].map(r=>r.id)));
  for (const p of s.preferences) {
    const source=p.turn===s.turn_number+1?user:s.messages[p.turn-1]?.user;
    if(!source?.includes(p.quote) || !prohibition(p,source))continue;
    const id=keyFor(p);
    if(existing.has(id) || matches(p,valuesOf(s.draft),source).length || o.constraints.length>=200)continue;
    // Do not silently undo a subsequent edit that deliberately removed an item.
    if(previous.some(c=>c.id===id && c.status==='mapped'))continue;
    const rule={id,text:p.quote,kind:'content'};
    o.constraints.push(rule);
    added.push(rule);
    existing.add(id);
  }
  return added;
}

export function updateRequirements(s,added=[]) {
  const old=s.requirement_checks??[];
  const fields=valuesOf(s.draft);
  const checks=[];
  for(const p of s.preferences) {
    const user=s.messages[p.turn-1]?.user;
    if(!user?.includes(p.quote))continue;
    const id=keyFor(p);
    const prev=old.find(c=>c.id===id);
    const targets=matches(p,fields,user);
    if(p.targets?.length && !p.target_hashes && targets.length===p.targets.length)
      p.target_hashes=Object.fromEntries(targets.map(k=>[k,digest(fields.get(k))]));
    let status=targets.length && (!p.targets?.length || targets.length===p.targets.length)?'mapped':'unmapped';
    const duration=p.topic==='时长' && p.quote.match(/^(?:改成|改为|全片)?\s*(\d+)\s*秒[。！!]?$/);
    if(duration && s.draft.brief.target_duration_sec!=null && Number(duration[1])!==s.draft.brief.target_duration_sec)status='conflict';
    const rule=added.find(r=>r.id===id)??prev?.added_rule;
    const strength=p.strength??(p.kind==='rejection'||duration?'must':'prefer');
    const blocking=strength==='must' && (p.strength==='must'||status==='conflict'||!!rule||prev?.blocking);
    checks.push({id,topic:p.topic,quote:p.quote,source_turn:p.turn,strength,status,targets,
      ...(p.scope_beat && {scope_beat:p.scope_beat}),
      ...(blocking && {blocking:true}),...(rule && equal(fields.get(pathOf(id)),rule) && {added_rule:structuredClone(rule)})});
  }
  const live=new Set(checks.map(c=>c.id));
  for(const row of old) if(!live.has(row.id))checks.push({...row,status:'superseded',targets:[]});
  s.requirement_checks=checks;
}

// Discussion can change active preferences without changing a published draft.
// Validate the two records independently against the original user messages.
export function validateRequirements(s) {
  const fields=valuesOf(s.draft);
  const version=s.versions.at(-1);
  for(const [rows,limit] of [[s.requirement_checks,s.turn_number],[version?.requirement_checks,version?.turn]]) {
    if(rows===undefined)continue; // Existing projects predate requirement records.
    if(!Array.isArray(rows))throw Error('要求核对记录格式错误');
    const seen=new Set();
    for(const c of rows) {
      const turn=c?.source_turn;
      if(!Number.isSafeInteger(turn) || turn<1 || turn>limit || typeof c.topic!=='string' ||
         typeof c.quote!=='string' || !c.quote.trim() || !s.messages[turn-1]?.user?.includes(c.quote) ||
         keyFor({turn,topic:c.topic,quote:c.quote})!==c.id || seen.has(c.id))
        throw Error('要求编号、轮次或用户原话与会话不一致');
      seen.add(c.id);
      if(!['must','prefer'].includes(c.strength) || !['mapped','unmapped','conflict','superseded'].includes(c.status) ||
         !Array.isArray(c.targets) || (c.status==='mapped' && !c.targets.length) ||
         (c.status==='superseded' && c.targets.length) || new Set(c.targets).size!==c.targets.length ||
         c.targets.some(k=>!inScope(c,k,fields)))
        throw Error('要求状态或对应字段与大纲不一致');
    }
  }
}

export function requirementFindings(s) {
  if(!s.draft.outline.story_beats.length)return [];
  const checks=s.versions.at(-1)?.requirement_checks??[];
  return checks.filter(c=>c.strength==='must' && ['unmapped','conflict'].includes(c.status)).map(c=>({
    field:'requirement_checks['+c.id+']',code:'requirement_'+c.status,severity:c.blocking?'error':'warning',
    message:'第 '+c.source_turn+' 轮「'+c.quote+'」'+(c.status==='conflict'?'与当前大纲冲突':'尚未对应到明确字段')+'，请核对。'
  }));
}
