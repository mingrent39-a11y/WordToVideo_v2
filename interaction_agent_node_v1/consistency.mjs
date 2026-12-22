import {isDeepStrictEqual} from 'node:util';
import {requiredText} from './quality.mjs';

const pairs=['「」','“”','《》','『』','""'];
const withoutStop=t=>t.replace(/[。！？.!?]+$/u,'');
function replacement(text,old,next) {
  if (!text || text.includes(next) && !text.replaceAll(next,'').includes(old)) return;
  if (text.includes(old)) return {old,next};
  // A headline often omits the slogan's punctuation. Only recognize a full
  // phrase or a quoted phrase, never an arbitrary substring of another word.
  const from=withoutStop(old), to=withoutStop(next);
  if (from===to || from===old || [...from].length<3) return;
  const quoted=pairs.some(([l,r])=>text.includes(l+from+r));
  if (text.trim()===from || quoted) return {old:from,next:to,short:true};
}

export function replaceCopy(text,{old,next,short}) {
  if (!short || text.trim()===old) return text.replaceAll(old,()=>next);
  for (const [l,r] of pairs) text=text.replaceAll(l+old+r,()=>l+next+r);
  return text;
}

// Only a literal that was actually replaced in a later version can be stale.
// A changed heading alone, an intentional rollback and unused suggestions do not count.
export function staleCopies(session) {
  const {draft,versions=[],revision}=session;
  const current=draft.outline, active=new Set(current.constraints.map(requiredText).filter(Boolean));
  const replacements=new Map();
  const add=(before,after)=>{
    if (before && after && before!==after && [...before].length>=3) replacements.set(before,after);
  };
  for (let i=1;i<revision && i<versions.length;i++) {
    const prev=versions[i-1].draft.outline, next=versions[i].draft.outline;
    const rules=new Map(next.constraints.map(c=>[c.id,c]));
    for (const row of prev.constraints) {
      const other=rules.get(row.id);
      if (other) add(requiredText(row),requiredText(other));
    }
    const beats=new Map(next.story_beats.map(b=>[b.id,b]));
    for (const b of prev.story_beats) if (beats.has(b.id)) add(b.subtitle,beats.get(b.id).subtitle);
  }
  if (!replacements.size) return [];
  for (const b of current.story_beats) if (b.subtitle) active.add(b.subtitle);
  const fields=['title','logline','visual_style','camera_feel'].map(key=>[key,current[key]]);
  for (const kind of ['characters','props','locations']) for (const r of current[kind])
    fields.push([kind+'['+r.id+'].description',r.description]);
  for (const key of ['theme','goal','format','tone']) fields.push(['brief.'+key,draft.brief[key]]);
  for (const b of current.story_beats) {
    for (const key of ['summary','narration']) fields.push(['story_beats['+b.id+'].'+key,b[key]]);
    for (const [i,slot] of (b.dialogue_slots??[]).entries())
      fields.push(['story_beats['+b.id+'].dialogue_slots['+i+']',slot.text]);
  }
  for (const rule of current.constraints) fields.push(['constraints['+rule.id+']',rule.text]);
  const found=[];
  for (const [old,value] of replacements) {
    if (active.has(old)) continue;
    let next=value;
    const seen=new Set([old]);
    while (!active.has(next) && replacements.has(next) && !seen.has(next)) {
      seen.add(next);
      next=replacements.get(next);
    }
    if (!active.has(next) || next.includes(old)) continue;
    const groups=new Map();
    for (const [key,text] of fields) {
      const pair=replacement(text,old,next);
      if (!pair) continue;
      if (!groups.has(pair.old)) groups.set(pair.old,{...pair,paths:[]});
      groups.get(pair.old).paths.push(key);
    }
    found.push(...groups.values());
  }
  return found;
}

