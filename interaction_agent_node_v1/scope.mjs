import {ensure,id,diffDraft,validateDraft} from './contracts.mjs';
import {quoted,requiredText,targetBeat} from './quality.mjs';
import {isDeepStrictEqual as equal} from 'node:util';

const edit = /(?:只|仅)(?:需要|需|允许|要)?(?:改动|改写|修改|调整|重写|替换|更新|改|换|动)(?:一下|下)?\s*/u;
const number='[一二三四五六七八九十两0-9]+';
const names={标题:'title',片名:'title',梗概:'logline',画风:'visual_style',镜头气质:'camera_feel',
  人物设定:'characters',角色设定:'characters',人物表:'characters',角色表:'characters',
  地点清单:'locations',场景清单:'locations',道具清单:'props',道具表:'props',创作限制:'constraints'};
const target=new RegExp('^(?:开头|开场|片头|结尾|收尾|片尾|最后一段|最后一幕|首尾|'+Object.keys(names).join('|')+'|[前后]'+number+'段|第?'+number+'\\s*段)','u');
const joiner=/^\s*(?:以及|还有|加上|外加|和|及|与|跟|、|\+|＆|&)\s*/u;
const sync = /同步|一并|同时|一起|相应|对应(?:的)?(?:也|要)|也(?:要|请)?(?:跟着)?(?:修改|替换|更新|调整|改)/;
const negative = /(?:不要|别|禁止|不必|不需|不用|无需)(?:再)?(?:同步|一并|同时|一起|相应|改|动|修改|替换|更新|调整)/;
const ruleWord = /限制|约束|创作要求|硬要求|规则/;

function ordinal(token) {
  if (/^\d+$/.test(token)) return Number(token);
  const n=token.replace('两','二');
  const digits='零一二三四五六七八九';
  if (!n.includes('十')) return digits.indexOf(n);
  const [x,y]=n.split('十');
  return (x?digits.indexOf(x):1)*10+(y?digits.indexOf(y):0);
}

function parseTargets(user) {
  const m=edit.exec(user);
  if (!m || /(?:别|不|不要|并非|不是|不必|不想)$/.test(user.slice(0,m.index))) return [];
  // "第1、3段" shares its unit. Require a conjunction between targets so that
  // "只改第一段，第三段不要动" never implicitly permits changes to the third.
  let tail=user.slice(m.index+m[0].length)
    .replace(new RegExp('('+number+')(?=(?:(?:、|和|与|及)第?'+number+')+段)','gu'),'$1段');
  const tokens=[];
  while (tail) {
    const t=tail.match(target)?.[0];
    if (!t) break;
    const rest=tail.slice(t.length);
    if (tokens.length && /^\s*(?:请|都)?(?:保持|不要|不变|不动|别改|不改|照旧|原样)/.test(rest)) break;
    tokens.push(t);
    const next=rest.match(joiner);
    if (!next) break;
    tail=rest.slice(next[0].length);
  }
  return tokens;
}

function indexes(token,length) {
  if (/^(开头|开场|片头)$/.test(token)) return [0];
  if (/^(结尾|收尾|最后一段|最后一幕|片尾)$/.test(token)) return [length-1];
  if (token==='首尾') return [0,length-1];
  const n=ordinal(token.replace(/^[第前后]/,'').replace(/\s*段$/,''));
  if (!(n>=1 && n<=length)) return [-1];
  if (/^[前后]/.test(token)) return Array.from({length:n},(_,i)=>token[0]==='前'?i:length-n+i);
  return [n-1];
}

export function editScope(s,user,requested) {
  const rows=s.draft.outline.story_beats;
  const tokens=parseTargets(user);
  if (requested===undefined && !tokens.length) return null;
  const ids=new Set(),fields=new Set();
  if (requested!==undefined) {
    id(requested);
    ensure(rows.some(row=>row.id===requested),'找不到指定段落');
    ids.add(requested);
  }
  for (const token of tokens) {
    if (Object.hasOwn(names,token)) fields.add(names[token]);
    else for (const i of indexes(token,rows.length)) {
      if (!rows[i]) return {missing:token};
      ids.add(rows[i].id);
    }
  }
  if (requested!==undefined) ensure(ids.size===1 && !fields.size,'当前已指定单段修改，请先移除段落标签再修改多个位置');
  for (const key of ids) fields.add('story_beats['+key+']');
  const collections=['characters','locations','props','constraints'].filter(k=>fields.has(k));
  if (collections.some(k=>k!=='constraints') && /(?:和|与|及|同步|调整|更新)(?:对应的?|相关的?)?(?:段落)?引用/.test(user))
    fields.add('story_beats[].entity_ids');
  const [only,...also]=fields;
  const parts=user.split(/[。，；\n]/);
  if (ids.size && parts.some(p=>sync.test(p) && ruleWord.test(p) && !negative.test(p))) also.push('constraints');
  if (!fields.has('logline') && parts.some(p=>sync.test(p) && /梗概|概述/.test(p) && !negative.test(p))) also.push('logline');
  return {beat:ids.size===1?[...ids][0]:undefined,beats:[...ids],only,also,collections};
}

