import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {checkStart,checkPerformance,runSkillStoryboard} from './skills.mjs';

const load=(id,name)=>JSON.parse(readFileSync(new URL('./stress/skills-1797230560693/'+id+'-scene_001/'+name+'.json',import.meta.url)),
  (key,value)=>key==='image' && typeof value==='string' && value.includes('/scene_atlas_v1/images/') ?
    fileURLToPath(new URL('../scene_atlas_node_v2/library/images/'+value.split('/scene_atlas_v1/images/').at(-1),import.meta.url)):value);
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
  p.shots[2].transition_to_next='continuous';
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
        assert.deepEqual(data.shots[2].landing_frame,fixed[last]);
        assert.deepEqual(data.shots[2].landing_camera,p.shots[3].opening_camera);
        assert.equal(data.shots[0].landing_frame,undefined);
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

test('完整场次从镜序确定末镜，不因末镜 cut、continuous 或漏标重发模型',async()=>{
  for(const marker of ['cut','continuous',null,undefined]){
    const {input,plan,frames,video,ids:[id]}=fixture(1);
    if(marker===undefined)delete plan.shots[0].transition_to_next;
    else plan.shots[0].transition_to_next=marker;
    const calls=[];
    const result=await runSkillStoryboard(input,{complete:({stage})=>{
      calls.push(stage);
      return [plan,{[id]:frames[id]},{[id]:video[id]}][stage];
    }},{maxExtraCalls:0});
    assert.deepEqual(calls,[0,1,2]);
    assert.equal(result.storyboard.shots[0].transition_to_next,'scene_end');
    assert.equal(plan.shots[0].transition_to_next,marker);
  }
});
test('模型把整组镜头内容嵌入机位时无损恢复，字段冲突、残缺和陌生字段仍拦截',async()=>{
  const {input,plan,frames,video,ids:[id]}=fixture(1);
  const shot=plan.shots[0];
  for (const k of ['start_state','end_state','camera_intent','transition_to_next','beats']) {
    shot.opening_camera[k]=shot[k];
    delete shot[k];
  }
  shot.opening_camera.transition_to_next='continuous';
  const untouched=structuredClone(plan);
  const calls=[];
  const result=await runSkillStoryboard(input,{complete:({stage})=>{
    calls.push(stage);
    return [plan,{[id]:frames[id]},{[id]:video[id]}][stage];
  }},{maxExtraCalls:0});
  assert.deepEqual(calls,[0,1,2]);
  assert.equal(result.storyboard.shots[0].transition_to_next,'scene_end');
  assert.deepEqual(plan,untouched);
  for(const edit of [s=>s.beats=[],s=>delete s.opening_camera.camera_intent,
    s=>s.opening_camera.extra=true,s=>s.opening_camera.beats[0].action_id='unknown']){
    const bad=structuredClone(plan);
    edit(bad.shots[0]);
    await assert.rejects(runSkillStoryboard(input,{complete:()=>bad},{maxExtraCalls:0}),/规划校验失败/);
  }
});
test('长场次重复嵌入镜号时按原串恢复整组，缺失和重复镜号均不准通过',async()=>{
  const {input,plan,frames,video,ids}=fixture(3);
  const strings=plan.shots.map(({shot_id,opening_camera,...fields})=>
    JSON.stringify({shot_id,opening_camera:{...opening_camera,...fields}}).slice(1,-1));
  const packed=rows=>'{"status":"ready","issues":[],"shots":[{'+rows.join(',\n')+'}]}';
  assert.equal(JSON.parse(packed(strings)).shots.length,1);
  const select=batch=>Object.fromEntries(ids.map(id=>[id,batch[id]]));
  const seen=[];
  const result=await runSkillStoryboard(input,{complete:({stage})=>{
    seen.push(stage);
    return [packed(strings),select(frames),select(video)][stage];
  }},{maxExtraCalls:0});
  assert.deepEqual(seen,[0,1,2]);
  assert.deepEqual(result.storyboard.shots.map(s=>s.shot_id),ids);
  for(const rows of [[strings[0],strings[2]],[strings[0],strings[0],strings[2]],
    [strings[0],'"shot_id":"bad"',strings[2]]])
    await assert.rejects(runSkillStoryboard(input,{complete:()=>packed(rows)},{maxExtraCalls:0}),/规划校验失败/);
});
test('长场次按当前动作给出分组，过长的旧合镜在首帧前拦截，只纠正规划',async()=>{
  const {input,plan,frames,video,ids}=fixture(2);
  const actions=input.action_output.scene_001.action_sequence;
  actions[0].duration_sec=10;
  actions[1].duration_sec=7;
  const before=structuredClone(input);
  const bad=structuredClone(plan);
  bad.shots[0].beats.push(...bad.shots.pop().beats);
  bad.shots[0].transition_to_next='scene_end';
  const select=batch=>Object.fromEntries(ids.map(id=>[id,batch[id]]));
  const calls=[];
  const result=await runSkillStoryboard(input,{complete:({stage,content,feedback})=>{
    calls.push(stage);
    const data=JSON.parse(content[0].text);
    if(stage===0){
      assert.deepEqual(data.timing_reference,{total_sec:17,groups:actions.map(({action_id,duration_sec})=>({action_ids:[action_id],duration_sec}))});
      if(!feedback)return bad;
      assert.match(feedback,/17 秒，超过 15 秒.*timing_reference/);
      return plan;
    }
    assert.equal(data.timing_reference,undefined);
    return select(stage===1?frames:video);
  }},{maxExtraCalls:1});
  assert.deepEqual(calls,[0,0,1,2]);
  assert.deepEqual(result.storyboard.shots.map(s=>s.shot_spec.duration_sec),[10,7]);
  assert.deepEqual(input,before);
});

