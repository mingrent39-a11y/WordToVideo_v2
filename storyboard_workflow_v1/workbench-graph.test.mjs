import test from 'node:test';
import {childReady} from './test-support/child-ready.mjs';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {runInNewContext} from 'node:vm';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {demoOutline} from './demo-fixture.mjs';
import {turns} from '../outline_node_v2/demo.mjs';
import {createDirectorTools} from './director-tools.mjs';

// 只替换服务进程的网关。真实 HTTP、图、版本库、图集和裁剪仍然执行。
const offline = `
  import {registerHooks} from 'node:module';
  import {once} from 'node:events';
  import {demoModels} from './demo-fixture.mjs';
  const {models,calls} = demoModels();
  import {mock} from '../outline_node_v2/demo.mjs';
  import {execFileSync} from 'node:child_process';
  models.outlineUpdaterModel=mock;
  models.outlineGuideModel=mock;
  globalThis.fetch = async (url,{method}) => {
    if(!process.env.TEST_DIALOGUE || !String(url).startsWith('https://offline-video.invalid/')) throw Error('offline only');
    if(method==='POST'){
      calls.video=(calls.video??0)+1;
      return Response.json({task_id:'demo-clip'});
    }
    const clip=execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=blue:s=320x180:d=0.5','-c:v','libx264',
      '-movflags','frag_keyframe+empty_moov','-f','mp4','-']);
    return new Response(clip,{headers:{'content-type':'video/mp4'}});
  };
  const script = models.scriptModel.complete;
  let writers=0;
  models.scriptModel.complete = async ({system,input}) => {
    if(input?.editable && globalThis.repairConflict){
      calls.repair=(calls.repair??0)+1;
      if(process.env.MULTI_SCENE && input.scene_id==='scene_002')
        return {status:'repaired',reason:'调整走位',edits:[{id:'line_0',description:'John 在第二排课桌旁收起记录本。'}]};
      return {status:'needs_input',reason:'请确认人物的入口位置',edits:[]};
    }
    await new Promise(resolve=>setTimeout(resolve,250));
    if(process.env.TEST_RECOVERY){
      writers++;
      if(writers===1)throw Object.assign(Error('临时不可用'),{status:503});
      if(writers===2)return 'bad json';
      if(!system.includes('校验信息'))throw Error('没有提供反馈');
    }
    const output=await script();
    if(process.env.MULTI_SCENE) {
      output.scene_002={...output.scene_001,script:output.scene_001.script.replace('the matter','next').replace('worried','thinking')};
      output.scene_003={...output.scene_001,script:output.scene_001.script.replace('the matter','next').replace('worried','thinking')};
    }
    return output;
  };
  import {copyFile} from 'node:fs/promises';
  const vision = models.cameraVision;
  const actions = models.actionModel.complete;
  const storyboard = models.storyboardModel.complete;
  models.storyboardModel.complete = args => {
    if(!globalThis.repairConflict)return storyboard(args);
    calls.storyboard++;
    if(args.kind==='profile')return {layout:'教室',available:[],unconfirmed:['入口'],unavailable:[]};
    return {status:'needs_input',issues:['底图没有可用通道'],shots:[]};
  };
  models.actionModel.complete = args => {
    if(process.env.TEST_RECOVERY && !args.system.includes('校验信息'))return [];
    return actions(args);
  };
  models.cameraVision = async (...args) => {
    if (globalThis.cameraFault==='camera') throw Object.assign(Error('模拟机位请求被拒绝'),{status:400});
    if (globalThis.cameraFault==='camera-lost') {
      calls.vision++;
      throw Object.assign(Error('模拟机位请求丢失回执'),{name:'TimeoutError'});
    }
    return vision(...args);
  };
  const art = models.artAssetsFn;
  models.artAssetsFn = async (input,{outputDir,targetAsset}) => {
    if (globalThis.failArt) throw Error('模拟美术失败');
    const image=outputDir+'/reference.png';
    await copyFile('../scene_atlas_node_v2/library/images/教室+3d动漫风/01-正面.png',image);
    const assets=(items,kind)=>items.filter(item=>!targetAsset ||
      targetAsset.kind===kind && targetAsset.id===item.id).map(item=>({...item,status:'succeeded',image}));
    return {...await art(input),asset_plan:input.art_input,
      characters:assets(input.art_input.characters,'character'),props:assets(input.art_input.props,'prop')};
  };
  if(process.env.MULTI_SCENE){
    const action=models.actionModel.complete;
    models.actionModel.complete=({input})=>{
      const rows=action({input:{scene_001:input.scene_001??input.scene_002??input.scene_003}});
      if(input.scene_002?.script.includes('第二排课桌旁'))rows[0].action='John 在第二排课桌旁。'+rows[0].action;
      return rows;
    };
    let board;
    models.storyboardModel.complete=args=>{
      if(globalThis.failScene)throw Error('模拟本场分镜失败');
      if(args.stage===0) board=demoModels().models.storyboardModel;
      calls.storyboard++;
      const scene=JSON.stringify(args.content).match(/scene_00[123]/)?.[0] ?? 'scene_001';
      if(globalThis.repairConflict){
        if(args.kind==='profile')return {layout:'教室',available:['课桌'],unconfirmed:[],unavailable:[]};
        if(args.kind==='review_candidate')return {status:'ready',reason:'走位可行'};
        if(scene==='scene_002' && args.stage===0 && !JSON.stringify(args.content).includes('第二排课桌旁'))
          return {status:'needs_input',issues:['底图没有可用通道'],shots:[]};
      }
      return board.complete(args).replaceAll('scene_001',scene);
    };
  }
  globalThis.models = models;
  const decisions=[];
  globalThis.directorModel={model:'offline-test',complete:async ({input})=>{
    calls.director=(calls.director??0)+1;
    const result=decisions.shift();
    if(!result)throw Error('意外的模型调用');
    if(result.hold)return new Promise(()=>{});
    if(result.expected_count!==undefined && input.project.counts.shots!==result.expected_count)
      throw Error('导演读取到旧的分镜表');
    if(result.expected_reply && input.messages.at(-1)?.text!==result.expected_reply)
      throw Error('导演没有收到最新反馈');
    if(result.expected_scenes!==undefined && input.project.counts.scenes!==result.expected_scenes)
      throw Error('导演没有重新读取当前剧本');
    const {expected_count,expected_reply,expected_scenes,...decision}=result;
    return JSON.stringify(decision);
  }};
  process.on('message',message=>{
    if(message.decisions)decisions.push(...message.decisions);
    process.send(calls);
  });
  registerHooks({resolve(url,context,next){
    if (url === './gateway.mjs' && context.parentURL.endsWith('/server.mjs')) return {
      shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(
      'export function createSceneImageModels(){throw Error("本离线测试不允许生成场景图")}; '+
      'export function createDirectorModel(){return globalThis.directorModel}; export function inspectWorkflowConfig(){return {}}; export function createWorkflowModels(_,config){globalThis.repairConflict=config?.fault==="repair";globalThis.failScene=config?.fault==="scene";globalThis.failArt=config?.fault==="art";globalThis.cameraFault=config?.fault;return {...globalThis.models,artConfig:{apiKey:"mock"},keyframeConfig:{apiKey:"mock"}}}')
    };
    return next(url,context);
  }});
  const {server}=await import('./server.mjs');
  if (!server.listening) await once(server,'listening');
  process.send(server.address().port);
`;

async function fixture(t,multi=false,previous,dialogue=false,recovery=false) {
  const root=await mkdtemp(join(tmpdir(),'wtv-continuation-'));
  const sid='outline-0000aabb';
  const input=await demoOutline();
  await mkdir(join(root,sid));
  if(previous) await writeFile(join(root,sid,'workspace_state.json'),JSON.stringify({
    turn_count:5,workflow_job:previous,
  }));
  if(!dialogue)await writeFile(join(root,sid,'session.json'),JSON.stringify({
    session_id:sid, turn_count:5, stage:'confirmed', node_state:{}, draft_outline:input.outline,
    last_result:{script_input:input.script_input,direction_spec:input.direction_spec},
  }));
  const launch=()=>spawn(process.execPath,['--input-type=module','--eval',offline],{
    cwd:import.meta.dirname, stdio:['ignore','ignore','inherit','ipc'],
    env:{...process.env,TEST_RECOVERY:recovery?'1':'',TEST_DIALOGUE:dialogue?'1':'',SEEDANCE_API_KEY:'offline',SEEDANCE_PROTOCOL:'newapi_video',
      SEEDANCE_ENDPOINT:'https://offline-video.invalid/tasks',SEEDANCE_STATUS_ENDPOINT_TEMPLATE:'https://offline-video.invalid/{task_id}',
      SEEDANCE_TRANSCODE_DELIVERY:'false',MULTI_SCENE:multi?'1':'',WORKFLOW_PORT:'0',WORKFLOW_RUN_DIR:root,AGENT_NODE_LOG_DISABLE:'1',
      LANGSMITH_TRACING:'false',LANGCHAIN_TRACING_V2:'false'},
  });
  let child=launch(),port;
  async function stop(){
    if (child.exitCode===null && !child.signalCode) {
      const exit=once(child,'exit');
      child.kill();
      await exit;
    }
  }
  t.after(async()=>{
    await stop();
    await rm(root,{recursive:true,force:true});
  });
  const listen=async()=>{
    port=await childReady(child);
  };
  const restart=async()=>{
    await stop();
    child=launch();
    await listen();
  };
  await listen();
  async function api(path,body,expected=200) {
    const response=await fetch('http://127.0.0.1:'+port+'/api/'+path,{
      headers:{connection:'close','content-type':'application/json'},
      ...(body && {method:'POST',body:JSON.stringify({session_id:sid,...body})}),
    });
    const data=await response.json();
    assert.equal(response.status,expected,JSON.stringify(data).slice(0,500));
    return data;
  }
  const state=()=>api('session/state?session_id='+sid);
  const start=(request_id,options={},code)=>api('pipeline/start',
    {mode:'continue',request_id,include_visual:false,turn_number:5,...options},code);
  const wait=async id=>{
    for(let i=0;i<150;i++){
      const job=await api('pipeline/status?session_id='+sid+'&job_id='+id);
      if(job.status!=='running')return job;
      await delay(50);
    }
    assert.fail('工作流超时');
  };
  const counts=async decisions=>{
    const reply=once(child,'message');
    child.send(decisions?{decisions}:'counts');
    return (await reply)[0];
  };
  return {state,start,wait,counts,api,root,sid,restart,get port(){return port;}};
}

