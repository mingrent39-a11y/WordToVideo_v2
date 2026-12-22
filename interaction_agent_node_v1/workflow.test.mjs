import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runTurn,inspectHandoff,buildWorkflowInput,buildDownstreamPackages,productionResources,inspectReturnedScript,validateWorkflowInput} from './node.mjs';
import {workflowSession,runWorkflowTurn} from './workflow.mjs';
import {classroomExample} from './example.mjs';

const available=(await productionResources()).available;
const whenReady={skip:!available && '独立环境无工作流协议'};
const external=available && existsSync(new URL('../storyboard_workflow_v1/pipeline.mjs',import.meta.url));
const approve=async s=>(await runTurn(s,{approve:true})).session;
const revise=async(s,patch)=>(await runTurn(s,{patch})).session;

test('真实合成稿可离线重放，大纲确认与工作流交付分别生效',async()=>{
  const draft=await classroomExample();
  const s=await approve(draft);
  assert.equal(workflowSession(s).stage,'approved');
  assert.deepEqual(s.draft,JSON.parse(await readFile(new URL('./fixtures/pencil.json',import.meta.url))));
  assert.equal((await inspectHandoff(draft)).ready,false);
  await assert.rejects(buildWorkflowInput(draft));
  if (!available) {
    assert.equal((await inspectHandoff(s)).available,false);
    await assert.rejects(buildDownstreamPackages(s),/独立环境/);
    return;
  }
  const report=await inspectHandoff(s);
  assert.equal(report.ready,true,report.issues.join('；'));
  assert.equal(report.preview.length,149);
  assert.equal(report.settings.style_id,'3d_animation');
  assert.equal(report.settings.scene_types.loc1,'classroom');
  const output=await buildWorkflowInput(s);
  for (const b of s.draft.outline.story_beats) assert(output.script_input.logline.includes(b.summary));
  assert.deepEqual(output.script_input.locked_dialogue.map(l=>l.text),s.draft.locked_dialogue.map(l=>l.text));
  assert.deepEqual(output.script_input.locked_dialogue.map(l=>l.speaker),['c1','c2','c1']);
  assert.deepEqual(output.script_input.target_duration_range,{min_sec:17,max_sec:19});
  assert(!('sources' in output.outline));
  assert(!JSON.stringify(output).includes('课堂原句'));
  const input={confirm_handoff:{revision:s.revision}};
  const result=await runWorkflowTurn(workflowSession(s),input);
  assert.equal(result.session.stage,'confirmed');
  assert.deepEqual(result.script_input,output.script_input);
  assert.equal(result.session.turn_count,s.turn_number+1);
  const changed=await runWorkflowTurn(result.session,{patch:{outline:{title:'新版本'}}});
  assert.equal(changed.session.stage,'review');
  assert.deepEqual(changed.session.agent.delivery.input,output);
  assert.equal(changed.script_input,undefined);
  await assert.rejects(runWorkflowTurn(changed.session,input),/版本/);
});

test('重放交付包通过现有剧本校验和工作流入口，保持原有英语样例一致',{skip:!external},async()=>{
  const {resolveScriptStageInput}=await import('../storyboard_workflow_v1/pipeline.mjs');
  const {validateScriptInput}=await import('../script_node_v2/input.mjs');
  const {project}=await import('../outline_node_v2/contracts.mjs');
  const s=await approve(await classroomExample());
  const output=await buildWorkflowInput(s);
  const {scriptInput,directionSpec,outline}=resolveScriptStageInput(output);
  validateScriptInput(scriptInput);
  assert.deepEqual(scriptInput,output.script_input);
  assert.deepEqual(directionSpec,output.direction_spec);
  assert.deepEqual(outline.story_beats,s.draft.outline.story_beats);
  const fixture=async name=>JSON.parse(await readFile(new URL('../outline_node_v2/examples/packages/'+name+'.json',import.meta.url)));
  const script_input=await fixture('script_input'),direction_spec=await fixture('direction_spec');
  assert.deepEqual(project({...script_input,...direction_spec},script_input.locked_dialogue),{script_input,direction_spec});
  assert.deepEqual(await validateWorkflowInput({script_input,direction_spec}),{script_input,direction_spec});
  await assert.rejects(validateWorkflowInput({script_input,direction_spec:{...direction_spec,directorial_constraints:['不同']}}),/不一致/);
});