test('场尾修正不放宽中途结束、未知转场或动作缺失',async()=>{
  const {input,plan}=fixture(2);
  for(const edit of [p=>p.shots[0].transition_to_next='scene_end',
      p=>p.shots.at(-1).transition_to_next='fade',p=>p.shots.pop()]){
    const bad=structuredClone(plan);
    edit(bad);
    await assert.rejects(runSkillStoryboard(input,{complete:async()=>bad},{maxExtraCalls:0}),/规划校验失败/);
  }
});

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

test('站立等候后停步询问：调度建议传给首帧和视频，保留原动作与对白',async()=>{
  const {input,plan,ids:[id]}=fixture(1);
  const actions=input.action_output.scene_001.action_sequence;
  actions[0].action='Mike 站在过道等 Zhang Peng 一起出去。';
  actions.push({action_id:'action_002',duration_sec:5,action:'Mike 停下脚步询问 Oliver 的情况[D01]。',
    dialogues:[{id:'D01',speaker:'Mike',line:"What's he like?"}]});
  const turn='Mike 双脚留在原地，收住离开的势头，转向 Zhang Peng 发问。';
  const shot=plan.shots[0];
  shot.start_state={visible:{mike:'站在过道等候',zhang_peng:'站在桌旁'},offscreen:{},props:{}};
  shot.end_state={...shot.start_state,visible:{...shot.start_state.visible,mike:'看向 Zhang Peng'}};
  shot.camera_intent='固定中景拍摄两人';
  shot.beats=actions.map(({action_id},i)=>({action_id,change:i?turn:'Mike 等候同伴'}));
  const frame={content:'Mike 站在过道，Zhang Peng 在桌旁。',props:[],characters:[
    {name:'mike',position:'过道',pose:'双脚站稳等候'},{name:'zhang_peng',position:'桌旁',pose:'站立'}]};
  const spec={characters:[{id:'mike'},{id:'zhang_peng'}],scene_layout:frame.content,
    camera_movement:'固定中景',continuity_locks:[],action_sequence:shot.beats.map(({action_id,change})=>({action_id,performance_direction:change}))};
  const r=await runSkillStoryboard(input,{async complete({system,content}){
    const data=JSON.parse(content[0].text);
    assert.match(system,/停下脚步询问/);
    assert.deepEqual(data.direction_spec,input.direction_spec);
    if(!data.shots)return plan;
    assert.equal(data.shots[0].staging.action_002,turn);
    assert.deepEqual(data.shots[0].original_actions??data.shots[0].beats,actions);
    return {[id]:data.first_frames?spec:frame};
  }});
  assert.equal(r.attempts,3);
  const {start_sec,end_sec,...part}=r.packages.shot_spec[id].action_sequence[1];
  assert.deepEqual({...part,duration_sec:end_sec-start_sec},{...actions[1],performance_direction:turn});
});

