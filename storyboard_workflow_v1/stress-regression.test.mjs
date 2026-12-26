import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {assemble,runAction} from '../action_sequence_node_v3/node.mjs';
import {sceneBudgets,minimumSeconds,fitActionTiming} from '../action_sequence_node_v3/timing.mjs';
import {shotTimingReference} from '../storyboard_node_v2/skills.mjs';
import {runActionStage} from './pipeline.mjs';
import {stageDecision} from './incremental-dependencies.mjs';
import {reconcileActions} from './state/scripts.mjs';
import './stress/first-frame.test.mjs';
import './stress/outline.test.mjs';

// 来自 10 个项目首次动作节点的 47 场原始时长、对白及分组。无需模型或运行目录。
const timings=JSON.parse(readFileSync(new URL('./stress/action-timings.json',import.meta.url),'utf8'));
const sum=values=>values.reduce((n,v)=>n+v,0);
const simulation=({target,durations,lines=[]},index)=>{
  const sceneKey='scene_'+String(index+1).padStart(3,'0');
  const job={sceneKey,lines:[],scene:{id:sceneKey},input:{[sceneKey]:{estimated_duration_sec:target}}};
  const rows=durations.map((duration_sec,i)=>{
    const tags=(lines[i]??[]).map(line=>{
      const id='D'+String(job.lines.length+1).padStart(2,'0');
      job.lines.push({id,speaker:'角色'+job.lines.length,line});
      return '['+id+']';
    });
    return {action:'动作'+(i+1)+tags.join(''),duration_sec};
  });
  return {job,rows};
};
for(const [id,scenes] of Object.entries(timings)){
  test('压测 '+id+' 按定稿重排动作，保留台词、顺序和口播时间',async()=>{
    const samples=scenes.map(simulation);
    const jobs=samples.map(x=>x.job);
    const total=[30,48,12,48,40,72,36,30,600,30][Number(id)-1];
    const original=[52,59,17,95,45,80,38,33,510,33][Number(id)-1];
    assert.equal(sum(scenes.map(x=>x.target)),total);
    assert.equal(sum(scenes.map(x=>sum(x.durations))),original);
    const packet={schema_version:3,timing:{mode:'exact',target_duration_sec:total},
      story_beats:scenes.map(({target},i)=>({id:'b'+i,duration_sec:target}))};
    const bindings=jobs.map(({sceneKey},i)=>({beat_id:'b'+i,scene_ids:[sceneKey]}));
    const budgets=sceneBudgets(packet,bindings,jobs);
    const before=structuredClone(samples);
    let calls=0;
    const result=await runActionStage(jobs.map(j=>({...j,...budgets.get(j.sceneKey)})),{complete({input,system}){
      calls++;
      const sample=samples.find(s=>s.job.input===input);
      assert.match(system,/本场已定稿/);
      return sample.rows;
    }});
    assert(result.all_ready,JSON.stringify(result.failed_scenes));
    assert.equal(calls,scenes.length);
    for(const [i,r] of result.action_results.entries()){
      const actions=r.action_sequence;
      assert.equal(sum(actions.map(a=>a.duration_sec)),scenes[i].target);
      assert.deepEqual(actions.map(a=>a.action),samples[i].rows.map(a=>a.action));
      assert.deepEqual(actions.flatMap(a=>a.dialogues),jobs[i].lines);
      assert(actions.every(a=>Number.isInteger(a.duration_sec)&&a.duration_sec<=15&&a.duration_sec>=minimumSeconds(a.dialogues)));
      if(r.timing_adjustment)assert.deepEqual(r.timing_adjustment.original_durations,scenes[i].durations);
    }
    assert.deepEqual(samples,before);
  });
}

