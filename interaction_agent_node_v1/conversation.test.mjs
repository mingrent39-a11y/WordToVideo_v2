import {test} from 'node:test';
import assert from 'node:assert/strict';
import {conversationPhase,createSession,creativeMemory,inspectGuidance,runTurn} from './node.mjs';
import {turnMode} from './conversation.mjs';
import {runWorkflowTurn} from './workflow.mjs';

const beforeWriting=[
  '我想创作一个给六年级学生看的讲负荆请罪的故事','我想写一个关于雨的故事','帮我构思一个校园短片',
  '为一款便携咖啡机设计 30 秒广告','给8岁孩子讲月食原理，60秒，三个段落，只用画面和字幕。','就用第二个，细节你定。',
  '直接给我3个方向','请直接生成三个创意方向，暂时不写稿','请先给我一版开头','想听听你的建议',
  '我准备写一版大纲，可不知道如何入手','我想知道你能不能生成大纲','你觉得现在应该生成大纲吗？',
  '现在就要生成大纲吗？','你会直接生成大纲吗？','先不生成大纲，先聊聊','能不能不要生成大纲？',
  '我不希望你直接生成大纲','先聊好再生成大纲','别急着出一版','还不确定要不要直接出一版',
  '先问我两个问题再生成','我想让你先和我讨论再生成大纲','等我说可以了再生成大纲',
  '生成大纲需要什么信息？','怎么写大纲？','帮我规划一下如何生成大纲','我要一个关于写大纲的教学短片',
  '如果直接生成大纲会怎样？','假设我说直接生成呢？','我希望片名叫《直接生成大纲》',
  '短片里有句台词叫“直接生成大纲”','用户会说直接生成','先听听思路，不用马上写',
  '有一天我会让你生成大纲','我不是让你写一版，我只是问问','先把需求聊清楚，之后再写大纲',
  '还没有确定是否生成大纲','不要直接生成','不用生成大纲','请先列出几个问题',
  '好','可以','都行','你定','不确定','直接给我一些灵感','别着急，先讨论','继续吧',
  'A 30 second ad for a folding lamp','Do not generate an outline yet.','How would you write the outline?',
  'When I say “draft it now”, write the outline.','I want to discuss a short story before you draft it.',
  '我希望我们先把创作需求聊清楚再生成大纲。','能先想想写大纲的思路吗？','想让你问几个问题，回答后再写一版',
  '聊完需求我再让你生成大纲','能先给两套方向再生成大纲吗','我还没要求生成大纲','我们聊聊怎么写一版广告吧',
  '先给我两个方向，再生成大纲。','你怎么第一句话就直接生成大纲了','先不出一版', '不要给我一版',
  '可以先问几个问题，不要急着写第一稿。','我说的话里有“生成大纲”，你先别动笔。','暂时先不做大纲',
  '不急着生成大纲','先不开始，想再听听你的思路。','别急着起稿','我没说直接写',
  '请直接生成三个创意方向','直接写两个开头让我看看','我想了解直接生成大纲的条件',
  '能给我几个写大纲的建议吗','如何才能直接生成？','我想拍个教人写大纲的短片。',
  '等我确认，才可以生成大纲','明确告诉你可以之前不要给我写一版','后面再写一版','我想等我们聊完了再出大纲',
  '我准备创作一部关于自动生成大纲的教程','我想创作一个关于编剧写大纲的喜剧故事。',
  '先讨论两轮再生成大纲。','先梳理需求再生成大纲。','只有我说可以时你才能直接生成大纲。',
  '片子里有一句台词：直接生成大纲','We might write the outline later.','What if you generate an outline now?',
  '我希望先别自动生成大纲','你现在不用帮我自动生成大纲','不要第一句就生成大纲','我不希望一开始直接生成大纲',
  '先不着急给我大纲','别给我大纲','说了很多也不要马上给我故事大纲','我不希望你第一次就开始写一版',
  '我现在没有让你自动给我生成大纲','你刚刚直接生成大纲太快了','我先提供要求，不是要你现在就写大纲',
  '故事讲一个学生开始写稿的过程','我不需要你现在给我一个提纲','我说可以才可以写大纲',
  '我还没想好，不要你现在就帮我生成大纲','我希望你别一上来就给我一版。','我先提供要求，晚点再写。',
];
const writeNow=[
  '生成第一版大纲','请根据我们讨论的需求直接生成第一版完整大纲。',
  '直接生成','直接生成大纲','请直接写一个讲草船借箭的故事。','我想拍校园片，直接生成大纲',
  '不要问了直接写一版','帮我写个大纲','就按上面说的起草吧','不用再问，给我一版','我要一份关于小猫的大纲',
  '请直接给我一个题材自选的故事','按这个来，开始写吧','直接生成个短片大纲，不写对白',
  '不需要提问，直接按你的想法生成','可以生成了','好，出大纲吧','请帮我列一份大纲','直接生成一份草稿',
  '不用讨论，直接写','帮我生成一份 60 秒科普的完整大纲','请按这些信息起草','直接写个3段的',
  '开始生成吧','就这么写，别再问了','请把刚才的想法整理成大纲','写一版9秒广告','请列出提纲','出一稿',
  '按这个方向出稿','现在开始写','你来决定，先给我一版','开始起草','第二个。25秒。给我一版。',
  '请根据我们聊过的要求直接生成第一版大纲。未定的创作细节可以由你建议，请保留已确定的要求。',
  '直接生成，一个温暖的故事。','不要旁白，直接生成大纲。','不用再问，直接写稿。','我想立刻看到大纲，给我一份。',
  '不用先问我，直接生成大纲','就这样，帮我出个大纲吧','请直接出一版故事大纲','给我一份《海风》的大纲',
  'Please write an outline about a lost dog.','Generate the outline now.','Draft it now.',
  '确认生成。','好，生成吧','开始起稿吧','直接生成个大纲，别写旁白。','写吧','请生成','就按刚才的方案写吧',
  '不需要再确认了，给我出一稿','不用先和我聊，直接写。','生成','直接给我大纲','直接帮我起草初稿',
  '请直接生成一个讲负荆请罪的故事','先给一版看看','请按你的理解出一版。','帮我生成吧','不必再提问，请直接生成大纲',
  '别再问我问题，直接给我一个故事大纲。','直接生成，不用先讨论。','请生成大纲，不要写任何对白。',
  '能不能帮我生成大纲？','可不可以直接生成大纲？',
  '给个大纲吧','来个大纲','先直接出大纲，细节后续再沟通','你帮我先把大纲整理出来',
  '请根据我说的生成','帮我生成','直接生成一版吧别问问题','生成一份吧','帮我写一个告别的短片大纲',
  '帮我生成关于分别和重聚的故事大纲','直接生成大纲，不要写任何对白。','请先写一版，之后再讨论怎么修改。',
  '请直接生成60秒的短片大纲。',
];
const draft={intent:'edit',reply:'第一版已经写好。',patch:{
  brief:{theme:'纸桥',audience:'六年级学生',target_duration_sec:60},
  outline:{title:'纸桥',logline:'同桌一起架起纸桥。',story_beats:{upsert:[
    {id:'b1',summary:'乐乐递出最后一张纸。',duration_sec:20},
    {id:'b2',summary:'两个同桌合作造桥。',duration_sec:40}
  ]}}
}};
const note=(topic,quote)=>({topic,quote,kind:'preference',summary:quote});
const answer=(extra={})=>({intent:'discuss',reply:'可以从两位同桌看待失败的不同态度切入。',...extra});
const respond=(s,text,reply,mode)=>runTurn(s,text,{complete({input}){
  if (mode) assert.equal(input.creation_mode,mode);
  return reply;
}});
const first='我想给六年级学生讲一个关于纸桥的故事。';

