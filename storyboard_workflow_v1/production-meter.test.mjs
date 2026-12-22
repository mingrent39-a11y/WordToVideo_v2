import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {productionMeter} from './production-meter.mjs';

const base='https://gateway.invalid/';
async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'meter-'));
  t.after(()=>rm(root,{force:true,recursive:true}));
  const limits={inference:2,image:1,video:1,seconds:5};
  const endpoints={inference:[base+'chat'],image:[base+'images',base+'edits'],video:[base+'videos']};
  return (phase,fetchImpl)=>productionMeter({root,phase,limits,endpoints,fetchImpl});
}
const post=data=>({method:'POST',body:JSON.stringify({model:'test',...data})});

test('生产验收计量：并发、重启和超时均要占用限额，查询与下载不占用',async t=>{
  const open=await fixture(t);
  let count=0;
  const transport=async()=>{count++;throw Error('连接中断');};
  const first=open('frames',transport);
  await Promise.all(['images','edits'].map(path=>assert.rejects(first.fetch(base+path,post({})))));
  await first.close();
  assert.equal(count,1);
  const next=open('frames',async()=>Response.json({}));
  await assert.rejects(next.fetch(base+'edits',post({})),/上限/);
  assert.equal((await next.fetch(base+'download')).status,200);
  assert.deepEqual(next.rows().map(x=>x.result),['network_error']);
  await next.close();
});

test('生产验收计量：错误端点、批量生图、多种时长不一致和非提交阶段在发送前拦截',async t=>{
  const open=await fixture(t);
  let sent=0;
  const send=async()=>{sent++;return Response.json({});};
  const frames=open('frames',send);
  await assert.rejects(frames.fetch(base+'videos',post({duration:5})),/规格/);
  await assert.rejects(frames.fetch(base+'images',post({n:2})),/一个结果/);
  await assert.rejects(frames.fetch(base+'unknown',post({})),/未授权/);
  await frames.close();
  const run=open('video',send);
  for(const fields of [{duration:15},{duration:5,seconds:'6'},{duration:5,metadata:{duration:6}}])
    await assert.rejects(run.fetch(base+'videos',post(fields)),/规格/);
  assert.equal(sent,0);
  await run.fetch(base+'videos',post({duration:5,seconds:'5'}));
  await assert.rejects(run.fetch(base+'videos',post({duration:5})),/上限/);
  assert.equal(sent,1);
  await run.close();
});

test('生产验收计量：JSON 和流式用量均可回查，账本排除敏感正文',async t=>{
  const open=await fixture(t);
  const msg={content:'sensitive',usage:{total_tokens:93,other:'sensitive'}};
  const responses=[Response.json(msg),new Response('data: '+JSON.stringify(msg)+'\n\ndata: [DONE]\n',{headers:{'Content-Type':'text/event-stream'}})];
  const meter=open('outline',async()=>responses.shift());
  for(let i=0;i<2;i++){
    const res=await meter.fetch(base+'chat',post({messages:['sensitive']}));
    assert.match(await res.text(),/sensitive/);
  }
  await meter.close();
  const after=open('outline',async()=>assert.fail());
  assert.deepEqual(after.rows().map(r=>JSON.parse(r.usage)),[{total_tokens:93},{total_tokens:93}]);
  assert.ok(!JSON.stringify(after.rows()).includes('sensitive'));
  await after.close();
});
