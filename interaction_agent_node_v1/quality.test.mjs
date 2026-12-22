import test from 'node:test';
import assert from 'node:assert/strict';
import {runTurn,inspectReadiness,createSession,creativeMemory,validateSession} from './node.mjs';
import {classroomExample} from './example.mjs';
import {hanzi,beatText,timing} from './quality.mjs';
import {editScope} from './scope.mjs';
import {markdown} from './storage.mjs';

const edit=(patch,add={})=>({intent:'edit',reply:'已按要求调整。',patch,...add});
const discuss={intent:'discuss',reply:'只讨论，不动稿。'};
const model=answer=>({complete:()=>answer});
const turn=async (s,input,result)=>(await runTurn(s,input,model(result))).session;
const patch=async (s,outline,brief={})=>turn(s,{patch:{outline,brief}});
const beat=(...rows)=>({outline:{story_beats:{upsert:rows}}});
const old='给小桌，留一点夜色。',next='给书页，留一道月光。';
const instruction='只改结尾，把客户的广告语换成「'+next+'」这条新口号替代旧口号，创作限制里的原句也同步替换。前两段和品牌名保持原样。';
async function ad(legacy=false) {
  return patch(null,{title:'泊页',logline:'折叠灯展开，光落在书页上。',story_beats:{upsert:[
    {id:'b1',summary:'入夜。',duration_sec:3},{id:'b2',summary:'书灯展开。',duration_sec:3},
    {id:'b3',summary:'灯停在书页上。',duration_sec:3,subtitle:'泊页\n'+old}]},constraints:{upsert:[
    {id:'k5',text:'结尾必须逐字出现「'+old+'」',...(!legacy && {required_text:old,beat_id:'b3'})},
    {id:'k6',text:'片尾品牌必须逐字保留「泊页」',required_text:'泊页',beat_id:'b3'}]}},
    {target_duration_sec:9,dialogue_mode:'none'});
}

test('历史已确认的矛盾稿重验时失效，明确修正后可再次确认',async()=>{
  const s=await ad(true);
  const bad=await patch(s,{story_beats:{upsert:[{id:'b3',subtitle:'泊页\n'+next}]}});
  bad.approved_revision=bad.revision;
  assert.equal(inspectReadiness(bad).stage,'draft');
  await assert.rejects(runTurn(bad,'确认定稿'),/缺少要求逐字保留/);
  const fixed=await patch(bad,{constraints:{upsert:[{id:'k5',text:'结尾必须逐字出现「'+next+'」'}]}});
  assert.equal(inspectReadiness(await turn(fixed,'确认定稿')).stage,'approved');
  assert.equal(inspectReadiness(fixed).metrics.total_sec,9);
});

test('结尾原句与点名限制联动，遗漏更新可精确补齐，品牌与其他段落保持不变',async()=>{
  for (const legacy of [true,false]) {
    const s=await ad(legacy);
    const out=await runTurn(s,instruction,{complete({input}){
      assert.deepEqual(input.scope_fields,['story_beats[b3]','constraints']);
      return edit(beat({id:'b3',subtitle:'泊页\n'+next}));
    }});
    assert.equal(out.readiness.issues.length,0);
    assert.deepEqual(out.changes.map(c=>c.field),['story_beats[b3]','constraints[k5]']);
    assert(!JSON.stringify(out.session.draft).includes(old));
    assert(JSON.stringify(s.draft).includes(old));
    assert.deepEqual(s.draft.outline.story_beats.slice(0,2),out.session.draft.outline.story_beats.slice(0,2));
    const bad=beat({id:'b3',subtitle:next});
    bad.outline.constraints={upsert:[{id:'k6',text:'任意品牌'}]};
    await assert.rejects(turn(s,instruction,edit(bad)),/超出/);
    const limited=await turn(s,'只改结尾，换成「'+next+'」，不要同步创作限制。',edit(beat({id:'b3',subtitle:'泊页\n'+next})));
    assert.equal(inspectReadiness(limited).can_approve,false);
    assert.deepEqual(s.draft.outline.constraints,limited.draft.outline.constraints);
  }
});

