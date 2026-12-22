import {withoutCue} from './cue-lines.mjs';
import {dialogueLanguage,matchesLanguage} from './language.mjs';

// Structured V3 rules are optional. Older outlines can still state an explicit
// count in a constraint. A request to "add one line" is not a total.
const digit='零一二三四五六七八九';
function count(s) {
  if (/^\d+$/.test(s)) return Number(s);
  if (s==='两') return 2;
  if (s.includes('十')) {
    const [a,b]=s.split('十');
    return (a?digit.indexOf(a):1)*10+(b?digit.indexOf(b):0);
  }
  return digit.indexOf(s);
}

export function linePlan(input) {
  let total=input.dialogue_policy.exact_lines;
  const perBeat=new Map(),positions=new Map();
  let speakers;
  for (const {text,beat_id} of input.constraints??[]) {
    const compact=text.replace(/\s+/g,'');
    const matches=compact.matchAll(/(全片|整片|全剧|每段|各段|本段|该段)(对白|台词|对话)?(?:一共|总共|共计|共|恰好|仅限|仅有|必须有|必须为|仅|正好|只能有|只有|严格为|限定为|为)?([一二三四五六七八九十两零\d]{1,4})(?:行|句)(?:(?:指定|锁定|人物|中文|英文|中英双语)*(对白|台词|对话))?/g);
    for (const match of matches) {
      const [hit,scope,before,n,after]=match;
      if (!before && !after && !(/^(每段|各段)$/.test(scope) && /(?:行|句)(?:对白|台词|对话)[，,。；]/.test(compact) && !/旁白|字幕/.test(compact))) continue;
      if (!before && !after && !/^(?:[。；，,！!]|$)/.test(compact.slice(match.index+hit.length))) continue;
      if (!/^(?:\d+|[一二三四五六七八九两零]|[一二三四五六七八九]?十[一二三四五六七八九]?)$/.test(n)) continue;
      const expected=count(n);
      if (/^(全片|整片|全剧)$/.test(scope)) {
        if (total!=null && total!==expected) throw Error('对白总数与创作限制冲突');
        total=expected;
      } else {
        for (const b of input.story_beats) if (/^(每段|各段)$/.test(scope)||b.id===beat_id) {
          if (perBeat.has(b.id) && perBeat.get(b.id)!==expected) throw Error(b.id+' 对白数量冲突');
          perBeat.set(b.id,expected);
        }
      }
    }
    if (!beat_id && !/第[一二三四五六七八九十\d]+段(?:的)?(?:第|最后)/.test(compact)) {
      for (const [,ordinal,name] of compact.matchAll(/(最后一|第[一二三四五六七八九十\d]{1,3})(?:句|行)(?:台词|对白)?(?:必须|应|只能)?由([^，。；：:、！]{1,48}?)(?:亲口)?(?:说出|说完|说|发言|念出)/g)) {
        const actor=input.characters.find(c=>c.name.replace(/\s+/g,'')===name);
        if (!actor) continue;
        if (actor.visibility!=='on_screen') throw Error('指定说话人无出镜权限 '+actor.name);
        const at=ordinal==='最后一'?-1:count(ordinal.slice(1));
        if (!Number.isInteger(at) || at===0 || at< -1) continue;
        if (positions.has(at) && positions.get(at)!==actor.name) throw Error('同一行指定了不同说话人');
        positions.set(at,actor.name);
      }
    }
    const names=text.match(/依次由([^。；，]{1,150}?)(?:说出|分别说|发言|说完)/)?.[1]?.split('、');
    if (names?.length>1 && names.every(n=>input.characters.some(c=>c.name===n))) {
      if (speakers && speakers.join('、')!==names.join('、')) throw Error('发言人顺序冲突');
      speakers=names;
    }
  }
  if (speakers && total!=null && speakers.length!==total) throw Error('对白总数与指定说话人顺序不符');
  return {total:total??speakers?.length,perBeat,speakers,positions};
}

function checkPositions(plan,total,names,violation) {
  for (const [at,expected] of plan.positions) {
    const index=at===-1?total-1:at-1;
    if (index<0 || index>=total) throw Error('指定发言位置超出对白总数 '+expected);
    if (names && names[index]!==expected) violation(index,expected);
  }
}

