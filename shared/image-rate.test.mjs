import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createImageRateGate} from './image-rate.mjs';
import {generateSeedreamImage} from './seedream.mjs';

const message='Rate limit reached on input-images per min: Limit 20, Used 20, Requested 1. Please try again in 6.859s.';
const limited=()=>Response.json({error:{message}},{status:429});
const png='iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAACXBIWXMAAAABAAAAAQBPJcTWAAAAGUlEQVR4nGNkYPjPQApgIUn1qIZRDUNKAwBsIAE94xryDgAAAABJRU5ErkJggg==';
function clock(){
  let time=0;
  const now=()=>time;
  const gate=createImageRateGate({now,wait:async ms=>{time+=ms}});
  return {gate,now};
}

test('首帧限流按接口建议暂停整批，后续请求按该批实际限额错开',async()=>{
  const {gate,now}=clock();
  await gate.acquire();
  assert(gate.retry(limited(),{message},0));
  await gate.acquire();
  assert.equal(now(),7109);
  await gate.acquire();
  assert.equal(now(),10109);
});

test('限流识别毫秒、秒、HTTP 日期，拒绝过长等待、欠费、普通错误及不确定的提交',async()=>{
  for(const [headers,delay] of [
    [{'retry-after':'12'},12250],[{'retry-after-ms':'3070'},3320],
    [{'retry-after':new Date(8000).toUTCString()},8250],
  ]){
    const {gate,now}=clock();
    assert(gate.retry(new Response(null,{status:429,headers}),{},0));
    await gate.acquire();
    assert.equal(now(),delay);
  }
  const {gate}=clock();
  assert(!gate.retry(new Response(null,{status:429,headers:{'retry-after':'180'}}),{},0));
  assert(!gate.retry(limited(),{code:'insufficient_quota',message},0));
  assert(!gate.retry(limited(),{message:'unknown error'},0));
  for(const status of [400,408,500,503])assert(!gate.retry({status},{message},0));
});

async function submit(t,respond,onComplete){
  const outputDir=await mkdtemp(join(tmpdir(),'frame-rate-'));
  t.after(()=>rm(outputDir,{force:true,recursive:true}));
  const {gate,now}=clock(),events=[],times=[];
  const result=await generateSeedreamImage({prompt:'第 0 秒',roles:[{image_number:1,image:'data:image/png;base64,'+png}]},{
    outputDir,model:'gpt-image-2',apiUrl:'https://example.invalid/v1/images/generations',apiKey:'offline',
    imageRateGate:gate,
    imageGuard:async()=>{
      events.push('claim');
      return {reject:()=>events.push('reject'),complete:()=>{events.push('complete');return onComplete?.();}};
    },
    fetchImpl:async(_,request)=>{
      times.push(now());
      assert.equal(request.body.get('image').type,'image/png');
      return respond(times.length);
    },
  },{dirPrefix:'image-',basename:'shot',label:'首帧'});
  return {result,events,times};
}

test('只重试被明确限流拒绝的图片请求，逐次重领回执，成功立即结束',async t=>{
  const {result,events,times}=await submit(t,i=>i===1?limited():Response.json({data:[{b64_json:png}]}));
  assert.equal(result.status,'succeeded',result.issue);
  assert.deepEqual(events,['claim','reject','claim','complete']);
  assert.deepEqual(times,[0,7109]);
});

test('连续限流有上限，等待后提交结果未知时不重发、不释放占位',async t=>{
  const refused=await submit(t,limited);
  assert.equal(refused.result.status,'failed');
  assert.equal(refused.times.length,5);
  assert.equal(refused.events.at(-1),'reject');
  const lost=await submit(t,i=>{if(i===1)return limited();throw new Error('连接中断')});
  assert.equal(lost.result.status,'unknown');
  assert.deepEqual(lost.events,['claim','reject','claim']);
});

function connectionError(code,message=code) {
  return new TypeError('fetch failed',{cause:Object.assign(Error(message),{code})});
}
test('TLS 握手前断开才释放占位，最多重连两次，每次重新限流和登记',async t=>{
  const tls=connectionError('ECONNRESET','Client network socket disconnected before secure TLS connection was established');
  const recovered=await submit(t,i=>{
    if(i<3)throw tls;
    return Response.json({data:[{b64_json:png}]});
  });
  assert.equal(recovered.result.status,'succeeded',recovered.result.issue);
  assert.deepEqual(recovered.events,['claim','reject','claim','reject','claim','complete']);
  const refused=await submit(t,()=>{throw connectionError('ECONNREFUSED')});
  assert.equal(refused.result.status,'failed');
  assert.match(refused.result.issue,/未提交请求/);
  assert.deepEqual(refused.events,['claim','reject','claim','reject','claim','reject']);
});
test('普通断开、响应超时、取消、HTTP 408 和 5xx 均保持未决，不能重发',async t=>{
  for(const error of [connectionError('UND_ERR_SOCKET','other side closed'),connectionError('ECONNRESET'),
    connectionError('UND_ERR_HEADERS_TIMEOUT'),Object.assign(connectionError('EAI_AGAIN'),{name:'AbortError'}),
    Object.assign(connectionError('ECONNREFUSED'),{name:'TimeoutError'}),408,500,503]) {
    const {result,events}=await submit(t,()=>{
      if(typeof error==='number')return new Response('',{status:error});
      throw error;
    });
    assert.equal(result.status,'unknown');
    assert.match(result.issue,/停止自动重发/);
    assert.deepEqual(events,['claim']);
  }
});
test('成功响应损坏不重发，回执写入失败时保留已解码候选图',async t=>{
  const lost=await submit(t,()=>new Response('{"data":[{"b64_json":'));
  assert.equal(lost.result.stage,'read_result');
  assert.equal(lost.result.status,'unknown');
  assert.deepEqual(lost.events,['claim']);
  const saved=await submit(t,()=>Response.json({data:[{b64_json:png}]}),()=>{throw Error('回执库不可写');});
  assert.equal(saved.result.status,'unknown');
  assert.deepEqual(saved.events,['claim','complete']);
  const {readFile}=await import('node:fs/promises');
  assert.equal((await readFile(saved.result.candidate_image)).toString('base64'),png);
});
