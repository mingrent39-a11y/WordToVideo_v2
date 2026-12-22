import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createOutlineSession,stepOutlineTurn,buildFinalBundle,runDownstreamPipeline,runScriptStage} from './pipeline.mjs';
import {demoModels} from './demo-fixture.mjs';
import {cliProject} from './cli-project.mjs';
import {snapshot} from '../interaction_agent_node_v1/integration/regression/replay.mjs';

async function creativeDemo() {
  const initial=await stepOutlineTurn(createOutlineSession(),{sources:[{kind:'dialogue',text:
    "Mike: What's the matter?\nJohn: I'm worried about our school project."}]});
  const logline='Mike 询问 John 遇到了什么问题，John 表示自己正为学校项目担忧。';
  const draft=await stepOutlineTurn(initial.session,{patch:{
    brief:{goal:'用英语表达担忧并邀请同伴一起解决问题',dialogue_mode:'allowed',language:'英文',target_duration_sec:22},
    outline:{title:'一起找办法',logline,visual_style:'3d动漫',camera_feel:'平稳自然',
      characters:{upsert:[{id:'mike',name:'Mike'},{id:'john',name:'John'}]},
      locations:{upsert:[{id:'classroom',name:'教室'}]},
      story_beats:{upsert:[{id:'b1',summary:'John 在教室为学校项目发愁，Mike 主动问候并提出帮助，两人一起完善计划。',
        line_ids:['s1_l1','s1_l2'],entity_ids:['mike','john','classroom'],duration_sec:22}]}}
  }});
  assert(draft.script_preflight.preflight_ok,draft.script_preflight.issues.join('、'));
  const {session}=await stepOutlineTurn(draft.session,{approve:true,script_settings:{}});
  const input={outline:session.draft_outline,...buildFinalBundle(session)};
  const fixture=demoModels();
  const {models}=fixture;
  const responses=[];
  const original=models.scriptModel;
  models.scriptModel={complete:async args=>{
    const {input:request}=args;
    responses.push(request.task??'write');
    if(request.task==='review_script'){
      assert.deepEqual(request.outline,input.script_input);
      return {beats:[{beat_id:'b1',evidence:'两人一起补上了第一步',issues:[]}]};
    }
    assert.deepEqual(request,input.script_input);
    const script=await original.complete(args);
    script.scene_001.beat_id='b1';
    return script;
  }};
  return {session,input,fixture,models,responses};
}

test('创作会话 V3 经剧本审阅、图集、动作、美术、分镜和机位到离线首帧',async t=>{
  const runDir=await mkdtemp(join(tmpdir(),'workflow-v3-delivery-'));
  t.after(()=>rm(runDir,{recursive:true,force:true}));
  const {input,fixture,models,responses}=await creativeDemo();
  const result=await runDownstreamPipeline(input,models,{runDir,media:{enable_keyframe:true}});
  assert.deepEqual(responses,['write','review_script']);
  assert(result.fidelity_review.passed);
  assert.equal(result.outline_review.beats[0].id,'b1');
  assert(result.visual_all_ready);
  assert.equal(fixture.delivered.storyboard_shot.shot_spec.action_sequence[0].dialogues.length,3);
  assert.equal(fixture.delivered.camera_setup.shot_id,'scene_001_shot_001');
  const read=async file=>JSON.parse(await readFile(join(runDir,file)));
  assert.deepEqual(await read('01_script_input.json'),input.script_input);
  assert.deepEqual(await read('02_script/fidelity_review.json'),result.fidelity_review);
  assert(!JSON.stringify(result.script.packages).includes('beat_id'));
});

test('CLI V3 增量批量发布后重新打开，复用已审剧本、动作和分镜，不再调用模型',async t=>{
  const runDir=await mkdtemp(join(tmpdir(),'workflow-v3-batch-'));
  t.after(()=>rm(runDir,{recursive:true,force:true}));
  const {session,models,responses,fixture}=await creativeDemo();
  await writeFile(join(runDir,'outline-session.json'),JSON.stringify(session));
  const preview=()=>cliProject(null,{runDir,preview:true});
  const plan=await preview();
  const first=await cliProject(null,{runDir,models,plan_id:plan.plan_id});
  assert(first.publication_id);
  assert.equal(first.fidelity_review.passed,true);
  assert.deepEqual(responses,['write','review_script']);
  const calls=structuredClone(fixture.calls);
  assert.equal(calls.storyboard,3);
  const after=await preview();
  assert.equal(after.counts.run,0);
  const second=await cliProject(null,{runDir,models,plan_id:after.plan_id});
  assert.equal(second.publication_id,first.publication_id);
  assert.deepEqual(second.script_input,session.last_result.script_input);
  assert.deepEqual(second.fidelity_review,first.fidelity_review);
  assert.deepEqual(second.outline_review,first.outline_review);
  assert.deepEqual(fixture.calls,calls);
  assert.deepEqual(responses,['write','review_script']);
  for(const key of ['outline_review','fidelity_review'])
    assert.deepEqual(JSON.parse(await readFile(join(runDir,'02_script',key+'.json'))),first[key]);
});

test('定向纠偏只修改指定场次并重新审阅，未通过和关闭自动修订时禁止交付',async()=>{
  const {samples:{repair:row}}=await snapshot();
  const broken=structuredClone(row.replies[0].reply);
  broken.scene_001.script+='内衬上的整幅星图清晰可见。';
  const received=[];
  const writer={complete({input}){
    received.push(input.task??'write');
    if(input.task==='repair_script'){
      assert.deepEqual(input.editable_scene_ids,['scene_001']);
      return {edits:[{scene_id:'scene_001',script:row.replies[0].reply.scene_001.script}]};
    }
    if(input.task==='review_script')return row.replies.at(-1).reply;
    return broken;
  }};
  const input={script_input:row.packet};
  await assert.rejects(runScriptStage(input,writer,{autoRepair:false}),/自动修订已关闭/);
  assert.deepEqual(received,['write']);
  received.length=0;
  const result=await runScriptStage(input,writer);
  assert.deepEqual(received,['write','repair_script','review_script']);
  assert.equal(result.fidelity_review.passed,true);
  assert.deepEqual(result.fidelity_review.repairs[0].scene_ids,['scene_001']);
  assert.equal(result.script.scene_001.script,row.replies[0].reply.scene_001.script);
});
