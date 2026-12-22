import {inspectReadiness} from './contracts.mjs';
import {topicKey,activePreferences} from './memory.mjs';
import {hasOutline,draftPrompt,hypotheticalTurn} from './conversation.mjs';

// The checklist is advisory. Draft approval and delivery always use their own checks.
const labels={theme:'主题',format:'形式',product:'产品',feature:'核心卖点',audience:'受众',goal:'创作目标',
  duration:'时长',tone:'基调',visual_style:'画风',dialogue:'对白',material:'素材',direction:'创作方向'};
const aliases={题材:'theme',类型:'format',目标:'goal',核心信息:'goal',情绪:'tone',情绪表达:'tone',对白方式:'dialogue',叙事方向:'direction'};
const topics=new Map([...Object.entries(labels).map(([key,label])=>[label,key]),...Object.entries(aliases)]);
const dialogueLabel={none:'无对白',allowed:'可创作对白',locked_only:'只保留原句'};
const skip=/^(?:这个|这一项|这点|这部分|我)?(?:先|暂时)?(?:跳过|不定|略过|不用定|稍后再说|以后再说|还?没想好|不确定|你来定|你决定|交给你)(?:了|吧)?(?:[，,。！!]|$)/;
const delegate=/(?:不(?:必|用|要)?|别)(?:再|继续)?(?:追|反|多)?问|直接(?:出|写|给我?一版)|(?:其余|其他|剩下的|细节|都|全部)(?:的)?(?:都)?(?:由)?你(?:来)?(?:定|决定|发挥)|自由发挥|(?:先|就|请)(?:给我|帮我)?(?:出|写)一版/;
const optIn=/还(?:差|缺|需)|需要我|补充什么|帮我梳理|引导我|问我|下一步/;
const squeeze=(t,n)=>t.length>n?t.slice(0,n)+'…':t;
const validText=(v,n)=>typeof v==='string' && Boolean(v.trim()) && v.length<=n;
const clean=v=>v.replace(/\s+/g,' ').trim();

// Shorten only unambiguous framing words. Keep the original evidence and
// qualifiers (e.g. "最多 60 秒") untouched in the session.
function factText(field,value) {
  if (field==='duration') return value.replace(/^(?:时长|片长)?(?:改成|改为|换成|定为|是)\s*(?=\d)/,'');
  if (field==='audience') return value.replace(/^(?:给|面向|拍给)(.+?)(?:观看|看|听)(?:的(?:故事|短片|视频|动画))?$/,'$1');
  if (field==='goal') return value.replace(/^(?:重点是|目标是|希望能)(?=.{3})/,'');
  if (field==='theme') return value.replace(/^(?:讲述|讲讲|讲)(?!台|座|堂|师|义|演|解|道理)(?=.{2})/,'');
  return value;
}

