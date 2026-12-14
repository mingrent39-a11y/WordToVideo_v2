import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {checkStart,checkPerformance,runSkillStoryboard} from './skills.mjs';

const load=(id,name)=>JSON.parse(readFileSync(new URL('./stress/skills-1797230560693/'+id+'-scene_001/'+name+'.json',import.meta.url)));
for(const [id,n] of [['01',4],['01',7],['06',1],['06',2],['supplement/05',7]]){
  test(id+' 第 '+n+' 镜提前执行',()=>{
    const shots=load(id,'plan').shots,s=shots[n-1];
    assert.throws(()=>checkStart(s,load(id,'frames')[s.shot_id],shots[n-2]),/修正首帧/);
  });
}
test('上镜已举起的跨镜动作不复位',()=>{
  const s=load('01','plan').shots[3],f=load('01','frames')[s.shot_id];
  checkStart(s,f,{transition_to_next:'continuous',end_state:{visible:{zhang_peng:'手举在胸前'}}});
  checkStart(s,f,{transition_to_next:'cut',end_state:{visible:{zhang_peng:'双手举着名单'}}});
});
test('辨别描字人',()=>{
  const b=load('01','plan').shots[6].beats[0],cast=load('01','input').art_input.characters;
  assert.throws(()=>checkPerformance(b,load('01','video').scene_001_shot_007.action_sequence[0].performance_direction,cast),/执行人/);
  checkPerformance(b,'Zhang Peng 写好卡片，Mike 接笔描重字迹。',cast);
});
test('分栏方向和放笔顺序',()=>{
  const b=load('04','plan').shots[4].beats[0];
  for(const d of ['放下笔，摊平纸，用竖线分成上下两栏','摊平纸再放下笔，画横线','直接画一道横线'])
    assert.throws(()=>checkPerformance(b,d,[]),/放笔|横向/);
  checkPerformance(b,'放下笔，摊平纸，取笔画横线，写下两项。',[]);
});
test('三阶段回放包含原文、上镜、起点纠正与重试，不改原动作',async()=>{
  const input=load('01','input'),p=load('01','plan'),f=load('01','frames'),v=load('01','video');
  const actions=input.action_output.scene_001.action_sequence;
  actions.splice(4);p.shots.splice(4);p.shots.at(-1).transition_to_next='scene_end';
  const ids=p.shots.map(s=>s.shot_id),last=ids.at(-1);
  for(const key of Object.keys(f))if(!ids.includes(key)){delete f[key];delete v[key]}
  // Archive contains enriched beats. The model only writes the two creative fields.
  for(const shot of p.shots)shot.beats=shot.beats.map(({action_id,change})=>({action_id,change}));
  const fixed=structuredClone(f);
  fixed[last].content='名单平放在桌上，老师站在桌旁。';
  fixed[last].characters[0].pose='双手贴住桌面名单的下缘，低头看纸。';
  fixed[last].props[0].state='平摊在桌上。';
  v[last].action_sequence[0].performance_direction='Zhang Peng 双手从桌面举起名单，再用右手指向空行。';
  for(const c of input.art_input.characters)c.appearance='测试外观';
  let n=0;
  const result=await runSkillStoryboard(input,{complete:async({content,feedback})=>{
    const data=JSON.parse(content[0].text);
    switch(++n){
      case 1:{
        const bad=structuredClone(p);bad.shots[0].transition_to_next='cut：说明';return bad;
      }
      case 2:assert.match(feedback,/转场/);return p;
      case 3:
        assert.deepEqual(data.shots[3].original_actions,[actions[3]]);
        assert.deepEqual(data.shots[3].previous_end_state,p.shots[2].end_state);
        return f;
      case 4:
        assert.match(feedback,/修正首帧/);
        assert.deepEqual(data.shots.map(s=>s.shot_id),[last]);
        return {[last]:fixed[last]};
      case 5:
        assert.match(data.shots[3].start_state.visible.zhang_peng,/贴住桌面/);
        assert.deepEqual(data.shots[3].beats,[actions[3]]);
        return v;
      default: throw Error(feedback);
    }
  }});
  assert.equal(result.status,'ready');
  assert.equal(result.attempts,5);
  assert.deepEqual(result.packages.first_frame[last],fixed[last]);
  assert.equal(result.packages.shot_spec[last].action_sequence[0].action,actions[3].action);
});

function fixture(n=3){
  const input=load('01','input'),plan=load('01','plan'),frames=load('01','frames'),video=load('01','video');
  input.action_output.scene_001.action_sequence.splice(n);
  for(const c of input.art_input.characters)c.appearance='测试外观';
  plan.shots.splice(n);
  plan.shots.at(-1).transition_to_next='scene_end';
  for(const shot of plan.shots)shot.beats=shot.beats.map(({action_id,change})=>({action_id,change}));
  return {input,plan,frames,video,ids:plan.shots.map(s=>s.shot_id)};
}

test('规划拒绝错误类型、额外字段与互斥构图，错误留在规划阶段',async()=>{
  const {input,plan}=fixture();
  const bad=structuredClone(plan);
  bad.shots[0].camera_intent=123;
  bad.shots[1].beats[0].change={};
  bad.shots[2].extra=true;
  const c=plan.shots[0].opening_camera.composition;
  c.must_exclude=[c.must_include[0]];
  let calls=0;
  await assert.rejects(runSkillStoryboard(input,{async complete({feedback}){
    if(!calls++)return bad;
    assert.match(feedback,/camera_intent.*number 123/);
    assert.match(feedback,/beats\[0\].change.*object/);
    assert.match(feedback,/禁止字段 extra/);
    return plan;
  }}),/规划校验失败.*矛盾/);
  assert.equal(calls,2);
});

