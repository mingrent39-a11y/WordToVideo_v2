import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {prepareInput,modelInput,runStoryboard,assemble} from './node.mjs';
import {runSkillStoryboard} from './skills.mjs';
import {sceneCast} from './subjects.mjs';
import {prepareKeyframe,fieldsFromPlacement} from '../keyframe_node_v1/prompt.mjs';

const read=async file=>JSON.parse(await readFile(new URL('examples/'+file+'.json',import.meta.url),'utf8'));
const source=await prepareInput(await read('input'));
const camera=(await read('model_output')).shots[0].opening_camera;

function setup(){
  const input=structuredClone(source);
  input.scene_context={scene_id:'scene_001',beat_id:'b6',entity_ids:[input.location_id]};
  const actions=['办事员的手握笔签字。','搬运人抬起箱子。'].map((action,i)=>({
    action_id:'action_00'+(i+1),action,duration_sec:5,dialogues:[]
  }));
  input.action_output.scene_001.action_sequence=actions;
  const state={visible:{},offscreen:{},props:{木箱:'在桌旁'}};
  const plan={status:'ready',issues:[],shots:actions.map(({action_id,action},i)=>({
    shot_id:'scene_001_shot_00'+(i+1),opening_camera:camera,camera_intent:'固定看桌旁，保留动作空间',
    beats:[{action_id,change:action}],start_state:state,end_state:state,transition_to_next:i?'scene_end':'cut'
  }))};
  const ids=plan.shots.map(s=>s.shot_id);
  const frames=Object.fromEntries(ids.map((id,i)=>[id,{content:i?'两名搬运人托住木箱。':'办事员的手在桌边，指尖触到笔杆。',
    characters:[],props:[{item:'木箱',state:'桌旁着地'}]}]));
  const video=Object.fromEntries(ids.map((id,i)=>[id,{characters:[],scene_layout:frames[id].content,
    camera_movement:'固定',continuity_locks:[],action_sequence:[{action_id:actions[i].action_id,performance_direction:actions[i].action}]}]));
  return {input,plan,frames,video,ids};
}

test('以关联、点名、说话人为限，保留未分段的旧输入，不按身份相似度匹配',()=>{
  const people=['炮手','军官','小周','小陈'].map((name,i)=>({id:'c'+i,name}));
  const actions=[{action:'军靴踩过石板，小周站定。',dialogues:[{speaker:'小陈'}]}];
  assert.deepEqual(sceneCast(people,{beat_id:'b1',entity_ids:['c0']},actions).map(c=>c.id),['c0','c2','c3']);
  assert.deepEqual(sceneCast(people,undefined,actions),people);
  const {input,plan,frames,video,ids:[id]}=setup();
  assert.deepEqual(modelInput(input).characters,[]);
  const shots=plan.shots.map(({shot_id,opening_camera,transition_to_next})=>({
    opening_camera,transition_to_next,first_frame:frames[shot_id],shot_spec:video[shot_id]
  }));
  video[id].characters.push({id:input.art_input.characters[0].id});
  assert.throws(()=>assemble(input,{status:'ready',issues:[],shots}),/未知人物/);
});

test('规划误填临时人物后又索要 ID 仍可恢复，原动作、局部和未登记物件传到首帧',async()=>{
  const {input,plan,frames,video,ids:[id]}=setup();
  const invalid=structuredClone(plan);
  invalid.shots[0].start_state.visible['办事员']='只露手';
  const refused={status:'needs_input',issues:['action_001 办事员没有角色 ID，请补登记。'],shots:[]};
  const replies=[invalid,refused,plan,frames,video];
  const result=await runSkillStoryboard(input,{complete({system,feedback,content}){
    const request=JSON.parse(content[0].text);
    assert.deepEqual(request.characters,[]);
    assert.match(system,/无名群体/);
    if(replies.length===4)assert.match(feedback,/未知人物.*表留空/);
    if(replies.length===3){
      assert.match(feedback,/不要申请/);
      assert.equal(content.filter(c=>c.type==='image_url').length,4);
    }
    return replies.shift();
  }});
  assert.equal(result.status,'ready');
  assert.equal(result.attempts,5);
  assert.deepEqual(result.recovery.filter(e=>e.outcome==='attempt').map(e=>e.strategy),['correct_output','reconcile_subjects']);
  assert.equal(result.packages.shot_spec[id].action_sequence[0].action,input.action_output.scene_001.action_sequence[0].action);
  const placement=prepareKeyframe({shot_id:id,first_frame:result.packages.first_frame[id],camera_base_image:'base.png',visual_style:'动画'});
  const fields=fieldsFromPlacement(placement,{placements:[]});
  assert.equal(fields.props[0].item,'木箱');
  assert.deepEqual(fields.characters,[]);
  assert.match(fields.content,/办事员的手/);
  assert.doesNotMatch(JSON.stringify(fields),/画面保持无人|名单为空时不要人物或手|不添加手、人物/);
  assert.match(fields.content,/构图未写人物且角色表为空时保持无人/);
});

test('真实缺图、独立身份不明及混合冲突不自动改剧情，重复误报与零预算有界',async()=>{
  const {input}=setup();
  const missing='action_001 舰船和火绳没有资产 ID，请补登记';
  for(const [issues,maxExtraCalls,count] of [
    [[missing,'action_002 缺码头，请补充视图。'],6,1],
    [['action_001 演员有独立身份，需要登记角色 ID'],6,1],
    [[missing],0,1],[[missing],6,2],
  ]){
    let calls=0;
    const result=await runSkillStoryboard(input,{complete(){calls++;return {status:'needs_input',issues,shots:[]}}},{maxExtraCalls});
    assert.equal(calls,count);
    assert.equal(result.status,'needs_input');
    assert.deepEqual(result.issues,issues);
    assert.equal(result.packages,undefined);
  }
});

for(const target of [1,2])test('第 '+(target+1)+' 阶段只重新生成登记误判的镜号',async()=>{
  const {input,plan,frames,video,ids:[a,b]}=setup();
  let attempts=0;
  const result=await runSkillStoryboard(input,{complete({stage,content,previous,feedback}){
    const values=[plan,frames,video][stage];
    if(stage!==target)return values;
    if(++attempts===1)return {[a]:values[a],[b]:{status:'needs_input',issues:['搬运人没有登记 ID']}};
    assert.deepEqual(Object.keys(JSON.parse(previous)),[b]);
    assert.match(feedback,/人物 ID 表留空/);
    assert.deepEqual(JSON.parse(content[0].text).shots.map(s=>s.shot_id),[b]);
    return {[b]:values[b]};
  }});
  assert.equal(result.status,'ready');
  assert.equal(attempts,2);
  assert.deepEqual(result.packages.first_frame,frames);
});

test('单次生成入口遵循相同的误报修订和校验规则',async()=>{
  const {input,plan,frames,video}=setup();
  const result=await runStoryboard(input,{complete({feedback}){
    if(!feedback)return {status:'needs_input',issues:['action_001 执行人未登记角色 ID'],shots:[]};
    return {status:'ready',issues:[],shots:plan.shots.map(({shot_id,opening_camera,transition_to_next})=>({
      opening_camera,transition_to_next,first_frame:frames[shot_id],shot_spec:video[shot_id]
    }))};
  }});
  assert.equal(result.status,'ready');
  assert.equal(result.attempts,2);
});