test('首尾、多段、中文段号、片名和梗概只允许明确字段，缺段提示，冲突标签不越界',async()=>{
  const s=await ad();
  for (const q of ['只改第一段和第三段，第二段不动','只改第1、3段','仅改开头与片尾','只改首尾']) {
    const {session,changes}=await runTurn(s,q,{complete({input}){
      assert.deepEqual(input.scope_fields,['story_beats[b1]','story_beats[b3]']);
      return edit(beat({id:'b1',summary:'太阳落山。'},{id:'b3',summary:'书灯停下。'}));
    }});
    assert.equal(changes.length,2);
    assert.deepEqual(s.draft.outline.story_beats[1],session.draft.outline.story_beats[1]);
    await assert.rejects(turn(s,q,edit(beat({id:'b2',summary:'越界'}))),/超出/);
  }
  assert.deepEqual(editScope(s,'只改前两段').beats,['b1','b2']);
  assert.deepEqual(editScope(s,'只改第1、2、3段').beats,['b1','b2','b3']);
  assert.deepEqual(editScope(s,'只改第一段，第三段不要动').beats,['b1']);
  assert.deepEqual(editScope(s,'只改片名和梗概').also,['logline']);
  assert.equal(editScope(s,'不要只改结尾'),null);
  assert.equal((await runTurn(s,'只改第四段')).session.revision,s.revision);
  await assert.rejects(runTurn(s,{scope_beat:'b1',user_text:'只改第三段'}),/移除/);
  await assert.rejects(turn(s,'只改标题',edit({outline:{title:'新片名',logline:'新梗概'}})),/超出/);
});

test('新旧稿的时间轴、字幕和旁白分别统计，零上限明确禁止文字',async()=>{
  assert.equal(hanzi('水珠从哪里来？'),6);
  assert.equal(hanzi('水分子 H₂O，𝟛 𠮷'),4);
  assert.equal(beatText({summary:'字幕：“水珠从哪里来？”'},'subtitle'),'水珠从哪里来？');
  assert.equal(timing({summary:'0—12 秒，开场'}).duration,12);
  assert.equal(timing({summary:'3秒后打开。'}).duration,null);
  const s=await patch(null,{logline:'水蒸气遇冷凝结。',story_beats:{upsert:[
    {id:'a',duration_sec:6,summary:'杯外有水珠。',subtitle:'水珠从哪里来？',narration:'甲乙'},
    {id:'b',duration_sec:9,summary:'示意遇冷凝结。',subtitle:'空气里有水蒸气\n遇冷变成小水珠',narration:'丙丁戊'}]}},
    {theme:'科普',target_duration_sec:15,max_subtitle_hanzi:7,max_narration_hanzi:5});
  const {metrics,issues}=inspectReadiness(s);
  assert.deepEqual(issues,[]);
  assert.deepEqual([metrics.subtitle_hanzi,metrics.narration_hanzi,metrics.total_sec],[20,5,15]);
  assert.match(markdown(s),/0–6 秒[\s\S]*水珠从哪里来[\s\S]*旁白 · 2 个汉字[\s\S]*甲乙/);
  const silent=await patch(s,{}, {max_narration_hanzi:0,max_subtitle_hanzi:6});
  const report=inspectReadiness(silent);
  assert(report.findings.some(f=>f.code==='text_overflow'));
  assert(report.findings.some(f=>f.code==='forbidden_narration'));
  const over=await patch(s,{}, {max_narration_hanzi:4,target_duration_sec:10});
  assert.match(inspectReadiness(over).issues.join(' '),/旁白合计 5.*合计 15/);
  const historic=await patch(s,{story_beats:{upsert:[{id:'b',summary:'7—15 秒，凝结'}]}});
  const codes=inspectReadiness(historic).findings.map(f=>f.code);
  assert(codes.includes('timeline') && codes.includes('duration_mismatch') && codes.includes('duration_total'));
  await assert.rejects(patch(s,{}, {max_narration_hanzi:-1}),/非负整数/);
});