function narrationNames(input) {
  const list=[];
  for (const person of input.characters) {
    if (person.visibility!=='mentioned_only') continue;
    const rules=[person.description,person.role,...(input.constraints??[]).map(r=>r.text)
      .filter(text=>text.includes(person.name))].filter(Boolean);
    const rule=rules.find(v=>/(?:只|仅)(?:能|可)?(?:在|由|于|通过)[^，。；\n]{0,14}旁白[^，。；\n]{0,12}(?:提及|出现|说出|说到|提到)/.test(v));
    if (rule) list.push({name:person.name,once:/一次|一遍/.test(rule)});
  }
  return list;
}

export function validateRules(input) {
  const {story_beats:beats,dialogue_policy:policy}=input;
  const plan=linePlan(input);
  const actors=new Set(input.characters.filter(c=>c.visibility==='on_screen').map(c=>c.id));
  const byLine=new Map(input.locked_dialogue.map(l=>[l.id,l]));
  const reveals=new Set();
  let minimum=0,open=false;
  const fixedSpeakers=[];
  for (const {name,once} of narrationNames(input)) {
    const occurrences=beats.reduce((n,b)=>n+(b.narration??'').split(name).length-1,0);
    if (once && occurrences!==1) throw Error(name+' 应在旁白中提及一次，实际 '+occurrences+' 次');
    if (beats.some(b=>[b.subtitle,...(b.action_order??[]),...(b.dialogue_slots??[]).map(s=>s.text)].some(s=>s?.includes(name)))
        || input.locked_dialogue.some(l=>l.text.includes(name))) throw Error(name+' 只能在旁白中提及');
  }
  for (const b of beats) {
    const slots=b.dialogue_slots, locked=(b.line_ids??[]).map(id=>byLine.get(id));
    const rule=plan.perBeat.get(b.id);
    for (const after of [b.reveal_after,...(slots??[]).map(s=>s.after_action)].filter(Boolean)) {
      if (b.action_order?.filter(a=>a===after).length!==1)
        throw Error(b.id+' 先决动作须唯一对应本段 action_order 中的短语 '+after);
    }
    if (b.reveal_after) {
      if (!b.reveal_terms?.length) throw Error(b.id+' 指定先决动作时请填写首次揭示词');
      const earlier=b.action_order.slice(0,b.action_order.indexOf(b.reveal_after)+1);
      for (const term of b.reveal_terms) {
        if (earlier.some(t=>t.includes(term))) throw Error(b.id+' 先决动作会提前揭示 '+term);
        if ([b.narration,b.subtitle].some(s=>s?.includes(term)))
          throw Error(b.id+' 旁白或字幕的段内时点无法核验，请将揭示文案放到动作之后的独立段落');
      }
    }
    if (rule!=null && slots && slots.length!==rule) throw Error(b.id+' 指定的对白行数与对白安排不符');
    const fixed=slots?.length??rule;
    if (fixed!=null && (fixed<locked.length || (policy.mode!=='allowed' && fixed!==locked.length)))
      throw Error(b.id+' 对白行数与锁定原句或对白模式冲突');
    if (slots) {
      let cursor=0;
      fixedSpeakers.push(...slots.map(slot=>input.characters.find(c=>c.id===slot.speaker_id)?.name));
      for (const {speaker_id,text,language} of slots) {
        if (!actors.has(speaker_id)) throw Error(b.id+' 对白的说话人没有出镜权限 '+speaker_id);
        if (text!=null && /[\r\n]/.test(text)) throw Error(b.id+' 指定对白必须单行');
        const line=locked[cursor];
        const isLocked=line?.speaker===speaker_id && (text==null || line.text===text) &&
          (language==null || matchesLanguage(language,line.text));
        const literal=isLocked?line.text:text;
        if (language!=null && (!dialogueLanguage(language) || (literal && !matchesLanguage(language,literal))))
          throw Error(b.id+' 的指定对白与单句语言不符 '+language);
        if (isLocked) cursor++;
        else if (literal && policy.mode==='allowed' && !matchesLanguage(policy.language,literal))
          throw Error(b.id+' 的指定对白与创作语言不符 '+policy.language);
        else if (!literal && language && dialogueLanguage(policy.language)!=='zh-en' &&
          dialogueLanguage(language)!=='zh-en' && dialogueLanguage(language)!==dialogueLanguage(policy.language))
          throw Error(b.id+' 的单句语言与全片对白语言冲突');
      }
      if (cursor!==locked.length) throw Error(b.id+' 对白安排不包含按顺序锁定的原句与说话人');
    }
    minimum+=fixed??locked.length;
    if (fixed==null && policy.mode==='allowed') open=true;
    for (const term of b.reveal_terms??[]) {
      if (reveals.has(term)) throw Error('首次揭示只能指定一个段落 '+term);
      reveals.add(term);
    }
    const fixedText=[b.subtitle,b.narration,...locked.map(l=>l.text),...(slots??[]).map(s=>s.text)].filter(Boolean);
    const needed=[...fixedText,...(b.action_order??[]),...(b.reveal_terms??[])];
    for (const term of b.forbidden_terms??[]) if (needed.some(t=>t.includes(term)))
      throw Error(b.id+' 禁用词与指定内容冲突 '+term);
    for (const term of b.action_order??[]) if (/[\r\n]/.test(term))
      throw Error(b.id+' 关键动作应为单行短语');
  }
  if (plan.total!=null && (plan.total<minimum || (!open && plan.total!==minimum)))
    throw Error('对白总数 '+plan.total+' 与逐段安排、锁句或对白模式不符');
  if (plan.speakers && beats.every(b=>b.dialogue_slots) &&
      plan.speakers.some((name,i)=>fixedSpeakers[i]!==name)) throw Error('对白安排与指定说话人顺序冲突');
  if (!open || plan.total!=null) {
    const names=beats.every(b=>b.dialogue_slots)?fixedSpeakers:plan.speakers;
    checkPositions(plan,plan.total??minimum,names,(i,expected)=>{throw Error('第 '+(i+1)+' 行安排与指定说话人 '+expected+' 冲突');});
  }
  if (!actors.size && (minimum || plan.total)) throw Error('没有能出镜的说话人');
  for (const b of beats) {
    for (const term of b.reveal_terms??[]) reveals.delete(term);
    const fixed=[b.subtitle,b.narration,...(b.action_order??[]),...(b.dialogue_slots??[]).map(s=>s.text),
      ...(input.constraints??[]).filter(c=>c.beat_id===b.id).map(c=>c.required_text),
      ...(b.line_ids??[]).map(id=>byLine.get(id).text)].filter(Boolean);
    for (const term of reveals) if (fixed.some(s=>s.includes(term))) throw Error(b.id+' 的指定内容会提前揭示 '+term);
  }
}

