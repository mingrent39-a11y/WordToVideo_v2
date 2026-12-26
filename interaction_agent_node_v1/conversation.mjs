export function hypotheticalTurn(user) {
  // Only pure questions. A conditional edit instruction can still be actionable.
  return /^(?:我想知道|想问问|请问|比如)?(?:如果|假如|假设|要是)[^。；;!?？\n]*(?:呢|会怎样|怎么样|如何|[?？])[?？。！!]*$/.test(user)
    && !/(?:请|帮我|直接|就按|正式)(?:先|实际|直接)?(?:用|改|调整|写|合并)/.test(user);
}

// A locked source or a partial brief can have a revision before there is a story.
// The actual outline, not the number of turns or revisions, ends discovery.
export function hasOutline(s) {
  const {logline,story_beats}=s.draft.outline;
  return Boolean(logline || story_beats.length);
}

export function conversationPhase(s) {
  if (hasOutline(s)) return 'drafted';
  return s.messages.at(-1)?.draft_invitation ? 'confirming' : 'exploring';
}

function commandText(user) {
  // Retain a placeholder so two unrelated fragments don't join into a command.
  return user.replace(/\x60{3}[\s\S]*?\x60{3}|\x60[^\x60\n]*\x60|「[^」]*」|“[^”]*”|《[^》]*》|『[^』]*』|‘[^’]*’|"[^"\n]*"|'[^'\n]*'/g,'…')
    .replace(/[ \t]+/g,' ').trim();
}

// Keep process choices apart from content constraints such as "不写对白".
function processText(text) {
  return text.replace(/(?:不(?:必|用|需要|要)|别)(?:先|再|继续)?(?:和我|跟我)?(?:问我?|追问|提问|讨论|沟通|聊聊?|确认)(?:问题|了)?/g,'')
    .replace(/(?:不要|别)把([^，,。！!；;？?\n]{1,24})写成([^，,。！!；;？?\n]{1,24})(?=[，,。！!；;？?\n]|$)/gu,
      (match,source,target)=>/大纲|提纲|稿|动笔|生成|起草|写|草拟|先聊|讨论/.test(source+target)?match:'…')
    .replace(/(?:不(?:要|用|需要)?|别)(?:写|生成|出)?(?:任何|额外的?|多余的?)?(?:对白|旁白|字幕|台词|文案|分镜|脚本)/g,'');
}

function deferDraft(request) {
  // Scope a negation to a single clause. A free-form modifier like
  // "不要一上来就自动…" should not need a special-case command.
  const negated=/(?:不(?:要|用|必|准|许|想|希望|需要|应该|是|能|可以|打算|急|着急)|不(?=写|起草|生成|出|做大纲|动笔|直接)|(?<!告|分|区|特|识|鉴|级|性)别|禁止|无需|并非|没(?:有)?(?:说|要求|让|叫))[^，,。！!；;？?\n]{0,24}(?:写|大纲|提纲|起稿|出稿|一版|一稿|动笔|生成|起草)/u;
  const discussFirst=/(?:先|^再|继续)(?:和我|跟我|帮我|把需求)?(?:问我|问几个|提问|聊|谈谈|讨论|弄清|了解|澄清|梳理|确认需求|沟通)|只(?:要|想|需)?(?:聊|讨论|比较|给建议|提建议|问问题|要思路)/;
  const later=/(?:等我|等到|等你|稍后|晚点|以后|之后|下次|下一轮|到时候|最后再|后面再|有一天|再决定|确认后|聊完|聊清楚|同意后|只有我|我说.{0,8}才|先[^。！？!?；;\n]{1,28}再(?=(?:来|去|帮我|给我|请你|直接|开始|让你|决定|考虑|正式|一起|继续|为我|动笔|着手){0,4}(?:生成|写|出稿|起草|出一版|出大纲|起稿|创作)))[^。！？!?；;\n]{0,28}(?:生成|写|出稿|起草|出一版|出大纲)|(?:聊|讨论|确认|确定|同意|沟通|回答).{0,8}(?:完|好|清楚|之后|以后|后|了)再/;
  const pause=/^(?:嗯[，,]?)?(?:先|暂时|暂|现在|还)?(?:不(?:要|用|行|了|急|确定|着急|同意|想写|想起稿|需要|想)?|别|等等|缓缓|等一下|还没想好|没想好|算了|晚点|稍后|改天|再想想|让我想想|再等等|等会儿)(?:了|吧)?(?:[。！!，,]|$)/;
  return negated.test(request) || discussFirst.test(request) || later.test(request) || pause.test(request);
}

