import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {prepareInput,assemble} from '../storyboard_node_v2/node.mjs';
import {runStoryboardStage} from './pipeline.mjs';

const read=async file=>JSON.parse(await readFile(new URL('../storyboard_node_v2/examples/'+file+'.json',import.meta.url),'utf8'));
const input=await prepareInput(await read('input'));
for(const actor of input.art_input.characters)actor.appearance=input.art_result.downstream_bindings.character_images[actor.id].appearance;
const draft=await read('model_output');
const original=assemble(input,draft);
const id=input.scene_id;
const scene={id,location:{id:input.location_id,name:'教室'},script:'测试'};
const params={script:{scenes:[scene],packages:{art_input:input.art_input}},actionInputs:[{scene}],
  actionResults:[{scene_id:id,status:'ready',...input.action_output[id]}],
  media:{scene_views_by_location:input.atlas.bindings},directionSpec:input.direction_spec};

test('中断草稿仅从完成的检查点重建分镜及交付包，不复制请求记录或缓存派生数据',async()=>{
  const completedDraft={'scene-001':{status:'ready',scene_id:id,draft,shots:[],packages:{}},'call/storyboard/x':{status:'sending'}};
  const saved=new Map();
  const checkpoint={read:k=>saved.get(k),write:(k,v)=>saved.set(k,v)};
  const model={complete:()=>assert.fail('已经完成的场次不应重新推理')};
  const result=await runStoryboardStage(params,model,{completedDraft,checkpoint});
  assert.equal(result.all_ready,true);
  assert.deepEqual(result.storyboard_results[0].packages,original.packages);
  assert.deepEqual([...saved.keys()],['scene-001']);
  assert.deepEqual(saved.get('scene-001').shots,original.storyboard.shots);
  assert.equal((await runStoryboardStage(params,model,{checkpoint})).all_ready,true);
});

test('跨场错误角色、未完成和其他场的检查点均不可复用，损坏检查点不静默重发',async()=>{
  const wrong=structuredClone(draft);
  wrong.shots[0].shot_spec.characters.push({id:'other_scene'});
  for(const row of [{status:'ready',scene_id:id,draft:wrong},{status:'ready',scene_id:'scene_002',draft},
    {status:'needs_input',scene_id:id,draft},{status:'sending'}]){
    let calls=0;
    const events=[];
    const result=await runStoryboardStage(params,{mode:'single',complete(){calls++;return draft;}},
      {completedDraft:{'scene-001':row},onEvent:e=>events.push(e)});
    assert.equal(calls,1);
    assert.equal(result.all_ready,true);
    assert.equal(events.some(e=>e.type==='storyboard_checkpoint_rejected'),row.draft===wrong);
  }
  await assert.rejects(runStoryboardStage(params,{complete:()=>assert.fail('不能重发')},
    {checkpoint:{read(){throw Error('检查点损坏');}}}),/检查点损坏/);
});