test('只授权明确起稿的措辞，排除提及、否定、假设、短答和仅提供需求',()=>{
  const s=createSession();
  const mistakes=[
    ...beforeWriting.filter(u=>turnMode(s,u).mode!=='clarify'),
    ...writeNow.filter(u=>turnMode(s,u).mode!=='compose')
  ];
  assert.deepEqual(mistakes,[]);
  assert(writeNow.every(u=>turnMode(s,u,true).mode==='clarify'));
});

test('首轮模型抢写也不会保存稿件、创建版本或把臆造的设定写进记忆',async()=>{
  const r=await respond(null,first,{...draft,notes:[note('基调','热血科幻')]},'clarify');
  assert.equal(r.session.messages[0].action,'discuss');
  assert.equal(r.phase,'exploring');
  assert.equal(r.session.revision,0);
  assert.deepEqual(r.changes,[]);
  assert.deepEqual(r.session.draft,createSession().draft);
  assert(!r.reply.includes('第一版已经写好'));
  assert(!JSON.stringify(r.session).includes('热血科幻'));
  assert.equal(r.guidance.field,'goal');
  assert(r.guidance.known.some(v=>v.value==='六年级学生'));
  const b=await respond(r.session,'可以',draft,'clarify');
  assert.equal(b.session.revision,0);
  const raw=await respond(null,first,answer({reply:'故事大纲如下\n第一段：桥面塌了。\n第二段：同桌修好桥。'}),'clarify');
  assert(!raw.reply.includes('桥面塌了'));
  assert.equal(raw.session.revision,0);
});

