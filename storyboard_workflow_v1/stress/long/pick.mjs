// Accept a specific reviewed picture for a silent timing test, one version at
// a time. A note and the hash of the image just inspected are mandatory.
// This never accesses the video approval or video submission APIs.
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {readFileSync,existsSync} from 'node:fs';
import {health,currentBench,project,state,bench,api,read,track,log,save,file} from './run.mjs';
import {hash} from './verify-story.mjs';

const [,id,token]=process.argv.slice(2);
assert.match(token,/^[a-z0-9-]+$/);
assert.equal(bench,currentBench(id));
await health();
const sid=project(id),picks=read(file(id,'choices-'+token));
let w=await state(sid);
assert(![w.workflow_job,w.latest_job].some(j=>['running','queued'].includes(j?.status)));
assert(!w.seedance_stage?.results?.length);
const stamps=new Map(w.keyframe_stage.results.filter(f=>f.image_sha).map(f=>[f.shot_id,f.image_sha]));
for(const {idx,shot,sha256,note} of picks){
  assert(note.trim().length>=6);
  assert.equal(w.storyboard_stage.storyboard_sheet.shots[idx-1].shot_id,shot);
  const frame=w.keyframe_stage.results.find(f=>f.shot_id===shot);
  if(frame?.image_sha===sha256&&frame.status==='succeeded')continue;
  assert.equal(frame?.status,'needs_review');
  assert.equal(frame.quality_review?.status,'needs_review');
  assert.equal(hash(readFileSync(frame.candidate_image)),sha256);
  const history=await api('keyframes/history?session_id='+sid+'&shot_id='+shot);
  const chosen=history.revisions.find(r=>r.requires_review&&hash(readFileSync(r.path))===sha256);
  assert(chosen&&!history.selected);
  const body={session_id:sid,base_id:history.base_id,request_id:'long26-codex-selection-'+randomUUID(),shot_id:shot,revision_id:chosen.id};
  const impact=await api('keyframes/impact',body);
  assert(!impact.videos?.length&&!impact.frames?.some(f=>f.shot_id===shot||stamps.has(f.shot_id)),'不得影响已有有效帧和视频');
  const r=await api('keyframes/publish',{...body,confirm_review:true});
  assert(!r.seedance_stage?.results?.length);
  const after=r.keyframe_stage.results.find(f=>f.shot_id===shot);
  assert.equal(after?.image_sha,sha256);
  assert.equal(after?.status,'succeeded');
  assert.equal(after?.freshness,'fresh');
  assert.equal(after?.quality_review?.status,'manual_pass');
  for(const [key,value] of stamps)assert.equal(r.keyframe_stage.results.find(f=>f.shot_id===key)?.image_sha,value);
  stamps.set(shot,sha256);
  log(id,'visual-select',{idx,shot,note,sha256,version:chosen.id,by:'Codex',purpose:'silent_preview'});
  w={...w,...r};
}
