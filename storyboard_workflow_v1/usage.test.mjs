import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createChatJsonModel} from './gateway.mjs';
import {guardedModel} from './state/model-calls.mjs';
import {priceCall,readPricing} from './state/pricing.mjs';
import {usageReport,withCostTracking} from './state/usage.mjs';
import {readModelJson,recordModelUsage,trackRequest,trackVideoTransport,withUsageNode} from '../shared/model-usage.mjs';
import './ui/usage.js';

const pricing={currency:'CNY',models:{alpha:{input_per_million:3,output_per_million:6},
  picture:{per_image:0.4},movie:{per_second:0.85}}};
const text={kind:'text',model:'alpha'};
const content='DO-NOT-SAVE-USER-CONTENT';
const tokens={prompt_tokens:1000,completion_tokens:500};
const sample={usage:tokens,choices:[{message:{content:'{"good":true}'},finish_reason:'stop'}]};
async function folder(t) {
  const root=await mkdtemp(join(tmpdir(),'wtv-usage-'));
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:5}));
  return root;
}
const metered=(root,run,options={})=>withCostTracking(root,{pricing,job:'test-job',node:'script',...options},run);
async function json(row,payload) {
  const resp=await trackRequest(row,()=>Response.json(payload));
  return readModelJson(resp);
}
const model=(fetchImpl,extra={})=>createChatJsonModel({key:'sk-placeholder-private',model:'alpha',endpoint:'https://example.invalid',
  fetchImpl,...extra});

test('计价配置校验、显式零元、未知币种、按模型匹配和不完整 token',async t=>{
  const root=await folder(t);
  const file=join(root,'pricing.json');
  await writeFile(file,'\ufeff'+JSON.stringify(pricing));
  assert.deepEqual(readPricing(file),pricing);
  for(const invalid of [{},{currency:'rmb',models:{}},{currency:'EUR',models:{a:{per_call:2}}},
    {currency:'CNY',models:{a:{per_image:-0.1}}},{currency:'USD',models:null}]) {
    await writeFile(file,JSON.stringify(invalid));
    assert.match(readPricing(file).warning,/计价表/);
  }
  assert.equal(priceCall(text,sample,pricing).amount,0.006);
  assert.equal(priceCall(text,{usage:{input_tokens:1000,output_tokens:500}},pricing).amount,0.006);
  assert.equal(priceCall(text,{usage:{cost:0,currency:'GBP'}},pricing).source,'reported');
  assert.equal(priceCall(text,{usage:{cost:'0.003'}},{...pricing,reported_currency:'EUR'}).amount,0.003);
  assert.equal(priceCall(text,{usage:{cost_usd:'0.2',...tokens}},pricing).currency,'USD');
  for(const data of [{cost:8},{usage:{cost:0.1,currency:'积分'}},{usage:{total_tokens:700}},
    {usage:{prompt_tokens:-1,completion_tokens:0}},{cost:'not-a-number',currency:'CNY'}])
    assert.equal(priceCall(text,data,pricing).amount,null);
  assert.equal(priceCall({...text,model:'another'},sample,pricing).source,'unknown');
  assert.equal(priceCall({kind:'video',model:'movie',seconds:5},{data:{status:'failed'}},pricing).amount,null);
});

test('真实聊天适配器只记录网络调用，跳过缓存，账本不保留密钥或请求正文',async t=>{
  const root=await folder(t);
  assert.equal(usageReport(root).total.calls,0);
  assert.deepEqual(await readdir(root),[]);
  const store=new Map();
  let network=0;
  const client=guardedModel(model((_url,options)=>{
    network++;
    assert.match(options.body,/DO-NOT-SAVE/);
    return Response.json(sample);
  }),{read:k=>store.get(k),claim:(k,prev,row)=>{store.set(k,row);return true;},write:(k,v)=>store.set(k,v)},'cached');
  const args={system:'private-prompt',input:content};
  await metered(root,async()=>{
    assert.equal(await client.complete(args),'{"good":true}');
    assert.equal(await client.complete(args),'{"good":true}');
  });
  const {total,calls}=usageReport(root);
  assert.equal(network,1);
  assert.equal(total.calls,1);
  assert.equal(total.total_tokens,1500);
  assert.equal(calls[0].node,'script');
  assert.equal(calls[0].source,'estimated');
  assert.equal(total.money.CNY.estimated,0.006);
  assert.doesNotMatch((await readFile(join(root,'usage.sqlite'))).toString('latin1'),
    /placeholder-private|DO-NOT-SAVE|private-prompt|example\.invalid|Authorization|good/);
});

test('SSE 文本和视觉调用保留用量尾帧、分开发来的费用，流中断不会静默当作正常完成',async t=>{
  const root=await folder(t);
  const stream=events=>new Response(events.map(e=>'data: '+(typeof e==='string'?e:JSON.stringify(e))+'\n\n').join(''),
    {headers:{'content-type':'text/event-stream'}});
  const call=events=>model(()=>stream(events),{stream:true}).complete({system:'test',content:[{type:'image_url',image_url:{url:'data:,...'}}]});
  const tokenEvent={choices:[],usage:tokens};
  await metered(root,async()=>{
    assert.equal(await call([{choices:[{delta:{content:'ok'},finish_reason:'stop'}]},tokenEvent,
      {choices:[],cost_usd:0.014},'[DONE]']),'ok');
    await assert.rejects(call([tokenEvent]),/提前中断/);
    await assert.rejects(call(['malformed']),/无效/);
  });
  const {calls,total,groups}=usageReport(root);
  assert.equal(calls.length,3);
  assert.equal(groups[0].kind,'vision');
  assert.equal(total.total_tokens,3000);
  assert.equal(total.errors,2);
  assert.equal(total.pending,0);
  assert.equal(total.unpriced,2);
  assert.equal(total.money.USD.reported,0.014);
  assert.equal(calls.filter(r=>r.status==='incomplete').length,2);
});

