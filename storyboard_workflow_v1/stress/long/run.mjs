// Long-form tests use a separate instance. Only the test projects created here can be modified.
import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, existsSync, mkdirSync, appendFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';

export const here=fileURLToPath(new URL('.',import.meta.url));
const batch=process.env.LONG_BATCH||'long26';
assert.match(batch,/^long[a-zA-Z0-9_-]{1,20}$/);
const useMedia=process.argv[2]?.startsWith('media-')||process.env.LONG_MEDIA==='1';
const useOfflineDraft=process.argv[2]?.startsWith('fixed-')||process.env.LONG_FIXED==='1';
export const sourceBench=resolve(here,'../../runs',batch);
export const mediaBench=sourceBench+'-media';
export const fixedBench=sourceBench+'-recovery';
export const bench=useOfflineDraft?fixedBench:useMedia?mediaBench:sourceBench;
export const currentBench=id=>existsSync(file(id,'offline'))?fixedBench:existsSync(file(id,'handoff'))?mediaBench:sourceBench;
export const track=resolve(here,'../../runs',batch+'-log');
export const port=Number(process.env.LONG_PORT||(useOfflineDraft?3828:useMedia?3827:3826));
assert(Number.isInteger(port)&&port>=1024&&port<=65535);
export const read=p=>JSON.parse(readFileSync(p,'utf8').replace(/^\ufeff/,''));
export const cases=read(join(here,'cases.json'));
export const file=(id,kind)=>join(track,id+'-'+kind+'.json');
export const save=(id,kind,value)=>writeFileSync(file(id,kind),JSON.stringify(value,null,2)+'\n');
export const log=(id,step,data={})=>{
  const row={at:new Date().toISOString(),id,step,...data};
  appendFileSync(join(track,'run.jsonl'),JSON.stringify(row)+'\n');
  console.log(row.at.slice(11,19),id,step,JSON.stringify(data).slice(0,630));
};
export async function api(route,body){
  const resp=await fetch('http://127.0.0.1:'+port+'/api/'+route,{redirect:'error',signal:AbortSignal.timeout(1450000),
    ...(body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{})});
  const obj=await resp.json();
  if(!resp.ok)throw Error(resp.status+' '+String(obj.error||JSON.stringify(obj.errors)).slice(0,1350));
  return obj;
}
export async function health(){
  const h=await api('health');
  assert(h.ok&&h.configured&&resolve(h.run_dir)===bench,'仅允许操作指定长片测试目录');
}
export const nameFor=row=>batch+'-'+row.id+' '+row.title+(row.variant?' '+row.variant:'');
export function project(id,root=bench){
  const row=cases.find(c=>c.id===id);
  const {session_id:sid,name}=read(file(id,'project'));
  assert.match(sid,/^outline-[a-f0-9]{8}$/);
  assert.equal(nameFor(row),name);
  assert.equal(read(join(root,sid,'project.json')).name,name);
  return sid;
}
export const state=sid=>api('session/state?session_id='+sid);
const sum=arr=>arr.reduce((n,x)=>n+x,0);
export function summary(w){
  const j=w.workflow_job??{},s=w.session,f=w.keyframe_stage?.results??[],b=w.storyboard_stage?.storyboard_sheet?.shots??[];
  return {turn:s.turn_count,stage:s.stage,job:j.job_id,status:j.status,node:j.current_stage,scenes:w.script_stage?.scene_bindings?.length,
    actions:w.action_stage?.action_results?.length,atlas:w.atlas_stage?.status,shots:b.length,
    sec:sum(b.map(x=>x.duration_seconds??0)),
    frameCounts:Object.fromEntries([...new Set(f.map(v=>v.status))].map(k=>[k,f.filter(v=>v.status===k).length])),
    issue:j.error?.slice(0,350),waiting:j.waiting?.items?.[0]?.kind};
}
async function run(id,cmd){
  assert(bench===currentBench(id),'该项目必须在相应的工作台接续，请检查 handoff');
  if(cmd==='produce'||cmd==='boards'){
    await run(id,'confirm');
    return run(id,cmd==='produce'?'run':'plan-shots');
  }
  const c=cases.find(x=>x.id===id),t0=Date.now();
  if(cmd==='start'&&!existsSync(file(id,'project'))){
    const p=await api('projects',{name:nameFor(c)});
    save(id,'project',p);
    log(id,'project',{sid:p.session_id});
  }
  const sid=project(id),w=await state(sid),s=w.session,n=s.turn_count,j=w.workflow_job;
  if(cmd==='state') {save(id,'state',w);return log(id,'state',summary(w));}
  if(['start','edit','confirm'].includes(cmd)){
    assert(s.stage!=='confirmed'&&j?.status!=='running');
    let input;
    if(cmd==='start'){
      assert.equal(n,0);
      assert(!existsSync(file(id,'initial-request')),'已有首轮记录，请先核查回执');
      input=read(join(here,id+'.json'));
      save(id,'initial-request',{time:new Date().toISOString(),sid,input});
    }else if(cmd==='edit'){
      input=read(file(id,'edit'));
      assert(!input.approve&&!input.confirm&&!input.restore);
    }else{
      assert.equal(s.stage,'ready_to_confirm');
      const {brief,outline}=s.node_state.draft;
      assert.equal(brief.target_duration_sec,c.target);
      assert.equal(brief.aspect_ratio,c.ratio);
      assert.equal(outline.story_beats.length,c.beats);
      assert.deepEqual(outline.story_beats.map(b=>b.duration_sec),Array(c.beats).fill(c.each));
      assert.deepEqual(outline.locations.filter(l=>l.visibility!=='mentioned_only').map(l=>l.name).sort(),[...c.places].sort());
      input={approve:true,script_settings:{style_id:c.style}};
    }
    log(id,cmd,{turn:n+1});
    const r=await api(n?'session/turn':'session/start',{session_id:sid,turn_number:n+1,turn_input:{...input,base_turn:n,base_revision:s.node_state?.revision??0}});
    save(id,'turn-'+(n+1),r);
    return log(id,'outline',{turn:r.turn_number,stage:r.stage,ms:Date.now()-t0,issues:r.missing_items?.slice(0,5),reply:r.assistant_reply?.slice(0,170)});
  }
  assert(['run','resume','plan','plan-shots'].includes(cmd));
  assert.equal(s.stage,'confirmed');
  assert(!w.seedance_stage?.results?.length);
  assert.equal(s.last_result.script_input.timing.target_duration_sec,c.target);
  const options={session_id:sid,turn_number:n,include_visual:cmd!=='plan-shots',mode:'continue'};
  if(cmd==='plan'){
    const plan=await api('pipeline/plan',options);
    save(id,'plan',plan);
    return log(id,'plan',{counts:plan.counts,estimate:plan.estimate});
  }
  if(useOfflineDraft){
    const copy=read(file(id,'offline'));
    const plan=await api('pipeline/plan',options);
    assert.equal(plan.estimate.video_submissions,0);
    assert.equal(plan.estimate.video_resumes,0);
    for(const record of copy.saved){
      const item=plan.items.find(i=>i.node===copy.node&&(i.scene_id??i.shot_id)===record.scene);
      assert.equal(item?.decision,'reuse','已保留的场次或镜头不能重新提交 '+record.scene);
    }
    if(copy.node==='storyboard')assert(plan.items.filter(i=>i.node==='storyboard'&&i.decision==='run').every(i=>copy.remaining.includes(i.scene_id)));
  }
  if(useMedia&&id==='03'&&existsSync(file(id,'disconnect')))throw Error('此项目有中断的首帧任务，禁止全片重发。');
  if(['running','queued'].includes(j?.status)||j?.result?.visual_all_ready||w.latest_job?.status==='running')return log(id,'existing',summary(w));
  if(j?.errors?.some(e=>e.code==='SUBMISSION_UNKNOWN')||w.keyframe_stage?.results?.some(f=>f.status==='unknown'))throw Error('需核查提交回执');
  if(cmd==='resume'){
    assert(j?.job_id);
    options.include_visual=j.include_visual!==false;
    options.resume_from=j.job_id;
    if(j.waiting?.interrupt_id)options.interrupt_id=j.waiting.interrupt_id;
    if(j.waiting?.items?.some(item=>item.kind==='select_atlas')){
      const {previewAtlas}=await import('../../../scene_atlas_node_v2/node.mjs');
      const result=await previewAtlas(w.script_stage.script.packages.scene_input);
      assert.equal(result.status,'ready','应先导入整套四视图');
      const chosen=Object.fromEntries(result.selections.map(item=>[item.id,item.atlas_id]));
      assert(j.waiting.items.every(item=>item.kind==='select_atlas'&&chosen[item.location_id]));
      options.scene_atlas={atlas_by_location:chosen};
    }
  }
  if(j?.job_id)save(id,'before-'+j.job_id,j);
  options.request_id=batch+'-'+id+'-'+randomUUID();
  log(id,'request',options);
  const r=await api('pipeline/start',options);
  log(id,'job',{job_id:r.job_id,status:r.status,resumed:r.resumed});
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [arg,...ids]=process.argv.slice(2);
  const cmd=arg?.replace(/^(media|fixed)-/,'');
  assert(ids.length&&ids.every(id=>cases.some(c=>c.id===id))&&new Set(ids).size===ids.length);
  await health();
  mkdirSync(track,{recursive:true});
  const queue=[...ids];
  async function worker(){
    while(queue.length){
      const id=queue.shift();
      try{await run(id,cmd)}catch(e){log(id,'error',{cmd,message:e.message,cause:e.cause?.code});process.exitCode=1}
    }
  }
  await Promise.all(Array.from({length:Math.min(cmd==='state'?10:3,ids.length)},worker));
}