// Accept only short, optional, display-only suggestions. A malformed suggestion
// must never invalidate a useful answer, mutate a draft, or act as a command.
export function suggestedQuestion(value) {
  if (!value || typeof value.field!=='string' || !Object.hasOwn(labels,value.field) || !validText(value.question,110)) return null;
  const question=clean(value.question);
  if ((question.match(/[?？]/g)||[]).length>1 || draftPrompt.test(question) ||
    /提交工作流|确认定稿|已经确认|调用工具|https?:\/\//i.test(question)) return null;
  // Never suggest unverified product claims, identities or documentary sources.
  const factual=['feature','product','material'].includes(value.field);
  const options=!factual && Array.isArray(value.options)?value.options.filter(t=>validText(t,34) && !draftPrompt.test(t) &&
    !/[\r\n]|https?:|确认(?:大纲|交付|定稿)|^\/|^恢复|^撤销/.test(t.trim())).map(clean):[];
  const why=validText(value.why,90) && !/[?？]|https?:|调用工具|确认定稿/.test(value.why)?clean(value.why):'';
  return {field:value.field,question,why,options:[...new Set(options)].slice(0,3)};
}

export function knownFacts(s) {
  const {brief:b,outline:o,locked_dialogue:lines}=s.draft;
  const known=new Map();
  const lastEdit=new Map();
  for (const v of s.versions) for (const key of v.changed) lastEdit.set(key,v.turn);
  const draftKey=field=>({duration:'brief.target_duration_sec',dialogue:'brief.dialogue_mode',visual_style:'visual_style'})[field]??'brief.'+field;
  function add(field,value,source='draft') {
    if (!value) return;
    const turn=lastEdit.get(draftKey(field));
    const user=turn && s.messages[turn-1]?.user;
    if (source==='draft' && user && user.includes(value)) source='user';
    const raw=clean(value);
    known.set(field,{field,label:labels[field],value:squeeze(source==='user'?factText(field,raw):raw,55),source});
  }
  for (const field of ['theme','format','goal','audience','tone']) add(field,b[field]);
  add('duration',b.target_duration_sec?b.target_duration_sec+' 秒':null);
  add('visual_style',o.visual_style);
  add('dialogue',dialogueLabel[b.dialogue_mode]);
  if (o.story_beats.length && !known.has('theme')) add('theme',o.title||o.logline);
  const preferences=activePreferences(s);
  for (const p of preferences) {
    const field=topics.get(topicKey(p.topic));
    if (!field || p.kind!=='preference') continue;
    const turn=lastEdit.get(draftKey(field))??0;
    if (p.turn>turn || (p.turn===turn && known.has(field))) add(field,p.quote,'user');
  }
  if (s.sources.length) add('material',lines.length?lines.length+' 句锁定台词':s.sources.length+' 份参考材料','source');
  const decision=s.decisions.findLast(v=>v.status==='selected');
  if (decision && !preferences.some(p=>p.turn>decision.resolved_turn && topics.get(topicKey(p.topic))==='direction'))
    add('direction',decision.label,'choice');
  return known;
}

// During discussion there may be no draft at all. Preserve straightforward
// answers as grounded notes if the model omitted them, never as a hidden patch.
export function fillBriefNotes(s,user,notes) {
  const all=[...notes];
  const previous=s.messages.at(-1)?.follow_up?.field;
  const mentioned=new Set(all.filter(p=>user.includes(p.quote)).map(p=>topics.get(topicKey(p.topic))));
  if (/[?？]|假如|如果|假设|要不要|比如|是否|忘记|不确定|取消之前|撤销|还记得|回顾|第\s*[\d一二三四五六七八九十]+\s*轮/.test(user)) return all;
  const known=knownFacts(s);
  function note(field,quote) {
    if (!quote || mentioned.has(field) || all.length>=12 || known.get(field)?.source==='draft') return;
    if (known.has(field) && previous!==field && !/改成|改为|换成|换为|现在|最终/.test(user)) return;
    all.push({topic:labels[field],kind:'preference',quote,summary:quote});
    mentioned.add(field);
  }
  const durations=[...user.matchAll(/(?<![\d.])(?:\d{1,5}(?:\.\d{1,2})?|[一二三四五六七八九十两半]{1,5})\s*(?:秒钟?|分钟)/gu)];
  if (durations.length===1 && !/每段|第.{1,3}段|前\d|结尾.{0,5}秒|开头.{0,5}秒|[-—–~～至到]\s*\d+\s*(?:秒|分钟)|(?:不|别|只剩|超过|至少|最多).{0,5}\s*\d+\s*(?:秒|分钟)|\d+\s*(?:秒|分钟)[后前内]/.test(user))
    note('duration',durations[0][0]);
  const viewers=user.match(/(?:给|面向|受众(?:是|为)?|观众(?:是|为)?|拍给|适合)\s*([^，。；！\n]{0,12}?(?:[0-9一二三四五六七八九十]+\s*岁(?:的)?(?:孩子|儿童|小朋友)?|幼儿园小朋友|小学生|中学生|初中生|高中生|大学生|青少年|成年人|家长|上班族|学生|新手|老年人|孩子|儿童|小朋友))/u);
  if (viewers && !/不(?:是)?(?:给|面向|适合)/.test(user)) note('audience',viewers[1]);
  const theme=user.match(/(?:关于|讲述?|讲讲)\s*([^，。；！\n]{1,24}?)的(?:科幻|动画|悬疑|科普|纪实|历史|成语)?(?:短片|故事|短剧|视频|纪录片)/);
  const lesson=user.match(/(?:讲讲|讲解|解释|科普|讲清楚?)\s*([^，。；！\n]{1,25}?(?:原理|成因|形成过程|由来|原因))/);
  const product=user.match(/(?:给|为|一款|一台|一只|一支)(?:一款|一台|一只|一支)?\s*([^，。；！\n]{1,18}?)(?:设计|拍|做|写)(?:一?[个支条段])?\s*(?:\d+\s*秒)?(?:的)?广告/);
  if (!/不要|不是|并非|别用/.test(user)) {
    if (theme) note('theme',theme[1]);
    if (lesson) note('theme',lesson[1]);
    if (product) note('product',product[1].trim());
    if (/无对白|无台词/.test(user)) note('dialogue',user.match(/无对白|无台词/)[0]);
  }
  if (!previous || skip.test(user) || delegate.test(user)) return all;
  const value=user.replace(/[。！!]+$/,'').trim();
  // Only unambiguous answers are safe to recover without model extraction.
  const option=s.messages.at(-1).follow_up.options?.includes(value);
  if (option && !/你|帮我|提炼|改编|方向|先|暂不/.test(value)) note(previous,value);
  if (previous==='audience' && /^(?:\d{1,2}\s*岁(?:的)?(?:孩子|儿童|小朋友)?|幼儿园.{0,3}|小学[低中高]年级|小学生|中学生|初中生|高中生|大学生|青少年|成年人|家长|上班族|学生|新手|老年人|儿童|小朋友)$/.test(value)) note(previous,value);
  return all;
}

function domain(s,known) {
  const context=['format','theme','goal','product'].map(k=>known.get(k)?.value||'').join(' ');
  for (const content of [known.get('format')?.value||'',context,(s.messages.find(m=>['discuss','edit'].includes(m.action))?.user??'').slice(0,300)]) {
    if (/广告|产品|卖点|宣传片|电商|带货|commercial/i.test(content)) return 'ad';
    if (/纯视觉|抽象|氛围片|实验影像|概念片|音乐视觉|非叙事|visualizer/i.test(content)) return 'visual';
    if (/科普|讲解|原理|教学|解释|教育|知识|实验|课程|讲给.{0,8}听|explainer/i.test(content)) return 'education';
    if (/纪实|纪录|采访|口述|真实经历|人物志/.test(content)) return 'documentary';
    if (/故事|剧情|短片|悬疑|动画|喜剧|短剧|情节|反转/.test(content)) return 'story';
  }
  if (known.has('product')) return 'ad';
  return 'general';
}

function plan(s,known) {
  const kind=domain(s,known);
  const o=s.draft.outline;
  const hasSubject=known.has('theme') || known.has('product') || known.has('direction') || o.logline || s.sources.length;
  const written=Boolean(o.story_beats.length);
  const omit=new Set([...known.keys(),...(s.deferred_fields??[])]);
  let order;
  if (kind==='ad') {
    order=['product','feature','audience','duration','tone'];
    if (hasSubject || o.props.length) omit.add('product');
  } else if (kind==='education') {
    order=['theme','audience','goal','duration','tone'];
    if (/原理|为什么|哪些|什么是|如何|怎样|怎么|成因|形成过程|由来|原因/.test(known.get('theme')?.value)) omit.add('goal');
    if (!s.deferred_fields?.includes('audience') && /^(?:给|面向)?(?:孩子们?|小朋友|学生|儿童)(?:看|听)?$/.test(known.get('audience')?.value)) omit.delete('audience');
  } else if (kind==='documentary') {
    order=['theme','material','goal','duration','tone'];
  } else if (kind==='visual') {
    order=['theme','visual_style','tone','duration'];
  } else if (kind==='story') {
    order=schoolStory(known)?['theme','goal','duration','tone','dialogue']:['theme','tone','duration','dialogue','audience'];
  } else if (s.sources.length) {
    order=['goal','audience','duration','tone'];
  } else order=['theme','goal','audience','duration','format','tone'];
  if (hasSubject) omit.add('theme');
  if (s.draft.locked_dialogue.length) omit.add('dialogue');
  if (written) {
    omit.add('format');
    omit.add('tone');
    if (kind!=='education' && kind!=='ad') omit.add('audience');
    if (kind!=='ad' && kind!=='education') omit.add('goal');
    if (kind==='story') omit.add('dialogue');
  }
  if (known.has('direction')) omit.add('tone');
  const gaps=order.filter(field=>!omit.has(field));
  return {kind,gaps};
}

function schoolStory(known) {
  return /年级|学生|孩子|儿童|少年|小朋友|课堂/.test(known.get('audience')?.value);
}

const defaults={
  theme:['你想拍的核心内容是什么？','给我一个人物、物件或想讲清的问题就可以。',[]],
  product:['这次要介绍什么产品？','产品名称或日常用途就够了，卖点可以稍后聊。',[]],
  feature:['你最想让观众记住产品的哪一个真实特点？','有了这个特点，就能设计一个画面把它展示出来。',[]],
  audience:['这条视频主要给谁看？','观众不同，开场和表达方式也会不同。',[]],
  duration:['成片大约多长合适？','片长会影响能讲几个重点，以及每段停留多久。',['15 秒','30 秒','60 秒']],
  tone:['你希望观众看完，心里留下什么感觉？','这会影响开头和结尾的设计。',['温暖治愈','克制留白','轻松幽默']],
  goal:['观众看完后，最希望他们记住什么？','一句话就能帮我确定内容取舍。',[]],
  format:['你更喜欢哪种呈现形式？','同一主题可以用不同方式展开。',['情节短片','直观演示','纪实观察']],
  dialogue:['想让人物开口说话，还是只靠动作讲故事？','这会影响每段用动作还是对白推进。',['无对白','可以有简短对白']],
  visual_style:['希望画面呈现哪种质感？','材质和光线会决定同一个意象给人的感觉。',['水彩晕染','纸艺定格','写实微距']],
  material:['手头有什么可以用的真实材料？','可以先讲一件亲历的小事，或添加一份采访记录。',[]],
  direction:['你更想先探索哪个方向？','有个大致倾向就可以开始。',[]]
};
function askFor(field,kind,s) {
  const {outline:o,brief:b}=s.draft;
  const n=o.story_beats.length;
  if (field==='duration' && kind!=='ad' && n>=4) {
    const title=o.title && o.title.length<=20 ? '《'+o.title.replace(/^《|》$/g,'')+'》' : '这部作品';
    const audience=b.audience && b.audience.length<=12 ? '给'+b.audience.replace(/^(?:给|面向)|看$/g,'')+'看，' : '，';
    const question=title+audience+'你想用多长时间讲完？';
    const why='目前有 '+n+' 段。'+(o.characters.length?'短版可以突出主线，长一些能讲清人物的选择和情绪变化。':
      '短版可以聚焦重点，长一些能给每段的细节多留点时间。');
    return [question,why,n>=5?['1 分钟','2 分钟','3 分钟']:['30 秒','60 秒','90 秒']];
  }
  if (field==='duration' && kind==='documentary') return ['你希望纪录片大约多长？','时长决定聚焦一个片段，还是串起多段经历。',['1 分钟','3 分钟','5 分钟']];
  if (kind==='story' && schoolStory(knownFacts(s))) {
    if (field==='goal') return ['你最希望孩子看完后想明白什么？','这决定了哪些人物选择值得多花时间讲。',['理解人物为什么这样做','看到人物前后的变化','留下一个可以讨论的问题']];
    if (field==='duration') return ['打算用几分钟讲完这个故事？','短版可以突出主线，长一些能让孩子看清人物选择的原因。',['1 分钟','2 分钟','3 分钟']];
  }
  if (kind==='education' && field==='audience') return ['主要讲给哪个年龄段的观众听？','年龄决定用日常比喻，还是讲清背后的原理。',['学龄前孩子','小学生','初中生']];
  if (kind==='education' && field==='goal') return ['你希望观众看完能回答哪个问题？','这能帮助我在有限的时间里讲清一个重点。',[]];
  if (field==='goal' && s.sources.length) return ['你希望怎样使用这份材料？','可以先定改编方向，再一起细化段落。',['提炼核心内容','改编成短故事','先给我两个方向']];
  return defaults[field];
}

export function guidanceContext(s) {
  const known=knownFacts(s);
  const {kind,gaps}=plan(s,known);
  const last=s.messages.at(-1)?.follow_up;
  return {domain:kind,known:[...known.values()],optional_fields:gaps,
    deferred:s.deferred_fields??[],previous:last??null};
}

// The number of past questions only affects repetition. Decide whether to
// invite a draft from what we actually learned, including deliberate skips.
function briefReady(kind,known,gaps) {
  const has=key=>known.some(v=>v.field===key);
  if (!['theme','product','direction','material'].some(has)) return false;
  if (!gaps.length) return true;
  const settled=key=>!gaps.includes(key);
  if (kind==='ad') return settled('feature') && settled('audience') && settled('duration');
  if (kind==='education') return settled('audience') && settled('duration') && settled('goal');
  if (kind==='documentary') return settled('material') && settled('goal') && has('goal');
  return settled('duration') && ['goal','direction','tone','visual_style'].some(has);
}

// Use the same supporting constraints for the recap and the live brief.
export function extraRequirements(s) {
  return activePreferences(s).filter(p=>p.kind==='rejection' || !topics.has(topicKey(p.topic)))
    .map(p=>({label:p.kind==='rejection'?'创作限制':p.topic,value:p.quote}));
}

function invitation(s,known) {
  const facts=known.filter(v=>v.source!=='draft').map(v=>v.label+' · '+v.value);
  const limits=extraRequirements(s).slice(-3).map(p=>p.label+' · '+squeeze(clean(p.value),38));
  const summary=[...facts,...limits].join('　');
  return {kind:'draft',field:null,confirm:true,label:'确认创作需求',
    summary,question:'按这些要求生成第一版大纲吗？',why:'你可以回复「可以」，也可以继续补充或修改要求。',options:[]};
}

function issueGuide(s,r) {
  const finding=r.findings.find(f=>f.severity==='error' && !['missing_logline','missing_beats'].includes(f.code) &&
    !(f.code==='unassigned_dialogue' && !s.draft.outline.story_beats.length));
  if (!finding) return null;
  let question=finding.message,why='',command='fix';
  switch (finding.code) {
    case 'question': command='answer'; break;
    case 'unassigned_dialogue':
      question='还有锁定台词没有安排到段落里。';
      why='可以让我按原顺序安排，也可以先核对台词。';command='lines';break;
    case 'missing_dialogue':
      question='还缺需要逐字保留的原句。';why='请添加锁定台词，或告诉我是否改为自由创作。';command='attach';break;
    case 'dialogue_conflict':
      question='已经锁定了台词，但稿件还要求无对白。';why='可以保留原句调整要求，也可以在「管理台词」里解除锁定。';command='lines';break;
    case 'review_conflict': why='可先核对审稿依据，决定修改还是保留原文。';command='review';break;
    default: why='先处理这一项，再核对其余内容。';
  }
  return {kind:'resolve',field:finding.code,label:'定稿前需处理',question,why,command,options:[],
    remaining:Math.max(0,r.issues.filter(v=>!['补充核心梗概','补充内容段落'].includes(v)).length-1)};
}

// Older models may ask in prose. Keep one visible question and remember it
// if its subject is recognizable. Avoid guessing from an unrelated last line.
function questionInReply(reply) {
  const question=reply.match(/[^。！？!?\n]{1,110}[?？](?=[」”’）)]*\s*$)/u)?.[0]?.trim();
  if (!question) return null;
  const hints=[
    ['duration',/时长|片长|多久|多长时间|多少秒|几分钟/],['feature',/卖点|真正的优势|产品.{0,5}特点/],
    ['audience',/受众|年龄|多大|给谁|哪类观众|几年级|谁看/],['product',/什么产品|哪款产品/],
    ['dialogue',/对白|台词/],['tone',/基调|留下.{0,6}感觉|什么情绪/],['visual_style',/画风|视觉风格/],
    ['goal',/希望.{0,9}(?:记住|学会|理解)/],['theme',/主题|想(?:拍|讲|做)什么/]
  ];
  return {question,field:hints.find(([,test])=>test.test(question))?.[0]};
}