const inverse=[
  ['放下','拿起|拿回|拾起|重新拿|握住|接过|捡起|取回|抓起|举起|抄起'],
  ['拿起','放下|递给|放回|松开|交给|放到|搁下'],
  ['关上','打开|推开|拉开|开启'],['打开','关闭|合上|关上|盖上|收起'],
  ['戴上','摘下|取下|脱下'],['脱下','穿上|重新穿|套上']
];
function duplicateActions(draft) {
  const {story_beats:beats,characters,props}=draft.outline;
  const findings=[];
  if (characters.filter(c=>c.visibility!=='mentioned_only').length!==1) return findings;
  const names=new Set();
  for (const {name} of props) {
    if ([...name].length>=2) names.add(name);
    const short=name.replace(/^(?:新|旧|小|大|那把|一把|一只|一双)/,'');
    if (short.length>=2) names.add(short);
  }
  for (let i=1;i<beats.length;i++) {
    const a=beats[i-1].summary,b=beats[i].summary;
    for (const [verb,reset] of inverse) {
      for (const name of names) {
        const phrase=verb+name;
        const left=a.lastIndexOf(phrase),right=b.indexOf(phrase);
        if (left<0 || right<0) continue;
        const between=a.slice(left+phrase.length)+'。'+b.slice(0,right);
        if (new RegExp(reset).test(between) ||
          /另一|换一|次日|翌日|回忆|回放|重演|重新|倒叙|再次|又一次/.test(between) ||
          [a.slice(0,left),b.slice(0,right)].some(t=>/(?:未|别|不|没有|不要|还没|不能|准备|想要|正要|并未)$/.test(t))) continue;
        findings.push({code:'duplicate_action',field:'story_beats['+beats[i].id+']',beat_id:beats[i].id,
          message:'第 '+i+'、'+(i+1)+' 段都写了「'+phrase+'」，中间缺少物品状态变化。请调整一次动作或补充衔接。'});
        break;
      }
    }
  }
  return findings;
}

function changedActions({versions=[],revision,draft}) {
  if (revision<2) return [];
  const changes=[];
  for (const [i,b] of draft.outline.story_beats.entries()) {
    if (!b.action_order?.length) continue;
    const earlier=versions.slice(0,revision-1).findLast(v=>{
      const old=v.draft.outline.story_beats.find(r=>r.id===b.id);
      return old && old.summary!==b.summary;
    })?.draft.outline.story_beats.find(r=>r.id===b.id);
    if (!earlier) continue;
    const stale=b.action_order.filter(phrase=>earlier.action_order?.includes(phrase) &&
      earlier.summary.includes(phrase) && !b.summary.includes(phrase));
    if (!stale.length) continue;
    const revised=b.action_order.length!==earlier.action_order.length ||
      b.action_order.some((v,i)=>earlier.action_order[i]!==v);
    changes.push({severity:revised?'warning':'error',code:'old_action',field:'story_beats['+b.id+']',beat_id:b.id,
      message:'第 '+(i+1)+' 段已改写，但动作顺序仍指定旧短语「'+stale.join('」「')+'」。请在该段同步调整动作顺序或保留原文。'});
  }
  return changes;
}

