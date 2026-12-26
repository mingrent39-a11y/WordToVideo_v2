// Offline-only. Build a separately labelled copy. The original job, pending
// receipt, and all recorded charges remain untouched. There is no HTTP client
// or external inference here. Only as-yet unsubmitted scenes can be planned.
import {DatabaseSync} from 'node:sqlite';
import {existsSync,writeFileSync,mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {copyProject} from '../../state/copy-project.mjs';
import {finishBoardScene} from '../../state/keyframes.mjs';
import {assemble} from '../../../storyboard_node_v2/node.mjs';
import {storyboardInput} from '../../updated-nodes.mjs';
import {runStoryboardStage} from '../../pipeline.mjs';
import {atlasMedia} from '../../visual-stages.mjs';
import {stageDecision} from '../../incremental-dependencies.mjs';
import {read,project,sourceBench,fixedBench,save,file,track,log} from './run.mjs';
import {directedScene} from './local-direction.mjs';
import {hash} from './verify-story.mjs';

for(const id of process.argv.slice(2)){
  assert(['06','07','08','09'].includes(id));
  const sid=project(id,sourceBench),src=join(sourceBench,sid);
  assert(!existsSync(file(id,'offline'))&&!existsSync(join(fixedBench,sid)));
  const orig=read(join(src,'workspace_state.json')),job=orig.latest_job;
  assert.equal(job.node,'storyboard');
  assert.equal(job.status,'failed');
  assert.equal(job.errors.length,1);
  const sceneId=job.errors[0].scene_id;
  assert.equal(job.errors[0].code,'SUBMISSION_UNKNOWN');
  assert.equal(sceneId,id==='09'?'scene_006':'scene_005');
  const db=new DatabaseSync(join(src,'checkpoints.sqlite'),{readOnly:true});
  const ready=db.prepare("select body from stage_results where thread=? and key glob 'scene-???' and json_extract(body,'$.status')='ready'").all('job/'+job.checkpoint_id).map(r=>JSON.parse(r.body));
  db.close();
  const previous=new Map([...ready,...(orig.storyboard_stage?.storyboard_results??[]).filter(s=>s.status==='ready')].map(s=>[s.scene_id,s]));
  const accepted=Number(sceneId.slice(-3))-1;
  assert.equal(previous.size,accepted);
  assert(!previous.has(sceneId));
  const temporary=mkdtempSync(join(track,'branch-'+id+'-'));
  const {run_dir:root}=await copyProject(src,temporary,{preserveId:true});
  const path=join(root,'workspace_state.json'),w=read(path);
  const script=w.script_stage.script,scriptInput=w.script_stage.script_input,media=atlasMedia(w.atlas_stage);
  const directionSpec=w.script_stage.direction_spec;
  const indexes=script.scenes.slice(0,accepted+1);
  const saved=[];
  for(const [i,scene] of indexes.entries()){
    const action=w.action_stage.action_results[i],prior=previous.get(scene.id);
    assert(prior||scene.id===sceneId);
    const input=storyboardInput(scene,script,action,directionSpec,media);
    const draft=prior?.draft??directedScene(id,src,action.action_sequence);
    const replay=assemble(input,draft);
    assert.equal(replay.status,'ready');
    if(prior)assert.deepEqual(replay.storyboard.shots,prior.shots);
    const checked={...replay,scene_id:scene.id,shots:replay.storyboard.shots,attempts:prior?.attempts??0,
      duration_ms:prior?.duration_ms??0,...(!prior&&{source:'local_direction'})};
    const result=await runStoryboardStage({scriptInput,script:{...script,scenes:[scene]},media,directionSpec,
        actionInputs:[w.action_stage.action_inputs[i]],actionResults:[action]},
      {complete:()=>{throw Error('离线步骤禁止调用外部模型')}},
      {completedDraft:{'scene-001':checked}});
    assert.equal(result.all_ready,true);
    assert.deepEqual(result.storyboard_results[0].shots,checked.shots);
    finishBoardScene(w,{...result,uses_atlas:true,node_id:'storyboard_node_v2',run_dir:root,model:'local-direction'},
      scene.id,'offline-'+id+'-'+scene.id,{});
    saved.push({scene:scene.id,source:prior?'checkpoint':'local_direction',shots:checked.shots.length,sha256:hash(JSON.stringify(checked.shots))});
  }
  const remaining=script.scenes.slice(indexes.length).map(s=>s.id);
  assert(remaining.length&&w.storyboard_stage.scene_draft);
  assert.deepEqual(stageDecision(w,'storyboard',{visual:true}).target.scene_ids,remaining);
  // Only a draft in a new workspace, never a modified model receipt.
  writeFileSync(path,JSON.stringify(w,null,2)+'\n');
  const {run_dir}=await copyProject(root,fixedBench,{preserveId:true});
  const copy=read(join(run_dir,'workspace_state.json'));
  assert.deepEqual(stageDecision(copy,'storyboard',{visual:true}).target.scene_ids,remaining);
  const summary={id,sid,at:new Date().toISOString(),node:'storyboard',unknown:sceneId,saved,remaining,
    original:job.checkpoint_id,blocked:orig.workflow_job.job_id};
  save(id,'before-'+orig.workflow_job.job_id,orig.workflow_job);
  save(id,'offline',summary);
  log(id,'local-direction',{previous:previous.size,local:sceneId,shots:saved.at(-1).shots,remaining});
}