test('连续执行只提交一次，断开后仍交付，重连复用已采用结果，拒绝并发和异参重放',async t=>{
  const {state,start,wait,counts,api,root,sid}=await fixture(t);
  const job=await start('text');
  assert.equal(job.status,'running');
  assert.equal((await start('text')).job_id,job.job_id);
  await start('text',{include_visual:true},409);
  await start('other',{},409);
  await api('node/script',{},409);
  const dashboard=await api('session/dashboard?session_id='+sid);
  assert.ok(dashboard.tasks.some(row=>row.id===job.job_id && row.status==='running'));
  // 此后不轮询 API，仅从测试进程观察磁盘，模拟关闭工作台后重新进入。
  for(let i=0;i<150;i++){
    const disk=JSON.parse(await readFile(join(root,sid,'workspace_state.json')));
    if(disk.workflow_job.status!=='running')break;
    await delay(50);
  }
  const ws=await state();
  assert.equal(ws.workflow_job.job_id,job.job_id);
  assert.equal(ws.workflow_job.status,'completed',JSON.stringify(ws.workflow_job));
  assert.equal(ws.storyboard_stage.storyboard_sheet.shots.length,1);
  assert.deepEqual(await counts(),{script:1,action:1,storyboard:3,art:0,vision:0,keyframe:0});
  const second=await start('already-done');
  assert.equal((await wait(second.job_id)).status,'completed');
  assert.equal((await start('text')).job_id,job.job_id);
  assert.equal((await wait(job.job_id)).status,'completed');
  const again=await state();
  assert.equal(again.workflow_job.status,'completed',again.workflow_job.error);
  assert.equal(again.storyboard_stage.publication_id,ws.storyboard_stage.publication_id);
  assert.ok(again.workflow_job.stages.storyboard.reused);
  assert.equal((await counts()).storyboard,3);
});

test('工作台遇到 503 后退避，剧本和单场动作按校验反馈纠错，成功后无残留错误',async t=>{
  const {start,wait,counts,state}=await fixture(t,false,null,false,true);
  const job=await wait((await start('recover',{include_visual:true})).job_id);
  assert.equal(job.status,'completed',job.error);
  assert.deepEqual(job.errors,[]);
  assert.equal(job.failed_node,undefined);
  assert.deepEqual(job.events.filter(e=>e.type==='graph_retry').map(e=>e.delay_ms),[500]);
  assert.deepEqual(job.events.filter(e=>e.type==='graph_correction').map(e=>e.node),['script','action']);
  assert.equal(job.events.find(e=>e.node==='action' && e.type==='graph_correction').scene_id,'scene_001');
  assert.equal(job.events.filter(e=>e.type==='graph_recovery_done' && e.recovered).length,2);
  assert.equal((await state()).workflow_job.events.length,job.events.length);
  assert.deepEqual(await counts(),{script:1,action:1,storyboard:3,art:1,vision:1,keyframe:1});
});

test('工作台跨节点修复需要人工确认时保留已采用版本，重启后续跑不再发送请求',async t=>{
  const {start,wait,counts,state,restart}=await fixture(t);
  const options={model_config:{fault:'repair'}};
  const job=await wait((await start('repair',options)).job_id);
  assert.equal(job.stages.storyboard.status,'needs_input',job.error);
  assert.equal(job.failed_node,'storyboard');
  assert.equal(job.errors[0].code,'USER_INPUT_REQUIRED');
  const done=job.events.find(e=>e.type==='scene_repair_done');
  assert.equal(done.stop_code,'SCRIPT_NEEDS_INPUT');
  assert.equal(job.waiting.items[0].kind,'revise_scene');
  assert.equal(job.waiting.items[0].scene_id,'scene_001');
  assert.ok(job.waiting.interrupt_id);
  assert.match(done.message,/需要人工处理.*请确认人物的入口位置/);
  assert.ok(job.events.some(e=>e.type==='scene_repair_step' && e.next==='human'));
  const before=await state();
  assert.ok(!before.storyboard_stage?.storyboard_sheet);
  const sent=await counts();
  assert.equal(sent.repair,1);
  await start('repair-stale',{...options,resume_from:job.job_id,interrupt_id:'expired'},409);
  const again=await wait((await start('repair-resume',{...options,resume_from:job.job_id})).job_id);
  assert.equal(again.stages.storyboard.status,'needs_input',again.error);
  assert.equal(again.resumed_interrupt,job.waiting.interrupt_id);
  assert.notEqual(again.waiting.interrupt_id,job.waiting.interrupt_id);
  assert.deepEqual(await counts(),sent);
  await restart();
  assert.equal((await state()).workflow_job.waiting.interrupt_id,again.waiting.interrupt_id);
  const repeated=await wait((await start('repair-recheck',{...options,resume_from:again.job_id,
    interrupt_id:again.waiting.interrupt_id})).job_id);
  assert.equal(repeated.graph_thread,again.graph_thread);
  assert.equal(repeated.graph_resumed,true);
  assert.equal(repeated.resumed_interrupt,again.waiting.interrupt_id);
  assert.equal(repeated.stages.storyboard.status,'needs_input',repeated.error);
  assert.deepEqual(await counts(),{script:0,action:0,storyboard:0,art:0,vision:0,keyframe:0});
  const after=await state();
  assert.deepEqual(after.script_stage.script,before.script_stage.script);
  assert.deepEqual(after.action_stage.action_results,before.action_stage.action_results);
});

test('工作台图集缺失仍完成动作和美术，补选后复用两支成果',async t=>{
  const {state,start,wait,counts}=await fixture(t);
  const bad=await wait((await start('missing',{include_visual:true,
    scene_atlas:{scene_atlas_by_location:{classroom:'bad-atlas'}}})).job_id);
  assert.equal(bad.failed_node,'atlas',JSON.stringify(bad));
  assert.ok(bad.waiting.interrupt_id);
  assert.equal(bad.waiting.items[0].kind,'select_atlas');
  assert.equal(bad.waiting.items[0].location_id,'classroom');
  assert.equal((await state()).workflow_job.waiting.interrupt_id,bad.waiting.interrupt_id);
  assert.equal(bad.stages.action.status,'done');
  assert.equal(bad.stages.art.status,'done');
  assert.equal(bad.stages.storyboard,undefined);
  assert.equal((await counts()).action,1);
  const fixed=await wait((await start('fixed',{include_visual:true,resume_from:bad.job_id,
    interrupt_id:bad.waiting.interrupt_id,scene_atlas:{scene_atlas_by_location:{}}})).job_id);
  assert.equal(fixed.status,'completed',fixed.error);
  assert.equal(fixed.resumed_interrupt,bad.waiting.interrupt_id);
  assert.notEqual(fixed.graph_thread,bad.graph_thread);
  assert.equal(fixed.waiting,undefined);
  assert.ok(fixed.stages.art.reused && fixed.stages.action.reused);
  assert.deepEqual(await counts(),{script:1,action:1,storyboard:3,art:1,vision:1,keyframe:1});
});

test('美术失败保留机位，补跑只执行缺失部分',async t=>{
  const {state,start,wait,counts}=await fixture(t);
  const first=await wait((await start('partial',{include_visual:true,
    scene_atlas:{scene_atlas_by_location:{}},model_config:{fault:'art'}})).job_id);
  assert.equal(first.status,'failed');
  assert.equal(first.failed_node,'art',JSON.stringify(first));
  assert.equal(first.stages.camera?.status,'done',JSON.stringify(first));
  assert.equal((await state()).camera_fallback_stage.all_ready,true);
  assert.equal((await counts()).keyframe,0);
  await start('stale',{include_visual:true,resume_from:'workflow-stale'},409);
  await start('changed-goal',{include_visual:false,resume_from:first.job_id},409);
  const resume={include_visual:true,resume_from:first.job_id};
  const second=await wait((await start('retry',resume)).job_id);
  assert.equal(second.resume_from,first.job_id);
  assert.equal((await start('retry',resume)).job_id,second.job_id);
  await start('duplicate-tab',resume,409);
  assert.equal(second.status,'completed',JSON.stringify(second));
  assert.equal(second.stages.camera.reused,true);
  assert.equal((await state()).keyframe_stage.all_ready,true);
  assert.deepEqual(await counts(),{script:1,action:1,storyboard:3,art:1,vision:1,keyframe:1});
});

test('工作台机位失败不进入首帧，美术仍然完成，重试复用美术',async t=>{
  const {state,start,wait,counts}=await fixture(t);
  const first=await wait((await start('camera',{include_visual:true,model_config:{fault:'camera'}})).job_id);
  assert.equal(first.failed_node,'camera',JSON.stringify(first));
  assert.equal(first.stages.art.status,'done');
  assert.equal(first.stages.keyframe,undefined);
  assert.equal((await state()).art_stage.all_ready,true);
  assert.equal((await counts()).keyframe,0);
  const retry=await wait((await start('retry-camera',{include_visual:true})).job_id);
  assert.equal(retry.status,'completed',JSON.stringify(retry));
  assert.ok(retry.stages.art.reused);
  assert.deepEqual(await counts(),{script:1,action:1,storyboard:3,art:1,vision:1,keyframe:1});
});