const bodyOf = beat=>[beat?.summary,beat?.subtitle,beat?.narration].filter(Boolean).join('\n');
function changedCopy(before,after,rule,user,scope) {
  const previous=requiredText(rule);
  if (!previous || !scope?.also.includes('constraints')) return;
  const oldBeats=before.outline.story_beats;
  const target=targetBeat(rule,oldBeats);
  if (target && target!==scope.beat) return;
  const oldBody=bodyOf(oldBeats.find(b=>b.id===scope.beat));
  const newBody=bodyOf(after.outline.story_beats.find(b=>b.id===scope.beat));
  if (!oldBody.includes(previous) || newBody.includes(previous)) return;
  // Never use one replacement for two strings that disappeared together
  // (e.g. a brand and a slogan in the same end card).
  const missing=new Set(before.outline.constraints.map(requiredText)
    .filter(q=>q && oldBody.includes(q) && !newBody.includes(q)));
  if (missing.size!==1 && !quoted(user).includes(previous)) return;
  const replacement=quoted(user).filter(q=>q!==previous && newBody.includes(q) && !oldBody.includes(q));
  if (replacement.length===1) return {previous,next:replacement[0]};
}

export function enforceScope(before,after,scope,user) {
  if (!scope) return;
  const allowed = new Set([scope.only,...scope.also.filter(v=>v!=='constraints')]);
  // Only synchronize an unambiguous verbatim replacement supplied by the user.
  // Do not let a local edit take unrelated constraints out of the draft.
  const links=[];
  // A single caption may also have been quoted in the same beat's summary.
  // Only propagate an exact user-supplied replacement inside the authorized
  // beat. Headings and the logline remain separate approval decisions.
  for (const beatId of scope.beats) {
    const prior=before.outline.story_beats.find(b=>b.id===beatId);
    const next=after.outline.story_beats.find(b=>b.id===beatId);
    if (!prior || !next || prior.summary!==next.summary) continue;
    if (!scope.also.includes('constraints') && !/旧(?:文案|口号|标语|广告语).{0,5}(?:弃用|不要|替换|作废)/.test(user)) continue;
    for (const key of ['subtitle','narration']) {
      const old=prior[key],value=next[key];
      if (!old || !value || old===value || value.includes(old) || !quoted(user).includes(value)) continue;
      if (quoted(prior.summary).includes(old)) next.summary=next.summary.replaceAll(old,()=>value);
    }
  }
  if (scope.also.includes('constraints') && !scope.collections.includes('constraints')) {
    for (const old of before.outline.constraints) {
      const row=after.outline.constraints.find(r=>r.id===old.id);
      if (!row) continue;
      const pair=scope.beats.map(beat=>changedCopy(before,after,old,user,{...scope,beat})).find(Boolean);
      const target=targetBeat(old,before.outline.story_beats);
      if (pair) {
        const {previous,next}=pair;
        if (row.text===old.text && old.text.includes(previous)) {
          row.text=old.text.replaceAll(previous,()=>next);
          links.push(row.id);
        }
        if (row.required_text===previous) row.required_text=next;
        ensure(requiredText(row)===next,'关联文案未能同步，请核对创作限制');
      }
      if (pair || (scope.beats.includes(target) && !requiredText(old))) allowed.add('constraints['+row.id+']');
    }
  }
  const changes=diffDraft(before,after);
  const unrelatedIds=new Set(['characters','locations','props'].filter(k=>!scope.collections.includes(k))
    .flatMap(k=>before.outline[k].map(row=>row.id)));
  function permitted(c) {
    if (scope.collections.some(k=>c.field.startsWith(k+'[') || c.field===k+'.order')) return true;
    if (allowed.has(c.field)) return c.after!==null;
    if (!allowed.has('story_beats[].entity_ids') || !c.field.startsWith('story_beats[') || !c.before || !c.after) return false;
    const untouched=({entity_ids=[],...row})=>({...row,refs:entity_ids.filter(v=>unrelatedIds.has(v))});
    return equal(untouched(c.before),untouched(c.after));
  }
  ensure(changes.every(permitted),'局部修改超出指定范围，原稿已保留');
  validateDraft(after);
  return links;
}
