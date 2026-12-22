import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

const html = await readFile(new URL('./ui/index.html', import.meta.url), 'utf8');
const flow = html.slice(html.indexOf('async function runSeedanceShots('), html.indexOf('function runSeedanceShot('));
const review = await readFile(new URL('./ui/frame-review.js', import.meta.url), 'utf8');

async function harness(decision, broken = false, recovery, durable = false) {
  const seen = [], pages = [], images = [], errors = [];
  const state = {session:{session_id:'sample'},latestTurn:{stage:'confirmed'},nodeErrors:{}};
  const buttons = {};
  const dialog = {
    querySelector: key => buttons[key] ??= { replaceChildren(){}, append(){}, contains: img=>images.includes(img) },
    showModal() { this.open = true; },
    addEventListener(type, fn) {
      assert.equal(type,'close');
      setImmediate(() => {
        assert.equal(buttons['[value="approve"]'].disabled,broken || Boolean(recovery && !recovery.remote_id));
        this.open=false;
        this.returnValue=decision;
        fn();
      });
    },
  };
  const document = { getElementById:()=>dialog, createElement(tag) {
    if(tag!=='img') return {style:{},append(){},setAttribute(){}};
    const img={decode:async()=>{if(broken) throw Error('broken')}};
    images.push(img);
    return img;
  }};
  const run = runInNewContext(review+'\n'+flow+'\nrunSeedanceShots', {
    document, state, URLSearchParams, crypto, mediaUrl:path=>'/api/media?path='+path,
    renderStages(){},switchView:key=>pages.push(key),showError:e=>errors.push(e),
    async requestJson(path,options) {
      if (path.startsWith('/api/node/status')) return {status:'completed',result:{results:[]}};
      const body = JSON.parse(options.body);
      seen.push(body);
      if (!body.dry_run) return {job_id:'fake'};
      return { review_id:'current', ...(durable && {review:{status:'waiting'}}), shots: [
        {shot_id:'A',recovery,first_frame:'A.png',last_frame:'B.png',mode:'continuous',request_parameters:{duration:5}},
        {shot_id:'B',first_frame:'B.png',mode:'cut',request_parameters:{duration:8}},
      ] };
    },
  });
  await run(['A','B'],durable?{resumeReviewId:'current'}:{});
  assert.deepEqual(errors,[]);
  assert.equal(state.chainRunning,false);
  assert.equal(seen[0].dry_run,true);
  assert.deepEqual(images.map(item=>item.alt),['A 首帧','A 尾帧','B 首帧']);
  return {seen,pages};
}

test('取消、返回首帧或图片加载失败均不创建视频任务',async()=>{
  assert.equal((await harness('cancel')).seen.length,1);
  const revise=await harness('revise');
  assert.deepEqual(revise.pages,['keyframe']);
  assert.equal(revise.seen.length,1);
  assert.equal((await harness('approve',true)).seen.length,1);
});
test('人工通过后提交同一批次及已确认的审核版本',async()=>{
  const {seen}=await harness('approve');
  assert.equal(seen.length,2);
  assert.equal(seen[1].approved_review_id,'current');
  assert.deepEqual(seen[1].shot_ids,seen[0].shot_ids);
});

test('断点续跑：视频回执未知时禁用通过，已绑定任务仍需要审核',async()=>{
  assert.equal((await harness('approve',false,{id:'lost'})).seen.length,1);
  const known={id:'known',remote_id:'original'};
  assert.equal((await harness('cancel',false,known)).seen.length,1);
  assert.equal((await harness('approve',false,known)).seen.length,2);
});

