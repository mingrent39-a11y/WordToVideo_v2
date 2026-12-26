import {acknowledgementOnly} from './conversation.mjs';
export {hypotheticalTurn} from './conversation.mjs';
import {inspectReadiness} from './contracts.mjs';
import {referencedTurn,excerpt} from './history.mjs';

const alias = new Map([
  ['片长','时长'],['广告片长','时长'],['总时长','时长'],['视频时长','时长'],
  ['目标观众','受众'],['观众','受众'],['目标受众','受众'],
  ['受众年龄','受众'],['年龄段','受众'],['目标年龄','受众'],
  ['产品名称','产品'],['主打卖点','核心卖点'],['卖点','核心卖点'],
  ['创作主题','主题'],['视频类型','形式'],['传播目标','创作目标'],
  ['画面风格','画风'],['视觉风格','画风'],['配色风格','配色'],['色彩','配色'],
  ['广告语','口号'],['结尾广告语','口号'],['品牌广告语','口号'],['片尾口号','口号'],
  ['叙事基调','基调'],['情绪基调','基调'],['对白要求','对白'],['字幕字数','字幕长度']
]);
export const topicKey = topic=>alias.get(topic.trim()) ?? topic.trim();
const clip = (value,n)=>value?.length>n ? value.slice(0,n)+'…' : value;

// Old projects may contain an acknowledgment filed under a topic. Ignore
// those entries on read without rewriting any stored messages or versions.
export function activePreferences(s) {
  return s.preferences.filter(p=>!acknowledgementOnly(s.messages[p.turn-1]?.user??p.quote));
}

// Current draft facts have precedence over recalled statements. Do not promote model
// inferences or offered alternatives into user preferences to fill a quota.
export function creativeMemory(s) {
  const latest=new Map();
  for (const v of s.versions) for (const field of v.changed) latest.set(field,v.turn);
  const {brief,outline:o}=s.draft;
  const facts=[];
  function add(field,value) {
    if (value==null) return;
    const turn=latest.get(field);
    const message=turn ? s.messages[turn-1] : null;
    const quoted=typeof value==='string' && message?.user.includes(value);
    facts.push({field,value,turn,source:quoted?'user_quote':message?.action==='manual'?'manual':'draft'});
  }
  for (const [key,value] of Object.entries(brief)) add('brief.'+key,value);
  for (const rule of o.constraints) add('constraints['+rule.id+']',rule.text);
  const adopted=s.decisions.map(({id,label,status,resolved_turn})=>({id,label,status,turn:resolved_turn}));
  return {facts,adopted,preferences:activePreferences(s),goal:brief.goal,theme:brief.theme};
}

export function compactMessage(m) {
  return {turn:m.turn,user:clip(m.user,1600),reply:clip(m.reply,1600),action:m.action,
    offered:m.offered.map(({id,label})=>({id,label})),changed:m.changed,revision:m.revision,
    ...(m.follow_up && {follow_up:m.follow_up})};
}

function terms(query) {
  const words=query.slice(0,600).toLowerCase().match(/[a-z0-9_]+|[\u3400-\u9fff]+/g) ?? [];
  return new Set(words.flatMap(w=>w.length<=2 || /^[a-z0-9]/.test(w)?[w]:
    Array.from({length:w.length-1},(_,i)=>w.slice(i,i+2))));
}

export function recall(messages,query,explicit=false) {
  const turn=referencedTurn(query);
  const tokens=terms(query);
  return messages.map(m=>{
    const row=[m.user,m.reply,m.follow_up?.question,...m.changed,...m.offered.map(p=>p.description)].join(' ').toLowerCase();
    let score=m.turn===turn ? 10000 : 0;
    for (const token of tokens) if (row.includes(token)) score++;
    return {m,score};
  }).filter(x=>x.score).sort((a,b)=>b.score-a.score || b.m.turn-a.m.turn)
    .slice(0,4).map(({m})=>{
      const out=compactMessage(m);
      const limit=explicit && m.turn===turn?5000:1600;
      out.user=excerpt(m.user,limit,tokens);
      out.reply=excerpt(m.reply,limit,tokens);
      if (explicit) {
        out.offered=m.offered.map(p=>({...p,description:excerpt(p.description,500,tokens)}));
      }
      return out;
    });
}