export function readDialogue(input,key,scene,offset=0) {
  return scene.script.split(/\r?\n/).flatMap(line=>{
    const start=offset;
    offset+=line.length+1;
    const speaker=input.characters.find(c=>c.visibility==='on_screen' && line.startsWith(c.name+': '));
    return speaker?[{key,start,speaker_id:speaker.id,name:speaker.name,text:line.slice(speaker.name.length+2)}]:[];
  });
}

function reject(message,keys) {
  throw Object.assign(Error(message),{scene_ids:[...new Set(keys)]});
}

function actionPosition(body,phrase,start) {
  let pos=body.indexOf(phrase,start);
  while (pos>=0 && /(?:未曾|没有|没能|从未|并未|不曾|拒绝|不肯|不能|不要|未|没|并不|还不|打算|试图|正要|准备)(?:再|立即|真的|去)?$/.test(body.slice(Math.max(0,pos-8),pos))) {
    pos=body.indexOf(phrase,pos+1);
  }
  return pos;
}

function orderedActions(input,b,keys,full,missingActions) {
  const body=full.split('\n').map(line=>input.characters.some(c=>line.startsWith(c.name+': '))
    ? ' '.repeat(line.length):line).join('\n');
  const ends=new Map();
  let offset=0;
  for (const phrase of b.action_order??[]) {
    const pos=actionPosition(body,phrase,offset);
    if (pos<0) {
      missingActions.push({scene_ids:keys,problem:b.id+' 关键动作缺失或乱序，应依次出现 '+b.action_order.join(' → '),
        fix:'在叙述里逐字写入「'+phrase+'」，不能换同义词、语序、人名或用代词。保留本段其他正确短语与原有说话人。'});
      break;
    }
    offset=pos+phrase.length;
    ends.set(phrase,offset);
  }
  return ends;
}

