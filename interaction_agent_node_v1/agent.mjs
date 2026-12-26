import {readFileSync} from 'node:fs';
import {ensure, object, text, list, uniqueIds} from './contracts.mjs';

import {context,recall,recordPreferences} from './memory.mjs';
import {fillBriefNotes,guidanceContext} from './guidance.mjs';
import {creativeGuide} from './creative.mjs';
import {correctMetrics} from './correction.mjs';
import {castRules} from '../shared/creative-cast.mjs';

const system = readFileSync(new URL('./prompts/system.txt',import.meta.url),'utf8')+'\n'+castRules;
function queryTool(s,call,resources) {
  switch (call?.name) {
    case 'recall':
      object(call,['name','query'],'recall');
      return recall(s.messages,text(call.query,'query',150),true);
    case 'revision': {
      object(call,['name','revision'],'revision');
      const v = s.versions.find(r=>r.revision === call.revision);
      ensure(v,'找不到指定版本');
      return v;
    }
    case 'resources':
      object(call,['name'],'resources');
      return typeof resources==='function' ? resources() : resources ?? {available:false};
    case 'source': {
      object(call,['name','source_id','start'],'source');
      const src = s.sources.find(r=>r.id === call.source_id);
      const start = call.start ?? 1;
      ensure(src && Number.isSafeInteger(start) && start >= 1 && start <= src.text.length,'材料或起始字符无效');
      return {start,excerpt:src.text.slice(start-1,start+3999),length:src.text.length};
    }
    default: throw Error('未知只读工具');
  }
}

function targetPaths(targets) {
  const paths=list(targets,'对应字段',12);
  ensure(paths.length && new Set(paths).size===paths.length,'要求须对应至少一个不重复的字段');
  for(const path of paths)
    ensure(/^(?:brief\.[a-z_]+|outline\.(?:title|logline|camera_feel|visual_style|(?:story_beats|characters|locations|props|constraints)\[[a-z][a-z_0-9]{0,63}\])|locked_dialogue)$/.test(text(path,'对应字段',120)),'请用稳定 ID 指明对应的大纲字段');
}
function validateAnswer(result) {
  object(result,['intent','reply','proposals','selected','rejected','notes','patch','restore','follow_up','requirement_links'],'模型答复');
  const links=list(result.requirement_links??[],'历史要求对应关系',100);
  ensure(!links.length || result.intent==='edit','仅在起稿或改稿时对应历史要求');
  for(const link of links){
    object(link,['id','targets'],'历史要求对应关系');
    text(link.id,'要求编号',64);
    targetPaths(link.targets);
  }
  ensure(['discuss','edit','restore'].includes(result.intent),'未知对话意图');
  text(result.reply,'reply',16000);
  if (result.intent !== 'edit') ensure(!('patch' in result) && !result.selected?.length,'讨论或恢复不能附带修改');
  ensure((result.intent === 'restore') === ('restore' in result),'恢复请求格式错误');
  for (const k of ['selected','rejected']) if (k in result) uniqueIds(result[k]);
  for (const p of list(result.proposals ?? [],'候选',8)) {
    object(p,['label','description'],'候选');
    text(p.label,'label',120);
    text(p.description,'description',2000);
  }
  for (const note of list(result.notes ?? [],'偏好',24)) {
    object(note,['topic','kind','summary','quote','strength','targets'],'偏好');
    if(note.strength!==undefined) ensure(['must','prefer'].includes(note.strength),'要求强度须为 must 或 prefer');
    if(note.targets!==undefined && !(Array.isArray(note.targets) && !note.targets.length))targetPaths(note.targets);
    text(note.topic,'topic',60);
    text(note.quote,'quote',500);
    text(note.summary,'summary',500);
    ensure(['preference','rejection','forget'].includes(note.kind),'偏好类型错误');
  }
  return result;
}

// A first outline can arrive as a list of new rows. Only a still-empty
// collection can accept this spelling: an array must never mean delete/replace.
function firstDraftRows(answer,input) {
  if (input.creation_mode!=='compose' || answer?.intent!=='edit') return;
  const patch=answer.patch?.outline;
  if (!patch || Array.isArray(patch)) return;
  const collections=['characters','locations','props','constraints','open_questions','suggestions'];
  // A misplaced closing brace sometimes nests sibling collections in the
  // initial story_beats object. No merge or overwrite, even for an empty list.
  const rows=patch.story_beats;
  if (input.draft.outline.story_beats.length===0 && Array.isArray(rows?.upsert)) {
    for (const key of collections) {
      if (Object.hasOwn(rows,key) && !Object.hasOwn(patch,key) && input.draft.outline[key].length===0) {
        patch[key]=rows[key];
        delete rows[key];
      }
    }
  }
  for (const key of ['story_beats',...collections]) {
    if (Array.isArray(patch[key]) && input.draft.outline[key].length===0) patch[key]={upsert:patch[key]};
  }
  // A collection reference is unambiguous only on initial creation. Freeze it
  // to the new IDs so removing or changing a single row invalidates the link.
  if (Array.isArray(answer.notes)) for (const note of answer.notes) {
    if (!Array.isArray(note?.targets) || note.targets.length>12) continue;
    note.targets=note.targets.flatMap(target=>{
      if (typeof target!=='string') return [target];
      const key=/^outline\.(characters|locations|props|constraints|story_beats)$/.exec(target)?.[1];
      if (!key || input.draft.outline[key].length) return [target];
      const rows=patch[key]?.upsert;
      if (!Array.isArray(rows) || !rows.length || rows.length>12 || rows.some(row=>typeof row?.id!=='string')) return [target];
      return rows.map(row=>target+'['+row.id+']');
    });
  }
  if (Array.isArray(patch.story_beats?.upsert) && input.draft.outline.story_beats.length===0) {
    for (const beat of patch.story_beats.upsert) for (const k of ['subtitle','narration']) {
      if (beat?.[k]==='') beat[k]=null;
    }
  }
}