test('只换镜头不改剧本，改段落会改变实际输入或明确阻断',whenReady,async()=>{
  const s=await approve(await classroomExample());
  const original=await buildDownstreamPackages(s);
  const camera=await approve(await revise(s,{outline:{camera_feel:'手持轻晃'}}));
  const next=await buildDownstreamPackages(camera);
  assert.deepEqual(original.script_input,next.script_input);
  assert.notDeepEqual(original.direction_spec,next.direction_spec);
  const edit=async summary=>approve(await revise(s,{outline:{story_beats:{upsert:[{id:'b2',summary}]}}}));
  const changed=await buildDownstreamPackages(await edit('Ben松开手，转动铅笔指出红星。'));
  assert.notDeepEqual(original.script_input,changed.script_input);
  const large=await edit('不能悄悄截断'.repeat(35));
  await assert.rejects(buildDownstreamPackages(large),/150/);
  await assert.rejects(runTurn(large,{confirm_handoff:{revision:large.revision}}),/150/);
});

test('通用创作可以独立批准，不兼容的语言、音频、场景、人物或说话人不得蒙混交付',whenReady,async()=>{
  let s=await revise(null,{brief:{target_duration_sec:10,dialogue_mode:'allowed',language:'普通话'},outline:{
    logline:'产品展示',story_beats:{upsert:[{id:'b',summary:'光落在书页上。',narration:'夜深了',subtitle:'晚安'}]}}});
  s=await approve(s);
  const r=await inspectHandoff(s);
  assert(r.approved && !r.ready);
  for (const k of ['出镜人物','地点','画风','旁白','字幕','英文']) assert(r.issues.some(x=>x.includes(k)));
  const school=await approve(await classroomExample());
  await assert.rejects(buildDownstreamPackages(school,{style_id:'watercolor_picture_book'}),/图集/);
  await assert.rejects(buildDownstreamPackages(school,{scene_types:{loc1:'kitchen'}}),/图集/);
  await assert.rejects(buildDownstreamPackages(school,{scene_types:{unknown:'classroom'}}),/不允许/);
  await assert.rejects(buildDownstreamPackages(school,{duration_sec:20}),/目标秒数/);
  const invalid=await approve(await revise(school,{outline:{characters:{upsert:[{id:'c1',name:'他人'}]}}}));
  await assert.rejects(buildDownstreamPackages(invalid),/Mia/);
});