test('单段跨场按已审绑定分秒，灵活时长、未绑定及旧版项目不强制排期',()=>{
  const packet={schema_version:3,timing:{mode:'exact'},story_beats:[{id:'b1',duration_sec:12}]};
  const jobs=[5,1,2,4].map((target,i)=>simulation({target,durations:[target]},i).job);
  const bindings=[{beat_id:'b1',scene_ids:jobs.map(j=>j.sceneKey)}];
  const targets=sceneBudgets(packet,bindings,jobs);
  assert.deepEqual([...targets.values()].map(b=>b.target_duration_sec),[4,2,2,4]);
  assert.equal(sceneBudgets({...packet,schema_version:2},bindings,jobs).size,0);
  assert.equal(sceneBudgets(packet,undefined,jobs).size,0);
  assert.equal(sceneBudgets({...packet,story_beats:[{id:'b1'}],timing:{mode:'flexible'}},bindings,jobs).size,0);
});
test('操作无解时反馈动作数量，第二轮仍不满足则拒绝，不擅自拆句或吞掉动作',async()=>{
  const {job,rows}=simulation({target:22,durations:[15]},0);
  const locked={...job,target_duration_sec:22};
  const requests=[];
  const r=await runAction(locked,{complete({system}){requests.push(system);return rows;}});
  assert.equal(r.status,'failed');
  assert.equal(requests.length,2);
  assert.match(requests[1],/至少 2 个动作/);
  assert.equal((await runAction(job,{complete(){return rows;}})).action_sequence[0].duration_sec,15);
  const next=await runAction(locked,{complete({system}){
    return system.includes('上次校验错误')?[...rows,{duration_sec:4,action:'起身离开。'}]:rows;
  }});
  assert.deepEqual(next.action_sequence.map(v=>v.duration_sec),[15,7]);
});
test('口播和最短动作时长是硬下限，无法容纳时在模型调用前返回原因',async()=>{
  const {job,rows}=simulation({target:2,durations:[6],lines:[["I'm ready to read it together."]]},0);
  const packet={schema_version:3,story_beats:[{id:'b',duration_sec:2}]};
  const budget=sceneBudgets(packet,[{beat_id:'b',scene_ids:[job.sceneKey]}],[job]).get(job.sceneKey);
  const invalid=await runAction({...job,...budget},{complete:()=>assert.fail('不应发起请求')});
  assert.equal(invalid.error.code,'INVALID_INPUT');
  assert.match(invalid.issues[0],/至少需要 3 秒/);
  assert.equal((await runAction({...job,target_duration_sec:2},{complete:()=>rows})).status,'failed');
  const sparse=await runAction({...job,target_duration_sec:4},{complete:()=>[...rows,{duration_sec:2,action:'站定'}]});
  assert.match(sparse.issues[0],/至少需要 5 秒/);
});
test('旧断点只校正计时，人工已采纳的场次原样沿用',async()=>{
  const {job,rows}=simulation({target:4,durations:[8]},0);
  const saved=await runAction(job,{complete:()=>rows});
  const model={complete:()=>assert.fail('无需重发')};
  const active={...job,target_duration_sec:4};
  const read=async()=>saved;
  const resume=await runActionStage([active],model,{checkpoint:{read}});
  assert.equal(resume.action_results[0].action_sequence[0].duration_sec,4);
  const adopted=await runActionStage([active],model,{reuseScenes:[saved]});
  assert.deepEqual(adopted.action_results[0],saved);
  assert.equal(saved.action_sequence[0].duration_sec,8);
});
test('单句超过 15 秒、两句不能合并且逐组取整后排不下，模型请求为零',async()=>{
  for (const [lines,target,pattern] of [
    [['甲'.repeat(61)],30,/D01.*超过单个动作 15 秒/],
    [['甲'.repeat(33),'乙'.repeat(33)],17,/至少需要 18 秒/],
  ]) {
    const {job}=simulation({target,durations:[15],lines:[lines]},0);
    const model={complete:()=>assert.fail('不应要求模型修改无法拆分的锁句')};
    const direct=await runAction({...job,target_duration_sec:target},model);
    assert.match(direct.issues[0],pattern);
    const packet={schema_version:3,story_beats:[{id:'b',duration_sec:target}]};
    const budget=sceneBudgets(packet,[{beat_id:'b',scene_ids:[job.sceneKey]}],[job]).get(job.sceneKey);
    const answer=await runActionStage([{...job,...budget}],model);
    assert.equal(answer.all_ready,false);
    assert.match(answer.failed_scenes[0].reason,pattern);
  }
});
test('工作台和增量计划仅重做目标时长已改变的场次，旧项目升级不撤销已采纳动作',async()=>{
  const jobs=[0,1].map(i=>({...simulation({target:6,durations:[6]},i).job,target_duration_sec:6}));
  const previous=await runActionStage(jobs,{complete:()=>[{duration_sec:6,action:'书签留在页外。'}]});
  const next=structuredClone(jobs);
  next[1].target_duration_sec=8;
  const ws={script_stage:{script:{scenes:next.map(j=>j.scene)},action_inputs:next},action_stage:previous};
  const impact={actions:[],dialogues:[],restored_actions:[],removed_scenes:[]};
  assert.deepEqual(stageDecision(ws,'action',{}).target.scene_ids,['scene_002']);
  const stage=reconcileActions(previous,ws.script_stage,[],impact);
  assert.deepEqual(impact.actions,['scene_002']);
  assert.equal(stage.action_results[0].status,'ready');
  assert.equal(stage.action_results[1].status,'stale');
  delete previous.action_inputs[1].target_duration_sec;
  assert.equal(stageDecision(ws,'action',{}).reuse,true);
});
test('不同长度和边界值的整秒分配总是可重复且不修改原稿',()=>{
  for(let n=1;n<=18;n++){
    const action_sequence=Array.from({length:n},(_,i)=>({duration_sec:2+(i*7+n)%14,dialogues:[]}));
    const before=structuredClone(action_sequence);
    for(let target=2*n;target<=15*n;target++){
      const fit=()=>fitActionTiming({target_duration_sec:target},{action_sequence});
      const result=fit();
      assert.deepEqual(fit(),result);
      assert.equal(sum(result.action_sequence.map(u=>u.duration_sec)),target);
      assert(result.action_sequence.every(u=>Number.isInteger(u.duration_sec)&&u.duration_sec>=2&&u.duration_sec<=15));
    }
    assert.deepEqual(action_sequence,before);
  }
});

