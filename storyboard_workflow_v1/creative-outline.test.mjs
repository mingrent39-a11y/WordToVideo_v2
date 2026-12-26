import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,stat,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createOutlineSession,stepOutlineTurn,buildFinalBundle,runScriptStage} from './pipeline.mjs';
import {creativeNode,creativeDirection} from './creative-outline.mjs';
import {masterOf,rebuildScript} from './state/scripts.mjs';
import {cliProject} from './cli-project.mjs';
import {check,packages} from '../outline_node_v2/contracts.mjs';
import {cases} from '../interaction_agent_node_v1/integration/cases.mjs';
import {digest,snapshot,expectedDelivery} from '../interaction_agent_node_v1/integration/regression/replay.mjs';
const {samples}=await snapshot();

function recorded(calls,packet) {
  let cursor=0;
  return {
    complete({input,jsonMode}) {
      const actual=input.task??(packet?'write':input.correction?'correction':input.tool_results?.length?'tool':'chat');
      const row=calls[cursor++];
      assert.equal(row?.kind,actual);
      assert.equal(jsonMode,true);
      if(packet) assert.deepEqual(actual==='write'?input:input.outline,packet);
      return structuredClone(row.reply);
    },
    verify(){assert.equal(cursor,calls.length);}
  };
}

async function conversation(id) {
  const row=samples[id];
  const model=recorded(row.interactions);
  let session=createOutlineSession();
  let last;
  for(const [i,turn] of cases[id].turns.entries()) {
    last=await stepOutlineTurn(session,typeof turn==='string'?{user_text:turn}:turn,{interactionModel:model});
    session=JSON.parse(JSON.stringify(last.session));
    assert.equal(session.outline_engine,creativeNode);
    if(!i) assert.equal(last.draft_outline.story_beats.length,0);
    assert.equal(last.script_input,undefined);
    assert.throws(()=>buildFinalBundle(session),/确认/);
  }
  model.verify();
  assert.equal(last.stage,'ready_to_confirm');
  assert.equal(last.script_preflight.needs_style,!!row.style);
  const approved=await stepOutlineTurn(session,{confirm:true,script_settings:row.style?{style_id:row.style}:{}});
  assert.equal(approved.stage,'confirmed');
  const bundle=buildFinalBundle(approved.session);
  assert.deepEqual(bundle.script_input,expectedDelivery(id,row).packet);
  const restored=JSON.parse(JSON.stringify(approved.session));
  assert.deepEqual(buildFinalBundle(restored),bundle);
  restored.last_result.script_input.logline='不属于批准稿的梗概';
  assert.throws(()=>buildFinalBundle(restored),/与已确认的大纲不一致/);
  check(packages.direction_spec,bundle.direction_spec,'direction_spec');
  return {session,approved,bundle};
}

for (const [id,row] of Object.entries(samples)) test('工作流 V3 全量交付与忠实度审阅 · '+cases[id].label,async t=>{
  const {bundle}=await conversation(id);
  const model=recorded(row.replies,expectedDelivery(id,row).packet);
  const runDir=await mkdtemp(join(tmpdir(),'workflow-creative-'));
  t.after(()=>rm(runDir,{recursive:true,force:true}));
  const stage=await runScriptStage(bundle,model,{runDir});
  model.verify();
  assert.equal(digest(masterOf(stage)),row.script_hash);
  assert.equal(digest(stage.outline_review),row.outline_hash);
  assert.equal(digest(stage.fidelity_review),row.review_hash);
  assert.equal(stage.fidelity_review.passed,true);
  const again=rebuildScript(stage,masterOf(stage));
  assert.deepEqual(again.fidelity_review,stage.fidelity_review);
  for(const name of ['outline_review','fidelity_review']) {
    const file=join(runDir,'02_script',name+'.json');
    assert.deepEqual(JSON.parse(await readFile(file)),stage[name]);
  }
  assert.deepEqual(Object.keys(stage.script.packages).sort(),['action_input','art_input','scene_input']);
  for(const [k,v] of Object.entries(stage.script.packages)) assert.equal(digest(v),row.package_hashes[k]);
  assert.equal(stage.action_inputs.length,stage.script.scenes.length);
});

test('自由画风确认需选制作画风，确认后讨论保留交付，修改即撤回',async()=>{
  const {session,approved}=await conversation('ad');
  await assert.rejects(stepOutlineTurn(session,{user_text:'确认大纲'}),/制作画风/);
  await assert.rejects(stepOutlineTurn(session,{confirm:true,script_settings:null}),/设置/);
  const discussion=await stepOutlineTurn(approved.session,{discuss_only:true,user_text:'再聊聊？'},
    {complete:()=>({intent:'discuss',reply:'还想聊哪一段？'})});
  assert.equal(discussion.stage,'confirmed');
  assert.deepEqual(buildFinalBundle(discussion.session).script_input,samples.ad.packet);
  const edited=await stepOutlineTurn(discussion.session,{patch:{outline:{title:'另一个名字'}}});
  assert.notEqual(edited.stage,'confirmed');
  assert(!edited.script_input);
  assert.throws(()=>buildFinalBundle(edited.session),/确认/);
});

test('灵稿交接从项目恢复时先复核批准记录，CLI 预览也拒绝内容漂移',async t=>{
  const {approved}=await conversation('lesson');
  const session=structuredClone(approved.session);
  const runDir=await mkdtemp(join(tmpdir(),'workflow-creative-check-'));
  t.after(()=>rm(runDir,{recursive:true,force:true}));
  const save=()=>writeFile(join(runDir,'session.json'),JSON.stringify(session));
  const preview=()=>cliProject(null,{runDir,preview:true});
  await save();
  assert.ok((await preview()).plan_id);
  session.last_result.script_input.story_beats[0].summary='未经确认的替换内容';
  await save();
  await assert.rejects(preview(),/与已确认的大纲不一致/);
  const wrongStyle=structuredClone(approved.session);
  wrongStyle.last_result.script_handoff.settings.style_id='wrong-style';
  assert.throws(()=>buildFinalBundle(wrongStyle),/确认/);
  const missing=structuredClone(approved.session);
  missing.node_state.approved_revision=null;
  assert.throws(()=>buildFinalBundle(missing),/确认/);
});

test('审阅不可用时保留失败，不重新起稿或发布母版',async t=>{
  const {bundle}=await conversation('science');
  const runDir=await mkdtemp(join(tmpdir(),'workflow-no-review-'));
  t.after(()=>rm(runDir,{recursive:true,force:true}));
  const tasks=[];
  const model={complete({input}) {
    tasks.push(input.task??'write');
    if(input.task) throw Error('审阅服务不可用');
    return structuredClone(samples.science.replies[0].reply);
  }};
  await assert.rejects(runScriptStage(bundle,model,{runDir}),/审阅服务不可用/);
  assert.deepEqual(tasks,['write','review_script']);
  await assert.rejects(stat(join(runDir,'02_script','script.json')),{code:'ENOENT'});
});

test('镜头指引符合原分镜协议，段落约束不会扩散到全片',()=>{
  const packet=structuredClone(samples.ad.packet);
  packet.creative_brief.camera_feel='跟拍'.repeat(105);
  const spec=creativeDirection(packet);
  check(packages.direction_spec,spec,'direction_spec');
  assert(spec.directorial_constraints.join('').includes(packet.creative_brief.camera_feel));
  assert(!spec.directorial_constraints.join('').includes('给书一座山'));
});