test('明确要求互斥时保留 needs_input，禁止交付',async()=>{
  const {input}=fixture(1);
  input.direction_spec.directorial_constraints=['Mike 必须全程在画外','第一镜必须看到 Mike 正脸'];
  const issues=['action_001 无法同时让 Mike 全程在画外并看清正脸，请指定保留哪项要求'];
  const r=await runSkillStoryboard(input,{async complete({system}){
    assert.match(system,/明确要求互斥/);
    return {status:'needs_input',issues,shots:[]};
  }});
  assert.equal(r.status,'needs_input');
  assert.deepEqual(r.issues,issues);
  assert.equal(r.packages,undefined);
});

test('请求被拒绝时标明阶段和参考图数量，保留原始错误',async()=>{
  const {input}=fixture(1);
  const failure=Error('网关 HTTP 400：Upstream request failed');
  await assert.rejects(runSkillStoryboard(input,{async complete(){throw failure}}),error=>{
    assert.match(error.message,/镜头规划.*scene_001.*4 张参考图.*HTTP 400/);
    return error.cause===failure;
  });
});

for(const strict of [false,true])test('规划只补缺失的道具和画外人物，保留已核准信息 strict='+strict,async()=>{
  const {input,plan,ids:[id],frames,video}=fixture(1);
  const shot=plan.shots[0];
  const end=structuredClone(shot.end_state);
  if(strict)for(const state of [shot.start_state,shot.end_state])
    for(const key of Object.keys(state))state[key]=Object.entries(state[key]).map(([key,value])=>({key,value}));
  const patch={shot_1_end_state_offscreen:shot.end_state.offscreen,shot_1_end_state_props:shot.end_state.props};
  delete shot.end_state.offscreen;
  delete shot.end_state.props;
  const logs=[];
  let n=0;
  const r=await runSkillStoryboard(input,{strict,async complete({content,schema,stage}){
    const data=JSON.parse(content[0].text);
    switch(++n){
      case 1:return plan;
      case 2:
        assert.equal(stage,0);
        assert.equal(content.length,1);
        assert.deepEqual(schema.required,Object.keys(patch));
        assert.equal(data.missing[0].shot_id,id);
        return patch;
      case 3:return {[id]:{...frames[id],visibility_reason:''}};
      case 4:
        assert.deepEqual(data.shots[0].end_state,end);
        return {[id]:video[id]};
      default:throw Error('多余请求');
    }
  }},{onRaw:x=>logs.push(x)});
  assert.equal(r.status,'ready');
  assert.deepEqual(logs.map(x=>x.stage),[0,0,1,2]);
  assert.equal(logs[0].raw.shots[0].end_state.props,undefined);
});

test('全员在画内可直接补空画外表，不覆盖已有道具',async()=>{
  const {input,plan,ids:[id],frames,video}=fixture(1);
  const end=plan.shots[0].end_state;
  end.visible.miss_white='远处';
  delete end.offscreen;
  const r=await runSkillStoryboard(input,{async complete({content,stage}){
    if(stage===0)return plan;
    if(stage===1)return {[id]:frames[id]};
    assert.deepEqual(JSON.parse(content[0].text).shots[0].end_state,{...end,offscreen:{}});
    return {[id]:video[id]};
  }});
  assert.equal(r.attempts,3);
});