test('明确锁定与参考材料隔离，修订原句保留绑定，改派失效，模型不能解锁',async()=>{
  const s=await classroomExample();
  const src=s.sources[0];
  const next=await turn(s,{source_edit:{source_id:'s1',text:src.text.replace('the star','the red star')}});
  assert.match(next.draft.locked_dialogue[1].text,/red star/);
  assert.deepEqual(next.draft.outline,s.draft.outline);
  assert.deepEqual(next.versions.at(-1).changed,['locked_dialogue']);
  await assert.rejects(turn(next,{restore:{revision:1,beat_id:'b2'}}),/台词已变化/);
  await assert.rejects(turn(next,{restore:{revision:1}}),/不同/);
  const swapped=await turn(s,{source_edit:{source_id:'s1',text:src.text.replace('Ben:','Mia:')}});
  assert.equal(inspectReadiness(swapped).can_approve,false);
  assert(swapped.draft.outline.story_beats.every(b=>!b.line_ids.length));
  const unlocked=await turn(next,{source_edit:{source_id:'s1',unlock:true}});
  assert.equal(unlocked.sources[0].kind,'reference');
  assert.equal(unlocked.draft.brief.dialogue_mode,null);
  assert.match(inspectReadiness(unlocked).issues.join(''),/限制仍要求使用锁定台词/);
  assert(!unlocked.draft.locked_dialogue.length);
  assert.equal(s.sources[0].kind,'dialogue');
  await assert.rejects(turn(s,'随意修改台词',{...discuss,source_edit:{source_id:'s1',unlock:true}}),/不允许/);
  await assert.rejects(turn(s,{source_edit:{source_id:'s1',text:'没有说话人'}}),/说话人/);
  validateSession(unlocked);
});

test('64 轮之外保留禁忌和第二个选项，撤销一个偏好不影响另一条',async()=>{
  let s=await turn(null,'我不想用车站，也不要遗书。先给我三种叙事方法。',{
    ...discuss,reply:'1. **物件接力** 用物件交接道别。\n2. **习惯断裂** 让碰杯动作逐渐变空。\n3. **空间回声** 等待的灯熄灭。'
  });
  assert.equal(s.proposals.length,3);
  assert.deepEqual(s.preferences.map(v=>v.quote),['我不想用车站','也不要遗书']);
  s=JSON.parse(JSON.stringify(s));
  s=await turn(s,'第二个。25秒，给我一版。',edit({brief:{target_duration_sec:25,theme:'告别'},
    outline:{logline:'独自举杯回忆告别。',story_beats:{upsert:[{id:'b1',summary:'老人只举起一个杯子。'}]}}},
    {notes:[{topic:'时长',kind:'preference',quote:'25秒',summary:'25秒'}]}));
  assert.equal(s.decisions[0].id,'p1_2');
  assert.equal(s.decisions[0].status,'selected');
  for (let i=0;i<64;i++) s=await turn(s,'只讨论第 '+i+' 个替代道具。',discuss);
  const next=await runTurn(s,'第1轮说的车站限制可以取消了，改成20秒。',{complete({input}){
    assert.equal(input.recent.length,8);
    assert.equal(input.recalled[0].turn,1);
    assert.equal(input.opening,s.messages[0].user);
    assert(input.preferences.some(p=>p.quote==='也不要遗书'));
    assert.equal(input.decisions[0].label,'习惯断裂 让碰杯动作逐渐变空');
    return edit({brief:{target_duration_sec:20}},{notes:[
      {topic:'我不想用车站',kind:'forget',quote:'车站限制可以取消了',summary:'取消车站限制'},
      {topic:'片长',kind:'preference',quote:'改成20秒',summary:'20秒'}
    ]});
  }});
  const memory=creativeMemory(next.session);
  assert.deepEqual(memory.preferences.map(v=>v.quote),['也不要遗书','改成20秒']);
  assert.equal(memory.facts.find(v=>v.field==='brief.target_duration_sec').turn,67);
  const last=await turn(next.session,{forget_preference:'时长'});
  assert.deepEqual(last.preferences.map(v=>v.quote),['也不要遗书']);
  assert.equal(last.draft.brief.target_duration_sec,20);
  assert.equal(createSession().preferences.length,0);
});