test('首帧变更可见名单须给出依据，记录差异但不污染交付',async()=>{
  const {input,plan,frames,video,ids:[id]}=fixture(1);
  plan.shots[0].start_state.visible={};
  let n=0;
  const r=await runSkillStoryboard(input,{async complete({feedback}){
    switch(++n){
      case 1:return plan;
      case 2:return {[id]:frames[id]};
      case 3:assert.match(feedback,/visibility_reason/);return {[id]:{...frames[id],visibility_reason:'原文开始时已低头看名单'}};
      case 4:return {[id]:video[id]};
      default:throw Error(feedback);
    }
  }});
  assert.equal(r.status,'ready');
  assert.deepEqual(r.visibility_corrections[0].planned,[]);
  assert.deepEqual(r.visibility_corrections[0].actual,['zhang_peng']);
  assert.deepEqual(r.packages.first_frame[id],frames[id]);
});

test('视频汇总字段串位与缺镜，只重试错误镜号，保留正确镜头',async()=>{
  const {input,plan,frames,video,ids}=fixture();
  const [a,b,c]=ids;
  let n=0;
  const r=await runSkillStoryboard(input,{async complete({feedback,content,previous,schema}){
    switch(++n){
      case 1:return plan;
      case 2:return Object.fromEntries(ids.map(id=>[id,frames[id]]));
      case 3:{
        const bad=structuredClone(video[a]);
        bad.characters[0].performance_direction='越界';
        bad.characters[0].action_id='越界';
        return {[a]:bad,[b]:video[b]};
      }
      case 4:{
        assert.match(feedback,/performance_direction.*action_id/);
        assert.ok(feedback.includes(c));
        const request=JSON.parse(content[0].text);
        assert.deepEqual(request.shots.map(s=>s.shot_id),[a,c]);
        assert.deepEqual(Object.keys(request.first_frames),[a,c]);
        assert.deepEqual(Object.keys(JSON.parse(previous)),[a]);
        assert.deepEqual(Object.keys(schema.properties),[a,c]);
        return {[a]:video[a],[c]:video[c]};
      }
      default:throw Error(feedback);
    }
  }});
  assert.deepEqual(r.draft.shots.map(s=>s.shot_spec),ids.map(id=>video[id]));
});

test('严格模式以闭合结构传递规划状态，首帧和视频按批次限定镜号',async()=>{
  const {input,plan,frames,video,ids}=fixture();
  for(const s of plan.shots)for(const state of [s.start_state,s.end_state])
    for(const k of Object.keys(state))state[k]=Object.entries(state[k]).map(([key,value])=>({key,value}));
  function closed(s){
    if(s.anyOf)s.anyOf.forEach(closed);
    if(s.type==='object'){
      assert.equal(s.additionalProperties,false);
      assert.deepEqual(s.required,Object.keys(s.properties));
      Object.values(s.properties).forEach(closed);
    }else if(s.items)closed(s.items);
  }
  const requests=[];
  const r=await runSkillStoryboard(input,{strict:true,async complete({schema,content,feedback}){
    assert.equal(feedback,undefined);
    closed(schema);
    const data=JSON.parse(content[0].text);
    if(!data.shots)return plan;
    const keys=data.shots.map(s=>s.shot_id);
    requests.push(keys);
    assert.deepEqual(schema.required,keys);
    return Object.fromEntries(keys.map(id=>[id,data.first_frames?video[id]:{...frames[id],visibility_reason:''}]));
  }},{batchSize:2});
  assert.equal(r.status,'ready');
  assert.deepEqual(requests,[ids.slice(0,2),ids.slice(2),ids.slice(0,2),ids.slice(2)]);
});

test('规划明确要求补充信息时停止，不重试、不交付',async()=>{
  const {input}=fixture();
  const r=await runSkillStoryboard(input,{complete:async()=>({status:'needs_input',issues:['缺少地点依据'],shots:[]})});
  assert.equal(r.status,'needs_input');
  assert.equal(r.attempts,1);
  assert.equal(r.packages,undefined);
});

for(const stage of [1,2])test('阶段 '+stage+' 遇到上游冲突时保留问题，不交付半包',async()=>{
  const {input,plan,frames,ids:[id]}=fixture(1);
  const blocked={status:'needs_input',issues:['起点与前镜无法衔接']};
  const replies=stage===1?[plan,blocked]:[plan,{[id]:frames[id]},{[id]:blocked}];
  const r=await runSkillStoryboard(input,{complete:async()=>replies.shift()});
  assert.equal(r.status,'needs_input');
  assert.match(r.issues[0],/无法衔接/);
  assert.deepEqual(r.draft.shots,[]);
  assert.equal(r.attempts,stage+1);
  assert.equal(r.packages,undefined);
});

test('历史转场误填说明在规划阶段被拦截，不调用首帧和视频',async()=>{
  const p=load('03','plan');
  for(const s of p.shots)s.beats=s.beats.map(({action_id,change})=>({action_id,change}));
  let calls=0;
  await assert.rejects(runSkillStoryboard(load('03','input'),{async complete({schema}){
    calls++;
    assert.ok(schema.properties.shots);
    return p;
  }}),/规划校验失败.*transition_to_next.*cut：/);
  assert.equal(calls,2);
});
