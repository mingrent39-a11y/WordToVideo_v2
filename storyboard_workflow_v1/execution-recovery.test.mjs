import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';

const script=await readFile(new URL('./ui/execution.js',import.meta.url),'utf8');
const {goalFilledAfterRun,executionPath}=runInNewContext(script+'\n;({goalFilledAfterRun,executionPath})');
function example(){
  const job={turn_number:7,status:'failed',failed_node:'storyboard',include_visual:true,finished_at:'2026-12-25T02:15:32Z',
    events:[],stages:{storyboard:{status:'needs_input'}},waiting:{items:[{node:'storyboard'}]}};
  const local=[{turn:7,status:'completed',target:{node:'keyframe'},started:'2026-12-25T03:00:00Z'}];
  const shots=[{shot_id:'s1'},{shot_id:'s2'}];
  const complete=()=>({all_ready:true,results:shots.map(s=>({...s,status:'succeeded',freshness:'fresh'}))});
  const state={session:{turn_count:7},latestTurn:{stage:'confirmed'},scriptResult:{script:{}},
    atlasResult:{all_ready:true},actionResult:{all_ready:true},artResult:{all_ready:true},
    storyboardResult:{all_ready:true,uses_atlas:true,storyboard_sheet:{shots}},
    camera_fallbackResult:complete(),keyframeResult:complete()};
  return {state,job,local,filled:()=>goalFilledAfterRun(job,state,local.values())};
}
test('单节点修复后总览按当前交付判断是否仍需处理，上次执行记录保留原错误',()=>{
  const {job,filled}=example();
  const before=structuredClone(job);
  assert.equal(filled(),true);
  assert.deepEqual(job,before);
  assert.equal(executionPath(job,true).nodes.storyboard.status,'needs_input');
});
test('只补齐分镜可满足文本目标，不能解除首帧目标的阻塞',()=>{
  const {state,job,local,filled}=example();
  local[0].target.node='storyboard';
  state.keyframeResult=null;
  assert.equal(filled(),false);
  job.include_visual=false;
  assert.equal(filled(),true);
  state.atlasResult.all_ready=false;
  assert.equal(filled(),false);
});
test('缺镜、过期、回执不明、同轮修复未完成等情况保留原处理入口',()=>{
  for(const change of [
    ({state})=>state.keyframeResult.results.pop(),
    ({state})=>state.keyframeResult.results[0].shot_id='other',
    ({state})=>state.keyframeResult.results[0].status='failed',
    ({state})=>state.camera_fallbackResult.results[0].freshness='stale',
    ({state})=>state.scriptPending=true,
    ({state})=>state.artResult.all_ready=false,
    ({state})=>state.session.turn_count++,
    ({state})=>state.workflowRunning=true,
    ({job})=>job.errors=[{code:'SUBMISSION_UNKNOWN'}],
    ({job})=>job.waiting.items[0].kind='verify_receipt',
    ({job})=>job.status='running',
    ({local})=>local[0].status='failed',
    ({local})=>local[0].started='2026-12-24T02:15:32Z',
    ({local})=>local.length=0,
  ]){
    const entry=example();
    change(entry);
    assert.equal(entry.filled(),false,String(change));
  }
});