// Collect independent literal defects even if a dialogue format error stops
// normal assembly first. Never guess a placement for an absent beat.
export function actionIssues(input,candidate,keys) {
  const issues=[];
  for (const beat of input.story_beats) {
    if (!beat.action_order?.length) continue;
    const group=keys.filter(k=>candidate[k].beat_id===beat.id);
    if (!group.length) continue;
    const full=group.map(k=>candidate[k].script.replaceAll('\r\n','\n')).join('\n');
    orderedActions(input,beat,group,full,issues);
  }
  return issues;
}

// "No dialogue" by itself leaves room for sound effects. Only enforce
// silence when the maker explicitly describes the whole film as silent.
// Exceptions (e.g. music or ambient sound) remain for contextual review.
function silentFilm(input) {
  const limits=[input.creative_brief.format,...(input.directorial_constraints??[]),...(input.constraints??[]).filter(c=>!c.beat_id).map(c=>c.text)].filter(Boolean);
  if (!limits.some(s=>/(?:全片|整片|全程|通篇)(?:保持|完全|必须|均为)?(?:静音|无声(?!音效)|没有任何声音)|无声[^，。；\n]{0,6}(?:短片|影片|电影|演示|广告|动画)|^(?:静音|无声)(?:[，。；、\s]|$)/.test(s))) return false;
  return input.dialogue_policy.mode==='none' && !input.dialogue_policy.allow_narration &&
    ![...limits,...input.story_beats.map(b=>b.summary)].flatMap(s=>s.split(/[，。；\n]/))
      .some(part=>!/(?:不|未|禁止|避免|无法|没有)(?:要|能|可)?(?:可以|允许|保留|加入|听到|配有|带有)/.test(part) &&
        /(?:可以|允许|带有|伴有|保留|加入|只有|只留|配以|配有|能听见|听到).{0,12}(?:声|响|音乐|音效|配乐)/.test(part));
}
function audible(text) {
  const sound=/(?:响起|响了[一两几三]|传来|传出|发出|听到|听见)[^，。；\n]{0,10}(?:声|响|音乐|曲子|音效|配乐)|(?:铃声|掌声|笑声|脚步声|音乐|配乐|音效)(?:响起|传来|渐强|渐弱|回荡)/g;
  return [...text.matchAll(sound)].some(m=>!/(?:没|没有|不会|不曾|不|未|禁止|避免|并未|并非|无法|听不到|没有任何)(?:再|能|任何|让|真的)?$/.test(text.slice(0,m.index)));
}