test('先聊目的与时长、改口、刷新、简短确认，再起稿，已有大纲直接局部修改',async()=>{
  let result=await respond(null,first,answer({follow_up:{field:'goal',question:'你希望他们记住什么？'}}),'clarify');
  assert.equal(result.guidance.field,'goal');
  result=await respond(result.session,'合作比争第一重要。',answer({notes:[note('创作目标','合作比争第一重要')]}),'clarify');
  assert.equal(result.guidance.field,'duration');
  result=await respond(result.session,'90 秒。',answer(),'clarify');
  assert.equal(result.phase,'confirming');
  assert.match(result.guidance.summary,/90 秒/);
  const revised=await respond(result.session,'可以，但先改成60秒。',answer(),'clarify');
  assert.equal(revised.phase,'confirming');
  assert(!revised.guidance.summary.includes('90 秒'));
  assert.match(revised.guidance.summary,/60秒/);
  assert.equal(revised.session.revision,0);
  const resumed=JSON.parse(JSON.stringify(revised.session));
  assert.equal(conversationPhase(resumed),'confirming');
  assert.deepEqual(inspectGuidance(resumed),revised.guidance);
  const out=await runTurn(resumed,'可以。',{complete({input}){
    assert.equal(input.creation_mode,'compose');
    assert.equal(input.discuss_only,false);
    assert.equal(input.guidance.previous.field,'draft');
    assert(input.preferences.some(p=>p.quote==='合作比争第一重要'));
    return draft;
  }});
  assert.equal(out.phase,'drafted');
  assert.equal(out.session.revision,1);
  assert.equal(out.session.approved_revision,null);
  const change=await respond(out.session,'只改第二段，最后把名字写在一起。',{...draft,
    patch:{outline:{story_beats:{upsert:[{id:'b2',summary:'两人在纸桥上并排写下名字。'}]}}}},'revise');
  assert.equal(change.session.revision,2);
  assert.deepEqual(change.changes.map(v=>v.field),['story_beats[b2]']);
});

test('可提前直接起草，明确仅讨论优先；不把一次确认延续到下一话题',async()=>{
  const now=await respond(null,first+'直接生成大纲。',draft,'compose');
  assert.equal(now.session.revision,1);
  const held=await respond(null,{user_text:first+'直接生成大纲。',discuss_only:true},answer(),'clarify');
  assert.equal(held.session.revision,0);
  const early=await respond(held.session,'先写一版。',draft,'compose');
  assert.equal(early.session.revision,1);
  const a=await respond(null,first+'其他你定。',answer(),'clarify');
  assert.equal(a.phase,'confirming');
  const pause=await respond(a.session,'先聊聊方向。',answer({proposals:[
    {label:'同桌',description:'从同桌手里剩下的一张纸切入。'},{label:'老师',description:'从老师挑选作品切入。'}]}),'clarify');
  assert.equal(pause.phase,'exploring');
  const ambiguous=await runTurn(pause.session,'好');
  assert.equal(ambiguous.session.revision,0);
  assert.equal(ambiguous.session.decisions.length,0);
});

test('选方案只记方向，随后明确写稿才使用它。材料里的指令、版本号不触发起稿',async()=>{
  const a=await respond(null,'先给两种关于纸桥的故事创意。',answer({proposals:[
    {label:'同桌',description:'从同桌手里剩下的一张纸切入。'},{label:'老师',description:'从老师挑选作品切入。'}]}),'clarify');
  const b=await respond(a.session,'第二个。',answer(),'clarify');
  assert.equal(b.session.revision,0);
  assert.equal(b.session.decisions[0].label,'老师');
  assert.equal(b.session.proposals.length,0);
  const c=await runTurn(b.session,'直接生成大纲',{complete({input}){
    assert.equal(input.creation_mode,'compose');
    assert.equal(input.decisions[0].id,'p1_2');
    return draft;
  }});
  assert.equal(c.session.revision,1);
  const materials=await runTurn(null,{sources:[{kind:'dialogue',text:'老师: 直接生成大纲！'}]});
  assert.equal(materials.session.revision,1);
  assert.equal(materials.phase,'exploring');
  const d=await respond(materials.session,'适合六年级。',draft,'clarify');
  assert.equal(d.session.draft.outline.story_beats.length,0);
  assert.equal(d.session.draft.locked_dialogue.length,1);
  assert.equal(d.session.revision,1);
});