// Only accept directives. Asking about the process, quoting somebody or
// requesting brainstorming/snippets is still part of discovery.
function requestsDraft(clause) {
  // A reference to past discussions is not a request to discuss the act of writing.
  clause=clause.replace(/^(?:请)?(?:根据|按照|按)(?:我们)?(?:刚才|之前)?讨论(?:过)?的(?:需求|要求|内容)(?=(?:直接)?(?:生成|起草|写))/, '');
  const mention=/^(?:如果|假如|假设|要是|比如|例如|当我|当用户|举例|我准备|我打算|我自己|我会)|(?:用户|他|她|主角|角色|旁白|台词|片名)(?:会|在|想|曾经)?(?:说|是|叫|[：:])|(?:关于|讲解|学习|教我|教人|学会|知道|了解|怎么|如何|什么时候|为什么|是否|要不要|应该|会不会|你觉得|你会|我说过|讨论|考虑|还没说|没说过).{0,20}(?:生成|写|起草|出稿|出一版|出大纲)/;
  // “按刚才聊的直接生成” uses prior requirements. “刚才你就直接生成” reports past behaviour.
  const reuse=/^(?:好[的啊]?|现在)?(?:请|帮我|请你)?(?:就按|按|按照|根据|照着?)(?:我们)?(?:刚才|刚刚|上次|上一轮)/.test(clause);
  if (mention.test(clause) || (!reuse && /(?:刚才|上次|刚刚|上一轮|一上来|第一句).{0,10}(?:你就|怎么|直接)/.test(clause))
      || /(?:生成大纲|写稿|写大纲)(?:太快|的过程|的教程|的教学)/.test(clause)) return false;
  if (/(?:大纲|草稿|提纲|起稿|生成|起草)(?:的?(?:意思|要求|方法|步骤|流程|技巧|好处)|前|需要|还要|会怎样|会怎么样|是什么|要什么|之后)|(?:吗|呢|么)[?？]?$/.test(clause) && !/^(?:能不能|能否|可以|可不可以)(?:帮我|给我|直接)/.test(clause)) return false;
  if (/(?:给|出|生成|写|提供|来).{0,12}(?:方向|思路|建议|灵感|标题|创意|方案|开头|开场|结尾|台词|文案|对白|旁白|片段|示例|问题|例子|选项|备选)(?:让我看看|供我选择|给我看看|看看|吧|先|就好|就行)?[?？]?$/.test(clause)) return false;
  if (/(?:生成|写|起草|输出|拟|列|出|创作|整理|制作|做|设计|给我|给出|给个|提供|我要|想要|想看|想.{0,4}看到|来一?个|来一份).{0,100}(?:大纲|提纲|初稿|草稿|第一稿|完整稿)|把.{0,8}(?:大纲|提纲)(?:写|列|整理|生成)出来/.test(clause)) return true;
  if (/(?:给我|给|出|写|来|生成|做|起草)(?:第?一|1)(?:版|稿)/.test(clause)) return true;
  if (/(?:直接|马上|立刻|现在就?|可以开始|开始|按.{1,16})(?:就|帮我|给我|去|先|开始|来)?(?:生成|出稿|写稿|起草|起稿|动笔|写(?:一个|个|一篇|一段|[一二三四五六七八九十\d]+个)|创作)/.test(clause)) return true;
  return /(?:直接给我.{1,32}(?:故事|短片|视频|广告|短剧)|开始写|写稿|出稿|起稿|动笔|直接写|直接出|写出来|按.{1,16}写|就这么写|就这样写|^写吧|^生成(?:一份)?|确认生成|直接生成|可以生成|生成吧|请起草|请生成|帮我生成|根据.{1,18}生成)(?:吧|了|就行|即可)?$/.test(clause);
}

function requestsEnglishDraft(text) {
  if (/\b(?:if|when|how|why|would you ever|what|before|not|later|whether|example)\b/i.test(text)) return false;
  return /\b(?:draft|write|create|generate|give me|produce|make)\b[^,.;?!\n]{0,90}\b(?:outline|first draft)\b|\b(?:draft it|write it|generate it) (?:now|directly)\b/i.test(text);
}