export function enforceRules(input,scenes,groups) {
  const plan=linePlan(input),all=[],missingActions=[];
  const beats=input.story_beats;
  const remaining=new Set(beats.flatMap(b=>b.reveal_terms??[]));
  if (silentFilm(input)) {
    const keys=Object.keys(scenes).filter(k=>audible(scenes[k].script));
    if (keys.length) reject('全片要求静音，删除可听到的音效描写，用可见动作表达',keys);
  }
  for (const {name} of narrationNames(input)) {
    const keys=Object.keys(scenes).filter(k=>scenes[k].script.includes(name));
    if (keys.length) reject(name+' 只能在旁白中提及，请从剧情和人物对白移除名字，保留可见画面',keys);
  }
  for (const [index,b] of beats.entries()) {
    const keys=groups[index];
    const texts=keys.map(k=>scenes[k].script.replaceAll('\r\n','\n'));
    let start=0;
    const lines=keys.flatMap((key,i)=>{
      const lines=readDialogue(input,key,scenes[key],start);
      start+=texts[i].length+1;
      return lines;
    });
    const count=b.dialogue_slots?.length??plan.perBeat.get(b.id);
    if (count!=null && lines.length!==count) {
      // With no room for additions, a valid locked line never makes its own
      // scene an edit target just because an extra line appeared elsewhere.
      const locks=new Set(input.locked_dialogue.map(l=>l.text));
      const extras=lines.filter(l=>!locks.has(l.text));
      const editable=lines.length>count && count===(b.line_ids?.length??0) && extras.length
        ? extras.map(l=>l.key):keys;
      reject(b.id+' 对白应为 '+count+' 行，实际 '+lines.length+' 行',editable);
    }
    for (const [i,slot] of (b.dialogue_slots??[]).entries()) {
      const row=lines[i];
      if (slot.language && !matchesLanguage(slot.language,row.text))
        reject(b.id+' 第 '+(i+1)+' 行对白应使用 '+slot.language,[row.key]);
      if (row.speaker_id!==slot.speaker_id || (slot.text!=null && row.text!==slot.text))
        reject(b.id+' 第 '+(i+1)+' 行对白说话人或原文不符，应为 '+slot.speaker_id,[row.key]);
    }
    all.push(...lines);
    // Mask spoken lines without shifting offsets. This keeps comparisons valid
    // across line endings and across multiple consecutive scenes in one beat.
    const full=texts.join('\n');
    const ends=orderedActions(input,b,keys,full,missingActions);
    for (const [i,slot] of (b.dialogue_slots??[]).entries()) {
      if (slot.after_action && lines[i].start<ends.get(slot.after_action))
        reject(b.id+' 第 '+(i+1)+' 句对白必须在「'+slot.after_action+'」之后说出',keys);
    }
    const shown=[...texts,b.narration,b.subtitle].filter(Boolean);
    for (const term of b.reveal_terms??[]) {
      remaining.delete(term);
      if (!shown.some(t=>t.includes(term))) reject(b.id+' 本段必须首次揭示 '+term,keys);
      if (b.reveal_after && full.indexOf(term)<ends.get(b.reveal_after))
        reject(b.id+' 必须先「'+b.reveal_after+'」再揭示 '+term,keys);
    }
    for (const term of remaining) if (shown.some(t=>t.includes(term))) reject(b.id+' 提前揭示 '+term,keys.filter(k=>scenes[k].script.includes(term)));
    for (const term of b.forbidden_terms??[]) if (shown.some(t=>t.includes(term))) reject(b.id+' 出现禁用内容 '+term,keys.filter(k=>scenes[k].script.includes(term)));
    for (const c of input.constraints??[]) {
      if (!c.required_text || c.beat_id!==b.id || /旁白|字幕/.test(c.text)) continue;
      const speaker=input.characters.find(a=>c.text.includes(a.name) &&
        /^(?:必须|在本段|在第[一二三四五六七八九十\d]+段|在b\d+|逐字|原样|完整|亲口|的)*(?:说出|说[“「]|念出|中文对白|英文对白)/.test(c.text.split(a.name).at(-1)));
      if (speaker && !lines.some(l=>l.speaker_id===speaker.id && l.text===c.required_text))
        reject(b.id+' 必需对白应由 '+speaker.name+' 逐字说出 '+c.required_text,keys);
    }
  }
  if (missingActions.length) {
    const scene_ids=missingActions.flatMap(i=>i.scene_ids);
    throw Object.assign(Error(missingActions.map(i=>i.problem).join(' / ')),{scene_ids,issues:missingActions});
  }
  if (plan.total!=null && all.length!==plan.total) {
    const fixed=new Set(beats.filter(b=>b.dialogue_slots || plan.perBeat.has(b.id)).map(b=>b.id));
    const possible=beats.filter(b=>!fixed.has(b.id));
    const keys=possible.length===1 ? groups[beats.indexOf(possible[0])] : [];
    reject('全片对白应为 '+plan.total+' 行，实际 '+all.length+' 行',keys);
  }
  checkPositions(plan,all.length,all.map(l=>l.name),(i,name)=>reject('第 '+(i+1)+' 行对白应由 '+name+' 说出',[all[i].key]));
  if (plan.speakers) for (const [i,name] of plan.speakers.entries()) {
    if (all[i].name!==name) reject('第 '+(i+1)+' 行对白应由 '+name+' 说出',[all[i].key]);
  }
}

export function checkRepeatedCues(input,scenes) {
  const cues=input.story_beats.flatMap(b=>[b.narration,b.subtitle]).filter(Boolean)
    .flatMap(s=>s.split(/\r?\n/)).map(s=>s.trim()).filter(Boolean);
  if (!cues.length) return;
  const repeated=new Set();
  for (const [key,scene] of Object.entries(scenes)) {
    const b=input.story_beats.find(b=>b.id===scene.beat_id);
    if (withoutCue(scene.script,b,input.characters)) repeated.add(key);
    for (const line of scene.script.split(/\r?\n/)) {
      if (input.characters.some(a=>line.startsWith(a.name+': '))) continue;
      if (cues.some(c=>line.trim()===c || (c.length>=8 && line.includes(c))))
        repeated.add(key);
    }
  }
  if (repeated.size) reject([...repeated].join('、')+' 旁白或字幕重复写入剧情，请保留画面动作并移除文案',repeated);
}