test('状态管理按项目只读加载，显示版本、依赖、恢复条件和付费回执', async () => {
  const script=await readFile(new URL('./ui/dashboard.js',import.meta.url),'utf8');
  const calls=[], controls={};
  const document={getElementById(id) {
    assert.ok(html.includes('id="'+id+'"'));
    return controls[id]??={showModal(){},addEventListener(type,fn){this[type]=fn;},querySelector(){return {focus(){}};}};
  }};
  const state={session:null};
  const requestJson=async (...args)=>{
    calls.push(args);
    return {head:'p1',nodes:[{id:'keyframe',issues:[],items:[{version:3,slot_id:'keyframe/A',revision_id:'R',entities:['A'],
      issue:'参考图 <更新>',dependencies:[{source_key:'camera_setup/A',mode:'current',purpose:'generation',selector:'image',observed:1,active:2}]}]},
      {id:'camera_setup',issues:[],items:[{version:2,slot_id:'camera_setup/A',revision_id:'Cam',entities:['A'],dependencies:[]}]}],
      tasks:[{node:'pipeline',status:'failed',blocked:'缺少检查点'}],
      requests:[{node:'seedance',shot_id:'A',id:'local'},{node:'seedance',shot_id:'B',id:'other',remote_id:'remote'}]};
  };
  runInNewContext(html.match(/function escapeHtml.*$/m)[0]+'\n'+script,{document,state,requestJson});
  controls.openDashboard.onclick();
  const body=controls.dashboardBody;
  assert.match(body.innerHTML,/请先打开项目/);
  state.session={session_id:'demo'};
  await controls.refreshDashboard.onclick();
  assert.match(body.innerHTML,/v3.*&lt;更新&gt;.*引用 v1 · 当前 v2/s);
  let focused=false;
  const row={dataset:{slot:'camera_setup/A',problem:'false'},focus(){focused=true;}};
  body.querySelectorAll=()=>[row];
  body.click({target:{closest:()=>({dataset:{jump:'camera_setup/A'}})}});
  assert.ok(focused);
  assert.match(body.innerHTML,/下游引用 · 1.*data-jump="keyframe\/A"/s);
  const controlsBySelector={'[data-query]':{value:'missing'},'[data-issues]':{},'[data-none]':{}};
  body.querySelector=key=>controlsBySelector[key]??{focus(){}};
  body.input();
  assert.equal(row.hidden,true);
  controlsBySelector['[data-query]'].value='Cam';
  body.input();
  assert.equal(row.hidden,false);
  const tab=section=>body.click({target:{closest:()=>({dataset:{section}})}});
  tab(1);
  assert.match(body.innerHTML,/暂停恢复.*缺少检查点/s);
  tab(2);
  assert.match(body.innerHTML,/待核对.*待续查.*remote/s);
  assert.deepEqual(calls,[['/api/session/dashboard?session_id=demo']]);
});

test('已恢复的审核通过原中断取消或退回，没有视频提交',async()=>{
  for(const decision of ['cancel','revise']){
    const {seen}=await harness(decision,false,null,true);
    assert.equal(seen[0].resume_review_id,'current');
    assert.deepEqual(seen[1],{session_id:'sample',review_id:'current',decision});
    assert.equal(seen.length,2);
  }
});

test('增量计划预览遇到更新先重新确认，按计划补跑后只打开 B 的生成前参考图审核',async()=>{
  const script=await readFile(new URL('./ui/incremental.js',import.meta.url),'utf8');
  const controls={},runs=[],reviews=[];
  const element=()=>({append(){},replaceChildren(){},showModal(){this.open=true;},close(){this.open=false;this.onclose?.();}});
  const $=id=>{
    assert.ok(html.includes('id="'+id+'"'));
    return controls[id]??=element();
  };
  let version=1;
  const state={session:{session_id:'demo',turn_count:3},latestTurn:{stage:'confirmed'}};
  runInNewContext(script,{$,state,executionLabels:{keyframe:'首帧'},document:{createElement:element},
    execution:{needsReview:()=>false},workbench:{sceneOptions:()=>({}),matchingAtlas:()=>false},
    async requestJson(path,options){
      assert.equal(path,'/api/pipeline/plan');
      assert.equal(JSON.parse(options.body).include_visual,true);
      const review=version===3;
      return {session_id:'demo',plan_id:'plan-'+version,base_id:'base-'+version,include_visual:true,
        history_count:0,counts:{run:review?0:1,review:review?1:0},review_shot_ids:review?['B']:[],
        estimate:{generation_calls:review?0:1,video_submissions:review?1:0,video_resumes:0},
        items:[{node:review?'seedance':'keyframe',shot_id:'B',decision:review?'review':'run',reason:'输入已变化'}]};
    },
    async runWorkflow(_,options){runs.push(options.plan.plan_id);version=3;return {status:'completed'};},
    async runSeedanceShots(ids){reviews.push(...ids);},
  });
  await controls.dashboardIncrement.onclick();
  version=2;
  await controls.applyIncrement.onclick();
  assert.match(controls.incrementHint.textContent,/重新确认/);
  assert.deepEqual(runs,[]);
  await controls.applyIncrement.onclick();
  assert.deepEqual(runs,['plan-2']);
  assert.deepEqual(reviews,[]);
  assert.equal(controls.applyIncrement.textContent,'审核参考图（1 镜）');
  assert.match(controls.incrementHint.textContent,/参考图，通过后才会提交视频生成/);
  await controls.applyIncrement.onclick();
  assert.deepEqual(reviews,['B']);
});
