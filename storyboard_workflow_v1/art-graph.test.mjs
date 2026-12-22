import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {planArtAssets} from '../art_asset_node_v1/node.mjs';
import {artScheduler} from './art-graph.mjs';
import {runArtStage} from './visual-stages.mjs';
import {jobCheckpoint} from './state/checkpointer.mjs';

const input=JSON.parse(await readFile(new URL('../art_asset_node_v1/input.example.json',import.meta.url)));
const answer=({characters,props})=>({
  characters:characters.map(({id})=>({id,fixed_appearance:'衬衫',side_and_back_details:'交叉背带'})),
  props:props.map(({id,name})=>({id,name,fixed_appearance:'纸质',view_details:{front:'正面',side:'侧面',back:'背面'}})),
});
const truncate=()=>{throw Object.assign(Error('响应截断'),{code:'ART_PLAN_TRUNCATED'});};

test('断点续跑：美术规划回放截断、拆批与纠错结果，只补发明确被拒绝的批次',async t=>{
  const runDir=await mkdtemp(join(tmpdir(),'art-planner-'));
  t.after(()=>rm(runDir,{recursive:true,force:true}));
  const calls=[];
  const execute=(model='v1')=>runArtStage(input.art_input,{artConfig:{
    textModel:model,plannerModel:{complete:req=>{
      calls.push(req);
      if(calls.length===1)truncate();
      if(calls.length===2)return '{';
      if(calls.length===4)throw Object.assign(Error('规划模型 HTTP 429'),{http_status:429});
      return answer(req.input);
    }},
    seedreamFn:async()=>({status:'failed',issue:'仅验证规划'}),
  }},{runDir,checkpoint:jobCheckpoint(runDir,'same-job')});
  const first=await execute();
  assert.equal(first.error?.code,'RATE_LIMITED',first.issue);
  assert.match(calls[2].feedback,/JSON/);
  assert.equal(calls.length,4);
  assert.ok((await execute()).asset_plan);
  assert.equal(calls.length,5);
  assert.deepEqual(calls[3],calls[4]);
  await execute();
  assert.equal(calls.length,5);
  await execute('v2');
  assert.equal(calls.length,6);
});

test('断点续跑：美术规划回执不明时换线程仍不得重发，显式重启才放行',async t=>{
  const runDir=await mkdtemp(join(tmpdir(),'art-unknown-'));
  t.after(()=>rm(runDir,{recursive:true,force:true}));
  let calls=0;
  const execute=(id,restart=false)=>runArtStage(input.art_input,{artConfig:{
    plannerModel:{complete:()=>{calls++;throw Error('模拟规划回执丢失');}},
  }},{runDir,checkpoint:jobCheckpoint(runDir,id),restart});
  for(const id of ['first','second'])assert.equal((await execute(id)).error.code,'SUBMISSION_UNKNOWN');
  assert.equal(calls,1);
  assert.equal((await execute('third',true)).error.code,'SUBMISSION_UNKNOWN');
  assert.equal(calls,2);
});

test('美术规划图按校验结果纠错、拆批，紧凑请求不带上一批反馈',async()=>{
  const calls=[],events=[];
  const result=await planArtAssets(input,{artScheduler,onProgress:e=>events.push(e),plannerModel:{complete:req=>{
    calls.push(req);
    if(calls.length<=2)return '{';
    if(calls.length===3)return {characters:[],props:[]};
    return answer(req.input);
  }}});
  assert.equal(calls.length,5);
  assert.match(calls[1].feedback,/JSON/);
  assert.ok(!calls[2].feedback && !calls[2].previous);
  assert.match(calls[3].feedback,/遗漏/);
  assert.ok(calls[3].previous);
  assert.ok(!calls[4].feedback && !calls[4].previous);
  assert.deepEqual(events.filter(e=>e.type==='art_plan_batch').map(e=>e.compact),[false,true,true]);
  assert.deepEqual(result.characters.map(r=>r.id),input.art_input.characters.map(r=>r.id));
  assert.deepEqual(result.props.map(r=>r.id),input.art_input.props.map(r=>r.id));
});

test('美术规划图单项压缩后仍截断时停止，语义校验失败最多两轮',async()=>{
  const single={art_input:{...input.art_input,characters:input.art_input.characters.slice(0,1),props:[]}};
  for(const failure of [truncate,()=>({characters:[],props:[]})]){
    let calls=0;
    await assert.rejects(planArtAssets(single,{artScheduler,plannerModel:{complete:()=>{calls++;return failure();}}}),
      failure===truncate?/仍被截断/:/未通过校验/);
    assert.equal(calls,2);
  }
});

test('美术规划图最多同时三批，某批失败时等待同组结束并停止后续批次',async()=>{
  const many={art_input:{...input.art_input,characters:Array.from({length:10},(_,n)=>({...input.art_input.characters[0],id:'c'+n}))}};
  let sent=0,active=0,peak=0;
  await assert.rejects(planArtAssets(many,{artScheduler,plannerModel:{complete:async({input})=>{
    sent++;
    peak=Math.max(peak,++active);
    await delay(input.characters[0]?.id==='c0'?1:15);
    active--;
    if(input.characters[0]?.id==='c0')throw Error('模拟未收到回执');
    return answer(input);
  }}}),/未收到回执/);
  assert.equal(sent,3);
  assert.equal(peak,3);
  assert.equal(active,0);
});

for(const imageConcurrency of [1,2])test('美术资产图并发 '+imageConcurrency+'，失败隔离、跳过环境道具，续跑只生成缺失项',async t=>{
  const runDir=await mkdtemp(join(tmpdir(),'art-graph-'));
  t.after(()=>rm(runDir,{recursive:true,force:true}));
  const art=structuredClone(input.art_input);
  Object.assign(art.props[1],{placement:'in_scene',needs_reference_image:false});
  let active=0,peak=0,plans=0;
  const sent=[];
  const execute=()=>runArtStage(art,{artConfig:{
    imageConcurrency,
    plannerModel:{complete:({input})=>{plans++;return answer(input);}},
    async seedreamFn(plan,settings,{basename}){
      sent.push(basename);
      peak=Math.max(peak,++active);
      await delay(5);
      active--;
      if(basename==='cat_drawing' && sent.length<=3)return {status:'failed',issue:'拒绝'};
      const file_path=join(settings.outputDir,basename+'.png');
      await writeFile(file_path,'mock');
      return {status:'succeeded',file_path};
    },
  }},{runDir});
  const first=await execute();
  assert.equal(peak,imageConcurrency);
  assert.equal(first.status,'partial');
  assert.equal(first.props[1].status,'skipped');
  assert.deepEqual(first.characters.map(c=>c.id),art.characters.map(c=>c.id));
  const second=await execute();
  assert.equal(second.status,'succeeded');
  assert.equal(second.summary.reused_images,2);
  assert.equal(second.summary.total_api_calls,1);
  assert.equal(sent.length,4);
  assert.equal(sent.at(-1),'cat_drawing');
  assert.equal(plans,1);
});
