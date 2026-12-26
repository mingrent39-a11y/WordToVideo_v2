import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import {StateManager,conflict,hash} from './manager.mjs';
import {changeScript,openScript} from './keyframes.mjs';
import {resolveScript,scriptSlot} from './scripts.mjs';
import {isCreative} from '../creative-outline.mjs';

function using(ws,fn) {
  const store=new StateManager(ws.run_dir,ws.session_id);
  try {return fn(store);} finally {store.close();}
}

function sessionOf(store,id,sid) {
  const session=store.getRevision(id).data.session;
  session.session_id=sid;
  if(session.node_state) session.node_state.session_id=sid;
  return session;
}

export function recoverOutline(ws) {
  if(!existsSync(join(ws.run_dir,'state.sqlite'))) return;
  return using(ws,store=>{
    const id=store.openSnapshot().selections.outline;
    if(id) return sessionOf(store,id,ws.session_id);
  });
}

export function outlineHistory(ws) {
  return using(ws,store=>{
    const base=store.openSnapshot();
    const published=new Set(store.publishedRevisions('outline').map(r=>r.id));
    return {base_id:base.id,selected:base.selections.outline,
      revisions:store.listRevisions('outline').filter(r=>published.has(r.id)).map(({id,version,created_at})=>{
        const {session,parent,restored_from}=store.getRevision(id).data;
        return {id,version,created_at,parent,restored_from,stage:session.stage,turn:session.turn_count,
          draft_outline:session.draft_outline,summary:session.last_result.change_summary};
      })};
  });
}

export function needsScript(ws) {
  if(isCreative(ws.session) && ws.session.stage!=='confirmed') return Boolean(ws.script_stage);
  const input=ws.session?.stage==='confirmed'?ws.session.last_result?.script_input:ws.session?.confirmed_input;
  return !!(ws.session?.node_state && input && ws.script_stage && !equal(ws.script_stage.script_input,input));
}

export function openOutline(ws,transitions={}) {
  if(!ws.session.node_state) throw conflict('请先开始大纲对话');
  if(ws.script_stage?.script?.packages?.action_input && !ws.script_stage.script_scope) openScript(ws,transitions);
  const history=outlineHistory(ws);
  if(history.selected) return history;
  commitOutline(ws,ws.session,{base_id:history.base_id,request_id:randomUUID()},false,transitions);
  return outlineHistory(ws);
}

export function restoreOutline(ws,command,preview,transitions={}) {
  const {revision_id,base_id,request_id,operation}=command;
  if(operation!=='restore' || !base_id || (!preview && !request_id)) throw conflict('请选择版本和基准快照');
  const session=using(ws,store=>{
    if(!store.publishedRevisions('outline').some(r=>r.id===revision_id)) throw conflict('找不到已发布的大纲');
    return sessionOf(store,revision_id,ws.session_id);
  });
  if(isCreative(session)!==isCreative(ws.session)) throw conflict('大纲引擎不匹配');
  if(session.source_text!==ws.session.source_text) throw conflict('不能恢复其他课文的大纲');
  const versionTurn=session.turn_count;
  const n=ws.session.turn_count+1;
  // The graph clock never rewinds. The agent clock belongs to the selected
  // conversation and must still equal its message count after a branch.
  session.turn_count=session.last_result.turn_number=n;
  if(!isCreative(session)) session.node_state.turn_number=n;
  session.last_result.change_summary='恢复第 '+versionTurn+' 轮大纲';
  // Keep the project's transcript while the agent resumes the selected version's memory.
  if(isCreative(session)) session.history=[...ws.session.history,
    {turn:n,role:'system',event:session.last_result.change_summary}];
  return commitOutline(ws,session,command,preview,transitions);
}

// 草稿只改变对话。确认时以真实交付包匹配剧本，沿用剧本节点的逐场依赖检查。
export function commitOutline(ws,session,command={},preview=false,transitions={}) {
  const {request_id=randomUUID(),base_id,revision_id}=command;
  return using(ws,store=>{
    const base=store.openSnapshot(base_id);
    if(base.id!==store.head) {
      const receipt=store.one("SELECT publication_id FROM receipts WHERE command='publish' AND request_id=?",request_id);
      if(!preview && receipt && revision_id) {
        const published=store.openSnapshot(receipt.publication_id);
        if(published.parent_id===base.id && published.selections.outline &&
            store.getRevision(published.selections.outline).data.restored_from===revision_id)
          return {publication_id:receipt.publication_id,replayed:true};
      }
      throw conflict('项目已有新版本，请刷新');
    }
    const parent=base.selections.outline;
    if(session.stage==='confirmed') delete session.confirmed_input;
    else session.confirmed_input=ws.session.stage==='confirmed'?ws.session.last_result.script_input:ws.session.confirmed_input;
    const {script_input,direction_spec}=session.last_result;
    const current=ws.script_stage;
    let target,script='keep';
    if(session.stage==='confirmed' && current) {
      if(equal(current.script_input,script_input)) target=current;
      else if(current.script_scope) {
        const slot=scriptSlot(ws);
        const match=store.publishedRevisions(slot).find(({id})=>equal(store.getRevision(id).data.meta.script_input,script_input));
        if(match) target=resolveScript(store,ws,{...base,selections:{[slot]:match.id}});
      }
      if(!target) script='regenerate';
      else if(target!==current) script='restore';
      else if(!equal(current.direction_spec,direction_spec)) script='direction';
    }
    const changes={};
    if(!preview) {
      const data={session,parent,restored_from:revision_id};
      const item={slot:'outline',kind:'outline_session',entityIds:[],data,assets:[],
        inputHash:hash(JSON.stringify([parent,session.source_text])),outputHash:hash(JSON.stringify(session)),
        dependencies:parent?[{source:'outline',selector:'previous_turn',purpose:'generation',mode:'pinned',
          revision:parent,hash:store.getRevision(parent).output_hash}]:[]};
      Object.assign(changes,store.saveCandidates({baseId:base.id,requestId:'outline/'+request_id,node:'outline',items:[item]}).revisions);
    }
    let result={};
    if(target && script!=='keep' && current.script_scope) {
      result=changeScript(ws,{base_id:base.id,request_id},preview,transitions,{...target,direction_spec},changes);
    } else if(!preview) {
      result.publication_id=store.publish({baseId:base.id,requestId:request_id,changes}).publicationId;
    }
    if(!preview) {
      ws.session=session;
      ws.latest_job=ws.art_job=ws.pending_outline=null;
    }
    return {...result,script,stage:session.stage};
  });
}