test('HTTP、传输、中断与解析异常逐次记账，错误回执金额只结算一次',async t=>{
  const root=await folder(t);
  const request=f=>model(f).complete({input:content});
  await metered(root,async()=>{
    await assert.rejects(request(()=>Response.json({error:{message:'try later'},usage:{cost:0.2,currency:'CNY'}},{status:503})),/503/);
    await assert.rejects(request(()=>{throw Error('network');}));
    await assert.rejects(request(()=>new Response('invalid')));
    assert.equal(await request(()=>Response.json(sample)),'{"good":true}');
    const response=await trackRequest(text,()=>Response.json({}));
    assert.equal(usageReport(root).total.pending,1);
    recordModelUsage(response,sample);
    recordModelUsage(response,sample);
  });
  const {total,calls}=usageReport(root);
  assert.equal(total.calls,5);
  assert.equal(total.errors,3);
  assert.equal(total.received,2);
  assert.equal(total.money.CNY.reported,0.2);
  assert.equal(total.money.CNY.estimated,0.012);
  assert.equal(calls.find(c=>c.status==='http_error').http_status,503);
  assert.deepEqual(calls.map(r=>r.status).sort(),['http_error','incomplete','received','received','transport_error']);
});

test('并行作用域隔离项目、节点和任务，分页只裁剪明细，回放按币种单列',async t=>{
  const a=await folder(t),b=await folder(t);
  await Promise.all([
    metered(a,()=>Promise.all([
      withUsageNode('art',async()=>{await delay(5);await json({kind:'image',model:'picture'},{data:[{url:'x'},{b64_json:'x'}]});}),
      withUsageNode('action',()=>json(text,{usage:{...tokens,cost_usd:1.54}})),
    ])),
    metered(a,()=>json(text,{usage:{...tokens,cost:4.2,currency:'CNY'}}),{job:'replay',replay:true}),
    metered(b,()=>json(text,sample),{node:'keyframe'}),
  ]);
  const page=usageReport(a,{limit:1,offset:1});
  assert.equal(page.calls.length,1);
  assert.equal(page.total.calls,3);
  assert.equal(page.total.images,2);
  assert.equal(page.total.money.CNY.reference,4.2);
  assert.equal(page.total.money.CNY.reported,0);
  assert.equal(page.total.money.CNY.estimated,0.8);
  assert.equal(page.total.money.USD.reported,1.54);
  assert.equal(page.groups.find(g=>g.node==='art').images,2);
  assert.equal(usageReport(a,{job:'replay'}).total.replays,1);
  assert.equal(usageReport(a,{job:'missing'}).total.calls,0);
  assert.equal(usageReport(b).groups[0].node,'keyframe');
  assert.equal(usageReport(b).total.calls,1);
});

test('视频提交与多次轮询跨任务关联，实报替换估算，下载和重查不增加次数',async t=>{
  const root=await folder(t);
  const info={task:'internal-task',model:'movie',seconds:5};
  const client={async transport(_url,{method}) {
    return {status:200,body:method==='POST'?{task_id:'remote-task'}:{usage:{total_tokens:4500,cost:3.1,currency:'CNY'}}};
  }};
  await metered(root,async()=>{
    const submit={...client};
    trackVideoTransport(submit,info);
    await submit.transport('',{method:'POST'});
  },{node:'seedance'});
  assert.equal(usageReport(root).total.money.CNY.estimated,4.25);
  await metered(root,async()=>{
    trackVideoTransport(client,info);
    await client.transport('',{method:'GET'});
    await client.transport('',{method:'GET'});
  },{job:'new-job',node:'seedance'});
  const report=usageReport(root);
  assert.equal(report.total.calls,1);
  assert.equal(report.total.total_tokens,4500);
  assert.equal(report.total.seconds,5);
  assert.deepEqual(report.total.money.CNY,{reported:3.1,estimated:0,reference:0});
  assert.equal(report.calls[0].job,'test-job');
  assert.doesNotMatch(JSON.stringify(report),/internal-task|remote-task/);
});

test('未知模型标识脱敏，价格加载错误可见，界面安全呈现异常内容',async t=>{
  const root=await folder(t);
  await metered(root,()=>json({kind:'text',model:'sk-not-a-model'},sample),
    {pricing:{models:{},warning:'invalid'},job:'http://untrusted',node:'<script>'});
  const report=usageReport(root);
  assert.match(report.warning,/计价表/);
  assert.doesNotMatch(JSON.stringify(report),/not-a-model|untrusted|<script>/);
  report.groups[0].model='<img onerror=alert(1)>';
  const panel=globalThis.workflowUsage.usageHtml(report,'test-session');
  assert.match(panel,/&lt;img/);
  assert.doesNotMatch(panel,/<img/);
  assert.match(panel,/未知/);
});

test('只读计量失败时保留业务响应并明确警示，不触发任何模型重试',async t=>{
  const root=await folder(t);
  await writeFile(join(root,'usage.sqlite'),'unavailable ledger');
  let sent=0;
  const result=await metered(root,()=>model(()=>{sent++;return Response.json(sample);}).complete({input:content}));
  assert.equal(result,'{"good":true}');
  assert.equal(sent,1);
  assert.match(usageReport(root).warning,/可能未记账/);
});
