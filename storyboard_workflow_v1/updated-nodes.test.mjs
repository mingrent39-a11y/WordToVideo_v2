import test from 'node:test';
import {attachVisualResults} from './visual-stages.mjs';
import { planVideos } from './seedance-plan.mjs';
import { buildRequest } from '../seedance生成节点/seedance-node-v2/node.mjs';
import assert from 'node:assert/strict';
import {mkdtemp,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {demoModels,demoOutline} from './demo-fixture.mjs';
import {runDownstreamPipeline} from './pipeline.mjs';
import {assemble} from '../action_sequence_node_v3/node.mjs';

test('动作 V3 拒绝错序对白和口播超时',()=>{
  const job={lines:[{id:'D01',line:'one two three four five'}]};
  assert.throws(()=>assemble(job,[{action:'开口[D02]',duration_sec:3}]),/乱序/);
  assert.throws(()=>assemble(job,[{action:'开口[D01]',duration_sec:2}]),/口播/);
});

test('新项目经大纲、剧本、动作、图集、美术、三阶段分镜、视觉裁剪交付首帧',t=>exercisePipeline(t));

async function exercisePipeline(t,fault){
  const runDir=await mkdtemp(join(tmpdir(),'workflow-v2-'));
  t.after(()=>rm(runDir,{recursive:true,force:true}));
  const fixture=demoModels(fault);
  const result=await runDownstreamPipeline(await demoOutline(),fixture.models,{runDir,media:{enable_keyframe:true}});
  const {delivered,injected}=fixture;
  const id='scene_001_shot_001';
  assert.equal(result.visual_all_ready,true,JSON.stringify(result.media_results));
  assert.equal(delivered.camera_setup.shot_id,id);
  assert.equal(delivered.storyboard_shot.shot_id,id);
  assert.equal(delivered.art_assets.status,'succeeded');
  assert.equal(delivered.storyboard_shot.shot_spec.action_sequence[0].dialogues.length,3);
  assert.ok((await stat(delivered.camera_setup.camera_base_image)).size);
  assert.match(result.storyboard_markdown,/What's the matter/);
  const plan = await planVideos(result.storyboard_sheet, { runDir, config: {} });
  const payload = buildRequest(plan.shots[0].input, { model: 'mock' });
  assert.deepEqual(JSON.parse(payload.content[0].text).shot.action_sequence[0].dialogues,
    delivered.storyboard_shot.shot_spec.action_sequence[0].dialogues);
  if(fault)assert.ok(injected);
}

test('手动切换连续或切镜优先于旧机位判定',()=>{
  const shots=['a','b','c'].map(shot_id=>({shot_id,scene_id:'s'}));
  const camera={results:[{shot_id:'a',transition:'cut'},{shot_id:'b',transition:'continuous'}]};
  const sheet={shots,scenes:[{shots}]};
  const out=attachVisualResults(sheet,camera,null,{a:'continuous',b:'cut',c:'continuous'});
  for(const list of [out.shots,out.scenes[0].shots]){
    assert.equal(list[0].transition_to_next,'continuous');
    assert.equal(list[1].transition_to_next,'cut');
    assert.equal(list[2].transition_to_next,'scene_end');
  }
  assert.equal(attachVisualResults(sheet,camera,null).shots[0].transition_to_next,'cut');
});

if(process.env.WTV_OFFLINE_STRESS==='1'){
  test('本地四路并发，轮换注入分镜和机位短暂故障',async t=>{
    const times=[];
    const faults=[undefined,'camera','storyboard'];
    await Promise.all(Array.from({length:4},async(_,worker)=>{
      for(let i=0;i<6;i++){
        const start=performance.now();
        await exercisePipeline(t,faults[(worker+i)%3]);
        times.push(Math.round(performance.now()-start));
      }
    }));
    times.sort((a,b)=>a-b);
    t.diagnostic('完成 '+times.length+' 次，P50 '+times[11]+' ms，P95 '+times[22]+' ms');
  });
}

import {recoverScene,repairRequest,sceneProfile} from './scene-recovery.mjs';
import {repairScriptScene} from '../script_node_v2/repair.mjs';

test('剧本修复只开放叙述行，禁止对白修改、新增对白和跨行注入',async()=>{
  const master={characters:[],scene_001:{script:'他走过去。\nMike: Hello!',location_id:'hall'}};
  const revise=edit=>repairScriptScene({scene_id:'scene_001',master},{complete:()=>({status:'repaired',reason:'走廊',edits:[edit]})});
  for(const edit of [{id:'line_2',description:'a'},{id:'line_0',description:'Mike: Bye'},{id:'line_0',description:'换行\n注入'}])
    await assert.rejects(revise(edit),/权限/);
  assert.equal((await revise({id:'line_0',description:'他停下。'})).script,'他停下。\nMike: Hello!');
  assert.equal(repairRequest({}, {status:'needs_input',issues:['缺少角色外观']}),undefined);
});

for(const deny of [false,true])test('分镜反馈回剧本再经动作和分镜验证 '+(deny?'拒绝重复修订':'发布一致候选'),async t=>{
  const runDir=await mkdtemp(join(tmpdir(),'repair-'));
  t.after(()=>rm(runDir,{recursive:true,force:true}));
  const {models,calls}=demoModels();
  const script=models.scriptModel.complete,board=models.storyboardModel.complete;
  let first=true,repairs=0;
  models.scriptModel.complete=args=>{
    if(!args.input?.editable)return script(args);
    repairs++;
    assert.equal(args.input.request.scene_id,'scene_001');
    assert.equal(args.input.profile.layout,'教室');
    return {status:'repaired',reason:'改走位',edits:[{id:'line_0',description:'John 在课桌旁收起项目记录本，Mike 走近。'}]};
  };
  models.storyboardModel.complete=args=>{
    if(first){first=false;return {status:'needs_input',issues:['底图没有可用通道'],shots:[]};}
    if(args.kind==='profile')return {layout:'教室',available:['课桌'],unconfirmed:[],unavailable:[]};
    if(args.kind==='review_candidate')return {status:deny?'needs_input':'ready',reason:'空间审核'};
    return board(args);
  };
  const execute=async()=>runDownstreamPipeline(await demoOutline(),models,{runDir,media:{enable_keyframe:false}});
  if(deny){
    await assert.rejects(execute(),/重复的剧本修订方案/);
    assert.equal(repairs,2);
  }else{
    const result=await execute();
    assert.match(result.script.scene_001.script,/改|课桌旁收起/);
    assert.equal(result.action_inputs[0].scene.script,result.script.scene_001.script);
    assert.deepEqual(result.storyboard_inputs[0].action_output.scene_001.action_sequence,result.action_results[0].action_sequence);
    assert.equal(result.storyboard_results[0].scene_recovery.status,'ready');
    assert.equal(repairs,1);
    const cache=new Map(),checkpoint={read:k=>cache.get(k),write:(k,v)=>cache.set(k,v)};
    const model={complete:()=>({layout:'a',available:[],unconfirmed:[],unavailable:[]})};
    const profile=await sceneProfile(result.storyboard_inputs[0],model,checkpoint);
    assert.deepEqual(await sceneProfile(result.storyboard_inputs[0],{},checkpoint),profile);
  }
  assert.equal(calls.action,2);
  assert.equal(calls.keyframe,0);
  assert.equal(calls.art,0);
});

import {finishScript,finishActions,finishAtlas,sceneRepairBase,publishSceneRepair,recoverScopes,restoreFrames,prepareArt,finishArt} from './state/keyframes.mjs';
import {masterOf,rebuildScript} from './state/scripts.mjs';
for(const parallel of [false,true])test(parallel?'场景修复仅允许同一次执行的美术先发布，保留已采用的图片':'修复采用时核对基准版本，三节点一起发布，重启后使用同一份剧本',async t=>{
  const runDir=await mkdtemp(join(tmpdir(),'scene-repair-'));
  t.after(()=>rm(runDir,{recursive:true,force:true}));
  const demo=demoModels();
  const result=await runDownstreamPipeline(await demoOutline(),demo.models,{runDir,media:{enable_keyframe:parallel}});
  const ws={run_dir:runDir,session_id:'outline-12345678'};
  finishScript(ws,{node_id:'script_node_v2',script:result.script,script_input:result.script_input,
    direction_spec:result.direction_spec,action_inputs:result.action_inputs},'script');
  finishActions(ws,{node_id:'action_sequence_node_v3',action_inputs:result.action_inputs,action_results:result.action_results,all_ready:true},'action');
  finishAtlas(ws,result.atlas_stage);
  const prepared=parallel && prepareArt(ws);
  const before=structuredClone(ws);
  const base=sceneRepairBase(ws);
  const master=masterOf(ws.script_stage);
  master.scene_001.script=master.scene_001.script.replace('在教室里','在课桌旁');
  const stage=rebuildScript(ws.script_stage,master);
  const candidate={node_id:'storyboard_node_v2',uses_atlas:true,all_ready:true,storyboard_sheet:result.base_storyboard_sheet,
    storyboard_results:result.storyboard_results,storyboard_inputs:result.storyboard_inputs,
    repaired:{scriptStage:stage,actions:result.action_results}};
  assert.throws(()=>publishSceneRepair(ws,candidate,'outdated','bad'),/新版本/);
  assert.equal(sceneRepairBase(ws),base);
  let artRevision;
  if(parallel){
    ws.workflow_job={job_id:'run',status:'running'};
    ws.latest_job={job_id:'repair',workflow_id:'run'};
    ws.art_job={job_id:'unrelated',workflow_id:'run'};
    const input=ws.script_stage.script.packages.art_input;
    finishArt(ws,prepared,{visual_style:input.visual_style,characters:[{...input.characters[0],
      status:'succeeded',image:demo.delivered.camera_setup.camera_base_image}]},{requestId:'art-peer'});
    artRevision=ws.art_stage.characters[0].revision_id;
    assert.ok(artRevision);
    assert.throws(()=>publishSceneRepair(ws,candidate,base,'repair'),/新版本/);
    ws.art_job.job_id='art-peer';
  }
  const board=publishSceneRepair(ws,candidate,base,'repair');
  if(parallel)assert.equal(ws.art_stage.characters[0].revision_id,artRevision);
  assert.notEqual(board.publication_id,base);
  assert.equal(ws.script_stage.publication_id,board.publication_id);
  assert.equal(ws.action_stage.publication_id,board.publication_id);
  recoverScopes(before);
  restoreFrames(before);
  assert.equal(before.script_stage.script.scene_001.script,master.scene_001.script);
  assert.deepEqual(before.storyboard_stage.storyboard_sheet.shots,board.storyboard_sheet.shots);
});

import {guardedModel} from './state/model-calls.mjs';
import {jobCheckpoint} from './state/checkpointer.mjs';

async function repairFixture(t,failAt){
  const runDir=await mkdtemp(join(tmpdir(),'repair-graph-'));
  t.after(()=>rm(runDir,{recursive:true,force:true}));
  const stage=await runDownstreamPipeline(await demoOutline(),demoModels().models,{runDir,media:{enable_keyframe:false}});
  const input=structuredClone(stage.storyboard_inputs[0]);
  const failure={status:'needs_input',issues:['底图没有可用通道']};
  const events=[],sent=[],histories=[];
  let round=0,board;
  const models={
    scriptModel:{complete:({input})=>{
      sent.push('script');
      histories.push(structuredClone(input.history));
      round++;
      board=demoModels().models.storyboardModel;
      return {status:'repaired',reason:'重排走位',edits:[{id:'line_0',description:'John 在第'+round+'排课桌旁收起项目记录本。'}]};
    }},
    actionModel:{complete:args=>{
      sent.push('action');
      if(failAt==='action' && round===1)return [];
      return demoModels().models.actionModel.complete(args);
    }},
    storyboardModel:{complete:args=>{
      sent.push(args.kind??'board');
      if(args.kind==='profile')return {layout:'教室',available:['课桌'],unconfirmed:[],unavailable:[]};
      if(args.kind==='review_candidate')return {status:failAt==='review' && round===1?'needs_input':'ready',reason:'走位复核'};
      if(failAt==='asset')return {status:'needs_input',issues:['缺少角色外观'],shots:[]};
      if(failAt==='storyboard' && round===1)return {...failure,shots:[]};
      return board.complete(args);
    }},
  };
  return {params:{stage,index:0,input,failure,models,onEvent:e=>events.push(e)},events,sent,histories,runDir};
}

for(const failed of ['action','storyboard','review'])test('单场修复图从 '+failed+' 回退，下一轮只采用通过复核的候选',async t=>{
  const {params,events,sent,histories}=await repairFixture(t,failed);
  const before=structuredClone(params.stage.script);
  const result=await recoverScene(params);
  assert.equal(result.report.status,'ready');
  assert.equal(result.report.round,2);
  assert.equal(result.report.calls,sent.length);
  assert.equal(histories[1][0].failed_step,failed);
  assert.deepEqual(events.filter(e=>e.type==='scene_repair').map(e=>e.round),[1,2]);
  assert.deepEqual(events.filter(e=>e.type==='scene_repair_step'&&e.next==='begin_round').map(e=>e.step),
    ['inspect_space',{action:'regenerate_action',storyboard:'replan_storyboard',review:'review_candidate'}[failed]]);
  assert.equal(sent.filter(x=>x==='review_candidate').length,failed==='review'?2:1);
  assert.equal(sent.filter(x=>x==='board').length,{action:3,storyboard:4,review:6}[failed]);
  assert.deepEqual(params.stage.script,before);
  assert.match(result.stage.script.scene_001.script,/第2排/);
  assert.deepEqual(result.input.atlas,params.input.atlas);
});

test('重新分镜发现缺少角色外观，不追加剧本修订',async t=>{
  const {params,sent}=await repairFixture(t,'asset');
  const {report}=await recoverScene(params);
  assert.equal(report.stop_code,'STORYBOARD_NEEDS_INPUT');
  assert.match(report.reason,/缺少角色外观/);
  assert.deepEqual(sent,['profile','script','action','board']);
});

test('预算在三阶段分镜内部耗尽也转人工，恢复同一检查点不会重置预算',async t=>{
  const {params,sent,runDir}=await repairFixture(t);
  const execute=()=>recoverScene({...params,maxCalls:4,checkpoint:jobCheckpoint(runDir,'repair')});
  params.failure.recovery=[{strategy:'retry_transport',outcome:'attempt',message:'503'}];
  for(let i=0;i<2;i++){
    const {report,result}=await execute();
    params.failure.recovery=[];
    assert.equal(result,undefined);
    assert.equal(report.status,'needs_input');
    assert.equal(report.stop_code,'RECOVERY_BUDGET');
    assert.equal(report.requires_human,true);
    assert.equal(report.calls,4);
    assert.deepEqual(sent,['profile','script','action','board']);
  }
});

test('单场修复图保护独立对白、叙述行权限及轮次上限',async t=>{
  const {params,sent}=await repairFixture(t,'review');
  const input=structuredClone(params.input);
  input.action_output.scene_001.action_sequence[0].dialogues[0].line='独立台词';
  assert.equal((await recoverScene({...params,input})).report.stop_code,'DIALOGUE_CONFLICT');
  assert.equal(sent.length,0);
  const limited=await recoverScene({...params,maxRounds:1});
  assert.equal(limited.report.stop_code,'ROUND_LIMIT');
  assert.match(limited.report.reason,/走位复核/);
  assert.equal(limited.stage,undefined);
  params.models.scriptModel.complete=()=>({status:'repaired',reason:'越权',edits:[{id:'line_0',description:'John: test'}]});
  assert.equal((await recoverScene(params)).report.stop_code,'REPAIR_LOCKED');
  params.models.scriptModel.complete=()=>({status:'needs_input',reason:'需确认场地',edits:[]});
  assert.equal((await recoverScene(params)).report.stop_code,'SCRIPT_NEEDS_INPUT');
});

test('在复核前中断，恢复只执行复核，完成后复用同一份候选',async t=>{
  const {params,sent,runDir}=await repairFixture(t);
  const execute=onEvent=>recoverScene({...params,onEvent,checkpoint:jobCheckpoint(runDir,'repair')});
  await assert.rejects(execute(e=>{if(e.next==='review_candidate')throw Error('模拟中断');}),/模拟中断/);
  assert.equal(sent.length,6);
  const first=await execute();
  assert.equal(first.report.calls,7);
  assert.equal(first.report.status,'ready');
  assert.equal(sent.at(-1),'review_candidate');
  const again=await execute();
  assert.deepEqual(again.report,first.report);
  assert.equal(sent.length,7);
});

test('分镜中途重启，已收到的模型回执不重复扣预算，回执不明也不重发',async t=>{
  const {params,sent,runDir}=await repairFixture(t);
  const checkpoint=jobCheckpoint(runDir,'repair');
  const board=params.models.storyboardModel;
  let stopped=false;
  params.models.storyboardModel=guardedModel(board,{
    ...checkpoint,write(key,value){
      checkpoint.write(key,value);
      if(!stopped && sent.at(-1)==='board'){stopped=true;throw Error('回执已存，模拟中断');}
    },
  },'board');
  const execute=()=>recoverScene({...params,checkpoint,maxCalls:7});
  await assert.rejects(execute(),/模拟中断/);
  assert.equal(sent.length,4);
  const {report}=await execute();
  assert.equal(report.status,'ready');
  assert.equal(report.calls,7);
  assert.equal(sent.length,7);
  const unknown=jobCheckpoint(runDir,'unknown');
  let attempts=0;
  params.models.storyboardModel=guardedModel({complete:()=>{attempts++;throw Error('丢失回执');}},unknown,'board');
  await assert.rejects(recoverScene({...params,checkpoint:unknown}),/丢失回执/);
  await assert.rejects(recoverScene({...params,checkpoint:unknown}),{code:'SUBMISSION_UNKNOWN'});
  assert.equal(attempts,1);
});