export function context(s,user) {
  const {facts,goal,theme,preferences}=creativeMemory(s);
  const {issues,warnings}=inspectReadiness(s);
  const allowedNotes = preferences.slice(-40).map(({target_hashes,...note})=>note);
  const recent=s.messages.slice(-8);
  const old=s.messages.slice(0,-8);
  // Bound history and material previews independently. Full content stays on disk.
  const sources=s.sources.map(({text,...meta})=>({...meta,length:text.length}));
  const excerptSize=Math.min(3000,Math.floor(12000/Math.max(1,sources.length)));
  sources.forEach((v,i)=>v.preview=clip(s.sources[i].text,excerptSize));
  return {
    turn_number:s.turn_number+1,user_text:user,draft:s.draft,revision:s.revision,approved_revision:s.approved_revision,
    creative_brief:{goal,theme,origins:facts.map(({field,turn,source})=>({field,turn,source}))},
    validation:{issues,warnings},
    versions:s.versions.slice(-10).map(({revision,turn,changed})=>({revision,turn,changed})),
    preferences:allowedNotes,proposals:s.proposals,decisions:s.decisions.slice(-20).map(p=>({...p,description:clip(p.description,250)})),
    requirement_checks:(s.requirement_checks??[]).filter(c=>c.status!=='superseded' && c.strength==='must')
      .map(({id,topic,quote,source_turn,status,targets})=>({id,topic,quote,source_turn,status,targets})),
    opening:old.length ? clip(s.messages.find(m=>!['source','manual'].includes(m.action))?.user,1400) : null,
    recent:recent.map(compactMessage),recalled:recall(old,user),sources
  };
}

// A verbatim quote is necessary but can still be a what-if, a comparison,
// or a request to recall an obsolete choice. Evaluate each sentence separately
// so a real correction in the same turn can still take effect.
function tentative(sentence) {
  sentence=sentence.replace(/《[^》]{1,120}》/g,'');
  return /如果|假如|假设|要不要|要是(?:把|改|换|用|做)|(?:只是|仅作|只做)(?:假设|比较|对比|备选)|还没(?:决定|确定)|暂不(?:决定|确定|定下)|哪个更|哪种更|会怎样|会怎么样/.test(sentence) ||
    /(?:还记得|记不记得|原来是|第\s*[零一二三四五六七八九十\d]+\s*轮.*说).*(?:吗|什么|多少|哪)/.test(sentence);
}

function evidence(notes,user) {
  const sentences=user.split(/[。；;！？!?\n]/u);
  const valid=notes.filter(note=>{
    if (!user.includes(note.quote)) return false;
    const quote=note.quote.replace(/[。；;！？!?\n]+$/u,'').trim();
    if (!quote) return false;
    if (/[。；;！？!?\n]/u.test(quote)) return !tentative(user);
    return sentences.some(sentence=>sentence.includes(quote) && !tentative(sentence));
  });
  // An explicit prohibition often has no extracted note on a pure discussion turn.
  // Preserve only a quoted clause, never the agent's interpretation of it.
  const clauses=sentences.filter(p=>!tentative(p)).flatMap(p=>p.split('，')).map(p=>p.trim());
  for (const clause of clauses) {
    if (valid.length>=12 || clause.length<3 || clause.length>100) continue;
    if (!/^(?:请|我|我们|也|还|同时|而且)*(?:不要|不想用|不想要|不希望出现|不准|禁止|不能用|禁用|避免|别用|拒绝|不喜欢|必须保留|一定要保留)/u.test(clause)) continue;
    if (/改稿|修改|不改|大纲|讨论|取消|作废|撤回|忘记|暂时|候选|方案|不要再|不要把|其他|别的|前面|原样|只改|代码|追问|问我|提问|起稿|动笔|出一版|(?:直接|自动|马上)生成/.test(clause)) continue;
    if (valid.some(n=>n.quote.includes(clause)||clause.includes(n.quote))) continue;
    const positive=clause.includes('保留');
    valid.push({topic:clause.slice(0,60),kind:positive?'preference':'rejection',summary:clause,quote:clause});
  }
  return valid;
}

export function recordPreferences(s,notes,user,turn,links=[]) {
  if (acknowledgementOnly(user)) return;
  // A technical relink must not retire the very ID being linked. A real
  // revision/forget still supersedes it, and linkRequirements rejects stale IDs.
  if (links.length && /(?:省略|不要(?:新增|填写|输出)|不填)\s*notes|(?:勿|不要|不许)新增或替换(?:任何)?(?:历史)?偏好/i.test(user)) return;
  const linked=new Set(links.map(l=>l.id));
  for (const note of evidence(notes,user)) {
    const topic=topicKey(note.topic);
    if (note.kind!=='forget' && s.requirement_checks?.some(c=>linked.has(c.id) && c.status!=='superseded' &&
      c.topic===topic && c.quote===note.quote && s.preferences.some(p=>p.topic===topic && p.turn===c.source_turn && p.kind===note.kind))) continue;
    s.preferences=s.preferences.filter(p=>topicKey(p.topic)!==topic &&
      !(p.quote===note.quote && p.kind===note.kind && p.summary===note.summary));
    if (note.kind!=='forget') s.preferences.push({...note,topic,turn});
  }
}