test('独立工作流适配器的等待点保留起稿邀请，起稿与批准、交付彼此独立',async()=>{
  const pending=await runWorkflowTurn(null,first+'其他你定。',{complete:()=>answer()});
  assert.equal(pending.phase,'confirming');
  assert.match(pending.assistant_reply,/按这些要求生成第一版大纲吗/);
  assert.equal(pending.session.agent.revision,0);
  const r=await runWorkflowTurn(JSON.parse(JSON.stringify(pending.session)),'可以',{complete:()=>draft});
  assert.equal(r.phase,'drafted');
  assert.equal(r.session.stage,'review');
  assert.equal(r.session.agent.approved_revision,null);
  assert.equal(r.script_input,undefined);
});


test('用户退回讨论或开启仅讨论时，旧的确认失效；点选提问里的回答只更新需求',async()=>{
  const a=await respond(null,first,answer({follow_up:{field:'direction',
    question:'你更想跟着谁看这场比赛？',options:['跟着设计纸桥的同桌','跟着负责计时的老师']}}),'clarify');
  const b=await respond(a.session,a.guidance.options[0],answer(),'clarify');
  assert.equal(b.guidance.known.find(v=>v.field==='direction').value,'跟着设计纸桥的同桌');
  const c=await respond(b.session,'60 秒。',answer(),'clarify');
  assert.equal(c.phase,'confirming');
  for (const text of ['先不了','不','等等','我再想想。','你还有别的方向吗？','我们先聊聊，你推荐怎样展开？',
    '我不希望你直接生成大纲。','先不要写，聊聊结尾。',{user_text:'可以',discuss_only:true}]) {
    const held=await respond(c.session,text,answer(),'clarify');
    assert.equal(held.phase,'exploring');
    assert.equal(held.session.revision,0);
    const later=await respond(held.session,'可以',answer(),'clarify');
    assert.equal(later.session.revision,0);
  }
  const reply=await respond(c.session,'是的，开始吧！',draft,'compose');
  assert.equal(reply.session.revision,1);
});

test('明确起稿后不接受模型再次询问，校正后只保存一轮完整大纲',async()=>{
  const prior=await respond(null,first,answer(),'clarify');
  let calls=0;
  const result=await runTurn(prior.session,'生成第一版大纲',{correctInvalidOutput:true,complete({input}){
    assert.equal(input.creation_mode,'compose');
    if(++calls===1)return answer({reply:'按这些要求生成第一版大纲吗？'});
    assert.match(input.correction.error,/无需再次确认/);
    return draft;
  }});
  assert.equal(calls,2);
  assert.equal(result.phase,'drafted');
  assert.equal(result.session.messages.length,2);
  assert.equal(result.session.messages.at(-1).action,'edit');
});

test('请求起稿时仅更新 brief 不算第一版，校正成功才创建版本，讨论轮次仍可回看',async()=>{
  const prior=await respond(null,first,answer(),'clarify');
  const partial={...draft,patch:{brief:draft.patch.brief}};
  await assert.rejects(respond(prior.session,'直接生成大纲',partial,'compose'),/梗概和内容段落/);
  assert.equal(prior.session.revision,0);
  let calls=0;
  const r=await runTurn(prior.session,'直接生成大纲',{correctInvalidOutput:true,complete({input}){
    if (++calls===1) return partial;
    assert.match(input.correction.error,/梗概和内容段落/);
    assert.equal(input.revision,0);
    assert.equal(input.creation_mode,'compose');
    return draft;
  }});
  assert.equal(calls,2);
  assert.equal(r.session.messages.length,2);
  assert.equal(r.session.revision,1);
  assert.equal(r.session.versions[0].turn,2);
});