test('可核实的审稿意见不改稿，找不到原文的意见剔除，单引文不能拦截',async()=>{
  const s=await ad();
  const review={summary:'广告画面可辨认。',findings:[
    {kind:'conflict',evidence:['书灯展开。','不存在的原文'],issue:'建议加快节奏',fix:'加快展开动作。'},
    {kind:'advice',evidence:['不存在的原文'],issue:'幻觉',fix:'无效建议'}
  ]};
  const result=await runTurn(s,{review:true},{complete({input}){
    assert.equal(input.task,'review');
    assert.equal(input.sources,undefined);
    input.draft.outline.title='注入';
    return review;
  }});
  assert.deepEqual(result.session.draft,s.draft);
  assert.equal(result.session.revision,s.revision);
  assert.equal(result.readiness.review.findings[0].kind,'advice');
  assert.equal(result.readiness.review.omitted,1);
  assert(!result.reply.includes('幻觉'));
  assert(result.readiness.can_approve);
  await assert.rejects(turn(s,{review:true},{...review,patch:{}}),/不允许/);
  await assert.rejects(turn(s,{review:true,user_text:'一起改掉'},review),/分别提交/);
});

test('双引文冲突需要确认处理，允许作者保留表达，不可绕过确定性检查',async()=>{
  const review={summary:'需要核对',findings:[{kind:'conflict',evidence:['入夜。','书灯展开。'],issue:'两个动作需要衔接',fix:'加一句过渡。'}]};
  const approved=await turn(await ad(),{approve:true});
  const reviewed=await turn(approved,{review:true},review);
  assert.equal(reviewed.approved_revision,null);
  await assert.rejects(turn(reviewed,{approve:true}),/审稿待核对/);
  await assert.rejects(turn(reviewed,{acknowledge_review:1}),/最新版/);
  const ack=await turn(reviewed,{acknowledge_review:reviewed.turn_number});
  assert(inspectReadiness(ack).can_approve);
  const changed=await patch(ack,{story_beats:{upsert:[{id:'b3',subtitle:'泊页'}]}});
  assert(!inspectReadiness(changed).can_approve);
  await assert.rejects(turn(changed,{acknowledge_review:reviewed.turn_number}),/最新版/);
});

test('真实网关模式仅能纠正一次，失败提案不污染记忆，工具和更正总请求数不超过三次',async()=>{
  const s=await ad();
  let count=0;
  const result=await runTurn(s,'只改第二段',{correctInvalidOutput:true,complete({input}){
    count++;
    if (count===1) return {tool_call:{name:'revision',revision:1}};
    if (count===2) return edit({outline:{title:'偷改标题'}});
    assert.match(input.correction.error,/超出/);
    assert.equal(input.tools_left,0);
    assert.equal(input.draft.outline.title,'泊页');
    return edit(beat({id:'b2',summary:'书灯在折页间展开。'}));
  }});
  assert.equal(count,3);
  assert.equal(result.session.turn_number,2);
  assert.deepEqual(result.changes.map(c=>c.field),['story_beats[b2]']);
  count=0;
  await assert.rejects(runTurn(s,'打个招呼',{correctInvalidOutput:true,complete(){count++;return 'bad';}}),/有效 JSON/);
  assert.equal(count,2);
  count=0;
  await assert.rejects(runTurn(s,'打个招呼',{correctInvalidOutput:true,complete(){count++;throw Error('网络错误');}}),/网络错误/);
  assert.equal(count,1);
  assert.equal(s.revision,1);
});