// A local rewrite can erase the transition while leaving a *later* result
// unchanged. Match explicit prior actions only, never infer an event from a
// prop description or force a new outline to start before its opening state.
const transitions=[
  ['剪开','剪开|剪破|剪出|剪下|剪出一道|割开|划开|豁开'],
  ['拆开','拆开|拆下|拆掉|解开|撕开|打开'],
  ['打开','打开|开启|推开|揭开|掀开|拉开|敞开|开了|拧开|掰开'],
  ['撕开','撕开|扯开|撕破|撕掉|撕下|拆开'],
  ['切开','切开|剖开|划开|割开|切成'],
  ['解开','解开|解下|松开|拆开|剪断|解掉'],
  ['点燃','点燃|点亮|点着|燃起|着火|点火|引燃'],
  ['折断','折断|折成|掰断|弄断|断成|压断'],
  ['打破','打破|摔碎|打碎|砸碎|击碎|破碎|摔破']
];
function lostTransitions({draft,versions=[],revision}) {
  if (revision<2) return [];
  const beats=draft.outline.story_beats, findings=[];
  for (const [verb,aliases] of transitions) {
    const state=new RegExp('(?:被|已(?:经)?|刚刚)?'+verb+'(?:了)?的|(?:已(?:经)?|刚刚)被?'+verb+'(?:了|过|好|完|[，。；])');
    const action=new RegExp(aliases);
    const occurs=text=>text.split(/[。；，、\n]/).some(phrase=>action.test(phrase) &&
      !/(?:正要|没有|尚未|还没|并未|准备|打算|禁止|不能|不要|未曾|不曾|试图|并不)[^，。]{0,5}$/.test(phrase.slice(0,phrase.search(action))));
    for (let j=1;j<beats.length;j++) {
      const later=beats[j];
      const ref=state.exec(later.summary);
      if (!ref || beats.slice(0,j).some(b=>occurs(b.summary)) || occurs(later.summary.slice(0,ref.index))) continue;
      // The result and its prerequisite must have coexisted in a saved version.
      const before=versions.slice(0,revision-1).findLast(v=>{
        const prev=v.draft.outline.story_beats;
        const end=prev.findIndex(b=>b.id===later.id && b.summary.includes(ref[0]));
        return end>0 && prev.slice(0,end).some(b=>b.summary.includes(verb) && occurs(b.summary) && !state.test(b.summary));
      });
      if (!before) continue;
      const prev=before.draft.outline.story_beats;
      const old=prev.slice(0,prev.findIndex(b=>b.id===later.id)).findLast(b=>b.summary.includes(verb) && occurs(b.summary) && !state.test(b.summary));
      const i=beats.findIndex(b=>b.id===old.id);
      const hint=i>=0 && i<j?'第 '+(i+1)+' 段':'前文';
      const object=ref[0].endsWith('的')?later.summary.slice(ref.index+ref[0].length).match(/^\p{Script=Han}{1,2}/u)?.[0]:null;
      // A shared verb alone is weak evidence (opening a window vs a letter).
      // Require an object reference before making this an approval blocker.
      const linked=object && old.summary.includes(object);
      findings.push({severity:linked?'error':'warning',code:'lost_transition',field:'story_beats['+later.id+']',beat_id:later.id,verb,previous_beat_id:old.id,
        message:'第 '+(j+1)+' 段仍写着「'+ref[0]+(object??'')+'」，但'+hint+'原来的「'+verb+'」动作已经消失。'+
          (linked?'请补回过程或同步修改后文状态。':'请核对两处是否指同一物件。')});
      break;
    }
  }
  return findings;
}

export function consistencyFindings(session) {
  // Restoring an exact prior draft must restore its findings as well. Edits
  // from the abandoned branch are not evidence that the restored story changed.
  const versions=session.versions??[];
  if (session.revision>1) {
    const idx=versions.slice(0,-1).findIndex(v=>isDeepStrictEqual(v.draft,session.draft));
    if (idx>=0) session={...session,revision:idx+1,versions:versions.slice(0,idx+1)};
  }
  const labels={title:'标题',logline:'梗概'};
  const items=staleCopies(session).map(({old,next,paths,short})=>({
    code:'stale_copy',field:paths[0],old,next,paths,...(short?{short}:{}),
    message:paths.map(p=>labels[p]??p).join('、')+'仍含旧文案「'+old+'」，当前文案为「'+next+'」。请核对后同步。'
  }));
  const {story_beats:beats,title}=session.draft.outline;
  for (const [i,beat] of beats.entries()) {
    for (const term of beat.reveal_terms??[]) {
      if (i>0 && title?.includes(term)) items.push({code:'title_spoiler',field:'title',beat_id:beat.id,severity:'warning',
        message:'片名含有第 '+(i+1)+' 段才首次揭示的「'+term+'」。若片名会展示给观众，建议换一个不提前揭底的标题。'});
    }
  }
  return [...items,...duplicateActions(session.draft),...changedActions(session),...lostTransitions(session)].map(f=>({severity:'error',...f}));
}
