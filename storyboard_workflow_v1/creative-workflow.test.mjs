import {test} from 'node:test';
import {childReady} from './test-support/child-ready.mjs';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {mkdtemp,readFile,rm,stat} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {cases} from '../interaction_agent_node_v1/integration/cases.mjs';
import {digest,snapshot} from '../interaction_agent_node_v1/integration/regression/replay.mjs';
const {samples}=await snapshot();

async function service(t,id) {
  const root=await mkdtemp(join(tmpdir(),'workflow-creative-http-'));
  let child,base,sid;
  const stop=async()=>{
    if(child && child.exitCode===null && !child.signalCode) {
      const closed=once(child,'exit');
      child.kill();
      await closed;
    }
  };
  t.after(async()=>{await stop();await rm(root,{recursive:true,force:true});});
  async function restart(reject='') {
    await stop();
    child=spawn(process.execPath,['creative-test-server.mjs'],{cwd:import.meta.dirname,stdio:['ignore','ignore','inherit','ipc'],
      env:{...process.env,WORKFLOW_RUN_DIR:root,WTV_TEST_SAMPLE:id,WTV_TEST_REJECT:reject}});
    const port=await childReady(child);
    base='http://127.0.0.1:'+port+'/api/';
  }
  await restart();
  const api=async (path,body,code=200)=>{
    const response=await fetch(base+path,{headers:{'content-type':'application/json',connection:'close'},
      ...(body && {method:'POST',body:JSON.stringify({session_id:sid,...body})})});
    const data=await response.json();
    assert.equal(response.status,code,path+' '+JSON.stringify(data).slice(0,350));
    return data;
  };
  const poll=async job_id=>{
    for(let i=0;i<180;i++) {
      const job=await api('node/status?session_id='+sid+'&job_id='+job_id);
      if(job.status!=='running')return job;
      await delay(50);
    }
    assert.fail('剧本阶段未返回');
  };
  sid=(await api('projects',{name:'独立验证 '+cases[id].label},201)).session_id;
  const current=()=>api('session/state?session_id='+sid);
  const send=(n,turn_input,code)=>api('session/'+(n===1?'start':'turn'),{turn_number:n,turn_input},code);
  const play=(i,code)=>send(i+1,{base_turn:i,...(typeof cases[id].turns[i]==='string'?{user_text:cases[id].turns[i]}:cases[id].turns[i])},code);
  const history=()=>api('outlines/history?session_id='+sid);
  const calls=async()=>(await readFile(join(root,'model-calls.txt'),'utf8')).trim().split('\n');
  return {api,restart,current,play,poll,sid,send,history,calls,root:join(root,sid),base};
}

test('正式服务只读制作现场，拒绝旧演示向导的写请求',async t=>{
  const {base,api}=await service(t,'ad');
  assert.equal((await api('health')).replay,false);
  assert.equal((await fetch(new URL('/studio',base))).status,200);
  assert.equal((await fetch(new URL('/demo/poster.png',base))).status,404);
  const projects=await api('projects');
  const stale=await fetch(base+'projects',{method:'POST',
    headers:{'content-type':'application/json','X-WTV-Replay':'1'},body:JSON.stringify({name:'不应创建'})});
  assert.equal(stale.status,409);
  assert.match((await stale.json()).error,/演示/);
  assert.deepEqual(await api('projects'),projects);
});

