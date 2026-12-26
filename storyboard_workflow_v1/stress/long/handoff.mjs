// Guarded migration between two isolated workbenches. Never copy a live job.
import {join} from 'node:path';
import {existsSync} from 'node:fs';
import assert from 'node:assert/strict';
import {copyProject} from '../../state/copy-project.mjs';
import {cases,project,sourceBench,mediaBench,read,file,save,log} from './run.mjs';
import {checkStory,comparePublished,hash} from './verify-story.mjs';

for(const id of process.argv.slice(2)){
  const sid=project(id,sourceBench),src=join(sourceBench,sid),dst=join(mediaBench,sid);
  assert(!existsSync(file(id,'handoff'))&&!existsSync(dst),'不覆盖已有副本');
  const get=dir=>read(join(dir,'workspace_state.json'));
  const w=get(src), {workflow_job:job,latest_job:step}=w;
  assert([job,step,w.art_job].every(t=>!['running','queued'].includes(t?.status)));
  assert(w.storyboard_stage?.all_ready&&w.action_stage?.all_ready&&w.atlas_stage?.all_ready);
  assert(!w.seedance_stage?.results?.length);
  const failed=w.keyframe_stage?.results??[];
  if(failed.length){
    assert(w.camera_fallback_stage?.all_ready&&step.node==='keyframe');
    assert(failed.every(f=>['blocked','failed'].includes(f.status)&&!f.candidate_image&&!f.first_frame_image));
    assert(step.errors?.length&&step.errors.every(e=>e.code==='UPSTREAM_MISSING'||(e.code==='SERVICE_ERROR'&&
      e.message.includes('HTTP 400')&&e.message.includes('[object Object]'))),'需核对接口回执');
  }
  const c=cases.find(c=>c.id===id),row=checkStory(c,w);
  comparePublished(row,w);
  assert.deepEqual(row.issues,[]);
  const fingerprint=ws=>hash(JSON.stringify({story:checkStory(c,ws),cameras:ws.camera_fallback_stage?.results.map(r=>r.image_sha),
    art:[...ws.art_stage?.characters??[],...ws.art_stage?.props??[]].map(a=>a.image_sha)}));
  save(id,'before-'+job.job_id,job);
  const copied=await copyProject(src,mediaBench,{preserveId:true});
  assert.equal(copied.session_id,sid);
  const dest=get(dst);
  assert(!dest.workflow_job&&!dest.latest_job&&!dest.art_job);
  assert.equal(fingerprint(dest),fingerprint(w));
  const receipt={at:new Date().toISOString(),id,sid,shots:row.count.shots,cameras:w.camera_fallback_stage?.results?.length??0,
    rejected:failed.filter(f=>f.status==='failed').length,blocked:failed.filter(f=>f.status==='blocked').length,publication:copied.publication_id,
    fingerprint:fingerprint(w),last_source_job:job.job_id,last_source_step:step.job_id};
  save(id,'handoff',receipt);
  log(id,'handoff',receipt);
}