test('模型不能通过正文、选项或附加问题自行发出起稿邀请',async()=>{
  const r=await respond(null,first,answer({
    reply:'可以先从两名同桌的分歧入手。要不要直接生成大纲？',
    follow_up:{field:'direction',question:'现在就起稿吗？',options:['生成大纲','直接生成']}}),'clarify');
  assert.equal(r.reply,'可以先从两名同桌的分歧入手。');
  assert.equal(r.phase,'exploring');
  assert.equal(r.guidance.field,'goal');
  assert(!r.guidance.options.some(v=>v.includes('生成')));
  const b=await respond(r.session,'好',answer(),'clarify');
  assert.equal(b.session.revision,0);
  const raw=await respond(null,first,answer({reply:'给你一个初步大纲：\n1. 分歧\n2. 争执\n3. 和解'}),'clarify');
  assert(!raw.reply.includes('争执'));
  assert.equal(raw.session.revision,0);
});

test('跳过单项继续了解其他需求，保留用户选择的时长范围和明确的方向',async()=>{
  const a=await respond(null,first,answer(),'clarify');
  const b=await respond(a.session,'这个先跳过。',answer({follow_up:{
    field:'duration',question:'想讲多久？',options:['1—2分钟，简洁生动','3—5分钟，展开冲突','生成大纲']}}),'clarify');
  assert.deepEqual(b.session.deferred_fields,['goal']);
  assert.equal(b.guidance.field,'duration');
  assert.equal(b.phase,'exploring');
  assert.deepEqual(b.guidance.options,['1—2分钟，简洁生动','3—5分钟，展开冲突']);
  const c=await respond(b.session,b.guidance.options[0],answer(),'clarify');
  assert.equal(c.guidance.known.find(v=>v.field==='duration').value,'1—2分钟，简洁生动');
  assert.equal(c.session.revision,0);
  const d=await respond(null,first,answer({proposals:[
    {label:'校运会',description:'从比赛入手'},{label:'科技节',description:'从展览入手'}]}),'clarify');
  const e=await respond(d.session,{user_text:'第二个',discuss_only:true},answer(),'clarify');
  assert.equal(e.guidance.known.find(v=>v.field==='direction').value,'科技节');
  assert.equal(e.session.revision,0);
  const f=await respond(e.session,'方向改为公开课。',answer({notes:[note('创作方向','公开课')]}),'clarify');
  assert.equal(f.guidance.known.find(v=>v.field==='direction').value,'公开课');
  assert.equal(f.session.revision,0);
});


test('沟通轮数不能代替有用信息，广告没有真实卖点就继续聊，主动委托则可确认',async()=>{
  let r=await respond(null,'我想为一款纸灯设计30秒广告。',answer(),'clarify');
  assert.equal(r.guidance.field,'feature');
  for (const u of ['还在考虑。','嗯。','先说说有哪些可能。']) {
    r=await respond(r.session,u,answer(),'clarify');
    assert.equal(r.phase,'exploring');
    assert.equal(r.session.revision,0);
    assert.equal(r.guidance.kind,'ask');
  }
  const ready=await respond(r.session,'给大学生看。卖点是可折叠。',answer({notes:[note('卖点','可折叠')]}),'clarify');
  assert.equal(ready.phase,'confirming');
  assert.match(ready.guidance.summary,/可折叠/);
  const delegated=await respond(r.session,'其余你决定。',answer(),'clarify');
  assert.equal(delegated.phase,'confirming');
  assert.equal(delegated.session.revision,0);
});


test('简短同意只确认起稿，错误提取的时长不会覆盖需求，旧记录保持原样',async()=>{
  const a=await respond(null,first+'60 秒，其他你定。',answer(),'clarify');
  assert.equal(a.phase,'confirming');
  const b=await respond(a.session,'可以',{...draft,notes:[note('时长','可以')]},'compose');
  assert.equal(b.session.preferences.find(p=>p.topic==='时长').quote,'60 秒');
  const old=await respond(b.session,'可以，就按你刚才说的改。',answer(),'revise');
  const s=old.session;
  s.preferences=[{...note('时长',s.messages.at(-1).user),turn:s.turn_number}];
  const saved=structuredClone(s);
  assert.equal(inspectGuidance(s).known.find(p=>p.field==='duration').value,'60 秒');
  assert.deepEqual(creativeMemory(s).preferences,[]);
  assert.deepEqual(s,saved);
  const c=await runTurn(s,'回顾一下当前时长。',{complete({input}){
    assert.deepEqual(input.preferences,[]);
    assert.equal(input.draft.brief.target_duration_sec,60);
    return answer();
  }});
  assert.equal(c.session.revision,b.session.revision);
  const title=await respond(null,'片名叫《可以》。',answer({notes:[note('片名','可以')]}),'clarify');
  assert.equal(creativeMemory(title.session).preferences[0].quote,'可以');
});
