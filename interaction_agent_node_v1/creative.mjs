// Only static guidance enters the system message. User material stays in data fields.
const practices=[
  [/广告|品牌|宣传片|带货|产品|卖点|新品|电商|广告语|口号|slogan|commercial/i,
   '商业表达：用一种可观察的变化证明卖点，要看得出使用前的状态、物品接触、受力或状态改变和使用后的差别。品牌、规格和指定文案必须逐字一致，禁止补造参数、功能、背书、折扣或疗效。结尾文案和限制联动核对。'],
  [/科普|演示实验|原理|教学|课程|小学生|知识|解说|讲解|教育|explainer/i,
   '知识表达：先明确观众看完能回答的一个问题，把必要的因果环节写在观众实际看到或听到的内容里。如果问题是“为什么”，须用具体可见的机制解释原因，仅展示前后对比和重复结论不够。压缩、静音时逐一复查，不能只在梗概里保留结论。区分事实、类比和待证假设。'],
  [/短片|故事|对话|剧|悬疑|剧情|叙事|人物|结局|喜剧|反转|drama|fiction/i,
   '剧情表达：用人物的选择造成具体后果，埋下可以回看的细节。每段推进一次，核实物件的载体、位置、交接和物理可行性，数字媒介要交代储存或传递方式。结尾回应开场。梗概要包含行动、变化和具体落点，保留用户主动要求的悬念。'],
  [/纪录|人物志|采访|口述|传记|真实经历|纪实|documentary/i,
   '纪实表达：围绕一个问题组织观察、实物或访问。材料没有的经历、日期、原话、动机不能写成事实，清楚标注需采集的证据。'],
  [/氛围|抽象|音乐|纯视觉|无人物|概念片|mv\b|抒情|实验影像/i,
   '非叙事创作：让材质、尺度、色彩或节奏的变化形成推进与回环。不要给抽象题材硬添主角、对白、转折或说教。'],
  [/静音|无声|无对白|无台词|纯画面|没有旁白|无旁白|silent/i,
   '分清无对白、无旁白与完全静音。需要静音时仅靠可见动作或允许的短字幕传递信息。不能暗中依赖画外解释。']
];
export function creativeGuide(s,user) {
  const {brief,locked_dialogue}=s.draft;
  const primary=[user,brief.format,brief.theme,brief.goal].join(' ');
  const subject=brief.format?primary:primary+' '+(s.messages[0]?.user||'');
  const notes=practices.filter(([test])=>test.test(subject)).map(([,note])=>note);
  if (/交付|剧本输入|制作检查|准备制作|压缩段落/.test(user)) notes.push('剧本 V3 分开接收 logline 和完整的 story_beats。梗概不超过150个字符，完整保留每段内容、时长、旁白、字幕、实体与台词绑定。仅提及用 visibility=mentioned_only，出镜用 on_screen。无人物作品可以保留空人物表。用户没有要求精简时不要压缩段落。不要替用户确认大纲或声明已启动生成。');
  if (locked_dialogue.length) notes.push('台词改编：每行按锁定的说话人、原文和顺序使用。演出动作补足潜台词，不在 summary 中复制台词。若用户要求改原文或改派，说清哪句被锁定，提示在“管理台词”中修订或解锁，继续提供锁定范围内的替代办法。');
  if (/压缩|缩短|合并|精简|减到|改为.{0,3}秒|删减/.test(user)) notes.push('重排时重新分配秒数，保住之前确定的核心信息、伏笔与回收。删段后检查实体引用、限制指向、锁定行和字幕。目标不可兼得时先说最小的取舍。');
  return notes.length?'按本项目需要参考以下创作原则，若与用户明确要求不兼容，遵守其创作要求。\n'+notes.join('\n'):'';
}