for(const mode of ['continue','batch'])test(mode+' 机位回执不明时停止自动重发和首帧生成',async t=>{
  const f=await fixture(t);
  const options={mode,include_visual:true,model_config:{fault:'camera-lost'}};
  const first=await f.wait((await f.start('lost',options)).job_id);
  assert.ok(first.errors.some(e=>e.code==='SUBMISSION_UNKNOWN'),JSON.stringify(first.errors));
  if(mode==='continue')await f.start('blocked',{...options,resume_from:first.job_id},409);
  const second=await f.wait((await f.start('retry',options)).job_id);
  assert.ok(second.errors.some(e=>e.code==='SUBMISSION_UNKNOWN'),JSON.stringify(second.errors));
  const counts=await f.counts();
  assert.equal(counts.vision,1);
  assert.equal(counts.keyframe,0);
});

test('服务重启后两个并行分支都标记中断，刷新不发起生成，用户续跑后交付',async t=>{
  const previous={job_id:'workflow-old',status:'running',engine:'langgraph',node:'pipeline',
    started_at:new Date().toISOString(),events:[],errors:[],include_visual:true,turn_number:5,
    stages:{camera:{status:'running'},art:{status:'running'}}};
  const {state,counts,start,wait}=await fixture(t,false,previous);
  const {workflow_job:job}=await state();
  assert.equal(job.status,'interrupted');
  assert.equal(job.stages.camera.status,'interrupted');
  assert.equal(job.stages.art.status,'interrupted');
  assert.equal((await counts()).script,0);
  const retried=await wait((await start('continue',{include_visual:true,resume_from:job.job_id})).job_id);
  assert.equal(retried.status,'completed',retried.error);
  assert.equal(retried.resume_from,job.job_id);
});

test('执行图按实际路径区分复用、并行失败、部分交付和未执行，回执不明时暂停恢复',async()=>{
  const source=await readFile(new URL('./ui/execution.js',import.meta.url),'utf8');
  const {executionPath,recoveryPlan}=runInNewContext(source+'\n;({executionPath,recoveryPlan})');
  const job={status:'failed',events:[],failed_node:'art',errors:[{code:'SUBMISSION_UNKNOWN'}],stages:{
    script:{status:'done',reused:true},art:{status:'failed'},camera:{status:'done'},publish:{status:'partial'},
  }};
  const {nodes,edges}=executionPath(job,true);
  assert.deepEqual(Array.from(edges.filter(([a])=>a==='script'),([,b])=>b).sort(),['action','art','atlas']);
  for(const [name,inputs] of Object.entries({storyboard:['action','atlas'],camera:['atlas','storyboard'],keyframe:['art','camera','storyboard']}))
    assert.deepEqual(Array.from(edges.filter(([,b])=>b===name),([a])=>a).sort(),inputs);
  assert.equal(nodes.script.status,'reused');
  assert.equal(nodes.art.status,'failed');
  assert.equal(nodes.camera.status,'done');
  assert.equal(nodes.keyframe.status,'blocked');
  assert.ok(edges.some(([a,b])=>a==='camera' && b==='publish'));
  assert.ok(!edges.some(([a,b])=>a==='keyframe' && b==='publish'));
  assert.ok(recoveryPlan(job).unknown);
  assert.equal(executionPath(null,false).nodes.art,undefined);
  const {startWorkbenchJob}=await import('./workbench-job.mjs');
  const ws={session:{stage:'confirmed',turn_count:5},workflow_job:{...job,job_id:'old',turn_number:5,include_visual:true}};
  await assert.rejects(startWorkbenchJob(ws,{resume_from:'old',request_id:'new',turn_number:5,include_visual:true},{}),
    {statusCode:409,message:/回执不明/});
});

test('工作台续跑短暂断线只重查状态，不重发生成请求',async()=>{
  const html=await readFile(new URL('./ui/index.html',import.meta.url),'utf8');
  const source=html.slice(html.indexOf('const workflowKey ='),html.indexOf('async function runSingleStage'));
  const state={session:{session_id:'demo',turn_count:5},latestTurn:{stage:'confirmed'},nodeErrors:{}};
  const job={job_id:'new',include_visual:true,events:[],stages:{}};
  let posts=0,polls=0;
  const checkbox={checked:false};
  const run=runInNewContext(source+'\nrunWorkflow',{
    state,stages:[],URLSearchParams,crypto,$:()=>checkbox,setTimeout:fn=>fn(),
    workbench:{matchingAtlas:()=>false,sceneOptions:()=>({})},
    updateConfirmLabel(){},renderStages(){},renderReview(){},restoreResults(){},switchView(){},showError(){},
    requestJson:async(path,options)=>{
      if(options){
        posts++;
        assert.equal(JSON.parse(options.body).resume_from,'old');
        assert.equal(JSON.parse(options.body).include_visual,true);
        return job;
      }
      if(path.includes('pipeline/status')){
        if(++polls===1)throw TypeError('连接断开');
        return {...job,status:'completed'};
      }
      return {workflow_job:job};
    },
  });
  await run(null,{resume:{job_id:'old',include_visual:true},stay:true});
  assert.equal(posts,1);
  assert.equal(polls,2);
  assert.equal(state.workflow.status,'completed');
  assert.equal(state.workflowNotice,'');
});

