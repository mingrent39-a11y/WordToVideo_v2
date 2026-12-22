// Independent audit of the actual request and model reply. No model or network.
import {strict as assert} from 'node:assert';
import {readFile, readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {assemble} from '../../script_node_v2/node.mjs';
import {dialogueLanguage} from '../../script_node_v2/creative-input.mjs';
import {beatText} from '../quality.mjs';

const json=async path=>JSON.parse(await readFile(path,'utf8'));
const numbers=(rows,key)=>rows.reduce((s,r)=>s+r[key],0);
const fields=(obj,keys)=>Object.fromEntries(keys.map(k=>[k,obj[k]]));
const normalize=s=>s.trim().toLowerCase().replace(/\s+/g,' ');
const linesFromSpec=spec=>spec.turns.flatMap(t=>(t.sources??[]).filter(s=>s.kind==='dialogue')
  .flatMap(s=>s.text.split(/\r?\n/).filter(Boolean)));

export function verifyReceipt(doc,p) {
  assert.equal(doc.stage,'approved');
  assert.deepEqual(doc.issues,[]);
  assert.equal(p.schema_version,3);
  const {outline:o,brief,locked_dialogue}=doc;
  assert.equal(p.logline,o.logline);
  assert.deepEqual(p.creative_brief,{...fields(brief,['theme','goal','audience','format','tone','language']),
    ...fields(o,['title','visual_style','camera_feel'])});
  assert.deepEqual(p.constraints,o.constraints);
  const beats=structuredClone(o.story_beats);
  for (const [i,b] of beats.entries()) {
    const sec=doc.metrics.segments[i].duration_sec;
    if (b.duration_sec==null && sec!=null) b.duration_sec=sec;
    for (const kind of ['subtitle','narration']) {
      const cue=beatText(b,kind);
      if (!b[kind] && cue) b[kind]=cue;
    }
  }
  assert.deepEqual(p.story_beats,beats,'段落顺序、原文、时间、引用或文案不符');
  for (const key of ['characters','locations','props']) {
    assert.equal(p[key].length,o[key].length,key);
    for (const [i,row] of o[key].entries()) {
      const expected={...row,visibility:row.visibility??'on_screen'};
      assert.deepEqual(fields(p[key][i],Object.keys(expected)),expected,key+' '+row.id);
    }
  }
  const locks=locked_dialogue.map(({id,speaker,text})=>{
    const actors=o.characters.filter(c=>normalize(c.name)===normalize(speaker)||speaker===c.id);
    assert.equal(actors.length,1,speaker);
    return {id,speaker:actors[0].id,text};
  });
  assert.deepEqual(p.locked_dialogue,locks);
  const expected={
    mode:brief.dialogue_mode??(locks.length?'locked_only':'none'),
    language:dialogueLanguage(brief.language)??brief.language,
    allow_narration:beats.some(b=>b.narration)&&brief.max_narration_hanzi!==0,
    allow_subtitles:beats.some(b=>b.subtitle)&&brief.max_subtitle_hanzi!==0
  };
  for (const key of ['max_narration_hanzi','max_subtitle_hanzi']) if (brief[key]!=null) expected[key]=brief[key];
  if (brief.dialogue_count!=null) expected.exact_lines=brief.dialogue_count;
  assert.deepEqual(p.dialogue_policy,expected);
  const total=brief.target_duration_sec;
  assert.deepEqual(p.timing,total==null?{mode:'flexible'}:{mode:'exact',target_duration_sec:total});
}

export function inspectScenes(p,raw) {
  const names=new Map(p.characters.map(row=>[row.id,row.name]));
  const scenes=Object.keys(raw).filter(k=>/^scene_\d+$/.test(k))
    .sort((a,b)=>Number(a.slice(6))-Number(b.slice(6))).map(key=>({key,...raw[key]}));
  const beats=p.story_beats.map(b=>{
    const group=scenes.filter(s=>s.beat_id===b.id);
    const text=group.map(s=>s.script).join('\n');
    const lines=text.split(/\r?\n/).filter(s=>[...names.values()].some(n=>s.startsWith(n+': ')));
    const locations=[...(b.entity_ids??[])].filter(id=>p.locations.some(l=>l.id===id&&l.visibility==='on_screen'));
    const used=[...new Set(group.map(s=>s.location_id))];
    return {id:b.id,keys:group.map(s=>s.key),text,lines,seconds:numbers(group,'estimated_duration_sec'),
      places:used,placesMatch:!locations.length||same([...locations].sort(),[...used].sort())};
  });
  const lines=beats.flatMap(b=>b.lines);
  const locks=p.locked_dialogue.map(l=>{
    const beat=beats[p.story_beats.findIndex(b=>b.line_ids?.includes(l.id))];
    const line=names.get(l.speaker)+': '+l.text;
    return {id:l.id,beat:beat?.id,line};
  });
  const lockedLines=new Set(locks.map(l=>l.line));
  const actual=beats.flatMap(b=>b.lines.filter(l=>lockedLines.has(l)).map(line=>({beat:b.id,line})));
  const checks={
    sequence:beats.every(b=>b.keys.length>0)&&same(beats.flatMap(b=>b.keys),scenes.map(s=>s.key)),
    duration:beats.every((b,i)=>p.story_beats[i].duration_sec==null||b.seconds===p.story_beats[i].duration_sec)
      &&(p.timing.mode!=='exact'||p.timing.target_duration_sec===numbers(scenes,'estimated_duration_sec')),
    locations:beats.every(b=>b.placesMatch),
    locked:same(actual,locks.map(({beat,line})=>({beat,line}))),
    mode:p.dialogue_policy.mode==='allowed'||(p.dialogue_policy.mode==='none'?lines.length===0:lines.length===locks.length)
  };
  return {beats,checks,lines,scenes:scenes.length,seconds:numbers(scenes,'estimated_duration_sec')};
}

// Hash the parsed, re-serialized JSON. Whitespace at the transport layer is irrelevant.
const digest=obj=>createHash('sha256').update(JSON.stringify(obj)).digest('hex');

export async function loadRun(dir) {
  const files=await readdir(dir);
  const trace=await json(join(dir,'trace.json'));
  const record={trace};
  const versions=files.filter(f=>/^v\d+\.json$/.test(f)).sort((a,b)=>parseInt(a.slice(1))-parseInt(b.slice(1)));
  if (versions.length>1) record.previous=await json(join(dir,versions.at(-2)));
  if (!files.includes('approved')) {
    if (versions.length) record.draft=await json(join(dir,versions.at(-1)));
    return record;
  }
  const doc=await json(join(dir,'approved/outline.json'));
  const packet=await json(join(dir,'approved/script_input.json'));
  const current=await json(join(dir,'v'+doc.revision+'.json'));
  assert.deepEqual(fields(doc,['brief','outline','locked_dialogue']),current);
  record.doc=doc;
  record.export_sha256=digest(packet);
  if (files.includes('wire.json')) {
    record.received=await json(join(dir,'wire.json'));
    assert.deepEqual(record.received,packet,'导出包与真实 HTTP 用户消息不一致');
  }
  if (files.includes('response.txt')) {
    const text=await readFile(join(dir,'response.txt'),'utf8');
    try { record.raw=JSON.parse(text); }
    catch { record.invalid_json=text; }
  }
  if (files.includes('generated')) {
    const gen=join(dir,'generated'),del=join(gen,'delivery_packages');
    const names=['action_input','art_input','scene_input'];
    assert.deepEqual((await readdir(del)).sort(),names.map(k=>k+'.json'));
    const saved=async path=>digest(await json(join(gen,path+'.json')));
    record.output_sha256={script:await saved('script'),outline_review:await saved('outline_review')};
    for (const key of names) record.output_sha256[key]=await saved('delivery_packages/'+key);
  }
  return record;
}

// 归档保留采集时的提示。新版对同一道具在多地操作时增加了场次级审阅。
// 严格比对新增项和原有项，新的实测批次仍须逐条匹配其自身的 trace。
export function verifyArchivedRecord(record) {
  const added=record.trace.id==='canal'
    ? ['待审阅 b2 请核对「红绳」是否完成多地操作，连接上下游的侧渠的场次未写出该道具全名。']
    : [];
  return verifyRecord(record,added);
}

export function verifyRecord(record,addedWarnings=[]) {
  const {doc,received:p,raw,trace}=record;
  if (!doc||!p) {
    assert(trace.error,'没有可供核对的 V3 请求');
    return {receipt:false,accepted:false,error:trace.error};
  }
  assert.equal(digest(p),record.export_sha256);
  const approval=trace.turns.find(t=>t.action==='approve');
  assert.equal(approval?.revision,doc.revision);
  const calls=trace.calls.filter(c=>c.role==='script');
  assert.equal(calls.length,1);
  verifyReceipt(doc,p);
  assert.deepEqual(doc.locked_dialogue.map(l=>l.speaker+': '+l.text),linesFromSpec(trace.spec));
  if (calls[0].status!==200) {
    assert(trace.error,'未记录模型的 HTTP 成功响应');
    return {receipt:false,accepted:false,error:trace.error};
  }
  if (trace.error) return {receipt:true,accepted:false,error:trace.error};
  assert(raw&&trace.result&&record.output_sha256,'缺少模型结果或已保存的成稿文件');
  const result=assemble(p,raw);
  const stats=inspectScenes(p,raw);
  for (const [key,value] of Object.entries(stats.checks)) assert(value,key);
  assert.deepEqual(result.warnings,[...addedWarnings,...trace.result.warnings]);
  assert.equal(stats.seconds,result.seconds);
  assert.equal(stats.scenes,trace.result.scenes);
  let cursor=0;
  const review=p.story_beats.map((b,i)=>{
    const row=stats.beats[i],start=cursor;
    cursor+=row.seconds;
    return {...b,scene_ids:row.keys,duration_sec:row.seconds,start_sec:start,end_sec:cursor};
  });
  assert.deepEqual(result.outline_review,{total_duration_sec:stats.seconds,beats:review});
  const products={script:result.script,outline_review:result.outline_review,...result.packages};
  for (const [name,obj] of Object.entries(products)) assert.equal(digest(obj),record.output_sha256[name],name);
  return {receipt:true,accepted:true,...stats};
}