test('HTTP 新建项目 → 多轮交互 → 手动确认 → V3 剧本 → 历史分支与重启',async t=>{
  const {api,current,play,poll,root,send,restart,calls,history,sid}=await service(t,'ad');
  assert.equal((await current()).session.outline_engine,'interaction_agent_node_v1');
  const [a,b]=await Promise.all([play(0),play(0)]);
  assert.equal(a.session.turn_count,1);
  assert.equal(a.session.turn_count,b.session.turn_count);
  assert.equal(a.stage,'collecting');
  assert.equal(a.node_id,'interaction_agent_node_v1');
  assert.equal(a.outline_graph.status,'waiting');
  assert.equal(a.script_input,undefined);
  assert.equal(a.downstream_preview,null);
  assert.deepEqual(await calls(),['chat']);
  await api('node/script',{request_id:'not-ready',script_input:samples.ad.packet},409);
  await api('pipeline/start',{mode:'continue',request_id:'not-ready'},409);
  await api('pipeline/start',{mode:'batch',request_id:'not-ready'},409);
  await api('director/tools/call',{name:'generate_outline',args:{user_text:'确认大纲！'}},400);
  await restart();
  assert.equal((await current()).outline_turns.at(-1).node_id,a.node_id);
  const second=await play(1);
  assert.equal(second.outline_graph.next_turn,3);
  const third=await play(2);
  assert(third.script_preflight.needs_style);
  assert.equal(third.stage,'ready_to_confirm');
  await send(4,{confirm:true},400);
  assert.equal((await current()).pending_outline,null);
  await assert.rejects(stat(join(root,'01_outline_bundle.json')),{code:'ENOENT'});
  const approval={approve:true,base_turn:3,base_revision:third.session.node_state.revision,script_settings:{style_id:samples.ad.style}};
  const final=await send(4,approval);
  assert.equal(final.outline_graph.status,'confirmed');
  assert.deepEqual(final.script_input,samples.ad.packet);
  assert.equal((await send(4,approval)).turn_number,4);
  assert.equal((await history()).revisions.length,4);
  await send(4,{approve:true},409);
  const read=async file=>JSON.parse(await readFile(join(root,file),'utf8'));
  assert.deepEqual((await read('01_outline_bundle.json')).script_input,samples.ad.packet);
  assert.deepEqual(await calls(),['chat','chat','chat','review']);
  await api('node/script',{request_id:'stale',script_input:{...samples.ad.packet,logline:'私换剧情'}},409);
  await api('node/script',{request_id:'wrong-turn',turn_number:2},409);
  const params={request_id:'script-v3',turn_number:4,script_input:final.script_input,direction_spec:final.direction_spec};
  const start=await api('node/script',params);
  const job=await poll(start.job_id);
  assert.equal(job.status,'completed',job.error);
  assert.equal((await api('node/script',params)).job_id,start.job_id);
  assert.deepEqual(await calls(),['chat','chat','chat','review','write','review_script']);
  assert.equal(digest(job.result.fidelity_review),samples.ad.review_hash);
  assert.equal(digest(await read('02_script/script.json')),samples.ad.script_hash);
  assert.deepEqual(await read('02_script/outline_review.json'),job.result.outline_review);
  assert.equal((await read('02_script/fidelity_review.json')).passed,true);
  await restart();
  const saved=await current();
  assert.equal(saved.session.turn_count,4);
  assert.equal(digest(saved.script_stage.fidelity_review),samples.ad.review_hash);
  assert.equal(saved.script_stage.outline_review.beats.at(-1).subtitle,'山折，给书一座山。');
  const approved=(await history()).selected;
  const edited=await send(5,{patch:{outline:{title:'变更标题'}}});
  assert(!edited.script_input);
  assert.equal((await current()).script_pending,true);
  assert.equal((await current()).script_stage,null);
  await assert.rejects(stat(join(root,'01_outline_bundle.json')),{code:'ENOENT'});
  await api('node/script',{request_id:'old',script_input:final.script_input},409);
  await api('node/action',{request_id:'not-confirmed'},409);
  const restore=async revision_id=>{
    const {base_id}=await history();
    const cmd={request_id:'restore-'+revision_id,base_id,operation:'restore',revision_id};
    await api('outlines/impact',cmd);
    await api('outlines/publish',cmd);
    return current();
  };
  const restored=await restore(approved);
  assert.equal(restored.session.turn_count,6);
  assert.equal(restored.outline_graph.turn,6);
  assert.equal(restored.outline_graph.status,'confirmed');
  assert.equal(restored.outline_graph.next_turn,undefined);
  assert.equal(restored.session.node_state.turn_number,4);
  assert.equal(restored.script_stage.revision_id,saved.script_stage.revision_id);
  const previous=(await history()).revisions.find(r=>r.turn===2);
  const branched=await restore(previous.id);
  assert.equal(branched.outline_graph.next_turn,8);
  assert.equal(branched.session.node_state.messages.length,2);
  await restart();
  const branch=await send(8,{base_turn:7,patch:{outline:{title:'恢复后继续创作'}}});
  assert.equal(branch.session.node_state.turn_number,3);
  assert.deepEqual(branch.session.history.filter(m=>m.role==='system').map(m=>m.turn),[6,7]);
  assert.deepEqual(branch.session.history.filter(m=>m.role==='user').map(m=>m.turn),[1,2,3,4,5,8]);
  assert.equal(branch.outline_graph.next_turn,9);
  assert.equal((await history()).revisions.length,8);
  assert.deepEqual(await calls(),['chat','chat','chat','review','write','review_script']);
  assert(!(JSON.stringify(await current())).includes('test-only'));
});

