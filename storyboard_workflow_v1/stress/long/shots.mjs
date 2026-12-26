// Select only known, rejected submissions and their never-sent dependents.
// The limit on this explicit shot job also bounds bursts after an HTTP 429.
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {bench,currentBench,project,health,api,state,save,log,file,read} from './run.mjs';
import {hash} from './verify-story.mjs';

const [mode,id]=process.argv.slice(2);
assert(['rejected','media-rejected','fixed-rejected','media-unused','fixed-new'].includes(mode));
const unused=mode.endsWith('unused');
const fresh=mode==='fixed-new';
assert.equal(currentBench(id),bench);
await health();
const sid=project(id),w=await state(sid);
assert.equal(w.session.stage,'confirmed');
assert(!w.seedance_stage?.results?.length);
assert(![w.latest_job,w.workflow_job].some(t=>['running','queued'].includes(t?.status)));
assert(w.camera_fallback_stage.all_ready&&w.storyboard_stage.all_ready&&w.art_stage.all_ready);
const shots=w.storyboard_stage.storyboard_sheet.shots;
const frames=w.keyframe_stage?.results??[];
// A 429 may be a spending limit. Never apply the transient rate-limit
// retry path to an exhausted account, even for a single missing frame.
const billingIssue=/no credits remaining|insufficient[_ ]quota|billing hard limit|exceeded your current quota/i;
assert(!frames.some(f=>billingIssue.test(f.issue??''))&&
  !w.latest_job?.errors?.some(e=>billingIssue.test(e.message??'')),
  '服务端已提示额度耗尽，停止本项目补发，保留已完成的画面');
if(fresh){
  assert(['05','10'].includes(id)&&!w.latest_job&&!w.workflow_job&&!frames.length);
  assert.equal(read(file(id,'offline')).node,'camera');
}
const db=fresh?null:new DatabaseSync(join(bench,sid,'checkpoints.sqlite'),{readOnly:true});
const receipts=db?.prepare("select key,json_extract(body,'$.status') status from stage_results where key like 'image/keyframe/%'").all()??[];
const candidates=new Set(db?.prepare("select json_extract(body,'$.frame.shot_id') shot from stage_results where key like 'quality-candidate-%'").all().map(x=>x.shot)??[]);
db?.close();
const ids=[],locked=[],prior={};
const imageKey=ref=>'image/keyframe/'+hash(JSON.stringify([ref,'keyframe-','first_frame']));
for(const [i,s] of shots.entries()){
  const ref=s.shot_id,f=frames.find(x=>x.shot_id===ref);
  const key=imageKey(ref);
  const states=receipts.filter(r=>r.key===key).map(x=>x.status);
  if(states.includes('sending'))locked.push(ref);
  if(f?.image_sha)prior[ref]=f.image_sha;
  if(candidates.has(ref)||states.some(x=>x!=='rejected')||f?.first_frame_image||f?.candidate_image||f?.revision_id||f?.quality_review)continue;
  const error=w.latest_job?.errors?.find(e=>e.shot_id===ref);
  const rate=f?.status==='failed'&&states.length&&states.every(x=>x==='rejected')&&
    /HTTP 429/.test(error?.message||f.issue);
  const blocked=f?.status==='blocked'&&!states.length;
  if(!fresh&&(unused?states.length:!rate&&!blocked))continue;
  if(unused&&(id!=='03'||i<13))continue;
  const dependency=shots[i-1]?.transition_to_next==='continuous'?shots[i-1].shot_id:null;
  if(dependency&&!prior[dependency]&&!ids.includes(dependency))continue;
  ids.push(ref);
}
assert(ids.length>0,'没有满足条件的镜头');
if(fresh)assert.equal(ids.length,shots.length);
assert(ids.every(i=>!locked.includes(i)));
if(unused){
  assert.equal(id,'03');
  assert.equal(shots.length,39);
  const old=read(file(id,'disconnect')).waiting;
  assert.equal(old.length,5);
  assert(old.every(row=>shots.slice(0,13).some(s=>imageKey(s.shot_id)===row.key)));
  assert(ids.every(ref=>!old.some(row=>row.key===imageKey(ref))&&
    !receipts.some(r=>r.key===imageKey(ref))&&!candidates.has(ref)));
  assert.deepEqual(ids,shots.slice(13).map(s=>s.shot_id));
  console.log('Only positions 14–39, no outstanding or received image requests.',ids.length,'shots');
}
const request_id='long-shots-'+randomUUID(),body={session_id:sid,turn_number:w.session.turn_count,request_id,shot_ids:ids,concurrency:2};
const mark='prior-'+request_id;
save(id,mark,{time:new Date().toISOString(),job:w.workflow_job,latest_job:w.latest_job,body,locked,prior,frames});
log(id,'selected',{mode,count:ids.length,excluded_unknown:locked.length,prior:Object.keys(prior).length,request_id});
const result=await api('node/keyframe/shot',body);
log(id,'shot-task',{job_id:result.job_id,request_id,status:result.status});