export function inspectGuidance(s,readiness=inspectReadiness(s)) {
  const last=s.messages.at(-1);
  if (!last) return null;
  const meta=last.guide_input??{};
  const {domain:kind,known,optional_fields:gaps}=guidanceContext(s);
  const finish=(card,fields=gaps)=>({...card,known,
    missing:fields.slice(0,3).map(field=>({field,label:labels[field]}))});
  const written=Boolean(s.draft.outline.story_beats.length);
  const blocked=issueGuide(s,readiness);
  if (blocked) return finish(blocked,[]);
  if (readiness.stage==='approved') return finish({kind:s.delivery?.revision===s.revision?'delivered':'approved',
    field:null,label:'下一步',question:s.delivery?.revision===s.revision?'旧版工作流输入已保存。':
      s.script_delivery?.revision===s.revision?'可以下载剧本输入包，或继续修改大纲。':'可以检查剧本输入，或导出已确认的大纲。',
    why:'',options:[]},[]);
  if (last.action==='source' || (last.action==='source_edit' && !written)) {
    const locked=s.draft.locked_dialogue.length>0;
    return finish({kind:'source',field:'goal',label:'接下来怎样使用材料',
      question:locked?'希望把这些原句放进什么样的故事里？':'希望我怎样处理这份参考材料？',
      why:locked?'说话人、顺序和原文会保留。可以先说一个发生地点或情境。':'可以补充用途，也可以先看几种改编方向。',
      options:locked?['日常小误会','意外的惊喜','你帮我想情境']:['先提炼重点','改编成短故事','先给两个创意方向']});
  }
  const choose=s.proposals.length && (s.proposals.some(p=>p.turn===last.turn) || /明确选择方案/.test(last.reply));
  if (choose) return finish({kind:'choose',field:'direction',label:'先选方向',question:'可以选一个方案，也可以告诉我想把哪几处结合起来。',why:'',options:[]});
  const planning=meta.mode==='clarify' && !hasOutline(s);
  const skipOne=meta.skip || skip.test(last.user);
  const noMore=delegate.test(last.user) || (skipOne && (!planning || meta.discussOnly));
  const asks=!noMore && optIn.test(last.user);
  const history=s.messages.slice(0,-1);
  const prior=history.slice(-3).map(m=>m.follow_up?.field).filter(k=>Object.hasOwn(labels,k));
  const prose=questionInReply(last.reply);
  const suggestion=meta.suggestion;
  const eligible=gaps.filter(k=>!prior.includes(k) || asks);
  const subject=known.some(v=>['theme','product','material','direction'].includes(v.field));
  if (planning && subject && ['direction','visual_style','goal'].includes(suggestion?.field) &&
    !known.some(v=>v.field===suggestion.field) && !s.deferred_fields?.includes(suggestion.field) &&
    !prior.includes(suggestion.field) && !(kind==='education' && suggestion.field==='goal' && !gaps.includes('goal')))
    eligible.push(suggestion.field);
  const ready=briefReady(kind,known,gaps);
  // When choices are still unclear, a field falling out of the recent list
  // is an opportunity to explain it again, never evidence of an answer.
  const fallback=planning && !ready && !meta.discussOnly?gaps[0]:null;
  const field=prose?(prose.field??suggestion?.field):(eligible.includes(suggestion?.field)?suggestion.field:eligible[0]??fallback);
  const incidental=meta.scoped || hypotheticalTurn(last.user) || ['restore','review','review_ack','forget','source_edit'].includes(last.action) ||
    /上次|还记得|第\s*[\d一二三四五六七八九十]+\s*轮|回顾|回忆|为什么(?:要|选|用|这样|这么|改)|对比(?:这|方案)|比较(?:这|方案)/.test(last.user);
  if (incidental && !asks) return null;
  if (prose && !gaps.includes(field)) return null;
  const revisingBrief=history.at(-1)?.draft_invitation;
  if (planning && subject && !meta.discussOnly && !asks && !prose && !skipOne &&
    (revisingBrief || noMore || ready)) {
    return finish(invitation(s,known),[]);
  }
  if (field && !noMore && (asks || prose || prior.length<2 || (planning && (!meta.discussOnly || revisingBrief)))) {
    const useDraftTiming=field==='duration' && kind!=='ad' && s.draft.outline.story_beats.length>=4;
    const custom=!useDraftTiming && suggestion?.field===field?suggestion:null;
    const [question,why,options]=askFor(field,kind,s);
    const picked=custom ? {...custom,why:custom.why||why} : {question,why,options};
    const refining=field==='audience' && known.some(k=>k.field===field);
    return finish({kind:'ask',field,label:refining?'年龄段':labels[field],question:prose?.question||picked.question,
      why:picked.why,options:picked.options},
    [field,...gaps.filter(v=>v!==field)]);
  }
  if (written && !s.draft.outline.logline) return finish({kind:'draft',field:null,label:'下一步',command:'summarize',
    question:'已有内容段落，可以让我据此补齐梗概。',why:'',options:[]},[]);
  if (written) return finish({kind:'review',field:null,label:'接下来',
    question:'可以先审阅大纲，或直接告诉我哪一段想调整。',why:'',options:[]},noMore?[]:gaps);
  if (prose) return null;
  if (planning && !subject && !meta.discussOnly) return finish({kind:'ask',field:'theme',label:'主题',
    question:'想从哪个人、物件或问题开始聊？',why:'还没有具体想法的话，我可以先提两个方向。',
    options:['帮我想两个方向']},[]);
  return finish({kind:'draft',field:null,label:'下一步',question:meta.discussOnly?
    '可以继续聊方向。想看第一版时，告诉我可以开始起草了。':'可以先按目前的想法写一版，再边看边改。',why:'',options:[]},noMore?[]:gaps);
}

