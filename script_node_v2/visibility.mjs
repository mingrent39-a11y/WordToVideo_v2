import {beatCast,castMentions} from '../shared/creative-cast.mjs';

// 只分析叙述，台词交给说话人和原文校验。按每一次命中取局部语境，
// 同一句中前面的谈论不能为后面的实际出场放行。
function occurrences(text,name) {
  const escaped=name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const pattern=/[a-z]/i.test(name) ? '(?<![a-z])'+escaped+'(?![a-z])' : escaped;
  return text.matchAll(new RegExp(pattern,'gi'));
}

function contextAt(line,index,length) {
  const before=line.slice(0,index).split(/[。！？；]/).at(-1);
  const left=before.split(/[，,]/).at(-1).trimEnd();
  const right=line.slice(index+length).trimStart();
  return {left,right,before};
}

function contexts(line,name) {
  return Array.from(occurrences(line,name),hit=>contextAt(line,hit.index,hit[0].length));
}

const plan=/(?:计划(?!表|书|单|卡|本|稿|图|纸)|准备|打算|约好|商定|希望|等到|明天|下周|将来|将要|想要|如果|假如)[^，,]*$/;
const topic=/(?:提到|提起|谈到|说起|讨论|谈论|聊起|描述|想起|问起|想到|写下|写着|写上|写了|记下|写的是|念出|读到|记录|印着|写有|讲到|关于|介绍了)(?:了|过)?[“「《"]?$/;
const physical=/(?:拿|拿着|拿起|拿出|取出|取下|放下|取来|拿来|带来|收起|合上|翻开|打开|接过|举起|捡起|抱着|递出|递给|握住|握着|掏出|踢起|展示|摆出|使用|捧着|推着|带着|放着|放在|摆着|摆上|装进|塞进|收进|放进|扔进|传给|指着|操作|启动|推开|摊开|放回|用)(?:了)?(?:一[个张本支只台件]小?|自己手中的|手里[的那]*|自己[的]?|他的|她的|这[个本支台]|那[个本支台])?$/;
const activity=/^(?:正在|也|又|已经|突然|立刻|慢慢|随即|从[^，。]{0,12}|在[^，。]{0,12})?(?:走|跑|进来|出现在|从门口进|举手|拍了|站起|蹲|挥动|向前迈|接住|出场|出现|来到|坐|站|鼓掌|点头|摇头|挥手|笑|喊|说|问|答|开口|接过|拿|递|推|抱|举|看向|转身|拍手|听到|敲门|加入|跟着|跳|唱|向|把|伸手|停下|靠近|回应|回答)/;
const textOnly=/^(?:的)?(?:那一行|这一行|名字|姓名|拼写|字样|这几个字|三个字|两个字|一词|这个词)/;

function classify({left,right,before},person) {
  if (textOnly.test(right)) return 'mention';
  if (topic.test(left)) return 'mention';
  if (plan.test(left) && !/(?:却|这时|此时|突然|随即|然后|接着|马上就)[^，,]*$/.test(left)) return 'mention';
  if (person) {
    if (/^(?:登上|踏上|走上|闯入|冲入|爬上|跨进|迈入|露出正脸|现身)/.test(right)) return 'present';
    if (/^(?:的)?(?:声音|说话声|脚步声|身影|背影|手臂|脸庞|笑声|喊声|身形|照片|画像)/.test(right) ||
        /(?:传来|响起|听见|听到|看见|看到了|迎面遇见|递给|交给|拉住|拥抱|拍了拍)$/.test(left) ||
        activity.test(right)) return 'present';
    if (/(?:读给|讲给|告诉|留给|送给|帮助)$/.test(left) && /(?:准备|打算|明天|计划|商定)/.test(before)) return 'mention';
  } else {
    if (physical.test(left) || /(?:把|将)[^，,]{0,8}$/.test(left) ||
        /^(?:被|放在|摆在|躺在|出现在|滚|掉|落在|亮起|动了|摊在|在[^。]{0,6}手里)/.test(right)) return 'present';
    if (/(?:写下|写着|写上|写了|记下|讨论|谈论|提到|提议|计划表上写)[^，,]{0,8}$/.test(left)) return 'mention';
  }
  return 'review';
}

const commonProps=['书包','背包','铅笔','钢笔','圆珠笔','记号笔','笔','橡皮','尺子','笔记本','课本','纸张','卡片','剪刀','胶带','水杯','足球','篮球','手机','雨伞'];

// Flag a concrete performance by an unrelated identified actor. A name alone,
// a quoted line, sparse old outlines and incidental parts are not proof.
export function castIssues(input,scenes) {
  const plan=beatCast(input);
  const mentions=castMentions(input.characters);
  const linked=new Set([...plan.values()].flatMap(b=>b.linked));
  const speakers=new Map(input.characters.map(c=>[c.name,c]));
  const issues=[];
  for (const [key,scene] of Object.entries(scenes)) {
    const beat=plan.get(scene.beat_id);
    if (!beat) continue;
    const present=new Set();
    for (const line of scene.script.split(/\r?\n/)) {
      const speaker=speakers.get(line.split(': ',1)[0]);
      if (speaker && line.includes(': ')) {
        present.add(speaker);
        continue;
      }
      for (const {person,index} of mentions(line)) {
        if (classify(contextAt(line,index,person.name.length),true)==='present') present.add(person);
      }
    }
    for (const actor of present) {
      if (actor.visibility!=='on_screen' || beat.supported.has(actor.id)) continue;
      if (!beat.linked.length && !linked.has(actor.id)) continue;
      issues.push({scene_ids:[key],
        problem:scene.beat_id+' 中「'+actor.name+'」('+actor.id+') 有出镜动作或发言，但本段没有相应人物依据。',
        fix:'删除无依据的身份和行动，按本段原定主体和可见范围保留必要动作，不扩大局部描写。'});
    }
  }
  return issues;
}

export function auditVisibility(input,output,narration) {
  const warnings=new Set(), used=new Set();
  const warn=(key,message,line)=>warnings.add('待审阅 '+key+' '+message+' ｜'+line);
  const restricted=input.props.filter(x=>x.visibility==='mentioned_only');
  const allowed=input.props.filter(x=>x.visibility==='on_screen');
  const props=output.props.filter(item=>{
    if (!restricted.some(x=>x.id===item.id)) return true;
    warnings.add('已排除仅提及道具 '+item.id+'（'+item.name+'）');
    return false;
  });
  const candidates=new Set([...allowed.map(x=>x.name),...commonProps]);
  const missing=new Set();
  const observed=new Set();
  const mentions=castMentions(input.characters);
  for (const {key,line} of narration) {
    for (const {person:c,index} of mentions(line)) {
      const kind=classify(contextAt(line,index,c.name.length),true);
      if (c.visibility==='on_screen') {
        if (kind!=='mention') used.add(c.id);
      } else if (kind==='present') {
        throw new Error(key+' 仅提及人物进入剧情 '+c.name+' ｜'+line);
      } else if (kind==='review') warn(key,'请核对人物是否出镜 '+c.name,line);
    }
    for (const p of props) {
      if (contexts(line,p.name).some(c=>classify(c,false)!=='mention')) observed.add(p.id);
    }
    for (const p of restricted) {
      for (const context of contexts(line,p.name)) {
        const kind=classify(context,false);
        if (kind==='present') throw new Error(key+' 仅提及道具实际出镜 '+p.name+' ｜'+line);
        if (kind==='review') warn(key,'请核对道具是否出镜 '+p.name,line);
      }
    }
    // 反查具体使用行为。未命名的新物件不自动分配资产 ID。
    for (const name of candidates) {
      if (missing.has(name) || props.some(p=>p.name===name) || restricted.some(p=>p.name===name)) continue;
      for (const context of contexts(line,name)) {
        if (classify(context,false)!=='present') continue;
        // “放下笔”不能因为已有“笔记本”就跳过，也不能把“一支铅笔”再算成笔。
        if (props.some(p=>p.name.endsWith(name) || (p.name.startsWith(name) && context.right.startsWith(p.name.slice(name.length))))) continue;
        if (name==='笔' && /^记本/.test(context.right)) continue;
        missing.add(name);
        const known=allowed.find(p=>p.name===name);
        if (known?.story_function) {
          const {id,story_function,appearance}=known;
          props.push({id,name,story_function,appearance});
          warnings.add('已从上游补回出镜道具 '+name+'（'+id+'）');
        } else warn(key,'可能漏登记道具 '+name,line);
        break;
      }
    }
  }
  for (const item of props) {
    if (!observed.has(item.id) && !missing.has(item.name) &&
        /仅(?:在|被|作)|不出镜|不出现|不展示实物/.test(item.story_function)) {
      warnings.add('待审阅 道具用途疑似仅为提及 '+item.name);
    }
  }
  return {used,props,warnings:[...warnings]};
}