export async function consult(s, user, model, {resources,...hints}, accept=x=>x) {
  ensure(typeof model?.complete === 'function','自然语言对话需要模型，请使用 --live 或注入 model.complete');
  const input = {...context(s,user),guidance:guidanceContext(s),...hints,tools_left:2,tool_results:[]};
  const instruction=system+'\n'+creativeGuide(s,user);
  for (;;) {
    const raw = await model.complete({system:instruction,input:structuredClone(input)});
    let answer;
    try {
      try {
        answer = typeof raw === 'string' ? JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'')) : structuredClone(raw);
      } catch { throw Error('模型未返回有效 JSON，原会话未修改'); }
      if (!answer || !Object.hasOwn(answer,'tool_call')) {
        if (model.correctInvalidOutput===true) firstDraftRows(answer,input);
        validateAnswer(answer);
        const result=accept(answer);
        if (model.correctInvalidOutput===true && input.tools_left>0 && !input.correction && !input.discuss_only && answer.intent==='edit')
          return correctMetrics({model,answer,result,accept,input});
        return result;
      }
    } catch (e) {
      // One corrective generation shares the same three-call budget as read-only tools.
      // Network failures and out-of-policy tools are never retried.
      if (model.correctInvalidOutput!==true || input.tools_left<1 || input.correction) throw e;
      input.correction={error:e.message.slice(0,500),instruction:'上次输出校验失败，未应用任何修改。按原请求和当前范围重新返回完整合法答复，不能变更用户要求或调用工具。'};
      input.tools_left=0;
      continue;
    }
    object(answer,['tool_call'],'工具请求');
    ensure(input.tools_left > 0,'每轮最多两次只读查询');
    const call = answer.tool_call;
    input.tool_results.push({call,result:await queryTool(s,call,resources)});
    input.tools_left--;
  }
}

export function remember(s, result, user, explicit, turn) {
  ensure(!explicit.length || (result.selected ?? []).every(key=>explicit.includes(key)), '模型选择与用户指定的方案不符');
  const selected = new Set([...(result.selected ?? []),...explicit]);
  const rejected = new Set(result.rejected ?? []);
  for (const key of [...selected,...rejected]) {
    ensure(!selected.has(key) || !rejected.has(key),'同一方案不能同时采纳和否决');
    const p = s.proposals.find(p=>p.id === key);
    ensure(p,'无效或过期的提案 ' + key);
    s.decisions.push({...p,status:selected.has(key)?'selected':'rejected',resolved_turn:turn});
  }
  if (selected.size || rejected.size) s.proposals = s.proposals.filter(p=>!selected.has(p.id) && !rejected.has(p.id));
  const proposals=result.proposals?.length ? result.proposals : numberedIdeas(result,user);
  if (proposals.length) {
    s.proposals = proposals.map((p,i)=>({...p,id:'p'+turn+'_'+(i+1),turn}));
  } else if (result.intent !== 'discuss' || selected.size) s.proposals = [];
  recordPreferences(s,fillBriefNotes(s,user,result.notes ?? []),user,turn,result.requirement_links);
}

// Sometimes the model lists alternatives in the message without the structured array.
// Never promote a numbered critique, a sequence of steps or an existing outline.
function numberedIdeas(result,user) {
  if (result.intent!=='discuss' || !/(?:方案|创意|方向|备选|选项|[两二三四五六七八几2-8]种|不同.{0,5}方法)/.test(user)) return [];
  const parts=[...result.reply.matchAll(/^\s*(?:\*\*)?([1-8A-H])[.．、）)\s]\s*(.+)$/gmu)];
  if (parts.length<2 || parts.length>8 || !parts.every((m,i)=>m[1]===String(i+1)||m[1]==='ABCDEFGH'[i])) return [];
  return parts.map(m=>{
    const description=m[2].replaceAll('**','').trim().slice(0,2000);
    return {label:description.split(/[。:：，\n]/u)[0].trim().slice(0,48)||m[1],description};
  });
}