export function saveGuidance(s,readiness,{follow_up,scope,discussOnly,mode}={}) {
  const msg=s.messages.at(-1);
  const previous=s.messages.at(-2)?.follow_up?.field;
  const deferred=previous && Object.hasOwn(labels,previous) && skip.test(msg.user);
  if (deferred) s.deferred_fields=[...new Set([...(s.deferred_fields??[]),previous])];
  const suggestion=suggestedQuestion(follow_up);
  if (suggestion || scope || discussOnly || deferred || mode==='clarify') msg.guide_input={...(suggestion && {suggestion}),
    ...(mode==='clarify' && {mode}),
    ...(scope && {scoped:true}),...(discussOnly && {discussOnly:true}),...(deferred && {skip:true})};
  const guidance=inspectGuidance(s,readiness);
  recordQuestion(msg,guidance);
  return guidance;
}

function recordQuestion(msg,guide) {
  if (guide?.confirm) {
    msg.draft_invitation=true;
    msg.follow_up={field:'draft',question:guide.question,options:[]};
  }
  if (guide?.field && (guide.kind!=='resolve' || guide.command==='answer'))
    msg.follow_up={field:guide.field,question:guide.question,options:[...guide.options]};
}

// Old sessions have no stored question. Reconstruct what the current UI shows
// on the private working copy so a terse answer is meaningful on their first turn.
export function resumeQuestion(s) {
  const last=s.messages.at(-1);
  if (last && !last.follow_up) recordQuestion(last,inspectGuidance(s));
}

export function guidedReply(reply,guide) {
  if (!guide) return reply;
  const lines=[reply];
  if (guide.summary) lines.push(guide.summary);
  if (guide.question && !reply.includes(guide.question)) lines.push(guide.question);
  if (guide.why && !reply.includes(guide.why)) lines.push(guide.why);
  if (guide.options.length) lines.push('可以这样回答　'+guide.options.join(' / '));
  const optional=guide.missing.filter(v=>v.field!==guide.field).map(v=>v.label);
  if (optional.length) lines.push('稍后还可补充　'+optional.join('、'));
  return lines.join('\n');
}