test('导演交接和跨进程恢复后，批量 API 与 CLI 复用同一份已审核剧本',async t=>{
  const {api,send,poll,sid,root,restart,current,calls}=await service(t,'ad');
  const {cliProject}=await import('./cli-project.mjs');
  const cli=()=>cliProject(null,{runDir:root,preview:true});
  const plan=()=>api('pipeline/plan',{mode:'batch',include_visual:false});
  const decision=p=>p.items.find(item=>item.node==='script')?.decision;
  for(const [i,user_text] of cases.ad.turns.entries()) {
    const {state_id}=await api('director/state?session_id='+sid);
    const outline=()=>api('director/tools/call',{name:'generate_outline',
      args:{mode:'execute',state_id,request_id:'draft-'+i,user_text}});
    const result=await outline();
    assert.equal(result.turn_number,i+1);
    assert.equal(result.waiting_for,'outline');
    assert.equal((await outline()).replayed,true);
  }
  assert.equal((await current()).session.outline_engine,'interaction_agent_node_v1');
  assert.equal((await current()).session.stage,'ready_to_confirm');
  await restart();
  for(const text of ['确认大纲','确认大纲定稿！',' 确认最终定稿。 ']) {
    await api('director/tools/call',{name:'generate_outline',args:{user_text:text}},400);
  }
  const approval=await send(4,{confirm:true,script_settings:{style_id:samples.ad.style}});
  assert.deepEqual(approval.script_input,samples.ad.packet);
  assert.equal(decision(await plan()),'run');
  assert.equal(decision(await cli()),'run');
  const state=await api('director/state?session_id='+sid);
  assert.equal(state.outline.stage,'confirmed');
  const args={mode:'execute',request_id:'handoff-script',state_id:state.state_id};
  const make=()=>api('director/tools/call',{name:'generate_script',args});
  const {job_id}=await make();
  assert.ok(job_id);
  assert.equal((await make()).job_id,job_id);
  const job=await poll(job_id);
  assert.equal(job.status,'completed',job.error);
  assert.deepEqual(job.result.script_input,samples.ad.packet);
  assert.equal(job.result.fidelity_review.passed,true);
  await restart();
  assert.equal(decision(await plan()),'reuse');
  assert.equal(decision(await cli()),'reuse');
  const original=await api('scripts/open',{});
  const edited=await api('scripts/publish',{base_id:original.base_id,operation:'edit',request_id:'modify',
    patch:{logline:'手动改写的广告梗概。'}});
  assert(!edited.script_stage.fidelity_review);
  assert(!edited.script_stage.outline_review);
  const review=join(root,'02_script','fidelity_review.json');
  await assert.rejects(stat(review),{code:'ENOENT'});
  await restart();
  assert(!(await current()).script_stage.fidelity_review);
  const restored=await api('scripts/publish',{base_id:edited.publication_id,operation:'restore',
    request_id:'restore',restore_id:original.base_id});
  assert.deepEqual(restored.script_stage.fidelity_review,job.result.fidelity_review);
  assert.deepEqual(JSON.parse(await readFile(review)),job.result.fidelity_review);
  assert.equal(decision(await cli()),'reuse');
  const revised=await send(5,{patch:{outline:{title:'修订后的标题'}}});
  assert.notEqual(revised.stage,'confirmed');
  assert.equal((await plan()).items.find(i=>i.node==='outline').decision,'blocked');
  assert.equal((await api('director/tools/call',{name:'generate_script',args:{}})).decision,'blocked');
  await api('node/cut',{mode:'export'},409);
  await api('pipeline/start',{mode:'continue',request_id:'draft-continue'},409);
  await api('pipeline/start',{mode:'batch',request_id:'db-draft'},409);
  await assert.rejects(cli(),/定稿/);
  assert.deepEqual(await calls(),['chat','chat','chat','review','write','review_script']);
});