async function spatialRun({maxExtraCalls,verdict='ready',revise=false,reject=0,invalid=false}={}){
  const {input,plan,frames,video,ids:[id]}=fixture(1);
  const before=structuredClone(input);
  const blocked={status:'needs_input',issues:['底图未显示相接通道和拐角']};
  const calls=[];
  const result=await runSkillStoryboard(input,{async complete({stage,kind,content}){
    const data=JSON.parse(content[0].text);
    calls.push(kind??stage);
    if(stage===0)return plan;
    if(kind==='space'){
      if(reject-->0)return {status:'needs_input',reason:'直走廊没有遮挡',changes:[],blocking:'无'};
      return {status:'resolved',reason:'走道从近景离开画面',blocking:'从右侧画外入画',
        changes:[{shot_id:invalid?'unknown':id,description:'右侧保留走道'}]};
    }
    if(kind==='revision')return {status:'resolved',reason:'调整方向',edits:[{field:id+'.scene_layout',value:'入口在左侧画外'}]};
    if(kind==='review' && revise && !calls.includes('revision'))return {status:'needs_input',reason:id+' 入口方向不一致'};
    if(kind==='review')return {status:verdict,reason:'空间核验意见'};
    if(calls.length===2)return {[id]:blocked};
    assert.deepEqual(data.shots.map(s=>s.shot_id),[id]);
    assert.equal(data.spatial_continuity[0].blocking,'从右侧画外入画');
    assert.equal(data.shots[0].opening_camera.composition.description,'右侧保留走道');
    return {[id]:stage===1?frames[id]:video[id]};
  }},{maxExtraCalls});
  assert.deepEqual(input,before);
  assert.notEqual(plan.shots[0].opening_camera.composition.description,'右侧保留走道');
  return {calls,result};
}

test('空间冲突只在候选通过后更新构图，并在交付前复核',async()=>{
  const {calls,result}=await spatialRun({reject:1});
  assert.deepEqual(calls,[0,1,'space','space',1,2,'review']);
  assert.equal(result.status,'ready');
  assert.equal(result.recovery[0].category,'SEMANTIC_CONFLICT');
  assert.equal(result.recovery.at(-1).extra_calls,4);
});
test('复核不通过时不发布候选',async()=>{
  const {result}=await spatialRun({verdict:'needs_input'});
  assert.equal(result.status,'needs_input');
  assert.deepEqual(result.draft.shots,[]);
  assert.equal(result.packages,undefined);
});
test('两种调度均不可行时终止',async()=>{
  const {calls,result}=await spatialRun({reject:2});
  assert.deepEqual(calls,[0,1,'space','space']);
  assert.equal(result.recovery.at(-1).reason,'unresolved');
  assert.equal(result.status,'needs_input');
});
test('零预算不进行修复',async()=>{
  const {calls,result}=await spatialRun({maxExtraCalls:0});
  assert.deepEqual(calls,[0,1]);
  assert.equal(result.recovery.at(-1).reason,'budget_exhausted');
});
test('空间补丁越权时拒绝应用',async()=>{
  await assert.rejects(spatialRun({invalid:true}),/越界/);
});