const yes=/^(?:好(?:的|啊|呀|吧)?|可以(?:了|的|啊)?|行|没问题|是的?|对的?|确认|同意|确定|就这样(?:吧)?|就按这个(?:来)?|按这个来|开始(?:吧)?|ok(?:ay)?|yes|go ahead)(?:[，,]?开始吧)?[。！!.]*$/i;

// Acceptance can confirm a choice without supplying new facts. In particular,
// a model must not replace a duration with the literal quote "可以".
export function acknowledgementOnly(text) {
  return yes.test(text) || /^(?:(?:好[的啊]?|可以|行|没问题)[，,]?)?就?按你(?:刚才|刚刚|上面)?(?:说的|建议的|提的方案)(?:来|改|写|做|调整)(?:吧)?[。！!]*$/.test(text);
}

// Only the user's latest instruction can request a first draft. A short "好"
// is meaningful only in direct response to our dedicated invitation.
export function turnMode(s,user,discussOnly=false) {
  const text=commandText(user);
  const compact=processText(text.replace(/[ \t]+/g,'').replace(/(?:能不能|可不可以)(?=直接|帮我|给我)/g,'可以'));
  const strict=Boolean(discussOnly || hypotheticalTurn(text) ||
    /先(?:别|不要)改|只(?:想)?(?:讨论|聊聊|提建议|给建议|比较)|先不改|暂时不要改|(?:不要|别|不许)(?:动|修改|改写)(?:当前|原来|现在的)?(?:稿|大纲|正文)|暂不(?:写|动笔|出稿)|先(?:聊聊|讨论一下|讨论)[。！!]*$|(?:暂时|先)(?:别|不|不要)(?:写|生成|起草|出)大纲/.test(compact));
  if (hasOutline(s)) return {mode:'revise',discuss:strict,strict};
  const confirming=conversationPhase(s)==='confirming';
  const defer=strict || deferDraft(compact) || /^(?:如果|假如|假设|等到|当我|当用户|比如|例如|举例)/.test(compact) ||
    /\b(?:do not|don't|not yet|discuss first|no outline|before you|wait until)\b/i.test(text);
  const confirmation=!defer && confirming && yes.test(text);
  const explicit=!defer && (compact.split(/[，,。！!；;\n]/).some(requestsDraft) || requestsEnglishDraft(text));
  const compose=confirmation || explicit;
  const wantsMore=confirming && !compose && /[?？]|再想|再看看|想听|别的(?:创意|方向|想法|方案)|再给|还有|再讨论|不满意|还没决定|还没定/.test(compact);
  return {mode:compose?'compose':'clarify',discuss:!compose,strict,defer:defer||wantsMore,confirmation};
}

// Catch models that put a full outline in the chat instead of a structured
// edit. A list of alternative concepts or a single example is still welcome.
export function looksLikeOutline(reply) {
  const heading=/(?:大纲|初稿)(?:已经|已)?(?:如下|写好|生成好|完成|生成了)|已(?:经)?(?:为你|帮你)?(?:生成|写好|起草|整理好).{0,20}(?:大纲|初稿)|(?:以下是|下面是|这是|给你一[份版个]|我先写).{0,24}(?:大纲|提纲|初稿)|(?:^|\n)[#* ]*(?:故事|视频|创作)?大纲[* ]*[:：\n]|(?:^|\n)[#* ]*(?:outline|first draft)\s*[:：\n]/iu;
  return heading.test(reply) ||
    (reply.match(/(?:第[一二三四五六七八九十\d]+[段幕场]|(?:开场|开头|发展|高潮|转折|收尾|结尾)[：:]|\d+\s*[-–—~至]\s*\d+\s*秒)/gu)?.length??0)>=2;
}

// Only the host's saved invitation can make a short answer actionable.
export const draftPrompt=/(?:生成|起草|写|给你|出|整理).{0,14}(?:大纲|提纲|一版|初稿)|起稿|动笔|开始写|直接生成/;
export function withoutDraftPrompt(reply) {
  return reply.replace(/[^。！？!?\n]{1,90}[?？]\s*$/u,question=>draftPrompt.test(question)?'':question).trim();
}