test('交互模型纠错前中断后重启，复用本轮首个回执，不重放上轮、不重复锁定原句',async t=>{
  const {api,play,restart,current,calls,send,history}=await service(t,'lesson');
  await play(0);
  await api('node/action',{request_id:'early-action',action_inputs:[{}]},409);
  await play(1);
  await restart('correction');
  const failure=await play(2,500);
  assert.match(failure.error,/503/);
  assert.equal((await current()).session.turn_count,2);
  assert.equal((await current()).pending_outline.turn,3);
  assert.deepEqual(await calls(),['chat','chat','chat']);
  await restart();
  const retry=await play(2);
  assert.equal(retry.stage,'ready_to_confirm');
  assert.equal(retry.session.node_state.draft.locked_dialogue.length,4);
  assert.equal((await history()).revisions.length,3);
  assert.deepEqual(await calls(),['chat','chat','chat','correction','review']);
  const approved=await send(4,{confirm:true});
  assert.deepEqual(approved.script_input,samples.lesson.packet);
});

test('文字明确确认后修订锁定原文，撤销旧交付并保存台词绑定，解锁仅影响选中材料',async t=>{
  const {play,send,current,restart,calls,api}=await service(t,'lesson');
  for(const i of [0,1,2])await play(i);
  const final=await send(4,{user_text:'确认大纲！',base_turn:3});
  assert.deepEqual(final.script_input,samples.lesson.packet);
  const original=final.session.node_state.sources[0];
  const lines=text=>({source_edit:{source_id:original.id,text}});
  await send(5,lines('没有说话人'),400);
  assert.equal((await current()).session.stage,'confirmed');
  const updated=original.text.replace("It's a bell.","It's a little bell.");
  const revised=await send(5,lines(updated));
  assert.equal(revised.script_input,undefined);
  assert.equal(revised.session.node_state.sources[0].text,updated);
  assert.deepEqual(revised.draft_outline.story_beats,final.draft_outline.story_beats);
  await api('node/script',{request_id:'original',script_input:final.script_input},409);
  await restart();
  assert.equal((await current()).session.node_state.sources[0].text,updated);
  const added=await send(6,{sources:[{kind:'dialogue',name:'补充',text:'Eli: Listen!'}]});
  const unlocked=await send(7,{source_edit:{source_id:original.id,unlock:true}});
  assert.equal(unlocked.session.node_state.sources[0].kind,'reference');
  assert.deepEqual(unlocked.session.node_state.sources[1],added.session.node_state.sources[1]);
  assert.deepEqual(unlocked.draft_outline.locked_dialogue.map(row=>row.text),['Listen!']);
  assert.deepEqual(await calls(),['chat','chat','chat','correction','review']);
});