test('同批混合空间冲突与通过镜头，只重做受阻首帧',async()=>{
  const {input,plan,frames,video,ids:[a,b]}=fixture(2);
  plan.shots[1].opening_camera=structuredClone(plan.shots[0].opening_camera);
  const before=structuredClone(input);
  let calls=0;
  const result=await runSkillStoryboard(input,{async complete({content,system}){
    const request=JSON.parse(content[0].text);
    if(calls===3 || calls===4)assert.match(system,/must_exclude.*仅从底图排除/);
    switch(++calls){
      case 1:return plan;
      case 2:return {[a]:{status:'needs_input',issues:['参考图看不到入口通道']},[b]:frames[b]};
      case 3:return {status:'resolved',reason:'走廊延伸至画外',blocking:'入口位于画外左侧',
        changes:[{shot_id:a,description:'左侧为通道'}]};
      case 4:
        assert.deepEqual(request.shots.map(s=>s.shot_id),[a]);
        return {[a]:frames[a]};
      case 5:return {[a]:video[a],[b]:video[b]};
      case 6:return {status:'ready',reason:'镜头衔接一致'};
      default:throw Error('超出预期调用');
    }
  }});
  assert.equal(result.status,'ready');
  assert.deepEqual(result.packages.first_frame[b],frames[b]);
  assert.equal(result.packages.opening_camera[b].composition.description,'左侧为通道');
  assert.deepEqual(input,before);
});

test('用户要求通道入画时不自动改为画外',async()=>{
  const {input,plan,ids:[a]}=fixture(1);
  input.direction_spec.directorial_constraints=['必须清晰展示通道'];
  const result=await runSkillStoryboard(input,{async complete({stage}){
    if(!stage)return plan;
    return {[a]:{status:'needs_input',issues:['参考图看不到入口通道']}};
  }});
  assert.equal(result.attempts,2);
  assert.equal(result.status,'needs_input');
});

test('按复核反馈修正一次后须再次通过审核',async()=>{
  const {calls,result}=await spatialRun({revise:true});
  assert.deepEqual(calls.slice(-3),['review','revision','review']);
  assert.equal(result.storyboard.shots[0].shot_spec.scene_layout,'入口在左侧画外');
  assert.equal(result.recovery.at(-1).extra_calls,5);
  const denied=await spatialRun({revise:true,verdict:'needs_input'});
  assert.equal(denied.result.status,'needs_input');
  assert.equal(denied.result.packages,undefined);
});

for(const mode of ['repair','locked','matching','denied'])test('连续镜人物可见性冲突 '+mode,async()=>{
  const {input,plan,frames,video,ids:[a,b]}=fixture(2);
  plan.shots[0].transition_to_next='continuous';
  if(mode!=='matching'){
    const end=plan.shots[0].end_state;
    end.offscreen.mike=end.visible.mike;
    delete end.visible.mike;
  }
  if(mode==='locked')input.direction_spec.directorial_constraints=['必须一镜到底'];
  let calls=0;
  const blocked={status:'needs_input',issues:['end_state.visible 与 landing_frame 的人物可见状态不一致']};
  const result=await runSkillStoryboard(input,{async complete({kind,content}){
    const request=JSON.parse(content[0].text);
    switch(++calls){
      case 1:return plan;
      case 2:return {[a]:frames[a],[b]:frames[b]};
      case 3:return {[a]:blocked,[b]:video[b]};
      case 4:
        assert.deepEqual(request.shots.map(s=>s.shot_id),[a]);
        assert.equal(request.shots[0].landing_frame,undefined);
        assert.equal(request.shots[0].transition_to_next,'cut');
        return {[a]:video[a]};
      case 5:
        assert.equal(kind,'review');
        assert.equal(request.shots[0].opening_camera.reference_view_id,plan.shots[0].opening_camera.reference_view_id);
        return {status:mode==='denied'?'needs_input':'ready',reason:'核对衔接'};
      default:throw Error('多余请求');
    }
  }});
  assert.equal(plan.shots[0].transition_to_next,'continuous');
  assert.equal(calls,['locked','matching'].includes(mode)?3:5);
  if(mode==='repair'){
    assert.equal(result.storyboard.shots[0].transition_to_next,'cut');
    assert.deepEqual(result.packages.first_frame[b],frames[b]);
    assert.deepEqual(result.draft.shots[1].shot_spec,video[b]);
  }else assert.equal(result.status,'needs_input');
});
