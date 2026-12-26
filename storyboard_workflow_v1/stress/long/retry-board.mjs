import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {api,health,bench,currentBench,project,state,save,log} from './run.mjs';

// A plain resume can replay the same invalid reply forever. Only ask for a
// fresh planner after a known failure, retaining published upstream work.
await health();
for(const id of process.argv.slice(2).filter(x=>x!=='fixed-scene')){
  assert.equal(currentBench(id),bench);
  const sid=project(id),w=await state(sid),task=w.latest_job;
  assert.equal(w.session.stage,'confirmed');
  assert(!['running','queued'].includes(w.workflow_job?.status));
  assert.equal(task.node,'storyboard');
  assert.equal(task.status,'failed');
  assert((w.workflow_job?.include_visual===false||w.art_stage?.all_ready) && w.action_stage?.all_ready && w.atlas_stage?.all_ready);
  assert(!w.storyboard_stage?.all_ready&&!w.keyframe_stage?.results?.length);
  assert(!w.seedance_stage?.results?.length);
  const errors=[...(task.errors??[]),...(w.workflow_job?.errors??[])];
  assert(errors.some(e=>['MODEL_OUTPUT_INVALID','STORYBOARD_NEEDS_INPUT','USER_INPUT_REQUIRED','MODEL_OUTPUT_TRUNCATED'].includes(e.code)||
    (e.code==='NODE_FAILED'&&e.message.includes('The generation was aborted because the partial output may be incomplete or invalid JSON'))),'需要已知的分镜失败');
  assert(!errors.some(e=>e.code==='SUBMISSION_UNKNOWN'));
  const db=new DatabaseSync(join(bench,sid,'checkpoints.sqlite'),{readOnly:true});
  const prefix='job/'+task.checkpoint_id;
  const ready=db.prepare("select key from stage_results where thread=? and key glob 'scene-[0-9][0-9][0-9]' and json_extract(body,'$.status')='ready'").all(prefix);
  db.close();
  const kept=w.storyboard_stage?.storyboard_results?.filter(r=>r.status==='ready').length??0;
  const body={session_id:sid,turn_number:w.session.turn_count,request_id:'long-board-'+randomUUID(),include_visual:w.workflow_job.include_visual!==false,restart:true,max_attempts:3,shot_constraints:{max_duration_seconds:15}};
  if(ready.length>kept&&!w.storyboard_stage?.scene_draft||process.argv.includes('fixed-scene')){
    assert.equal(w.workflow_job?.pending_steps?.[task.fingerprint],task.checkpoint_id,'整片任务未保留原检查点');
    const ids=[...new Set(errors.map(e=>e.scene_id).filter(Boolean))];
    assert.equal(ids.length,1,'仅支持定位到唯一错误场次的任务');
    const index=w.script_stage.script.scenes.findIndex(s=>s.id===ids[0]);
    assert(index>=0&&!ready.some(r=>r.key==='scene-'+String(index+1).padStart(3,'0')));
    body.scene_id=ids[0];
  }
  save(id,'before-'+task.job_id,{previous:w.workflow_job,latest_job:task,ready,kept});
  log(id,'restart-board',{prev:task.job_id,ready:ready.length,kept,scene_id:body.scene_id,request_id:body.request_id});
  const r=await api('node/storyboard'+(body.scene_id?'/scene':''),body);
  log(id,'local-board',{job_id:r.job_id,status:r.status});
}
