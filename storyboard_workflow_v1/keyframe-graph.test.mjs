import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {executeFrameBatch, executeFrameRoute} from './keyframe-graph.mjs';
import {runKeyframeStage} from './visual-stages.mjs';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(),'frame-graph-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const image = join(dir,'mock.png');
  await writeFile(image,'offline');
  const shots = ['A','B','C'].map(shot_id=>({shot_id,scene_id:'scene',transition_to_next:'cut'}));
  const camera = {results:shots.map(({shot_id})=>({shot_id,status:'succeeded',camera_base_image:image}))};
  const success = {status:'succeeded',first_frame_image:image};
  const previous = {results:shots.map(({shot_id})=>({shot_id,...success}))};
  const run = (keyframeFn,options)=>runKeyframeStage(shots,{downstream_bindings:{}},camera,{keyframeFn},options);
  return {shots,success,previous,run};
}

test('首帧选镜并发上限为一时依次执行全部镜头，独立镜仍无前镜引用',async t=>{
  const {success,run}=await fixture(t);
  const calls=[];
  const result=await run(input=>{
    calls.push([input.storyboard_shot.shot_id,input.edit_reference?.shot_id]);
    return success;
  },{onlyShotIds:new Set(['C','B','A']),concurrency:1,videoModes:{A:'continuous'}});
  assert.deepEqual(calls,[['A',undefined],['B','A'],['C',undefined]]);
  assert.deepEqual(result.shot_attempts.map(row=>row.shot_id),['C','B','A']);
  assert.ok(result.all_ready);
});

test('首帧独立链各自推进，连续镜不等待无关镜头', {timeout:5000},async t=>{
  const {success,run}=await fixture(t);
  const gate=Promise.withResolvers();
  const result=await run(async input=>{
    const id=input.storyboard_shot.shot_id;
    if(id==='C') await gate.promise;
    if(id==='B') gate.resolve();
    return success;
  },{videoModes:{A:'continuous'}});
  assert.ok(result.all_ready);
  assert.equal(result.results[1].continuity_reference_shot_id,'A');
});

test('首帧本轮前镜失败，保留历史交付并阻断后镜，其他选镜照常执行',async t=>{
  const {success,previous,run}=await fixture(t);
  const calls=[];
  const result=await run(input=>{
    const id=input.storyboard_shot.shot_id;
    calls.push(id);
    if(id==='A')return {status:'failed',issue:'模拟网关故障',agent_logged:true};
    return success;
  },{previous,onlyShotIds:new Set(['A','B','C']),videoModes:{A:'continuous'}});
  assert.deepEqual(calls.sort(),['A','C']);
  assert.deepEqual(result.shot_attempts.map(row=>row.status),['failed','blocked','succeeded']);
  assert.equal(result.shot_attempts[1].stage,'continuity_reference');
  assert.equal(result.results[0],previous.results[0]);
  assert.equal(result.results[1],previous.results[1]);
});

test('首帧事件写入中断后等已发请求落盘，恢复复用完整逐镜检查点',async t=>{
  const {success,run}=await fixture(t);
  const cache=new Map();
  const checkpoint={read:key=>cache.get(key),write:(key,row)=>cache.set(key,row)};
  const gate=Promise.withResolvers();
  await assert.rejects(run(async input=>{
    if(input.storyboard_shot.shot_id==='C')await gate.promise;
    return success;
  },{checkpoint,onEvent(event){
    if(event.type==='visual_shot_done' && event.shot_id==='A'){
      gate.resolve();
      throw Error('模拟事件中断');
    }
  }}),/模拟事件中断/);
  assert.equal(cache.size,3);
  const resumed=await run(()=>assert.fail('不能重复请求已保存的镜头'),{checkpoint});
  assert.ok(resumed.all_ready);
});

test('单个根镜可分发多条参考边，超过默认递归深度的镜头链仍按前驱执行',async()=>{
  const shots=Array.from({length:32},(_,i)=>({shot_id:String(i)}));
  const dependencies=new Map(shots.slice(1).map(({shot_id},i)=>[shot_id,String(i===1?0:i)]));
  const {results}=await executeFrameBatch({shots,dependencies,saved:new Map(),
    prepareShot:({shot_id},index,reference)=>({
      lookup:()=>null,generate:()=>({shot_id,status:'succeeded',reference:reference?.shot_id}),record:row=>row,
    }),
  });
  assert.deepEqual(results.map(row=>row.reference),shots.map(({shot_id})=>dependencies.get(shot_id)));
});

test('单镜路线按修图、双参考、同机位编辑及裁切可用性选择，回退只生成一次',async()=>{
  for (const [requested,facts,cropped,expected] of [
    ['auto',{},false,'A'],
    ['C',{reference:true,editable:true,crop:true},false,'B'],
    ['C',{reference:true,crop:true},true,'C'],
    ['C',{reference:true,crop:true},false,'D'],
    ['D1',{reference:true,editable:true},false,'D1'],
    ['D2',{reference:true},false,'D2'],
    ['D2',{reference:true,repair:true,original:true},false,'repair'],
  ]){
    const used=[];
    await executeFrameRoute({requested,prepare:()=>{},inspect:()=>facts,crop:()=>cropped,
      render:route=>{used.push(route);return {status:'succeeded'};}});
    assert.deepEqual(used,[expected]);
  }
});

test('重新取景后按新机位重新选路，第二次仍不满足时结束，不再请求',async()=>{
  const calls=[];
  let widened=false;
  const result=await executeFrameRoute({
    requested:'auto',prepare:()=>{},inspect:()=>({reference:true,editable:!widened}),
    render:route=>{calls.push(route);return {status:'needs_reframe',issue:'构图缺少主体'};},
    canWiden:()=>true,widen:()=>{calls.push('widen');return widened=true;},
  });
  assert.deepEqual(calls,['B','widen','D']);
  assert.equal(result.status,'needs_reframe');
  assert.equal(result.reframe_reason,'构图缺少主体');
});
