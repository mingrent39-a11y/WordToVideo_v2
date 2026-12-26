import {dashboard} from './state/dashboard.mjs';
import { adaptNode, visualResult, artIssues } from './node-result.mjs';
import { nodeIssue } from '../shared/node-issue.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import {existsSync} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { demoModels, demoOutline } from './demo-fixture.mjs';
import { demoRecovery } from './demo-graph.mjs';
import { runDownstreamPipeline } from './pipeline.mjs';
import {recoverInference} from './graph-recovery.mjs';
import {executeDownstreamGraph} from './downstream-graph.mjs';

async function tempRun(t) {
  const dir = await mkdtemp(join(tmpdir(), 'wtv-graph-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('剧本后三路同时在场，分镜等动作与图集，机位无需等待美术，首帧等三项输入', {timeout:6000}, async t=>{
  const {models}=demoModels();
  const {prepareBatchWorkflow}=await import('./pipeline.mjs');
  const {steps,options}=prepareBatchWorkflow(await demoOutline(),models,{
    runDir:await tempRun(t),media:{enable_keyframe:true},
  });
  const start=Promise.withResolvers(),cropped=Promise.withResolvers(),seen=new Set(),done=new Set();
  for(const name of Object.keys(steps)){
    const run=steps[name];
    steps[name]=async state=>{
      if(['atlas','action','art'].includes(name)){
        assert.ok(done.has('script'));
        seen.add(name);
        if(seen.size===3)start.resolve();
        await start.promise;
        if(name==='art')await cropped.promise;
      }
      if(name==='storyboard')assert.ok(done.has('action') && done.has('atlas') && !done.has('art'));
      if(name==='camera')assert.ok(done.has('storyboard') && done.has('atlas') && !done.has('art'));
      if(name==='keyframe')assert.ok(done.has('camera') && done.has('art') && done.has('storyboard'));
      const result=await run(state);
      done.add(name);
      if(name==='camera')cropped.resolve();
      return result;
    };
  }
  await executeDownstreamGraph(steps,options);
  assert.equal(done.size,8);
});

test('临时推理最多重试两次，限流指数退避，认证、取消、回执不明和超时直接停止',async()=>{
  for(const [cause,expected] of [
    [{status:429},[1000,2000]],[{status:503},[500,1000]],[{code:'EAI_AGAIN'},[500,1000]],
    [{status:401},[]],[{status:400},[]],[{status:504},[]],[{code:'ECONNRESET'},[]],
    [{status:503,name:'AbortError'},[]],[{nodeCode:'SUBMISSION_UNKNOWN',status:429},[]],
    [{code:'SUBMISSION_UNKNOWN',status:429},[]],[{status:503,name:'TimeoutError'},[]]
  ]){
    const fault=Object.assign(Error('temporary'),cause);
    const waits=[];
    let count=0;
    await assert.rejects(recoverInference({node:'script',delay:ms=>waits.push(ms),
      execute:()=>{count++;throw fault;}}),e=>e===fault);
    assert.equal(count,expected.length+1);
    assert.deepEqual(waits,expected);
  }
});

for(const fault of ['storyboard','camera'])test(fault+' 短暂故障只重试本次推理，成功后继续首帧',async t=>{
  const {models,calls}=demoModels(fault);
  const events=[];
  const result=await runDownstreamPipeline(await demoOutline(),models,{
    runDir:await tempRun(t),media:{enable_keyframe:true},onEvent:e=>events.push(e),
  });
  assert.equal(result.visual_all_ready,true);
  assert.deepEqual(events.filter(e=>e.type==='graph_retry').map(e=>e.node),[fault]);
  assert.deepEqual(calls,{script:1,action:1,art:1,keyframe:1,storyboard:fault==='storyboard'?4:3,vision:fault==='camera'?2:1});
});

test('LangGraph 美术失败交付分镜和机位，磁盘恢复跳过 6 次上游模型调用', async t => {
  const attempts = await demoRecovery(await tempRun(t));
  const [first, retry] = attempts.map(a => a.steps);
  assert.equal(first.at(-1).status, 'partial');
  assert.equal(retry.at(-1).status, 'done');
  const index = node => retry.findIndex(step => step.node === node);
  assert.ok(index('art') < index('keyframe') && index('camera') < index('keyframe'));
  assert.equal(retry.filter(step => step.node === 'publish').length, 1);
});

test('纯分镜不调用视觉分支，输入或模型变化隔离检查点', async t => {
  const runDir = await tempRun(t);
  const input = await demoOutline();
  async function run(model) {
    const { models, calls } = demoModels();
    const steps = [];
    models.scriptModel.model = model;
    await runDownstreamPipeline(input, models, { runDir, resume: true,
      onEvent(event) { if (event.type === 'graph_step') steps.push(event); } });
    assert.equal(steps.find(s => s.node === 'art').status, 'skipped');
    assert.ok(!steps.some(s => ['camera', 'keyframe'].includes(s.node)));
    assert.equal(calls.art + calls.vision + calls.keyframe, 0);
    return calls.script + calls.action + calls.storyboard;
  }
  assert.equal(await run('model-a'), 5);
  assert.equal(await run('model-a'), 0);
  assert.equal(await run('model-b'), 5);
  input.outline.title = '更新后的标题';
  assert.equal(await run('model-b'), 5);
});

test('图集补选无效时仍完成动作和美术，阻断分镜与机位', async t => {
  const runDir = await tempRun(t);
  const { models, calls } = demoModels();
  const input = await demoOutline();
  input.scene_atlas = { atlas_by_location: { classroom: 'bad-atlas' } };
  const seen = [];
  await assert.rejects(runDownstreamPipeline(input, models, { runDir, media: { enable_keyframe: true },
    onNodeResult: result => seen.push(result) }), /补选图集/);
  const atlas = seen.find(r=>r.node_id==='atlas');
  assert.equal(atlas.status, 'needs_input');
  assert.deepEqual(atlas.errors, [{code:'USER_INPUT_REQUIRED',location_id:'classroom',
    message:'补选图集不存在或未验收 classroom',retryable:false}]);
  assert.deepEqual(calls, { script: 1, action: 1, storyboard: 0, art: 1, vision: 0, keyframe: 0 });
});

test('分镜失败等美术收尾再返回原始错误，禁止发布和首帧', async t => {
  const runDir = await tempRun(t);
  const { models, calls } = demoModels();
  let artFinished = false;
  const steps = [];
  models.artAssetsFn = async () => {
    await delay(60);
    artFinished = true;
    return { status: 'succeeded' };
  };
  models.storyboardModel.complete = () => { throw Error('分镜服务拒绝请求'); };
  await assert.rejects(runDownstreamPipeline(await demoOutline(), models, {
    runDir, media: { enable_keyframe: true },
    onEvent(event) { if (event.type === 'graph_step') steps.push(event); },
  }), /分镜服务拒绝请求/);
  assert.equal(artFinished, true);
  assert.equal(steps.find(step => step.node === 'storyboard').status, 'failed');
  assert.ok(!steps.some(step => step.node === 'publish'));
  assert.equal(calls.keyframe, 0);
});

test('每个图节点按统一协议交付，旧接口仍返回原分镜，事件不重复携带业务数据', async t => {
  const {models} = demoModels('art');
  const results = new Map();
  const result = await runDownstreamPipeline(await demoOutline(), models, {
    runDir: await tempRun(t), media:{enable_keyframe:true},
    onNodeResult(value) { results.set(value.node_id, value); },
    onEvent(event) { if (event.type === 'graph_step') assert.ok(!Object.hasOwn(event, 'data')); },
  });
  assert.equal(results.size,7);
  for (const item of results.values()) {
    assert.deepEqual(Object.keys(item).sort(),['data','errors','metadata','node_id','status','warnings']);
    assert.ok(item.metadata.duration_ms >= 0);
  }
  assert.equal(results.get('script').data.script.scene_001.location_id,'classroom');
  assert.equal(results.get('art').status,'failed');
  assert.match(results.get('art').errors[0].message,/离线模拟/);
  assert.equal(results.get('camera').status,'succeeded');
  assert.equal(results.get('publish').status,'partial');
  assert.deepEqual(results.get('publish').data.storyboard_sheet, result.storyboard_sheet);
});

test('异常也交付统一结果，保留上层捕获的原始异常',async t => {
  const {models}=demoModels();
  const issue=new Error('剧本请求中断');
  models.scriptModel.complete=()=>{throw issue};
  const seen=[];
  await assert.rejects(runDownstreamPipeline(await demoOutline(),models,{
    runDir:await tempRun(t),onNodeResult:item=>seen.push(item),
  }),error=>error===issue);
  assert.equal(seen.length,1);
  assert.equal(seen[0].status,'failed');
  assert.equal(seen[0].data,null);
  assert.deepEqual(seen[0].errors,[{code:'NODE_FAILED',message:issue.message,retryable:false}]);
});

test('动作格式连续错误不会再要求用户补充，保留失败场次和原有尝试次数', async t => {
  const { models, calls } = demoModels();
  const results = [];
  models.actionModel.complete = () => { calls.action++; return '[]'; };
  await assert.rejects(runDownstreamPipeline(await demoOutline(), models, {
    runDir: await tempRun(t), onNodeResult: r => results.push(r),
  }), /动作必须为非空数组/);
  const result = results.find(r=>r.node_id==='action');
  assert.equal(results.find(r=>r.node_id==='atlas')?.status,'succeeded');
  assert.equal(result.node_id, 'action');
  assert.equal(result.status, 'failed');
  assert.equal(result.data[0].status, 'failed');
  assert.equal(result.errors[0].code, 'MODEL_OUTPUT_INVALID');
  assert.equal(result.errors[0].scene_id, 'scene_001');
  assert.equal(result.errors[0].retryable, true);
  assert.equal(calls.action, 2);
  assert.equal(calls.storyboard + calls.art, 0);
});

test('剧本模型响应非法时定位到剧本，原始 SyntaxError 可捕获', async t => {
  const { models, calls } = demoModels();
  const steps = [];
  models.scriptModel.complete = () => 'bad json';
  await assert.rejects(runDownstreamPipeline(await demoOutline(), models, {
    runDir: await tempRun(t), onEvent: e => { if (e.type === 'graph_step') steps.push(e); },
  }), SyntaxError);
  assert.equal(steps.length, 1);
  assert.equal(steps[0].errors[0].code,'MODEL_OUTPUT_INVALID');
  assert.equal(calls.action,0);
});

test('分镜模型明确要求补充信息时保留交付内容，停止下游', async t => {
  const { models, calls } = demoModels();
  const results = [];
  models.storyboardModel.complete = () => ({status:'needs_input',issues:['请补充角色外观'],shots:[]});
  await assert.rejects(runDownstreamPipeline(await demoOutline(), models, {
    runDir: await tempRun(t), onNodeResult: r => results.push(r),
  }), /请补充角色外观/);
  const result = results.find(r => r.node_id === 'storyboard');
  assert.equal(result.status,'needs_input');
  assert.equal(result.data.failed_scenes[0].scene_id,'scene_001');
  assert.equal(result.errors[0].code,'USER_INPUT_REQUIRED');
  assert.equal(result.errors[0].retryable,false);
  assert.equal(calls.vision + calls.keyframe,0);
});

test('逐镜阻塞、待补充、部分成功、付费提交结果未知分别标记', () => {
  const blocked = {status:'blocked',shot_id:'A',issue:'缺底图'};
  const missing = {status:'needs_input',shot_id:'B',issue:'缺可用构图'};
  const summarize = (...results) => visualResult({results,all_ready:false});
  assert.equal(summarize(blocked).status, 'blocked');
  assert.equal(summarize(missing).status, 'needs_input');
  const partial = summarize(blocked, missing, {status:'succeeded',shot_id:'C'});
  assert.equal(partial.status,'partial');
  assert.deepEqual(partial.errors.map(e => [e.shot_id,e.code,e.retryable]),
    [['A','UPSTREAM_MISSING',false],['B','USER_INPUT_REQUIRED',false]]);
  const asset = {id:'john',status:'unknown',stage:'submit',issue:'HTTP 504'};
  assert.deepEqual(artIssues({characters:[asset]}),[
    {asset_id:'john',code:'SUBMISSION_UNKNOWN',message:'HTTP 504',retryable:false},
  ]);
});

test('错误码区分临时故障、认证、配置及未知错误，事件不带凭据', () => {
  assert.equal(nodeIssue({status:429}).code,'RATE_LIMITED');
  assert.equal(nodeIssue({stage:'configure',issue:'缺模型'}).code,'CONFIG_INVALID');
  assert.equal(nodeIssue({status:401}).retryable,false);
  assert.equal(nodeIssue({status:403}).code,'AUTH_FAILED');
  const cause = Object.assign(Error('暂时不可用'),{status:503});
  const error = new Error('分镜失败 Bearer sensitive-token',{cause});
  const issue = nodeIssue(error);
  assert.equal(issue.code,'SERVICE_UNAVAILABLE');
  assert.equal(issue.retryable,true);
  assert.doesNotMatch(issue.message,/sensitive-token/);
});

test('缺少下游需要的交付字段时在生产节点报告，避免下游解引用异常',async () => {
  const results=[];
  const run=adaptNode('keyframe','keyframes',async()=>({data:{all_ready:true,
    results:[{shot_id:'A',status:'succeeded'}]}}),{onNodeResult:r=>results.push(r)});
  await assert.rejects(run({}),/first_frame_image/);
  assert.equal(results[0].errors[0].code,'DELIVERY_INVALID');
  assert.equal(results[0].status,'failed');
});

test('旧首帧路径与新版参考图字段都可交付，显式空参考图不可被旧值覆盖',async () => {
  const run=adaptNode('keyframe','keyframes',async fields => ({data:{all_ready:true,
    results:[{shot_id:'A',status:'succeeded',...fields}]}}));
  for (const fields of [{first_frame_image:'a.png'}, {reference_frames:{first_frame:'a.png'}},
    {first_frame:{file_path:'a.png'}}]) {
    assert.equal((await run(fields)).keyframes.status,'succeeded');
  }
  await assert.rejects(run({reference_frames:null,first_frame_image:'stale.png'}),/first_frame_image/);
});

test('完整图按 7 个业务节点和 1 个交付步骤记录结果，成功步骤各交付一次', async t => {
  const {models} = demoModels();
  const seen = [];
  const result = await runDownstreamPipeline(await demoOutline(),models,{
    runDir:await tempRun(t),media:{enable_keyframe:true},
    onNodeResult:r=>seen.push(r),
  });
  assert.deepEqual(seen.map(r=>r.node_id).sort(),
    ['action','art','atlas','camera','keyframe','publish','script','storyboard']);
  assert.ok(seen.every(r=>r.status==='succeeded' && r.data && r.errors.length===0));
  assert.equal(result.visual_all_ready,true);
});

test('机位格式连续出错保留分镜，首帧不启动，不提交生图', async t => {
  const {models,calls} = demoModels();
  const results = new Map();
  models.cameraVision = async () => 'bad json';
  const result = await runDownstreamPipeline(await demoOutline(),models,{
    runDir:await tempRun(t),media:{enable_keyframe:true},
    onNodeResult:r=>results.set(r.node_id,r),
  });
  assert.equal(results.get('camera').errors[0].code, 'MODEL_OUTPUT_INVALID');
  assert.equal(results.has('keyframe'),false);
  assert.equal(results.get('publish').status, 'partial');
  assert.equal(result.storyboard_sheet.shots.length, 1);
  assert.equal(calls.keyframe, 0);
});

import {DatabaseSync} from 'node:sqlite';
import {SQLiteCheckpointer} from './state/checkpointer.mjs';
import {StateManager} from './state/manager.mjs';
import {assertRun,failRun,startRun} from './state/runs.mjs';
import {imageGuard,guardedModel} from './state/model-calls.mjs';

test('断点续跑：原生图恢复未完成的分镜任务，不重复已完成的并行美术',async t=>{
  const root=await tempRun(t);
  const input=await demoOutline(),first=demoModels();
  const opts={threadId:'native-restart',runDir:root,media:{enable_keyframe:true}};
  first.models.storyboardModel.complete=async()=>{throw Object.assign(Error('模拟拒绝'),{status:400});};
  await assert.rejects(runDownstreamPipeline(input,first.models,opts),/模拟拒绝/);
  const db=new DatabaseSync(join(root,'checkpoints.sqlite'));
  try {
    // 故意清空节点内复用标记，仅保留 LangGraph 快照、pending writes 和被引用的交付对象。
    db.exec("DELETE FROM stage_results WHERE key NOT LIKE 'result/%' AND key<>'input_fingerprint'");
  } finally {db.close();}
  const second=demoModels();
  await assert.rejects(runDownstreamPipeline({...input,changed:true},second.models,opts),/绑定其他输入/);
  const result=await runDownstreamPipeline(input,second.models,opts);
  assert.ok(result.visual_all_ready);
  assert.equal(second.calls.script+second.calls.action+second.calls.art,0);
  assert.equal(second.calls.keyframe,1);
  const saver=new SQLiteCheckpointer(root);
  try {
    const config={configurable:{thread_id:opts.threadId,checkpoint_ns:''}};
    const history=await Array.fromAsync(saver.list(config,{limit:2}));
    assert.equal(history.length,2);
    assert.equal(history[0].parentConfig.configurable.checkpoint_id,history[1].checkpoint.id);
    assert.ok(history[0].checkpoint.channel_values.delivery.result_key);
    assert.equal(history[0].checkpoint.channel_values.delivery.data,undefined);
    await saver.deleteThread(opts.threadId);
    assert.equal(await saver.getTuple(config),undefined);
  } finally {saver.close();}
});

test('断点续跑：业务 HEAD 更新后拒绝旧线程续跑、重复请求和过期提交',async t=>{
  const ws={run_dir:await tempRun(t),session_id:'outline-11223344'};
  const job={job_id:'first'};
  Object.assign(job,startRun(ws,job,'input',{request_id:'request'}));
  ws.latest_job=job;
  const db=new StateManager(ws.run_dir,ws.session_id);
  try {
    assertRun(ws,job);
    db.publish({baseId:db.head,requestId:'concurrent-change'});
    assert.throws(()=>assertRun(ws,job),/已变化/);
    failRun(ws,job);
    assert.throws(()=>startRun(ws,job,'input',{request_id:'resume'}),/业务版本/);
    assert.throws(()=>startRun(ws,job,'other',{request_id:'request'}),/请求 ID/);
    const head=db.head;
    assert.throws(()=>db.publish({baseId:head,requestId:'late',runId:job.thread_id}),/工作流基准/);
    assert.equal(db.head,head);
    const fresh=startRun(ws,{job_id:'new'},'input',{restart:true,request_id:'fresh'});
    assert.notEqual(fresh.thread_id,job.thread_id);
    assert.equal(fresh.base_id,head);
  } finally {db.close();}
});

test('网关连接被拒后可重试，成功结果复用，响应丢失后停止重发',async t=>{
  const {createChatJsonModel}=await import('./gateway.mjs');
  const saver=new SQLiteCheckpointer(await tempRun(t));
  try {
    let calls=0;
    const api=createChatJsonModel({endpoint:'https://offline.test',model:'offline',key:'test-key',fetchImpl:async()=>{
      calls++;
      if(calls===2)return Response.json({choices:[{message:{content:'ok'}}]});
      const code=calls===1?'ECONNREFUSED':'ECONNRESET';
      throw new TypeError('fetch failed',{cause:Object.assign(Error('offline'),{code})});
    }});
    const model=guardedModel(api,saver.stages('demo'),'script');
    const run=input=>recoverInference({node:'script',delay:()=>{},execute:()=>model.complete({system:'test',input})});
    assert.equal(await run('a'),'ok');
    assert.equal(await run('a'),'ok');
    assert.equal(calls,2);
    await assert.rejects(run('b'),/ECONNRESET/);
    await assert.rejects(run('b'),/停止自动重发/);
    assert.equal(calls,3);
  } finally {saver.close();}
});

test('断点续跑：同步模型和图片请求没有回执时停止自动提交',async t=>{
  const dir=await tempRun(t);
  let store=new SQLiteCheckpointer(dir);
  const settings={model:'offline',complete:async()=>{throw Error('断网');}};
  try {
    await assert.rejects(guardedModel(settings,store.stages('x'),'script').complete({input:'demo'}),/断网/);
    await imageGuard(store.stages('x'),'art')('mike','图片请求');
  } finally {store.close();}
  store=new SQLiteCheckpointer(dir);
  try {
    const snapshot=dashboard({run_dir:dir,session_id:'demo'});
    assert.deepEqual(snapshot.requests.map(r=>r.node).sort(),['art','script']);
    assert.ok(!JSON.stringify(snapshot).includes('图片请求'));
    const cp=store.stages('x');
    await assert.rejects(guardedModel(settings,cp,'script').complete({input:'demo'}),/停止自动重发/);
    await assert.rejects(imageGuard(cp,'art')('mike','图片请求'),/停止自动重发/);
  } finally {store.close();}
});

test('首帧回执丢失，切换线程、改提示词或全量改单镜都不得自动重发',async t=>{
  const dir=await tempRun(t);
  const store=new SQLiteCheckpointer(dir);
  const frame=(thread,restart=false)=>imageGuard(store.stages(thread),'keyframe',undefined,{restart});
  const a=['shot_a','keyframe-','first_frame'];
  const b=['shot_b','keyframe-','first_frame'];
  try {
    const jobs=await Promise.allSettled([frame('full')(a,'原请求'),frame('single')(a,'新请求')]);
    assert.equal(jobs.filter(j=>j.status==='fulfilled').length,1);
    assert.equal(jobs.find(j=>j.status==='rejected').reason.code,'SUBMISSION_UNKNOWN');
    await (await frame('next')(b,'另一镜')).reject();
    await assert.rejects(frame('other')(a,'改提示词'),{code:'SUBMISSION_UNKNOWN'});
    await (await frame('explicit-rejected',true)(a,'人工重开')).reject();
    await assert.rejects(frame('still-pending')(a,'自动继续'),{code:'SUBMISSION_UNKNOWN'});
    const file_path=join(dir,'paid.png');
    await writeFile(file_path,'paid');
    const reopened=await frame('explicit',true)(a,'已核对');
    await reopened.complete({file_path,status:'succeeded'});
    assert.equal((await frame('explicit')(a,'已核对')).result.file_path,file_path);
    // Reusing a previously rejected thread creates a *new* claim. Old
    // successful receipts must never clear this later pending request.
    const retry=await frame('explicit-rejected')(a,'改稿后重试');
    await assert.rejects(frame('other')(a,'并发重试'),{code:'SUBMISSION_UNKNOWN'});
    await retry.reject();
    await (await frame('future')(a,'后续新修改')).reject();
  } finally {store.close();}
});

test('断点续跑：同一付费输入并发进入仅一次获得提交权',async t=>{
  const saver=new SQLiteCheckpointer(await tempRun(t));
  try {
    let calls=0;
    const model=guardedModel({model:'test',complete:async()=>++calls},saver.stages('demo'),'action');
    const results=await Promise.allSettled([model.complete('a'),model.complete('a')]);
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
    assert.equal(await model.complete('a'),1);
    assert.equal(calls,1);
  } finally {saver.close();}
});

test('状态管理：区分在途请求和待核对请求，损坏的检查点不能导致任务消失',async t=>{
  const root=await tempRun(t);
  const ws={run_dir:root,session_id:'demo',latest_job:{job_id:'a',node:'script',status:'running',
    checkpoint_format:'sqlite',checkpoint_id:'a'}};
  const saver=new SQLiteCheckpointer(root);
  try {
    saver.stages('job/a').write('call/script/123',{status:'sending'});
    assert.equal(dashboard(ws).requests[0].running,true);
    ws.latest_job.status='interrupted';
    const snapshot=dashboard(ws);
    assert.equal(snapshot.requests[0].running,false);
    assert.match(snapshot.tasks[0].blocked,/核对/);
    saver.db.exec('DROP TABLE stage_results');
    const damaged=dashboard(ws);
    assert.match(damaged.warning,/读取失败/);
    assert.match(damaged.tasks[0].blocked,/检查点/);
  } finally {saver.close();}
  assert.equal(existsSync(join(root,'state.sqlite')),false);
});

test('状态管理：灵稿请求运行时显示处理中，意外中断时提示核对本轮回执',async t=>{
  const root=await tempRun(t);
  const ws={run_dir:root,session_id:'demo',pending_outline:{turn:2}};
  const saver=new SQLiteCheckpointer(root);
  try {
    const stage=saver.stages('job/outline/2');
    stage.write('call/interaction/current',{status:'sending'});
    const active=dashboard(ws,true);
    assert.equal(active.requests[0].node,'outline');
    assert.equal(active.requests[0].running,true);
    assert.equal(active.tasks[0].blocked,undefined);
    const stop=dashboard(ws);
    assert.equal(stop.requests[0].running,false);
    assert.match(stop.tasks[0].blocked,/回执不明/);
    ws.pending_outline.turn=3;
    const later=dashboard(ws,true);
    assert.equal(later.requests[0].running,false);
    assert.equal(later.tasks[0].blocked,undefined);
  } finally {saver.close();}
});

test('CLI V2 大纲重复运行按项目版本复用，更改输入后旧计划失效',async t=>{
  const {cliProject}=await import('./cli-project.mjs');
  const runDir=await tempRun(t),input=await demoOutline();
  const {models,calls}=demoModels();
  const planned=await cliProject(input,{runDir,preview:true});
  assert.equal(planned.counts.run,1);
  assert.equal(existsSync(join(runDir,'state.sqlite')),false);
  const first=await cliProject(input,{runDir,models,plan_id:planned.plan_id});
  const before=structuredClone(calls);
  assert.equal(before.script,1);
  const again=await cliProject(input,{runDir,models});
  assert.equal(again.publication_id,first.publication_id);
  assert.deepEqual(calls,before);
  const changed=structuredClone(input);
  changed.script_input.logline+='。结尾换一个视角。';
  await assert.rejects(cliProject(changed,{runDir,models,plan_id:again.remaining_plan.plan_id}),/过期/);
  const dirty=await cliProject(changed,{runDir,preview:true});
  assert.deepEqual(dirty.items.filter(i=>i.decision==='run').map(i=>i.node),['script']);
  assert.deepEqual(calls,before);
  const updated=await cliProject(changed,{runDir,models:demoModels().models,plan_id:dirty.plan_id});
  assert.notEqual(updated.publication_id,first.publication_id);
  assert.equal(updated.remaining_plan.counts.run,0);
});

test('增量依赖仅修改导演要求时重做分镜，失败保留原版本，再次执行采用新要求',async t=>{
  const {cliProject}=await import('./cli-project.mjs');
  const runDir=await tempRun(t),input=await demoOutline();
  const first=await cliProject(input,{runDir,models:demoModels().models});
  const changed=structuredClone(input);
  changed.direction_spec.camera_feel.label='手持跟拍';
  const plan=await cliProject(changed,{runDir,preview:true});
  assert.deepEqual(plan.items.filter(i=>i.decision==='run').map(i=>[i.node,i.scene_id,i.field]),
    [['storyboard','scene_001','direction_spec']]);
  assert.equal(plan.base_id,first.publication_id);
  const {models,calls}=demoModels();
  await assert.rejects(cliProject(changed,{runDir,models,plan_id:first.remaining_plan.plan_id}),/过期/);
  const failed=demoModels().models;
  failed.storyboardModel.complete=async()=>{throw Object.assign(Error('离线分镜失败'),{status:400})};
  await assert.rejects(cliProject(changed,{runDir,models:failed,plan_id:plan.plan_id}),/离线分镜失败/);
  assert.deepEqual(await cliProject(input,{runDir,preview:true}),first.remaining_plan);
  const updated=await cliProject(changed,{runDir,models,plan_id:plan.plan_id});
  assert.equal(calls.script,0);
  assert.equal(calls.action,0);
  assert.equal(calls.storyboard,3);
  assert.deepEqual(updated.direction_spec,changed.direction_spec);
  assert.deepEqual(updated.storyboard_inputs[0].direction_spec,changed.direction_spec);
  assert.notEqual(updated.publication_id,first.publication_id);
  assert.equal(updated.remaining_plan.counts.run,0);
  const again=await cliProject(null,{runDir,preview:true});
  assert.deepEqual(again,updated.remaining_plan);
});

test('增量依赖对图集使用实际画风和地点覆盖，忽略 V2 不读取的参数',async t=>{
  const {cliProject}=await import('./cli-project.mjs');
  const runDir=await tempRun(t),input=await demoOutline();
  await cliProject(input,{runDir,models:demoModels().models});
  const plan=scene_atlas=>cliProject({...input,scene_atlas},{runDir,preview:true});
  assert.equal((await plan({style:'3d_animation',variant:'other',atlas_by_location:{unused:'other'}})).counts.run,0);
  const changed=await plan({style:'minimal_soft'});
  assert.deepEqual(changed.items.filter(i=>i.decision!=='reuse').map(i=>[i.node,i.decision]),
    [['atlas','run'],['storyboard','recheck']]);
  const media={scene_atlas_by_location:{classroom:'bad-atlas'}};
  const preview=await cliProject(input,{runDir,media,preview:true});
  assert.equal(preview.items.find(i=>i.node==='atlas').field,'scene_atlas.atlas_by_location');
  await assert.rejects(cliProject(input,{runDir,media,models:demoModels().models,plan_id:preview.plan_id}),/图集/);
  assert.equal((await plan({})).base_id,changed.base_id);
  const {models,calls}=demoModels();
  const result=await cliProject({...input,scene_atlas:{style:'minimal_soft'}},{runDir,models,plan_id:changed.plan_id});
  assert.equal(calls.script+calls.action,0);
  assert.equal(calls.storyboard,3);
  assert.equal(Object.keys(result.storyboard_inputs[0].atlas.image_hashes).length,4);
  assert.equal(result.remaining_plan.counts.run,0);
  assert.equal((await plan({})).counts.run,0);
});
