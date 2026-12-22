import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {runCameraSetup} from '../camera_setup_node_v2/node.mjs';
import {demoModels,demoOutline} from './demo-fixture.mjs';
import {cliProject} from './cli-project.mjs';
import {runActionStage,runDownstreamPipeline,runStoryboardStage} from './pipeline.mjs';
import {masterOf,rebuildScript} from './state/scripts.mjs';
import {scheduleCameraShots} from './unit-graph.mjs';
import {guardedCameraVision} from './state/model-calls.mjs';
import {jobCheckpoint} from './state/checkpointer.mjs';

async function directory(t){
  const root=await mkdtemp(join(tmpdir(),'unit-graph-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  return root;
}

test('逐场动作图跳过成功检查点，隔离校验失败，只补齐失败场次和错位检查点',async()=>{
  const jobs=Array.from({length:11},(_,i)=>{
    const id='s'+i;
    return {scene:{id},sceneKey:id,lines:[],input:{id}};
  });
  const cache=new Map(),calls=[];
  const checkpoint={read:key=>cache.get(key),write:(key,value)=>cache.set(key,value)};
  let fault=true;
  const execute=()=>runActionStage(jobs,{complete:({input:{id}})=>{
    calls.push(id);
    return fault && id==='s1'?[]:[{action:id,duration_sec:3}];
  }},{maxAttempts:1,checkpoint});
  const first=await execute();
  assert.equal(first.all_ready,false);
  assert.deepEqual(first.failed_scenes.map(row=>row.scene_id),['s1']);
  assert.equal(first.action_results.at(-1).scene_id,'s10');
  assert.equal(cache.size,10);
  cache.set('scene-004',cache.get('scene-001'));
  fault=false;
  calls.length=0;
  const second=await execute();
  assert.equal(second.all_ready,true);
  assert.deepEqual(calls,['s1','s3']);
  assert.deepEqual(second.action_results.map(r=>r.scene_id),jobs.map(j=>j.sceneKey));
});

test('逐场分镜图按派发顺序累积两场修复，未通过整体验收前保持原剧本',async t=>{
  const runDir=await directory(t);
  const original=await runDownstreamPipeline(await demoOutline(),demoModels().models,{runDir,media:{enable_keyframe:false}});
  const master=masterOf(original);
  master.scene_002={...master.scene_001};
  const stage=rebuildScript(original,master);
  const snapshot=structuredClone(stage.script);
  const actionModel={complete:({input})=>demoModels().models.actionModel.complete({input:{scene_001:input.scene_001??input.scene_002}})};
  const actions=await runActionStage(stage.action_inputs,actionModel);
  const repaired=[];
  const scriptModel={complete:({input})=>{
    const id=input.request.scene_id;
    repaired.push(id);
    return {status:'repaired',reason:'调整站位',edits:[{id:'line_0',description:id+' 改在课桌旁交谈。'}]};
  }};
  let board;
  const storyboardModel={complete:args=>{
    if(args.kind==='profile')return {layout:'教室',available:['课桌'],unconfirmed:[],unavailable:[]};
    if(args.kind==='review_candidate'){
      board=null;
      return {status:'ready',reason:'通过'};
    }
    if(!board){
      board=demoModels().models.storyboardModel;
      return {status:'needs_input',issues:['底图没有可用通道'],shots:[]};
    }
    return board.complete(args).replaceAll('scene_001',repaired.at(-1));
  }};
  const result=await runStoryboardStage({script:stage.script,actionInputs:stage.action_inputs,
    actionResults:actions.action_results,media:{scene_views_by_location:original.storyboard_inputs[0].atlas.bindings}},
    storyboardModel,{scriptStage:stage,repairModels:{scriptModel,actionModel}});
  assert.equal(result.all_ready,true);
  assert.deepEqual(repaired,['scene_001','scene_002']);
  assert.deepEqual(result.repaired.actions.map(row=>row.scene_id),repaired);
  assert.deepEqual(result.storyboard_sheet.scenes.map(row=>row.scene_id),repaired);
  for(const id of repaired)assert.ok(result.repaired.scriptStage.script[id].script.startsWith(id));
  assert.deepEqual(stage.script,snapshot);
});

for(const concurrency of [1,2])test('机位图并发上限 '+concurrency+'，单镜纠错占用原名额，失败镜头不影响其他结果的顺序',async()=>{
  let active=0,peak=0;
  const calls=[];
  const results=await scheduleCameraShots({count:7,concurrency,async run(index,feedback){
    calls.push(index);
    peak=Math.max(++active,peak);
    await delay(index===0?20:1);
    active--;
    if(index===1 && !feedback)return {retry:'调整取景'};
    return {index,status:index===2?'failed':'succeeded',feedback};
  }});
  assert.equal(peak,concurrency);
  assert.equal(active,0);
  assert.deepEqual(results.map(r=>r.index),[0,1,2,3,4,5,6]);
  assert.equal(results[1].feedback,'调整取景');
  assert.equal(results[2].status,'failed');
  assert.equal(calls.length,8);
});

test('机位回执按图片内容和反馈复用，明确拒绝允许重试，重启后同一裁剪不会重复计费',async t=>{
  const root=await directory(t);
  const source=join(root,'source.png'),first=join(root,'first.png'),later=join(root,'later.png');
  await writeFile(source,'original');
  await writeFile(first,'crop');
  await writeFile(later,'crop');
  const input={shot_id:'s1'};
  let calls=0;
  function resume(){
    return guardedCameraVision({cameraModel:'mock',cameraVision:async()=>{
      if(++calls===1)throw Object.assign(Error('视觉接口 HTTP 502'),{status:502});
      return {attempt:calls};
    }},jobCheckpoint(root,'camera'));
  }
  await assert.rejects(resume()({input,source}),{status:502});
  assert.equal((await resume()({input,source})).attempt,2);
  assert.equal((await resume()({input,source})).attempt,2);
  assert.equal((await resume()({input,source,feedback:'偏移'})).attempt,3);
  assert.equal((await resume()({input,source,review:{path:first}})).attempt,4);
  assert.equal((await resume()({input,source,review:{path:later}})).attempt,4);
  await writeFile(later,'changed');
  assert.equal((await resume()({input,source,review:{path:later}})).attempt,5);
  await writeFile(source,'changed');
  assert.equal((await resume()({input,source})).attempt,6);
});

test('断点续跑：CLI 机位回执不明会保留核对等待点，显式重启才允许重新请求',async t=>{
  const runDir=await directory(t),input=await demoOutline();
  const media={enable_camera_setup:true};
  const first=demoModels();
  first.models.cameraVision=()=>{first.calls.vision++;throw Error('模拟响应丢失');};
  const failed=await cliProject(input,{runDir,media,models:first.models});
  assert.equal(failed.visual_all_ready,false);
  assert.equal(failed.waiting.items[0].node,'camera');
  assert.equal(failed.waiting.items[0].kind,'verify_receipt');
  assert.equal(first.calls.vision,1);
  const retry=demoModels();
  await assert.rejects(cliProject(input,{runDir,media,models:retry.models}),{code:'SUBMISSION_UNKNOWN'});
  assert.equal(retry.calls.vision,0);
  const restarted=await cliProject(input,{runDir,media,models:retry.models,restart:true});
  assert.equal(restarted.visual_all_ready,true);
  assert.equal(retry.calls.vision,1);
});

test('机位自动复核驳回后只纠错一次，续跑复用已成功的裁剪框',async t=>{
  const root=await directory(t);
  const sceneFile=fileURLToPath(new URL('../scene_atlas_node_v2/examples/scene_package/scene.json',import.meta.url));
  const sample=JSON.parse(await readFile(new URL('../storyboard_node_v2/examples/replay/delivery_packages/opening_camera.json',import.meta.url)));
  const [a,b]=Object.keys(sample);
  const cache=new Map(),corrections=[];
  const checkpoint={read:k=>cache.get(k),write:(k,v)=>cache.set(k,v)};
  const execute=(folder,vision)=>runCameraSetup({sceneFile,cameras:{[a]:sample[a],[b]:sample[b]},
    checkpoint,scheduleShots:scheduleCameraShots,outputDir:join(root,folder),review:true,vision,
    onCorrection:(id,reason)=>corrections.push([id,reason])});
  const good=await demoModels().models.cameraVision();
  const first=await execute('initial',({review,input,feedback})=>{
    if(review)return {accepted:input.shot_id===a,reason:'主体越界'};
    if(feedback)assert.equal(feedback.issue,'主体越界');
    return good;
  });
  assert.deepEqual(first.map(row=>row.status),['succeeded','needs_input']);
  assert.equal(first[0].transition,'cut');
  assert.deepEqual(corrections,[[b,'主体越界']]);
  const requests=[];
  const resumed=await execute('resume',({input,review})=>{
    requests.push(input.shot_id);
    return review?{accepted:true,reason:'通过'}:good;
  });
  assert.deepEqual(resumed.map(row=>row.status),['succeeded','succeeded']);
  assert.deepEqual(requests,[b,b]);
});