test('明确的自然语言还原从保存的快照恢复，不调用模型，也不会把讨论当作操作',async()=>{
  const initial=await ad();
  const current=await patch(initial,{story_beats:{upsert:[{id:'b1',summary:'新开头。'},{id:'b3',summary:'新结尾。'}]}});
  const result=await runTurn(current,'把结尾改回上一版。');
  assert.deepEqual(result.changes.map(c=>c.field),['story_beats[b3]']);
  assert.equal(result.session.draft.outline.story_beats[0].summary,'新开头。');
  assert.equal(result.session.draft.outline.story_beats[2].summary,'灯停在书页上。');
  const full=await runTurn(current,'恢复到 v1');
  assert.deepEqual(full.session.draft,initial.draft);
  assert.equal(full.session.revision,3);
  const undone=await runTurn(full.session,'撤销上次修改');
  assert.deepEqual(undone.session.draft,current.draft);
  const scoped=await runTurn(current,'恢复 v1 的开头');
  assert.deepEqual(scoped.changes.map(c=>c.field),['story_beats[b1]']);
  await assert.rejects(runTurn(initial,'恢复上一版'),/没有可恢复/);
  await assert.rejects(runTurn(current,{scope_beat:'b1',user_text:'恢复 v1 的结尾'}),/范围/);
  const discussion=await turn(current,{user_text:'恢复到v1',discuss_only:true},discuss);
  assert.equal(discussion.revision,current.revision);
});

test('仅改标题不能跳过未解决的审稿冲突，原文实质修改后重新核对',async()=>{
  const r=await turn(await ad(),{review:true},{summary:'冲突待核实。',findings:[
    {kind:'conflict',issue:'两个时间表述不符。',fix:'调整开头。',evidence:['入夜。','灯停在书页上。']}]});
  const retitled=await patch(r,{title:'新标题'});
  assert(!inspectReadiness(retitled).can_approve);
  assert.equal(retitled.review.origin,1);
  const revised=await patch(retitled,{story_beats:{upsert:[{id:'b1',summary:'晨雾中。'}]}});
  assert(inspectReadiness(revised).can_approve);
  assert.equal(inspectReadiness(revised).review,null);
});

test('字幕原文不可仅藏于摘要，片头限制不会误伤片尾',async()=>{
  const s=await patch(null,{logline:'纸鸟归来。',story_beats:{upsert:[{id:'a',summary:'纸鸟起飞。'},
    {id:'b',summary:'结尾写「蓝伞九号」。',subtitle:'蓝伞六号'}]},
    constraints:{upsert:[{id:'c',text:'片头无字幕'},{id:'d',text:'片尾字幕须逐字出现「蓝伞九号」'}]}});
  assert.match(inspectReadiness(s).issues.join(''),/蓝伞九号/);
  const fixed=await patch(s,{story_beats:{upsert:[{id:'b',subtitle:'蓝伞九号'}]}});
  assert.deepEqual(inspectReadiness(fixed).issues,[]);
});

test('道具清单可联动段落道具引用，但不能同时重写内容或清掉人物引用',async()=>{
  const s=await classroomExample();
  const q='只更新道具清单和对应的段落引用。补一件课本。';
  const refs=s.draft.outline.story_beats[0].entity_ids;
  const change=row=>edit({outline:{props:{upsert:[{id:'book',name:'课本'}]},story_beats:{upsert:[{id:'b1',...row}]}}});
  const good=await turn(s,q,change({entity_ids:[...refs,'book']}));
  assert.deepEqual(good.versions.at(-1).changed,['story_beats[b1]','props[book]']);
  await assert.rejects(turn(s,q,change({entity_ids:['book']})),/超出/);
  await assert.rejects(turn(s,q,change({entity_ids:[...refs,'book'],summary:'顺便改稿'})),/超出/);
  await assert.rejects(turn(s,'只更新道具清单',change({entity_ids:[...refs,'book']})),/超出/);
  await assert.rejects(turn(s,'只改画风',edit({outline:{camera_feel:'不应改变'}})),/超出/);
});