test('主按钮只 POST 一次，重新打开工作台只 GET 原任务，不请求单节点路由',async()=>{
  const html=await readFile(new URL('./ui/index.html',import.meta.url),'utf8');
  const source=html.slice(html.indexOf('const workflowKey ='),html.indexOf('async function runSingleStage'));
  assert.match(html,/btnRunWorkflow'\).addEventListener\('click',\(\)=>runWorkflow\(\)\)/);
  assert.doesNotMatch(html,/continueChain/);
  const requests=[];
  const job={job_id:'work-1',include_visual:false,events:[],stages:{}};
  const state={session:{session_id:'demo',turn_count:5},latestTurn:{stage:'confirmed'},nodeErrors:{}};
  const checkbox={checked:false};
  const views=[];
  const run=runInNewContext(source+'\nrunWorkflow',{
    state,stages:[],URLSearchParams,crypto,$:()=>checkbox,
    workbench:{matchingAtlas:()=>false,sceneOptions:()=>({})},
    updateConfirmLabel(){},renderStages(){},renderReview(){},restoreResults(){},
    switchView:key=>views.push(key),showError:message=>assert.ok(!message,message),
    requestJson:async(path,options)=>{
      requests.push([path,options]);
      if(path==='/api/pipeline/start')return job;
      if(path==='/api/pipeline/status?session_id=demo&job_id=work-1')return {...job,status:'completed'};
      if(path==='/api/session/state?session_id=demo')return {};
      throw Error(path);
    },
  });
  await run();
  assert.equal(requests.length,3);
  assert.equal(requests[0][1].method,'POST');
  const payload=JSON.parse(requests[0][1].body);
  assert.equal(payload.mode,'continue');
  assert.equal(payload.include_visual,false);
  assert.equal(payload.turn_number,5);
  await run(job);
  assert.equal(requests.length,5);
  assert.ok(requests.slice(1).every(([,options])=>!options));
  assert.deepEqual(views,['overview','review','review']);
  assert.equal(state.chainRunning,false);
});

async function localJob(f,path,payload={}) {
  const start=await f.api('node/'+path,{request_id:crypto.randomUUID(),...payload});
  assert.equal(start.engine,'langgraph');
  const job=await f.wait(start.job_id);
  assert.equal(job.status,'completed',job.error);
  const events=job.events.filter(event=>event.type==='graph_step');
  assert.deepEqual(events.map(e=>e.node),[start.target.node]);
  assert.deepEqual(events[0].target,start.target);
  assert.equal(events[0].status,'done');
  return job;
}

test('局部图按场生成与合并，重做第二场不改其他场的镜头版本',async t=>{
  const f=await fixture(t,true);
  await localJob(f,'script');
  const atlas=await f.api('node/atlas',{});
  assert.equal(atlas.events[0].node,'atlas');
  await f.api('node/action/scene',{},400);
  await f.api('node/action',{scene_id:'unknown'},400);
  const only=await localJob(f,'action/scene',{scene_id:'scene_002',request_id:'scene-b'});
  assert.equal(only.target.scope,'scene');
  assert.equal(only.result.all_ready,false);
  assert.equal((await f.counts()).action,1);
  await f.api('node/action',{scene_id:'scene_003',request_id:'scene-b'},409);
  assert.equal((await f.api('node/action',{scene_id:'scene_002',request_id:'scene-b'})).job_id,only.job_id);
  await f.api('node/storyboard/scene',{scene_id:'scene_001'},400);
  const b=await localJob(f,'storyboard/scene',{scene_id:'scene_002'});
  assert.equal(b.result.all_ready,false);
  assert.equal((await f.counts()).storyboard,3);
  await localJob(f,'action',{scene_id:'scene_001'});
  await localJob(f,'action/scene',{scene_id:'scene_003'});
  await localJob(f,'storyboard/scene',{scene_id:'scene_003'});
  const complete=await localJob(f,'storyboard/scene',{scene_id:'scene_001'});
  assert.equal(complete.result.storyboard_sheet.meta.total_scenes,3);
  assert.equal(complete.result.storyboard_sheet.meta.estimated_total_duration_seconds,45);
  assert.deepEqual(complete.result.storyboard_sheet.scenes.map(row=>row.scene_id),['scene_001','scene_002','scene_003']);
  const history=await f.api('storyboards/open',{});
  const shotId='scene_001_shot_001';
  const edited=await f.api('storyboards/publish',{base_id:history.base_id,operation:'edit',shot_id:shotId,
    patch:{shot_spec:{...history.storyboard_stage.storyboard_sheet.shots[0].video_spec,camera_movement:'缓慢推近'}},request_id:'edit-one'});
  const before=edited.storyboard_stage;
  const req=await f.api('node/storyboard/scene',{scene_id:'scene_002',model_config:{fault:'scene'}});
  const failed=await f.wait(req.job_id);
  assert.equal(failed.status,'failed');
  assert.equal(failed.events.at(-1).status,'failed');
  assert.deepEqual((await f.state()).storyboard_stage,before);
  const retry=await f.api('node/storyboard/scene',{scene_id:'scene_002'});
  assert.match((await f.wait(retry.job_id)).error,/停止自动重发/);
  const updated=await localJob(f,'storyboard',{scene_id:'scene_002',restart:true});
  assert.deepEqual(updated.events.filter(e=>e.type==='storyboard_scene_start').map(e=>e.scene_id),['scene_002']);
  assert.deepEqual(updated.result.shot_versions[shotId],before.shot_versions[shotId]);
  assert.deepEqual(updated.result.storyboard_results[0],before.storyboard_results[0]);
  assert.deepEqual(updated.result.storyboard_results[2],before.storyboard_results[2]);
  assert.deepEqual(await f.counts(),{script:1,action:3,storyboard:12,vision:0,art:0,keyframe:0});
});

test('局部图单镜、选镜和无效选择都严格限制范围，保留未选版本',async t=>{
  const f=await fixture(t,true);
  const initial=await f.wait((await f.start('visual',{include_visual:true})).job_id);
  assert.equal(initial.status,'completed',initial.error);
  const [a,b,c]=(await f.state()).storyboard_stage.storyboard_sheet.shots.map(s=>s.shot_id);
  const old=(await f.state()).keyframe_stage.results.find(row=>row.shot_id===b);
  for(const args of [{shot_ids:[]},{shot_ids:[b,'']},{scene_id:'scene_001',shot_id:a},{shot_ids:[b,'unknown']},{shot_id:a,shot_ids:[c]}])
    await f.api('node/keyframe/shot',args,400);
  await f.api('node/keyframe',{shotIds:[a]},400);
  const single=await localJob(f,'keyframe/shot',{shot_id:b,adoption:'manual'});
  assert.equal(single.target.scope,'shot');
  assert.deepEqual(single.result.shot_attempts.map(r=>r.shot_id),[b]);
  assert.equal(single.result.results.find(row=>row.shot_id===b).revision_id,old.revision_id);
  const cameras=await localJob(f,'camera_fallback/shot',{shot_ids:[a,c]});
  assert.deepEqual(cameras.result.shot_attempts.map(row=>row.shot_id),[a,c]);
  const batch=await localJob(f,'keyframe',{shot_ids:[c,a,c]});
  assert.equal(batch.target.scope,'shots');
  assert.deepEqual(batch.result.shot_attempts.map(row=>row.shot_id),[c,a]);
  assert.equal(batch.result.results.find(row=>row.shot_id===b).revision_id,old.revision_id);
  assert.deepEqual(await f.counts(),{script:1,action:3,storyboard:9,vision:5,art:1,keyframe:6});
});

test('本场成功无需全剧就绪，刷新只查询原任务，批量机位保留全部所选镜号',async()=>{
  const html=await readFile(new URL('./ui/index.html',import.meta.url),'utf8');
  const source=html.slice(html.indexOf('async function runStage('),html.indexOf('function needsRestart('));
  const state={session:{session_id:'local'}},posts=[],saved=[];
  const run=runInNewContext(source+'\nrunStage',{
    state,URLSearchParams,$:()=>({}),stageInput:()=>({}),renderLogCard(){},jobStorageKey:()=>'local',
    sessionStorage:{setItem:(_,raw)=>saved.push(JSON.parse(raw))},
    requestJson:async(path,options)=>{
      if(options){
        posts.push({path,body:JSON.parse(options.body)});
        return {job_id:'job-'+posts.length};
      }
      assert.match(path,/^\/api\/node\/status\?job_id=job-/);
      return {status:'completed',result:{all_ready:false,shot_attempts:[
        {shot_id:'A',status:'succeeded'},{shot_id:'C',status:'succeeded'}]}};
    }
  });
  await run('action',{requestId:'local-action',sceneId:'scene_002'});
  assert.equal(state.actionResult.all_ready,false);
  assert.equal(posts[0].path,'/api/node/action/scene');
  assert.equal(posts[0].body.scene_id,'scene_002');
  assert.equal(saved[0].sceneId,'scene_002');
  await run('action',saved[0]);
  assert.equal(posts.length,1);
  await run('camera_fallback',{requestId:'local-camera',shotIds:['A','C']});
  assert.equal(posts[1].path,'/api/node/camera_fallback/shot');
  assert.deepEqual(posts[1].body.shot_ids,['A','C']);
  assert.equal(posts[1].body.adoption,undefined);
});

test('九节点路径从大纲逐轮中断到首帧，审核后才执行视频子图',async t=>{
  const f=await fixture(t,false,null,true);
  let thread;
  for(const [i,turn] of turns.entries()) {
    const input=turn.selected_options ? {selected_options:Object.keys(turn.selected_options).map(group_id=>({group_id,option_id:'0'}))} : turn;
    const result=i===0 ? await f.api('session/start',input)
      : await f.api('session/turn',{turn_number:i+1,turn_input:input});
    const graph=result.outline_graph;
    assert.equal(graph.status,'waiting');
    assert.equal(graph.next_turn,i+2);
    assert.ok(graph.interrupt_id);
    thread??=graph.thread_id;
    assert.equal(graph.thread_id,thread);
    await f.start('before-confirm',{turn_number:i+1},409);
  }
  assert.equal((await f.counts()).script,0);
  const cmd={turn_number:5,turn_input:{confirm:true}};
  const approved=await f.api('session/turn',cmd);
  assert.equal(approved.outline_graph.status,'confirmed');
  assert.equal((await f.api('session/turn',cmd)).session.turn_count,5);
  const job=await f.wait((await f.start('main',{include_visual:true})).job_id);
  assert.equal(job.status,'completed',job.error);
  const shot_ids=(await f.state()).keyframe_stage.results.map(r=>r.shot_id);
  const preview=await f.api('node/seedance',{shot_ids,dry_run:true});
  assert.equal(preview.review.status,'waiting');
  assert.ok(preview.review.interrupt_id);
  assert.equal((await f.counts()).video,undefined);
  const done=await localJob(f,'seedance',{shot_ids,approved_review_id:preview.review_id});
  assert.equal(done.review_thread,preview.review.thread_id);
  assert.deepEqual(done.events.filter(e=>e.type==='video_step').map(e=>e.phase),
    ['submit','poll','download','validate','publish']);
  assert.equal((await f.counts()).video,1);
  // 离线首帧模型返回同一张机位底图。摆位变化需要重画，最终视频请求仍然相同。
  const before=await f.counts();
  await writeFile(join(f.root,f.sid,'keyframe_placement.json'),JSON.stringify({
    shots:{[shot_ids[0]]:{characters:[{id:'john',state:'站在右侧'}]}},
  }));
  const plan=await f.api('pipeline/plan',{include_visual:true});
  assert.equal(plan.items.find(i=>i.node==='seedance').decision,'recheck');
  const rerun=await f.wait((await f.start('same-image',{include_visual:true,plan_id:plan.plan_id})).job_id);
  assert.equal(rerun.status,'completed',rerun.error);
  assert.deepEqual(await f.counts(),{...before,keyframe:before.keyframe+1});
  assert.deepEqual(rerun.remaining_plan.review_shot_ids,[]);
  assert.equal(rerun.remaining_plan.items.find(i=>i.node==='seedance').decision,'reuse');
});

test('增量图只修复改动的一镜，其他场次和镜头直接复用',async t=>{
  const f=await fixture(t,true);
  const initial=await f.wait((await f.start('visual',{include_visual:true})).job_id);
  assert.equal(initial.status,'completed',initial.error);
  const history=await f.api('storyboards/open',{});
  const b=history.storyboard_stage.storyboard_sheet.shots[1];
  await f.api('storyboards/publish',{base_id:history.base_id,operation:'edit',shot_id:b.shot_id,
    patch:{first_frame:{...b.first_frame,content:'窗边站立，回头望向门口'}},request_id:'edit-single'});
  const p=await f.api('pipeline/plan',{include_visual:true});
  assert.deepEqual(p.items.filter(i=>i.decision==='run').map(i=>i.shot_id),[b.shot_id]);
  const job=await f.wait((await f.start('repair',{include_visual:true,base_id:p.base_id,plan_id:p.plan_id})).job_id);
  assert.equal(job.status,'completed',job.error);
  assert.deepEqual(job.events.filter(e=>e.type==='stage_start').map(e=>[e.node,e.target.shot_ids]),
    [['camera',[b.shot_id]],['keyframe',[b.shot_id]]]);
  assert.equal(job.remaining_plan.counts.run,0);
});

test('批量增量从工作台版本只补一镜，失败不切换 HEAD，重试保留其余镜头',async t=>{
  const f=await fixture(t,true);
  const initial=await f.wait((await f.start('initial',{include_visual:true})).job_id);
  assert.equal(initial.status,'completed',initial.error);
  const history=await f.api('storyboards/open',{});
  const b=history.storyboard_stage.storyboard_sheet.shots[1];
  await f.api('storyboards/publish',{base_id:history.base_id,operation:'edit',shot_id:b.shot_id,
    patch:{first_frame:{...b.first_frame,content:'向门口张望'}},request_id:'edit-b'});
  const body={mode:'batch',media:{enable_keyframe:true}};
  const p=await f.api('pipeline/plan',body);
  const old=(await f.state()).keyframe_stage.results;
  const bad=await f.wait((await f.start('failure',{...body,model_config:{fault:'camera'}})).job_id);
  assert.equal(bad.status,'failed');
  assert.equal((await f.api('pipeline/plan',body)).base_id,p.base_id);
  const before=await f.counts();
  const job=await f.wait((await f.start('repair',{...body,plan_id:p.plan_id})).job_id);
  assert.equal(job.status,'completed',job.error);
  assert.deepEqual(job.events.filter(e=>e.type==='increment_target').map(e=>[e.node,e.target.shot_ids]),
    [['camera',[b.shot_id]],['keyframe',[b.shot_id]]]);
  const after=await f.counts();
  assert.deepEqual(after,{...before,keyframe:before.keyframe+1,vision:before.vision+1});
  const current=(await f.state()).keyframe_stage.results;
  for(const i of [0,2])assert.equal(current[i].revision_id,old[i].revision_id);
  assert.notEqual(job.result.publication_id,p.base_id);
  assert.equal(job.remaining_plan.counts.run,0);
});

test('批量从空项目发布至首帧，工作台接续时整图复用',async t=>{
  const f=await fixture(t,true);
  const batch=await f.wait((await f.start('batch-first',{mode:'batch',include_visual:true})).job_id);
  assert.equal(batch.status,'completed',batch.error);
  const calls=await f.counts();
  assert.equal(calls.keyframe,3);
  const p=await f.api('pipeline/plan',{include_visual:true});
  assert.equal(p.counts.run,0);
  assert.deepEqual(p.review_shot_ids,batch.result.review_shot_ids);
  assert.equal(p.review_shot_ids.length,3);
  const next=await f.wait((await f.start('web-again',{include_visual:true,plan_id:p.plan_id})).job_id);
  assert.equal(next.status,'completed',next.error);
  assert.deepEqual(await f.counts(),calls);
  assert.equal(next.remaining_plan.base_id,batch.result.publication_id);
});

test('增量依赖按镜读取普通摆位，工作台和批量只重绘指定首帧，重新校验视频',async t=>{
  const f=await fixture(t,true);
  const initial=await f.wait((await f.start('placement-initial',{include_visual:true})).job_id);
  assert.equal(initial.status,'completed',initial.error);
  const shots=(await f.api('storyboards/open',{})).storyboard_stage.storyboard_sheet.shots;
  const id=shots[1].shot_id;
  const placement=join(f.root,f.sid,'keyframe_placement.json');
  const before=await f.counts();
  for(const [i,mode] of ['batch','continue'].entries()) {
    const options={include_visual:true,mode};
    await writeFile(placement,JSON.stringify({shots:{[id]:{characters:[{id:'john',state:i?'站立':'坐着'}]}}}));
    const p=await f.api('pipeline/plan',options);
    assert.deepEqual(p.items.filter(x=>x.decision==='run').map(x=>[x.node,x.shot_id,x.field]),[['keyframe',id,'placement']]);
    assert.equal(p.items.find(x=>x.node==='seedance' && x.shot_id===id).decision,'recheck');
    const job=await f.wait((await f.start('placement-'+mode,{...options,plan_id:p.plan_id})).job_id);
    assert.equal(job.status,'completed',job.error);
    assert.deepEqual(await f.counts(),{...before,keyframe:before.keyframe+i+1});
    assert.equal(job.remaining_plan.counts.run,0);
    assert.deepEqual(job.remaining_plan.review_shot_ids,shots.map(s=>s.shot_id));
  }
});

test('增量依赖工作台改画风按场重新分镜，批量接续复用同一份图集',async t=>{
  const f=await fixture(t,true);
  const initial=await f.wait((await f.start('initial')).job_id);
  assert.equal(initial.status,'completed',initial.error);
  const before=await f.counts();
  const options={include_visual:false,scene_atlas:{style:'minimal_soft'}};
  const plan=await f.api('pipeline/plan',options);
  assert.deepEqual(plan.items.filter(i=>i.decision==='run').map(i=>i.node),['atlas']);
  const job=await f.wait((await f.start('new-style',{...options,plan_id:plan.plan_id})).job_id);
  assert.equal(job.status,'completed',job.error);
  assert.deepEqual(job.events.filter(e=>e.type==='stage_start' && e.node==='storyboard').map(e=>e.target.scene_id),
    ['scene_001','scene_002','scene_003']);
  assert.deepEqual(await f.counts(),{...before,storyboard:before.storyboard+9});
  const batch=await f.api('pipeline/plan',{mode:'batch',include_visual:false});
  assert.equal(batch.counts.run+batch.counts.recheck,0);
  const again=await f.wait((await f.start('reuse-style',{mode:'batch',plan_id:batch.plan_id})).job_id);
  assert.equal(again.status,'completed',again.error);
  assert.equal(again.result.publication_id,batch.base_id);
});

for(const mode of ['continue','batch']) {
  test('增量分镜修复 · '+mode+' 入口对齐图状态，关闭修复时不追加请求',async t=>{
    const f=await fixture(t);
    const first=await f.wait((await f.start('initial')).job_id);
    assert.equal(first.status,'completed',first.error);
    await f.api('storyboards/open',{});
    const options={mode,include_visual:false,scene_atlas:{style:'minimal_soft'},model_config:{fault:'repair'}};
    const disabled=await f.api('pipeline/plan',{...options,auto_repair:false});
    const enabled=await f.api('pipeline/plan',options);
    assert.notEqual(enabled.plan_id,disabled.plan_id);
    await f.start('reject-changed-policy',{...options,plan_id:disabled.plan_id},409);
    const stopped=await f.wait((await f.start('disabled',{...options,auto_repair:false,plan_id:disabled.plan_id})).job_id);
    assert.equal(stopped.stages.storyboard.status,'needs_input',stopped.error);
    await f.start('disabled',{...options,plan_id:disabled.plan_id},409);
    assert.equal((await f.counts()).repair,undefined);
    assert.ok(!stopped.events.some(e=>e.type==='scene_repair'));
    const plan=await f.api('pipeline/plan',options);
    const job=await f.wait((await f.start('enabled',{...options,plan_id:plan.plan_id})).job_id);
    assert.equal(job.stages.storyboard.status,'needs_input',job.error);
    assert.equal(job.events.find(e=>e.type==='graph_step' && e.node==='storyboard')?.status,'needs_input');
    assert.equal(job.events.find(e=>e.type==='scene_repair_done')?.stop_code,'SCRIPT_NEEDS_INPUT');
    assert.equal((await f.counts()).repair,1);
  });

  test('增量分镜修复 · '+mode+' 只改第二场，第一场的手工修改和第三场版本保留',async t=>{
    const f=await fixture(t,true);
    const first=await f.wait((await f.start('initial')).job_id);
    assert.equal(first.status,'completed',first.error);
    const history=await f.api('storyboards/open',{});
    const shot=history.storyboard_stage.storyboard_sheet.shots[0];
    await f.api('storyboards/publish',{base_id:history.base_id,operation:'edit',shot_id:shot.shot_id,
      patch:{first_frame:{...shot.first_frame,content:'手工保持靠窗站姿'}},request_id:'edit-one'});
    const opened=await f.api('scripts/open',{});
    const script='Mike 走到入口。'+opened.revisions[0].master.scene_002.script;
    await f.api('scripts/publish',{base_id:opened.base_id,operation:'edit',scene_id:'scene_002',request_id:'change-two',patch:{script}});
    const before=await f.state();
    const job=await f.wait((await f.start('incremental',{mode,model_config:{fault:'repair'}})).job_id);
    assert.equal(job.status,'completed',job.error);
    assert.deepEqual(job.events.filter(e=>e.type==='scene_repair_done').map(e=>[e.scene_id,e.status]),[['scene_002','ready']]);
    const after=await f.state();
    assert.match(after.script_stage.script.scene_002.script,/第二排课桌旁/);
    assert.match(after.action_stage.action_results[1].action_sequence[0].action,/第二排课桌旁/);
    assert.deepEqual(after.action_stage.action_results[1].action_sequence,
      after.storyboard_stage.storyboard_inputs[1].action_output.scene_002.action_sequence);
    for(const i of [0,2]){
      const id=before.storyboard_stage.storyboard_sheet.shots[i].shot_id;
      assert.deepEqual(after.storyboard_stage.shot_versions[id],before.storyboard_stage.shot_versions[id]);
      assert.deepEqual(after.storyboard_stage.storyboard_results[i],before.storyboard_stage.storyboard_results[i]);
      assert.deepEqual(after.action_stage.action_results[i],before.action_stage.action_results[i]);
    }
    assert.equal(after.script_stage.publication_id,after.storyboard_stage.publication_id);
    assert.equal(after.action_stage.publication_id,after.storyboard_stage.publication_id);
    assert.equal(job.remaining_plan.counts.run,0);
  });
}

test('手动单场分镜即使显式开启修复也不回写上游',async t=>{
  const f=await fixture(t);
  for(const path of ['pipeline/plan','pipeline/start','node/storyboard','node/storyboard/scene'])
    assert.match((await f.api(path,{auto_repair:'false'},400)).error,/auto_repair/);
  const first=await f.wait((await f.start('initial')).job_id);
  assert.equal(first.status,'completed',first.error);
  const before=await f.state();
  const req=await f.api('node/storyboard/scene',{scene_id:'scene_001',auto_repair:true,model_config:{fault:'repair'}});
  const job=await f.wait(req.job_id);
  assert.equal(job.events.at(-1).status,'needs_input');
  assert.equal((await f.counts()).repair,undefined);
  const after=await f.state();
  for(const key of ['script_stage','action_stage','storyboard_stage'])assert.deepEqual(after[key],before[key]);
});

function directorClient(f) {
  const tools=createDirectorTools({session_id:f.sid,call:input=>f.api('director/tools/call',input)});
  const call=(name,args={},code)=>code ? f.api('director/tools/call',{name,args},code)
    : tools.find(tool=>tool.name===name).invoke(args);
  const read=(view='overview',filters={})=>call('get_project_state',{view,...filters});
  async function execute(name,params={},request_id=crypto.randomUUID()) {
    const preview=await call(name,params);
    assert.equal(preview.status,'preview');
    assert.notEqual(preview.decision,'blocked',name+' '+preview.reason);
    const args={...params,mode:'execute',state_id:preview.state_id,request_id};
    const response=await call(name,args);
    if(response.job_id) {
      assert.equal(response.status,'running');
      const job=await f.wait(response.job_id);
      assert.equal(job.status,'completed',job.error);
      assert.deepEqual(job.events.filter(e=>e.type==='graph_step').map(e=>e.node),[preview.node]);
      const status=await call('get_job_status',{job_id:response.job_id});
      assert.equal(status.status,'completed');
      assert.equal(status.node,preview.node);
    }
    return {args,response};
  }
  return {call,read,execute};
}

test('导演工具从空项目逐一调用九节点，视频只交人工预审，读取退回和通过不会代签',async t=>{
  const f=await fixture(t,false,null,true);
  const {createOutlineSession}=await import('./pipeline.mjs');
  const {readdir}=await import('node:fs/promises');
  const root=join(f.root,f.sid);
  await writeFile(join(root,'project.json'),JSON.stringify({name:'导演离线验收'}));
  await writeFile(join(root,'session.json'),JSON.stringify(createOutlineSession({session_id:f.sid})));
  const {call,read,execute}=directorClient(f);
  const {tools}=await f.api('director/tools');
  assert.equal(tools.filter(x=>!x.read_only).length,9);
  const empty=await f.api('director/state?session_id='+f.sid);
  const client=createDirectorTools({session_id:f.sid,port:f.port});
  assert.deepEqual(await client[0].invoke({}),empty);
  await assert.rejects(client[1].invoke({job_id:'missing'}),{statusCode:404});
  assert.deepEqual(empty,await read());
  assert.equal(empty.nodes.length,9);
  assert.equal(empty.name,'导演离线验收');
  assert.equal((await call('generate_script')).decision,'blocked');
  await call('generate_script',{mode:'execute',state_id:empty.state_id,request_id:'unauthorized'},409);
  assert.deepEqual((await readdir(root)).sort(),['project.json','session.json']);
  for(const [i,input] of turns.entries()) {
    const {args,response}=await execute('generate_outline',input);
    assert.equal(response.turn_number,i+1);
    assert.equal(response.status,'waiting');
    assert.equal((await call('generate_outline',args)).replayed,true);
    assert.equal((await read('outline')).turn_number,i+1);
  }
  assert.equal((await read('outline')).stage,'ready_to_confirm');
  await call('generate_outline',{user_text:' 确认最终定稿 '},400);
  await call('generate_outline',{confirm:true},400);
  assert.equal((await call('generate_script')).decision,'blocked');
  await f.api('session/turn',{turn_number:5,turn_input:{confirm:true}});
  const script=await execute('generate_script');
  assert.equal((await call('generate_script',script.args)).replayed,true);
  assert.equal((await execute('generate_script')).response.status,'skipped');
  assert.equal((await f.counts()).script,1);
  const scene_id=(await read('scenes')).items[0].scene_id;
  assert.equal((await call('generate_storyboard',{scene_id})).decision,'blocked');
  await execute('generate_action',{scene_id});
  assert.ok((await read('scenes',{scene_id})).items[0].action_sequence.length);
  assert.equal((await execute('generate_atlas')).response.status,'completed');
  assert.equal((await read('locations')).items[0].views.length,4);
  await execute('generate_storyboard',{scene_id});
  const shot_id=(await read('shots')).items[0].shot_id;
  const shot_ids=[shot_id];
  await execute('generate_camera',{shot_ids});
  assert.equal((await call('generate_keyframe',{shot_ids})).decision,'blocked');
  await execute('generate_art',{all:true});
  await execute('generate_keyframe',{shot_ids});
  const shots=await read('shots',{shot_id});
  assert.equal(shots.items[0].camera.status,'succeeded');
  assert.equal(shots.items[0].keyframe.status,'succeeded');
  assert.equal(shots.items[0].video.decision,'review');
  assert.ok(shots.items[0].opening_camera);
  assert.ok((await read('assets')).items.some(a=>a.asset_id==='john' && a.can_redraw));
  const versions=await read('versions',{node:'keyframe'});
  assert.equal(versions.items[0].revision_id,shots.items[0].keyframe.revision_id);
  assert.ok(versions.items[0].dependencies.length);
  assert.equal((await read('versions',{slot_id:versions.items[0].slot_id})).items[0].selected,true);
  assert.equal((await read('plan',{node:'keyframe'})).items[0].decision,'reuse');
  assert.equal((await call('generate_video',{shot_ids})).decision,'review');
  assert.equal((await f.state()).pending_review,undefined);
  const review=await execute('generate_video',{shot_ids});
  assert.equal(review.response.waiting_for,'frame_review');
  assert.equal((await f.counts()).video,undefined);
  const waiting=await read();
  assert.deepEqual(waiting.video.awaiting_confirmation,shot_ids);
  const token=(await f.state()).pending_review.review_id;
  assert.ok(token);
  for(const view of ['overview','scenes','shots','assets','locations','outline','plan','jobs','versions']) {
    const data=JSON.stringify(await read(view));
    assert.ok(!data.includes(token));
    assert.doesNotMatch(data,/run_dir|file_path|\.png|api_key|input_fingerprint|interrupt_id|review_id|offline-video\.invalid/);
  }
  assert.ok(!JSON.stringify(review.response).includes(token));
  await call('generate_video',{shot_ids,approved_review_id:token},400);
  await call('generate_video',{shot_ids,dry_run:false},400);
  assert.equal((await f.counts()).video,undefined);
  await localJob(f,'seedance',{shot_ids,approved_review_id:token});
  assert.equal((await f.counts()).video,1);
  const check=await read();
  assert.equal(check.video.complete,true);
  assert.equal(check.video.exportable,false);
  assert.deepEqual(check.video.pending_shot_ids,shot_ids);
  const decide=async(decision,options={})=>{
    const {review}=await f.api('node/cut',{mode:'check'});
    const {revision_id}=review.items[0];
    return f.api('node/cut/review',{decision,clips:[{shot_id,revision_id}],request_id:crypto.randomUUID(),
      review_id:review.review_id,interrupt_id:review.interrupt_id,...options});
  };
  await decide('reject',{target:'keyframe',reason:'请调整角色位置'});
  const rejected=await read();
  assert.notEqual(rejected.state_id,check.state_id);
  assert.deepEqual(rejected.video.rejected_shot_ids,shot_ids);
  assert.equal((await read('shots',{shot_id})).items[0].video.review.reason,'请调整角色位置');
  await decide('approve');
  assert.equal((await read()).video.exportable,true);
  await f.restart();
  assert.equal((await read()).video.exportable,true);
  assert.equal((await call('generate_script',script.args)).status,'completed');
  assert.equal((await f.counts()).script,0);
});

test('导演工具按场、资产与选镜限制执行，混合复用须显式重做，摆位变化使旧计划失效',async t=>{
  const f=await fixture(t,true);
  const {call,read,execute}=directorClient(f);
  const initial=await f.wait((await f.start('visual',{include_visual:true})).job_id);
  assert.equal(initial.status,'completed',initial.error);
  const before=await f.counts();
  const all=await read('shots');
  const [a,b,c]=all.items.map(row=>row.shot_id);
  const page=await read('shots',{limit:1,offset:1});
  assert.equal(page.total,3);
  assert.equal(page.next_offset,2);
  assert.equal(page.items[0].shot_id,b);
  const stale={mode:'execute',shot_ids:[a],regenerate:true,request_id:'old',state_id:page.state_id};
  for(const args of [{},{shot_id:b},{shotIds:[a]},{shot_ids:[b,b]},{shot_ids:[]},{shot_ids:[a,'foreign']},
    {all:true,shot_ids:[a]},{all:true,model_config:{}},{all:true,session_id:f.sid},{all:true,restart:true}])
    await call('generate_keyframe',args,400);
  await call('generate_art',{asset_kind:'prop',asset_id:'john'},400);
  await call('generate_action',{scene_id:'scene_999'},400);
  await call('generate_video',{all:true},400);
  await call('get_project_state',{view:'overview',shot_id:a},400);
  await call('get_project_state',{view:'shots',scene_id:'scene_002',shot_id:a},400);
  await call('get_project_state',{view:'versions',slot_id:'not-in-this-project'},400);
  assert.equal((await execute('generate_keyframe',{shot_ids:[a,b]})).response.status,'skipped');
  const placement=join(f.root,f.sid,'keyframe_placement.json');
  await writeFile(placement,JSON.stringify({shots:{[b]:{characters:[{id:'john',state:'站立'}]}}}));
  await call('generate_keyframe',stale,409);
  const changed=await call('generate_keyframe',{all:true});
  assert.equal(changed.decision,'blocked');
  assert.deepEqual(changed.units.map(s=>[s.shot_id,s.decision]),[[a,'reuse'],[b,'run'],[c,'reuse']]);
  await call('generate_keyframe',{...stale,request_id:'mix',regenerate:false,shot_ids:[a,b],state_id:changed.state_id},409);
  assert.deepEqual(await f.counts(),before);
  await execute('generate_keyframe',{shot_ids:[b]});
  const after=await read('shots');
  assert.equal(after.items[0].keyframe.revision_id,all.items[0].keyframe.revision_id);
  assert.equal(after.items[2].keyframe.revision_id,all.items[2].keyframe.revision_id);
  assert.deepEqual(await f.counts(),{...before,keyframe:before.keyframe+1});
  const batch=await execute('generate_camera',{shot_ids:[a,c],regenerate:true});
  assert.equal(batch.response.target.scope,'shots');
  assert.deepEqual((await f.wait(batch.response.job_id)).result.shot_attempts.map(s=>s.shot_id),[a,c]);
  const scene=await execute('generate_storyboard',{scene_id:'scene_002',regenerate:true});
  assert.deepEqual((await f.wait(scene.response.job_id)).events.filter(e=>e.type==='storyboard_scene_start')
    .map(e=>e.scene_id),['scene_002']);
  const previous=(await read('assets')).items;
  const art=await execute('generate_art',{asset_kind:'character',asset_id:'john',regenerate:true});
  assert.equal(art.response.target.scope,'asset');
  assert.equal((await f.counts()).art,2);
  for(const row of (await read('assets')).items) {
    const old=previous.find(a=>a.asset_id===row.asset_id);
    assert.equal(old.revision_id===row.revision_id,row.asset_id!=='john');
  }
});

test('本地工作台列出九个节点，校验请求来源并拒绝格式错误的配置',async t=>{
  const f=await fixture(t);
  const base='http://127.0.0.1:'+f.port;
  const {workflow_nodes}=await f.api('health');
  assert.equal(new Set(workflow_nodes).size,9);
  assert.ok(workflow_nodes.includes('seedance_node_v2'));
  const post=(body,origin=base)=>fetch(base+'/api/config',{method:'POST',headers:{origin,'content-type':'application/json'},body});
  const config=await post('{}');
  assert.equal(config.status,200);
  assert.deepEqual((await config.json()).workflow_nodes,workflow_nodes);
  assert.equal((await post('{}','https://other.invalid')).status,403);
  const configured={api_url:'https://original.invalid/text',api_key:'mock-only'};
  assert.equal((await post(JSON.stringify(configured))).status,200);
  assert.equal((await post('{"api_url":"https://other.invalid/text"}')).status,400);
  assert.equal((await post('{"api_url":"https://original.invalid/new"}')).status,200);
  await f.api('pipeline/plan',{mode:'continue',include_visual:false,
    model_config:{api_url:'https://other.invalid/text'}},400);
  for (const body of ['null','[]','"text"','{"key":"private-test-input"']) {
    const response=await post(body);
    assert.equal(response.status,400);
    assert.doesNotMatch(await response.text(),/private-test-input/);
  }
});

test('导演工具隔离项目和任务，拒绝过期状态、伪造权限、异参重放及并发重复生成',async t=>{
  const f=await fixture(t);
  const {read,call}=directorClient(f);
  const first=await read();
  const args={mode:'execute',request_id:'script-once',state_id:first.state_id};
  const command=name=>({name,args});
  await f.api('director/tools/call',{...command('generate_script'),session_id:'outline-ffffffff'},404);
  await f.api('director/tools/call',{...command('generate_script'),model_config:{}},400);
  await call('generate_script',{mode:'execute',request_id:'no-state'},400);
  await call('generate_script',{...args,script_input:{}},400);
  await call('generate_script',{...args,configurable:{session_id:'other'}},400);
  await call('approve',{},400);
  await call('toString',{},400);
  const {job_id}=await call('generate_script',args);
  assert.equal((await call('generate_script',args)).job_id,job_id);
  await call('generate_script',{...args,request_id:'duplicate'},409);
  await call('generate_script',{...args,regenerate:true},409);
  await call('generate_atlas',args,409);
  assert.equal((await f.wait(job_id)).status,'completed');
  assert.equal((await call('get_job_status',{job_id})).status,'completed');
  const second=await f.api('projects',{name:'隔离项目'},201);
  await f.api('director/tools/call',{session_id:second.session_id,name:'get_job_status',args:{job_id}},404);
  for(const endpoint of ['node/status','pipeline/status']) {
    const query=endpoint+'?job_id='+job_id;
    await f.api(query+'&session_id='+second.session_id,undefined,404);
    assert.equal((await f.api(query+'&session_id='+f.sid)).job_id,job_id);
    assert.equal((await f.api(query)).job_id,job_id);
  }
  const changed=await read();
  assert.notEqual(changed.state_id,first.state_id);
  await call('generate_action',{...args,all:true,request_id:'outdated'},409);
  assert.equal((await f.counts()).script,1);
  assert.equal((await f.counts()).action,0);
  await f.restart();
  const cold=await read();
  assert.equal(cold.state_id,changed.state_id);
  assert.equal((await call('generate_script',args)).job_id,job_id);
  assert.equal((await f.counts()).script,0);
});

test('导演工具感知 CLI 新发布的剧本，拒绝旧状态，局部图使用读到的当前版本',async t=>{
  const f=await fixture(t);
  const {cliProject}=await import('./cli-project.mjs');
  const {demoModels}=await import('./demo-fixture.mjs');
  const {read,execute,call}=directorClient(f);
  assert.equal((await f.state()).script_stage,null);
  const {state_id}=await read();
  const result=await cliProject(null,{runDir:join(f.root,f.sid),models:demoModels().models});
  const current=await read('scenes');
  assert.equal(current.base_id,result.publication_id);
  assert.notEqual(current.state_id,state_id);
  assert.equal(current.total,1);
  await call('generate_script',{mode:'execute',state_id,request_id:'stale-before-cli'},409);
  const {response}=await execute('generate_action',{scene_id:current.items[0].scene_id,regenerate:true});
  assert.equal(response.target.scope,'scene');
  assert.equal((await f.counts()).script,0);
  assert.equal((await f.counts()).action,1);
  assert.equal((await f.state()).script_stage.revision_id,(await read('versions',{node:'script'})).items[0].revision_id);
});

function agentApi(f) {
  const status=()=>f.api('director/status?session_id='+f.sid);
  const wait=async()=>{
    for(let i=0;i<400;i++) {
      const state=await status();
      if(!['running','stopping'].includes(state.status)) return state;
      await delay(50);
    }
    assert.fail('等待导演任务超时');
  };
  const start=async args=>{
    await f.api('director/start',{goal:'按当前进度继续制作',mode:'execute',request_id:randomId(),...args});
    return wait();
  };
  const resume=async ({run_id,interrupt_id},action='continue')=>{
    await f.api('director/resume',{run_id,interrupt_id,request_id:randomId(),action});
    return wait();
  };
  return {wait,start,resume,status};
}
const randomId=()=>crypto.randomUUID();
const propose=(name,args={},expected_count)=>({action:'plan',message:'更新制作计划',expected_count,
  steps:[{tool:'generate_'+name,args,purpose:'制作'+name}]});

test('导演决策图 HTTP 原计划改为只做剧本，重启后沿用成果继续制作，不重复提交',async t=>{
  const f=await fixture(t);
  const agent=agentApi(f);
  const first=propose('script');
  first.steps.push(...propose('atlas').steps);
  await f.counts([first]);
  const plan=await agent.start({mode:'plan',goal:'先做剧本和图集'});
  assert.equal(plan.plan.length,2,JSON.stringify(plan));
  const {run_id,revision,interrupt_id}=plan;
  const command={run_id,revision,interrupt_id,message:'先只做第一项',request_id:randomId()};
  const second=await f.api('projects',{name:'独立项目'},201);
  await f.api('director/message',{...command,session_id:second.session_id},409);
  await f.api('director/message',{...command,mode:'execute'},400);
  await f.api('director/message',{...command,approved_review_id:'fake'},400);
  await f.restart();
  await f.counts([{...propose('script'),expected_reply:command.message,expected_scenes:0},
    {action:'finish',message:'剧本已完成，图集暂缓。',expected_scenes:1}]);
  const responses=await Promise.all([f.api('director/message',command),f.api('director/message',command)]);
  assert.equal(responses.filter(row=>row.replayed).length,1);
  const revised=await agent.wait();
  assert.equal(revised.waiting?.kind,'plan',JSON.stringify(revised));
  assert.equal(revised.revision,1);
  assert.equal(revised.plan.length,1);
  assert.equal((await f.counts()).script,0);
  await f.api('director/resume',{run_id,interrupt_id,request_id:randomId(),action:'confirm'},409);
  const done=await agent.resume(revised,'confirm');
  assert.equal(done.status,'completed',JSON.stringify(done));
  assert.equal(done.used,1);
  assert.equal((await f.counts()).script,1);
  assert.equal((await f.state()).atlas_stage?.all_ready,undefined);
  await f.restart();
  const restored=await agent.status();
  assert.deepEqual(restored.messages,done.messages);
  assert.equal((await f.counts()).director,undefined);
  const followup={run_id,revision:restored.revision,message:'现在继续做刚才的第二项',request_id:randomId()};
  await f.counts([{...propose('atlas'),expected_reply:followup.message,expected_scenes:1},
    {action:'finish',message:'图集已完成。'}]);
  await f.api('director/message',followup);
  const next=await agent.wait();
  assert.equal(next.plan[0]?.tool,'generate_atlas',JSON.stringify(next));
  assert.equal(next.history[0].tool,'generate_script');
  assert.equal(next.decisions,4);
  const final=await agent.resume(next,'confirm');
  assert.equal(final.status,'completed',JSON.stringify(final));
  assert.equal(final.run_id,run_id);
  assert.equal(final.used,2);
  assert.equal((await f.counts()).script,0);
  assert.equal((await f.state()).atlas_stage.all_ready,true);
  assert.equal((await f.api('director/message',followup)).replayed,true);
  assert.equal((await f.counts()).director,2);
});

test('导演决策图 HTTP 从对话到九节点，重启后按人工定稿继续，视频预审与逐镜决定均由用户完成',async t=>{
  const f=await fixture(t,false,null,true);
  const {createOutlineSession}=await import('./pipeline.mjs');
  const root=join(f.root,f.sid);
  await writeFile(join(root,'project.json'),JSON.stringify({name:'导演决策'}));
  await writeFile(join(root,'session.json'),JSON.stringify(createOutlineSession({session_id:f.sid})));
  const agent=agentApi(f);
  assert.equal((await agent.status()).status,'idle');
  await f.counts([propose('outline',turns[0])]);
  const first=await agent.start();
  assert.equal(first.waiting?.kind,'outline',JSON.stringify(first));
  assert.equal(first.history.length,1);
  assert.equal((await f.state()).session.turn_count,1,JSON.stringify(first));
  await f.restart();
  assert.equal((await agent.status()).interrupt_id,first.interrupt_id);
  for(const [index,turn_input] of turns.slice(1).entries()) {
    await f.api('session/turn',{turn_input,turn_number:index+2});
  }
  await f.api('session/turn',{turn_number:5,turn_input:{confirm:true}});
  const scene_id='scene_001',shot_ids=['scene_001_shot_001'];
  await f.counts([propose('script'),{action:'inspect',tool:'get_project_state',args:{view:'scenes'},purpose:'确认首场'},
    propose('atlas'),propose('action',{scene_id}),propose('storyboard',{scene_id},0),
    {action:'inspect',tool:'get_project_state',args:{view:'shots'},purpose:'确定镜号',expected_count:1},
    propose('camera',{shot_ids}),propose('art',{all:true}),propose('keyframe',{shot_ids}),propose('video',{shot_ids})]);
  const waiting=await agent.resume(first);
  assert.equal(waiting.waiting?.kind,'frame_review',JSON.stringify(waiting));
  assert.equal(waiting.used,9);
  assert.equal(waiting.history[0].status,'approved');
  assert.deepEqual(waiting.history.filter(s=>s.status!=='read').map(s=>s.tool),
    ['outline','script','atlas','action','storyboard','camera','art','keyframe','video'].map(n=>'generate_'+n));
  assert.deepEqual(await f.counts(),{script:1,action:1,storyboard:3,art:1,vision:1,keyframe:1,director:10});
  const approval=(await f.state()).pending_review.review_id;
  assert.ok(approval);
  assert.ok(!JSON.stringify(waiting).includes(approval));
  await f.api('director/resume',{run_id:waiting.run_id,interrupt_id:waiting.interrupt_id,action:'confirm',request_id:randomId()},409);
  const still=await agent.resume(waiting);
  assert.equal(still.waiting.kind,'frame_review');
  assert.equal((await f.counts()).video,undefined);
  const cancel=await f.api('director/cancel',{run_id:waiting.run_id});
  assert.equal(cancel.status,'cancelled');
  assert.equal((await f.state()).pending_review.review_id,approval);

  // 用户在原工作台预审和逐镜签收。导演只能查询结果，不能提交或签收。
  await f.counts([propose('video',{shot_ids}),{action:'finish',message:'用户已审核该片段。'}]);
  const again=await agent.start({goal:'请跟进预审后的视频进度'});
  assert.equal(again.waiting.kind,'frame_review');
  await localJob(f,'seedance',{shot_ids,approved_review_id:approval});
  const reviewWait=await agent.resume(again);
  assert.equal(reviewWait.waiting?.kind,'video_review',JSON.stringify(reviewWait));
  const {review}=await f.api('node/cut',{mode:'check'});
  assert.ok(!JSON.stringify(reviewWait).includes(review.review_id));
  const {revision_id,shot_id}=review.items[0];
  await f.api('node/cut/review',{decision:'approve',clips:[{shot_id,revision_id}],request_id:randomId(),
    review_id:review.review_id,interrupt_id:review.interrupt_id});
  const done=await agent.resume(reviewWait);
  assert.equal(done.status,'completed',JSON.stringify(done));
  assert.equal(done.history[0].status,'approved');
  assert.equal((await f.counts()).video,1);

  // 同一镜头的旧片段已通过。若本次预审取消，不能沿用那份批准。
  await f.counts([propose('video',{shot_ids,regenerate:true})]);
  const remake=await agent.start({goal:'重做刚才的视频',allow_regenerate:true});
  assert.equal(remake.waiting?.kind,'frame_review',JSON.stringify(remake));
  await f.api('seedance/review',{review_id:(await f.state()).pending_review.review_id,decision:'cancel'});
  const blocked=await agent.resume(remake);
  assert.equal(blocked.error,'HUMAN_REVIEW',JSON.stringify(blocked));
  assert.equal((await f.counts()).video,1);
});

test('导演决策图 HTTP 在大纲已确认的项目直接选镜，先展示计划，审批前项目变化使原计划失效',async t=>{
  const f=await fixture(t,true);
  const init=await f.wait((await f.start('initial',{include_visual:true})).job_id);
  assert.equal(init.status,'completed',init.error);
  const {items}=await directorClient(f).read('shots');
  const shot_ids=[items[1].shot_id];
  const inputs={scope:{shot_ids},goal:'只重做第二个镜头的首帧',allow_regenerate:true,mode:'plan'};
  const agent=agentApi(f);
  const decision=propose('keyframe',{shot_ids,regenerate:true});
  const before=await f.counts([decision]);
  const planned=await agent.start(inputs);
  assert.equal(planned.waiting?.kind,'plan',JSON.stringify(planned));
  assert.equal((await f.counts()).keyframe,before.keyframe);
  await writeFile(join(f.root,f.sid,'keyframe_placement.json'),JSON.stringify({shots:{
    [shot_ids[0]]:{characters:[{id:'john',state:'站立'}]}}}));
  const blocked=await agent.resume(planned,'confirm');
  assert.equal(blocked.status,'blocked',JSON.stringify(blocked));
  assert.equal((await f.counts()).keyframe,before.keyframe);
  await f.counts([decision,{action:'finish',message:'已重画第二镜。'}]);
  const done=await agent.start({...inputs,mode:'execute'});
  assert.equal(done.status,'completed',JSON.stringify(done));
  assert.equal(done.used,1);
  assert.equal((await f.counts()).keyframe,before.keyframe+1);
  assert.deepEqual(done.history[0].target.shot_ids,shot_ids);
  assert.equal((await f.counts()).script,before.script);
});

test('导演决策图 HTTP 服务在推理中退出，恢复时不重发没有回执的请求',async t=>{
  const f=await fixture(t);
  const agent=agentApi(f);
  await f.counts([{hold:true}]);
  const input={mode:'execute',goal:'先生成剧本',request_id:randomId()};
  const {run_id}=await f.api('director/start',input);
  for(let i=0;i<100 && !(await f.counts()).director;i++)await delay(25);
  assert.equal((await f.counts()).director,1);
  const message={run_id,revision:0,message:'改成只检查现状',mode:'discuss',request_id:randomId()};
  const queued=await f.api('director/message',message);
  assert.equal(queued.pending.text,message.message);
  await f.restart();
  const stalled=await agent.status();
  assert.equal(stalled.status,'interrupted');
  assert.equal(stalled.message,stalled.waiting.message);
  assert.equal(stalled.run_id,run_id);
  assert.equal(stalled.waiting.kind,'recovery');
  assert.equal(stalled.pending.text,message.message);
  assert.equal((await f.api('director/start',input)).replayed,true);
  await f.api('director/start',{...input,request_id:randomId()},409);
  await f.counts([propose('script')]);
  const done=await agent.resume(stalled);
  assert.equal(done.status,'blocked',JSON.stringify(done));
  assert.equal(done.error,'SUBMISSION_UNKNOWN');
  assert.equal(done.unapplied,message.message);
  assert.equal(done.can_message,false);
  await f.api('director/message',{...message,request_id:randomId()},409);
  assert.equal((await f.counts()).director,undefined);
  assert.equal((await f.counts()).script,0);
});

test('导演决策图 HTTP 多窗口并发启动和确认只执行一次，另一个项目不可读取或恢复',async t=>{
  const f=await fixture(t);
  const agent=agentApi(f);
  const {read}=directorClient(f);
  const before=await read();
  await f.api('config',{director_model:'new-offline-director'});
  assert.equal((await read()).state_id,before.state_id);
  const second=await f.api('projects',{name:'导演任务隔离测试'},201);
  await f.counts([propose('script'),{action:'finish',message:'剧本已完成'}]);
  const command={request_id:randomId(),goal:'只生成剧本'};
  const [a,b]=await Promise.all([f.api('director/start',command),f.api('director/start',command)]);
  assert.equal(a.run_id,b.run_id);
  assert.equal([a,b].filter(row=>row.replayed).length,1);
  const pause=await agent.wait();
  assert.equal(pause.waiting?.kind,'plan');
  assert.equal((await f.counts()).director,1);
  assert.equal((await f.counts()).script,0);
  const {run_id,interrupt_id}=pause;
  const resume={action:'confirm',run_id,interrupt_id,request_id:randomId()};
  await f.api('director/status?session_id='+second.session_id+'&run_id='+run_id,undefined,404);
  await f.api('director/resume',{...resume,session_id:second.session_id},409);
  await f.api('director/cancel',{run_id,session_id:second.session_id},409);
  await f.api('director/resume',{...resume,approved_review_id:'fake'},400);
  await f.api('director/resume',{...resume,interrupt_id:'invalid'},409);
  const responses=await Promise.all([f.api('director/resume',resume),f.api('director/resume',resume)]);
  assert.equal(responses.filter(row=>row.replayed).length,1);
  const done=await agent.wait();
  assert.equal(done.status,'completed',JSON.stringify(done));
  assert.equal(done.used,1);
  assert.equal((await f.counts()).director,2);
  assert.equal((await f.counts()).script,1);
});