test('压测 09 十场均有保持动作原序和单镜上限的 60 秒分镜方案',async()=>{
  const samples=timings['09'].map(simulation);
  assert.equal(samples.length,10);
  for(const {job,rows} of samples){
    const result=await runAction({...job,target_duration_sec:60},{complete:()=>rows});
    const plan=shotTimingReference(result.action_sequence);
    assert.equal(plan.total_sec,60);
    assert.equal(sum(plan.groups.map(g=>g.duration_sec)),60);
    assert.deepEqual(plan.groups.flatMap(g=>g.action_ids),result.action_sequence.map(a=>a.action_id));
    assert.ok(plan.groups.every(g=>g.duration_sec>=2 && g.duration_sec<=15));
    assert.ok(plan.groups.length>=4);
  }
});

test('压测 07 定稿动作不能被否定句、准备动作或台词提及代替',()=>{
  const reply=JSON.parse(readFileSync(new URL('./stress/outline-responses/07.json',import.meta.url),'utf8'));
  const {action_order}=reply.patch.outline.story_beats.upsert[1];
  const input={scene_context:{action_order}};
  const lines=[{id:'D01',speaker:'小袁',line:'拍两下手'}];
  const attempt=action=>assemble({input,lines},[{duration_sec:10,action}]);
  for(const change of ['没有拍两下手，只跺一下脚','准备拍两下手','跺了一下脚'])
    assert.throws(()=>attempt('小袁突然停下，[D01]'+change+'，小何一缩肩。'),/拍两下手/);
  assert.doesNotThrow(()=>attempt('小袁突然停下，准备拍两下手，[D01]随后拍两下手，小何一缩肩。'));
});