function numericDraft() {
  return edit({brief:{theme:'凝结',target_duration_sec:15,max_subtitle_hanzi:8},outline:{logline:'水蒸气遇冷变成水珠。',
    story_beats:{upsert:[
      {id:'b1',duration_sec:7,summary:'示意空气中的水蒸气。',subtitle:'空气里有水蒸气'},
      {id:'b2',duration_sec:9,summary:'小点在冰冷的杯壁聚成水珠。',subtitle:'空气中的水蒸气遇冷就会变成小水珠'}
    ]}}});
}

test('新出现的时长和字幕冲突在一轮内纠正，最终只保存一个版本',async()=>{
  let calls=0;
  const r=await runTurn(null,'直接生成大纲，做成15秒，每行字幕不超过8个汉字。',{correctInvalidOutput:true,complete({input}){
    calls++;
    if (calls===1) return numericDraft();
    assert.equal(input.task,'correct_metrics');
    assert.deepEqual(input.allowed,{b1:['duration_sec'],b2:['duration_sec','subtitle']});
    input.draft.brief.max_subtitle_hanzi=100;
    return {updates:[{id:'b2',duration_sec:8,subtitle:'水蒸气遇冷变水珠'}]};
  }});
  assert.equal(calls,2);
  assert.deepEqual(r.readiness.issues,[]);
  assert.equal(r.readiness.metrics.total_sec,15);
  assert.equal(r.readiness.metrics.segments[1].subtitle_hanzi,8);
  assert.equal(r.session.draft.brief.max_subtitle_hanzi,8);
  assert.equal(r.session.versions.length,1);
  assert.equal(r.session.messages.length,1);
  validateSession(r.session);
});

test('拒绝纠正阶段偷改需求、台词、内容或拆行规避字数，失败时留有可见草稿',async()=>{
  for (const update of [
    {brief:{max_subtitle_hanzi:80},updates:[]},
    {updates:[{id:'b2',duration_sec:8,summary:'故意重写',subtitle:'短句'}]},
    {updates:[{id:'b2',duration_sec:8,line_ids:[],subtitle:'短句'}]},
    {updates:[{id:'b2',duration_sec:8,subtitle:'空气里的水蒸气\n遇冷变成水珠'}]},
    {updates:[{id:'b2',duration_sec:8,subtitle:' '}]},
    {updates:[{id:'b1',duration_sec:6,subtitle:'不应修改'}]},
    {updates:[{id:'b2',duration_sec:8,subtitle:'遇冷会变成很多很多的小水珠'}]},
    'not-json',null
  ]) {
    let calls=0;
    const r=await runTurn(null,'直接生成大纲，做成15秒',{correctInvalidOutput:true,complete(){
      calls++;
      if (calls===1) return numericDraft();
      if (update===null) throw Error('校对网络错误');
      return update;
    }});
    assert.equal(calls,2);
    assert.equal(r.readiness.can_approve,false);
    assert.equal(r.readiness.metrics.total_sec,16);
    assert.equal(r.session.draft.brief.max_subtitle_hanzi,8);
    assert.match(r.session.messages.at(-1).reply,/保留草稿/);
    assert.deepEqual(r.session.draft.outline.story_beats,numericDraft().patch.outline.story_beats.upsert);
  }
});

test('已用完只读工具预算和明确逐字文案不会被自动二次改写',async()=>{
  let calls=0;
  const result=await runTurn(null,'直接生成大纲，做成15秒',{correctInvalidOutput:true,complete(){
    return ++calls<=2 ? {tool_call:{name:'resources'}}:numericDraft();
  }});
  assert.equal(calls,3);
  assert(!result.readiness.can_approve);
  const a=numericDraft(),o=a.patch.outline;
  o.story_beats.upsert[1].duration_sec=8;
  o.constraints={upsert:[{id:'k',text:'结尾逐字保留',beat_id:'b2',required_text:o.story_beats.upsert[1].subtitle}]};
  calls=0;
  const locked=await runTurn(null,'直接生成大纲，保留此句',{correctInvalidOutput:true,complete(){calls++;return a;}});
  assert.equal(calls,1);
  assert(!locked.readiness.can_approve);
});