test('现有 LangGraph 等待点可恢复，只有专门的交付动作进入 confirmed，不调用下游',{skip:!external},async t=>{
  const {outlineInteraction}=await import('../storyboard_workflow_v1/interaction-graph.mjs');
  const root=await mkdtemp(join(tmpdir(),'agent-graph-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  let session=workflowSession(await classroomExample());
  const call=async input=>{
    const result=await outlineInteraction({root,session,input,execute:()=>runWorkflowTurn(session,input)});
    session=JSON.parse(JSON.stringify(result.session));
    return result;
  };
  const wait=await outlineInteraction({root,session});
  assert.equal(wait.status,'waiting');
  const approved=await call({approve:true});
  assert.equal(approved.outline_graph.status,'waiting');
  assert.equal(approved.outline_graph.next_turn,3);
  assert.equal(approved.script_input,undefined);
  const ready=await call({confirm_handoff:{revision:1}});
  assert.equal(ready.outline_graph.status,'confirmed');
  assert.equal(ready.outline_graph.turn,3);
  assert.equal(ready.script_input.locked_dialogue.length,3);
});

test('已确认的大纲一旦被外部篡改不能交付，异步检查与导出使用同一快照',whenReady,async()=>{
  const s=await approve(await classroomExample());
  const initial=structuredClone(s.draft);
  const pending=buildWorkflowInput(s);
  s.draft.outline.story_beats[1].summary='未确认的内容';
  const actual=await pending;
  assert.deepEqual(actual.outline.story_beats,initial.outline.story_beats);
  await assert.rejects(buildDownstreamPackages(s),/确认版本/);
  const fake=await classroomExample();
  fake.approved_revision=1;
  await assert.rejects(buildDownstreamPackages(fake),/确认记录/);
});

test('可独立检查返回剧本，拦住私加对白、原句改派和超时，不执行剧本生成',whenReady,async()=>{
  const input=await buildWorkflowInput(await approve(await classroomExample()));
  const sample={scene_001:{estimated_duration_sec:18,script:'课桌旁。\nMia: Is that my pencil?\nBen: Look at the star.\nMia: Oh, it is yours!'}};
  assert(inspectReturnedScript(input,sample).ok);
  const change=script=>({scene_001:{...sample.scene_001,script}});
  for (const text of [sample.scene_001.script.replace('Ben:','Mia:'),sample.scene_001.script+'\nBen: Bye!',sample.scene_001.script.replace('star','red star')])
    assert(!inspectReturnedScript(input,change(text)).ok);
  assert(!inspectReturnedScript(input,{scene_001:{...sample.scene_001,estimated_duration_sec:90}}).ok);
  const silent=structuredClone(input);
  silent.script_input.locked_dialogue=[];
  silent.outline.brief.dialogue_mode='none';
  assert(inspectReturnedScript(silent,change('他们看向铅笔。')).ok);
  assert(!inspectReturnedScript(silent,change('Mia: Bye!')).ok);
});

test('继续讨论不会重复触发已交付动作，换标题复用制作设置，更换地点失效',whenReady,async()=>{
  const source=await revise(await classroomExample(),{outline:{visual_style:'自然侧光',locations:{upsert:[{id:'loc1',name:'三年二班'}]}}});
  const base=await approve(source);
  const settings={style_id:'3d_animation',scene_types:{loc1:'classroom'},camera_feel:'手持',style_details:'保留自然侧光'};
  const output=await runWorkflowTurn(workflowSession(base),{confirm_handoff:{revision:base.revision,settings}});
  const discussion=await runWorkflowTurn(output.session,'先讨论一下',{complete:()=>({intent:'discuss',reply:'可以。'})});
  assert.equal(discussion.script_input,undefined);
  assert.equal(discussion.session.stage,'approved');
  const changed=await approve(await revise(discussion.session.agent,{outline:{title:'换了标题'}}));
  const again=await buildWorkflowInput(changed);
  assert.deepEqual(again.script_input,output.script_input);
  assert.equal(again.script_input.visual_style.details,'保留自然侧光');
  assert.equal(again.direction_spec.camera_feel.label,'手持');
  const moved=await revise(changed,{outline:{locations:{upsert:[{id:'loc1',name:'树下'}]}}});
  assert.equal((await inspectHandoff(moved)).settings.scene_types.loc1,null);
});

test('两个真实网页样例保留完整动作、时长、台词、道具和画风说明',whenReady,async()=>{
  for (const [name,lines,seconds,length,props] of [['cups',0,20,104,2],['pencil',3,18,102,3]]) {
    const file=new URL('./examples/'+name+'/workflow_input.json',import.meta.url);
    const input=await validateWorkflowInput(JSON.parse(await readFile(file,'utf8')));
    assert.equal(input.script_input.locked_dialogue.length,lines);
    assert.equal(input.script_input.logline.length,length);
    assert.equal(input.script_input.props.length,props);
    assert.equal(input.script_input.visual_style.details,input.outline.visual_style);
    const beats=input.outline.story_beats;
    assert.equal(beats.reduce((n,v)=>n+v.duration_sec,0),seconds);
    for (const b of beats) assert(input.script_input.logline.includes(b.summary));
  }
});

test('CLI 可从批准到落盘，工作流包和普通大纲分开导出',whenReady,async t=>{
  const {runCli}=await import('./cli.mjs');
  const {saveSession}=await import('./storage.mjs');
  const {readdir}=await import('node:fs/promises');
  const dir=await mkdtemp(join(tmpdir(),'agent-cli-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const output=[];
  const call=async user=>runCli(['--session',dir,'--message',user],{write:s=>output.push(s)});
  await saveSession(dir,await classroomExample());
  await call('/approve');
  await call('/check');
  assert.equal(JSON.parse(output.at(-1)).ready,true);
  await call('/handoff v1');
  const [name]=await readdir(join(dir,'exports'));
  const folder=join(dir,'exports',name);
  const input=JSON.parse(await readFile(join(folder,'workflow_input.json'),'utf8'));
  await validateWorkflowInput(input);
  assert.equal(input.script_input.locked_dialogue.length,3);
  assert.equal((await readdir(folder)).length,3);
});
