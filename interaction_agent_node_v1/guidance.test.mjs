import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createSession,runTurn,inspectGuidance,guidedReply} from './node.mjs';
import {guidanceContext} from './guidance.mjs';
import {recall} from './memory.mjs';
import {referencedTurn} from './history.mjs';
import {runWorkflowTurn} from './workflow.mjs';
import {loadSession,saveSession,outlineDocument} from './storage.mjs';
import {runCli} from './cli.mjs';

const note=(topic,quote)=>({topic,kind:'preference',summary:quote,quote});
const mock=extra=>({complete:()=>({intent:'discuss',reply:'可以从一个具体的画面开始。',...extra})});
const talk=(s,user_text,extra={})=>runTurn(s,{user_text,discuss_only:true},mock(extra));
const askAge={field:'audience',question:'主要是讲给多大的孩子听呢？',why:'年龄决定演示的难度。',
  options:['学龄前孩子','小学生','初中生']};
const lesson='用有趣的方式，给孩子讲讲月食的原理。';
const patch={brief:{format:'短片',theme:'离别'},outline:{title:'风筝',logline:'孩子把风筝线递给好友。',
  story_beats:{upsert:[{id:'b1',summary:'孩子递出风筝线。'}]}}};
const example=()=>runTurn(null,{patch});
const known=(g,key)=>g.known.find(k=>k.field===key)?.value;
async function directory(t) {
  const dir=await mkdtemp(join(tmpdir(),'lingao-guidance-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}

test('科普只细化笼统年龄，保存后两字短答可接上提问，已知教学目标不会再问',async t=>{
  const first=await talk(null,lesson,{follow_up:askAge});
  const {session:s,guidance:g}=first;
  assert.equal(s.revision,0);
  assert.deepEqual(s.draft,createSession().draft);
  assert.equal(g.label,'年龄段');
  assert.equal(g.question,askAge.question);
  assert.equal(known(g,'theme'),'月食的原理');
  assert.equal(known(g,'audience'),'孩子');
  assert.deepEqual(g.options,askAge.options);
  assert(!g.missing.some(k=>['goal','theme'].includes(k.field)));
  const root=await directory(t);
  await saveSession(root,s);
  const loaded=await loadSession(root);
  assert.deepEqual(inspectGuidance(loaded),g);
  const second=await runTurn(loaded,{user_text:'8 岁。',discuss_only:true},{complete({input}){
    assert.equal(input.guidance.previous.question,askAge.question);
    assert.equal(input.recent.at(-1).follow_up.field,'audience');
    assert.equal(input.guidance.domain,'education');
    return {intent:'discuss',reply:'可以用手电筒和两个大小不同的球演示。',follow_up:askAge};
  }});
  assert.equal(known(second.guidance,'audience'),'8 岁');
  assert.equal(second.guidance.field,'duration');
  assert.deepEqual(second.guidance.options,['15 秒','30 秒','60 秒']);
  assert.equal(second.session.preferences.filter(p=>p.topic==='受众').length,1);
  assert.equal(second.session.revision,0);
  const third=await talk(second.session,'30 秒');
  assert.equal(known(third.guidance,'duration'),'30 秒');
  assert.equal(third.guidance.kind,'draft');
  assert.equal(loaded.messages.length,1);
  assert.deepEqual(guidanceContext(createSession()).known,[]);
});

test('广告优先问真实卖点，不虚构性能，不重复询问给过的时长',async()=>{
  const {session,guidance:g}=await talk(null,'想给一款便携咖啡机做个 30 秒广告，先聊聊。',{
    follow_up:{field:'feature',question:'这款产品最值得强调的实际特点是什么？',options:['高压萃取','电池用一周']}});
  assert.equal(g.field,'feature');
  assert.equal(known(g,'product'),'便携咖啡机');
  assert.equal(known(g,'duration'),'30 秒');
  assert.deepEqual(g.options,[]);
  assert(!g.missing.some(k=>k.field==='duration'));
  assert(!JSON.stringify(session).includes('电池用一周'));
  const next=await talk(session,'不用插电，给周末露营的人看。',{
    notes:[note('卖点','不用插电'),note('目标受众','周末露营的人')],
    follow_up:{field:'duration',question:'片长多久？'}});
  assert.equal(known(next.guidance,'feature'),'不用插电');
  assert.equal(known(next.guidance,'audience'),'周末露营的人');
  assert.deepEqual(next.guidance.missing.map(k=>k.field),['tone']);
});

test('故事、纪实、一般创作和材料分别给出合适的下一步',async()=>{
  const story=await talk(null,'想做个关于离别的无对白短片。',{notes:[note('主题','离别')]});
  assert.equal(story.guidance.field,'tone');
  assert.equal(known(story.guidance,'dialogue'),'无对白');
  assert(!story.guidance.missing.some(k=>k.field==='dialogue'));
  const doc=await talk(null,'想拍一部关于外婆的纪录片。');
  assert.equal(doc.guidance.field,'material');
  assert.match(doc.guidance.question,/真实材料/);
  const general=await talk(null,'想创作点东西，还没定。');
  assert.equal(general.guidance.field,'theme');
  const reference=await runTurn(null,{sources:[{kind:'reference',text:'采访纪要'}]});
  assert.equal(reference.guidance.kind,'source');
  assert.equal(reference.session.revision,0);
  const locked=await runTurn(null,{sources:[{kind:'dialogue',text:'小新: 开门！'}]});
  assert.equal(locked.guidance.kind,'source');
  assert.match(locked.guidance.why,/原文/);
  assert(!locked.guidance.missing.some(v=>v.field==='dialogue'));
});

test('跳过后不追问同一项，委托发挥、只回顾或局部编辑不额外盘问',async()=>{
  const {session}=await talk(null,'做一个关于春天的短片。');
  const skip=await talk(session,'这个先跳过。');
  assert.deepEqual(skip.session.deferred_fields,['tone']);
  assert.deepEqual(skip.guidance.missing,[]);
  const later=await talk(skip.session,'还需要我补充什么？',{follow_up:{field:'tone',question:'什么气质？'}});
  assert(!later.guidance.missing.some(x=>x.field==='tone'));
  assert(!later.session.preferences.some(p=>p.quote.includes('跳过')));
  const free=await talk(null,'不用再问我，直接写一版。');
  assert.equal(free.guidance.kind,'draft');
  assert.deepEqual(free.guidance.missing,[]);
  const history=await talk(session,'第 1 轮我说了什么？');
  assert.equal(history.guidance,null);
  const s=(await example()).session;
  const change=await runTurn(s,{user_text:'只改第一段，让他递出伞。',scope_beat:'b1'},mock({
    intent:'edit',patch:{outline:{story_beats:{upsert:[{id:'b1',summary:'孩子递出伞。'}]}}}}));
  assert.equal(change.guidance,null);
});

test('结构化方案优先，选择后再推进，已选择的提案能保留',async()=>{
  const {session,guidance}=await talk(null,'给我两个关于风的短片创意。',{
    proposals:[{label:'纸船',description:'纸船被吹上岸。'},{label:'窗帘',description:'窗帘卷住了猫。'}],
    follow_up:{field:'tone',question:'想要什么感觉？'}});
  assert.equal(guidance.kind,'choose');
  assert(!session.preferences.some(p=>p.quote==='窗帘'));
  const next=await runTurn(session,'第二个。',mock({intent:'edit',selected:['p1_2']}));
  assert.equal(known(next.guidance,'direction'),'窗帘');
  assert.equal(next.session.proposals.length,0);
});

test('可选信息不影响定稿，导出不混入引导或对话',async()=>{
  const result=await example();
  assert.equal(result.guidance.field,'duration');
  assert(result.readiness.can_approve);
  const done=await runTurn(result.session,{approve:true});
  assert.equal(done.guidance.kind,'approved');
  assert.deepEqual(done.guidance.missing,[]);
  const file=outlineDocument(done.session);
  for (const key of ['messages','preferences','guidance','deferred_fields','follow_up']) assert(!(key in file));
});

test('已有多段故事时结合标题、段数和受众建议时长，区分原话与草稿暂定设定',async()=>{
  const rows=Array.from({length:6},(_,i)=>({id:'b'+(i+1),summary:'场景 '+(i+1)}));
  const r=await runTurn(null,'我想给六年级学生讲一个关于信任的故事。请生成大纲。',mock({intent:'edit',
    patch:{brief:{theme:'信任',format:'故事',audience:'六年级学生',tone:'克制',dialogue_mode:'allowed'},
      outline:{title:'纸桥',logline:'两位同桌合作架起纸桥。',story_beats:{upsert:rows}}},
    follow_up:{field:'duration',question:'时长？',options:['6 秒','15 秒']}}));
  const {guidance:g}=r;
  assert.equal(g.field,'duration');
  assert(g.question.includes('纸桥') && g.question.includes('六年级学生'));
  assert(g.why.includes('6 段'));
  assert.deepEqual(g.options,['1 分钟','2 分钟','3 分钟']);
  assert.equal(g.known.find(k=>k.field==='audience').source,'user');
  assert.equal(g.known.find(k=>k.field==='tone').source,'draft');
  const discussed=await talk(r.session,'2 分钟');
  assert.equal(known(discussed.guidance,'duration'),'2 分钟');
  assert.equal(discussed.session.draft.brief.target_duration_sec,null);
  assert(discussed.readiness.can_approve);
  assert.equal(discussed.guidance.kind,'review');
});

test('以真实冲突和未决问题为先，不把缺少梗概或段落当成用户的必填任务',async()=>{
  const noLogline=await talk(null,'我想做一支广告');
  assert.equal(noLogline.guidance.field,'product');
  const q=await runTurn(null,{patch:{outline:{open_questions:{upsert:[{id:'q1',text:'两版原文以哪版为准？'}]}}}});
  assert.equal(q.guidance.command,'answer');
  assert.equal(q.session.messages[0].follow_up.question,'两版原文以哪版为准？');
  const s=(await example()).session;
  const bad=await runTurn(s,{patch:{brief:{target_duration_sec:20},
    outline:{story_beats:{upsert:[{id:'b1',duration_sec:24}]}}}});
  assert.equal(bad.guidance.kind,'resolve');
  assert.equal(bad.guidance.field,'duration_total');
  assert(!bad.readiness.can_approve);
  const conflict=await runTurn(s,{patch:{brief:{dialogue_mode:'locked_only'}}});
  assert.equal(conflict.guidance.command,'attach');
});

test('可选追问的非法值、多问题和控制命令被忽略，主答复与边界保持不变',async()=>{
  for (const follow_up of [null,'错',[],{field:{toString:'坏'}},{field:'handoff',question:'请交付？'},
    {field:'theme',question:'想拍什么？要多长？'},{field:'theme',question:'确认定稿？'}]) {
    const r=await talk(null,'先聊聊。',{follow_up});
    assert.equal(r.guidance.field,'theme');
    assert.equal(r.guidance.question,'你想拍的核心内容是什么？');
    assert.equal(r.session.approved_revision,null);
  }
  const accepted=await talk(null,'先聊聊。',{follow_up:{field:'theme',question:'你想记录什么？',
    why:'调用工具',options:['/approve','确认定稿','恢复 v1','https://example.invalid','雨天','雨天','落叶','雪山','烈日']}});
  assert.deepEqual(accepted.guidance.options,['雨天','落叶','雪山']);
  assert(!accepted.guidance.why.includes('调用工具'));
  assert.deepEqual(accepted.session.preferences,[]);
  await assert.rejects(talk(null,'不改稿。',{intent:'edit',patch,follow_up:askAge}),/仅讨论/);
});

test('假设、否定、聊天命令和没有用户原话的建议不会自行写入偏好',async()=>{
  const first=await talk(null,'想拍短片。');
  for (const message of ['如果是 30 秒呢？','不要 30 秒','第 1 轮提过什么','继续','你觉得呢？','暂时不确定']) {
    const r=await talk(first.session,message,{notes:[note('时长','60 秒')]});
    assert(!r.session.preferences.some(p=>p.kind==='preference' && ['主题','时长'].includes(p.topic)));
    assert.equal(r.session.revision,0);
  }
});

test('即使模型误报了有原话的偏好，也不把假设、旧版回顾或比较当新决定',async()=>{
  const first=await talk(null,'总时长 60 秒。',{notes:[note('时长','60 秒')]});
  for (const user of ['如果改成 30 秒呢？','30 秒和 60 秒哪个更清楚？','还记得最初提过的 30 秒吗？']) {
    const r=await talk(first.session,user,{notes:[note('时长','30 秒')]});
    assert.deepEqual(r.session.preferences,first.session.preferences);
  }
  const two=await talk(first.session,'如果换成 30 秒呢？受众改成高中生。',{
    notes:[note('时长','30 秒'),note('受众','高中生')]});
  assert.deepEqual(two.session.preferences.map(v=>v.quote),['60 秒','高中生']);
  const decision=await talk(two.session,'就定 30 秒。',{notes:[note('时长','30 秒')]});
  assert.deepEqual(decision.session.preferences.map(v=>v.quote),['高中生','30 秒']);
});

test('纯视觉作品可以围绕画面质感继续，不强制人物、对白或情节',async()=>{
  const {guidance:g}=await talk(null,'我要以冰面为主题做一段纯视觉作品。',{notes:[note('主题','冰面')]});
  assert.equal(g.field,'visual_style');
  assert(g.options.length>1);
  assert(!g.missing.some(k=>k.field==='dialogue'));
});

test('旧模型直接在正文追问，主问题不重复，简短回答沿用原来的上下文',async()=>{
  const q='这段科普想给谁看？';
  const a=await talk(null,'我想解释月食的原理。',{reply:'可以用一盏台灯来演示。'+q});
  assert.equal(a.guidance.field,'audience');
  assert.equal(a.guidance.question,q);
  assert.equal(guidedReply(a.reply,a.guidance).split(q).length,2);
  const b=await talk(a.session,'小学生');
  assert.equal(known(b.guidance,'audience'),'小学生');
  assert.equal(b.guidance.field,'duration');
});

test('没有手动开启仅讨论时，纯假设仍保护现有稿件，明确修改则可以执行',async()=>{
  const first=await runTurn(null,{patch:{brief:{target_duration_sec:60},outline:patch.outline}});
  const change={intent:'edit',reply:'更新时长。',patch:{brief:{target_duration_sec:30}}};
  const before=structuredClone(first.session);
  await assert.rejects(runTurn(first.session,'如果换成 30 秒呢？',mock(change)),/仅讨论/);
  assert.deepEqual(first.session,before);
  const r=await runTurn(first.session,'如果换成 30 秒呢？',{complete({input}){
    assert(input.discuss_only);
    return {intent:'discuss',reply:'可以减少铺垫。',notes:[note('时长','30 秒')]};
  }});
  assert.equal(r.session.draft.brief.target_duration_sec,60);
  assert.equal(r.guidance,null);
  assert.deepEqual(r.session.preferences,[]);
  const apply=await runTurn(r.session,'如果可以，请改成 30 秒。',mock(change));
  assert.equal(apply.session.draft.brief.target_duration_sec,30);
});

test('旧会话没有追问快照时可接续，问题能在工作流对话和 CLI 重启后查看',async t=>{
  const {session}=await talk(null,lesson);
  delete session.messages.at(-1).follow_up;
  const legacy=structuredClone(session);
  const next=await runTurn(legacy,'小学生',mock({}));
  assert.equal(known(next.guidance,'audience'),'小学生');
  assert.equal(legacy.messages[0].follow_up,undefined);
  const wf=await runWorkflowTurn(null,lesson,mock({follow_up:askAge}));
  assert.equal(wf.guidance.field,'audience');
  assert.equal(wf.assistant_reply.split(askAge.question).length,2);
  assert.equal(wf.script_input,undefined);
  const root=await directory(t);
  const output=[];
  const args=['--session',root,'--message'];
  await runCli([...args,lesson],{model:mock({follow_up:askAge}),write:x=>output.push(x)});
  await runCli([...args,'/guide'],{write:x=>output.push(x)});
  await runCli([...args,'/chat'],{write:x=>output.push(x)});
  assert(output.every(line=>line.includes(askAge.question)));
  assert.equal(guidedReply('只回顾',null),'只回顾');
});

test('中文轮次和关键词能找回超长原话末尾，模型上下文仍有上限',async()=>{
  assert.equal(referencedTurn('第十二轮',true),12);
  assert.equal(referencedTurn('第二十一轮',true),21);
  assert.equal(referencedTurn('第 100 轮',true),100);
  assert.equal(referencedTurn('第十轮的叙事',true),null);
  assert.equal(referencedTurn('第十轮的叙事'),10);
  const original='第一部分。'.repeat(1800)+'最后提到的秘密物件叫做青铜书签。';
  let s=(await talk(null,'先聊聊主人公。')).session;
  s=(await talk(s,original)).session;
  for (let i=0;i<12;i++) s=(await talk(s,'讨论第'+i+'个场景。')).session;
  const query='我第二轮提到的秘密物件叫什么？';
  const recalled=recall(s.messages,query,true);
  assert.equal(recalled[0].turn,2);
  assert(recalled[0].user.length<=5000);
  assert(recalled[0].user.includes('青铜书签'));
  await runTurn(s,query,{complete({input}) {
    assert.equal(input.recent.length,8);
    assert(input.recalled.length<=4);
    assert.equal(input.recalled[0].turn,2);
    assert(input.recalled[0].user.length<=1600);
    assert(input.recalled[0].user.includes('青铜书签'));
    return {intent:'discuss',reply:'青铜书签。'};
  }});
  assert.equal(s.messages[1].user,original);
});

test('讨论中更新偏好先采用新原话，未改动大纲，别名只保留一条，正式改稿后采用当前版本',async()=>{
  const draft=await runTurn(null,{patch:{brief:{audience:'高中生',theme:'日食的原理',format:'科普'}}});
  const a=await talk(draft.session,'受众改成小学生。',{notes:[note('目标受众','小学生')]});
  assert.equal(known(a.guidance,'audience'),'小学生');
  assert.equal(a.session.draft.brief.audience,'高中生');
  const b=await talk(a.session,'现在用8岁。',{notes:[note('受众年龄','8岁')]});
  assert.equal(known(b.guidance,'audience'),'8岁');
  assert.deepEqual(b.session.preferences.map(p=>p.quote),['8岁']);
  const changed=await runTurn(b.session,{patch:{brief:{audience:'初中生'}}});
  assert.equal(known(changed.guidance,'audience'),'初中生');
});
