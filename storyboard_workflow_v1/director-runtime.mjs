import {randomUUID} from 'node:crypto';
import {withCostTracking} from './state/usage.mjs';
import {join} from 'node:path';
import {Command} from '@langchain/langgraph';
import {SQLiteCheckpointer,readStages} from './state/checkpointer.mjs';
import {conflict,hash} from './state/manager.mjs';
import {nodeIssue} from '../shared/node-issue.mjs';
import {directorCommand} from './director-decision.mjs';
import {dialogue,reviseDirector} from './director-dialogue.mjs';
import {createDirectorGraph,initialDirectorState} from './director-graph.mjs';
import {publicResult} from './director-state.mjs';

const now=()=>new Date().toISOString();
const missing=message=>Object.assign(Error(message),{statusCode:404});
const index=sid=>'director-runs/'+sid;
const runKey=id=>'run/'+id;
const config=(sid,id)=>({configurable:{thread_id:'director-agent/'+sid+'/'+id},durability:'sync',recursionLimit:220});
const pauseOf=state=>state.tasks.flatMap(task=>task.interrupts??[])[0];
const terminal=record=>!['running','waiting','interrupted','stopping'].includes(record?.status);
const digest=value=>hash(JSON.stringify(value));
const owner=randomUUID();
const live=new Set();

function discardPending(row) {
  return row.pending?{...row,unapplied:row.pending.text,pending:null}:row;
}

function active(record) {
  if(!record || !['running','stopping'].includes(record.status)) return record;
  if(record.pid===process.pid && record.owner===owner && live.has(record.run_id)) return record;
  if(record.pid!==process.pid) {
    try {process.kill(record.pid,0);return record;} catch(error) {if(error.code==='EPERM')return record;}
  }
  if(record.status==='stopping')return {...discardPending(record),status:'cancelled',message:'上次运行已停止。'};
  const message='服务曾中断，请核对当前进度后继续。';
  return {...record,status:'interrupted',message,waiting:{kind:'recovery',message},
    interrupt_id:digest([record.run_id,record.updated_at])};
}

function canMessage(row) {
  return !row.pending && row.decisions<row.request.max_decisions &&
    ['running','waiting','completed','blocked','failed'].includes(row.status) &&
    !['SUBMISSION_UNKNOWN','JOB_UNKNOWN','TOOL_INCOMPLETE'].includes(row.error);
}

function statusOf(row,latest=true) {
  if(!row)throw missing('找不到当前项目的导演任务');
  const {owner,pid,resume,inflight,interrupt_id,...record}=active(row);
  return {...publicResult({...record,revision:record.revision??0,messages:record.messages??dialogue(record)}),
    can_message:latest && canMessage(record),...(interrupt_id && {interrupt_id})};
}

function progress(state) {
  const {decisions,used,history,plan,preview,message,answers}=state;
  return publicResult({decisions,used,history,plan,preview,message,answers,revision:state.revision??0,
    request:state.request,messages:dialogue(state),job_id:state.result?.job_id??null});
}

const safeToRevise=new Set(['read_project','decide','inspect','preflight','execute']);
const pendingFor=(row,state)=>row.pending?.revision>(state.revision??0)?row.pending:null;
function followup(state,pending,messages) {
  const pause=pauseOf(state);
  if(pause)return new Command({resume:{action:'message',kind:pause.value.kind}});
  // 工具抛错时，最后一条原因只写入了运行索引，图检查点仍停在提交之前。
  const values=state.next.length && messages?{...state.values,messages}:state.values;
  return reviseDirector(values,pending);
}

// 每次启动、留言或人工恢复都是独立的幂等命令。轮询只读索引，不会恢复图或触发推理。
export function createDirectorRuntime({workspace,tools,model,pollMs,waitMs}) {
  async function run(saver,db,record,recover) {
    const {session_id:sid,run_id:id}=record;
    const key=runKey(id),cfg=config(sid,id);
    const cancelled=()=>db.read(key)?.status==='stopping';
    // 与留言、停止共用同一事务。必须从最新行合并，避免慢任务覆盖用户刚发来的消息。
    const write=(row,patch)=>{
      const fresh={...row,...patch,updated_at:now()};
      if(fresh.pending && fresh.pending.revision<=fresh.revision)fresh.pending=null;
      db.write(key,terminal(fresh)?discardPending(fresh):fresh);
    };
    try {
      await Promise.resolve();
      const client=model();
      const graph=createDirectorGraph({model:client,tools:tools(sid),checkpointer:saver,runId:id,
        pollMs,waitMs,isCancelled:cancelled,pendingMessage:state=>pendingFor(db.read(key),state),
        onProgress(phase,state) {
          const info=progress(state);
          return saver.transaction(()=>{
            const row=db.read(key);
            if(row.status==='stopping')return;
            const pending=pendingFor(row,state);
            // 已进入提交或推理的检查点必须先核对原回执。等待业务和记录结果也不能被新消息跳过。
            const inflight=['execute','decide'].includes(phase)?phase+'/'+state.decisions:null;
            if(pending && safeToRevise.has(phase) && (!inflight || inflight!==row.inflight))return pending;
            write(row,{...info,phase,inflight,model:client.model});
          });
        }});
      let command;
      if(record.resume || recover || record.pending) {
        const state=await graph.getState(cfg);
        const pause=pauseOf(state);
        if(!state.values?.request) {
          if(!record.pending || record.decisions || record.used)throw conflict('缺少导演检查点，请核对项目后发起新的任务。');
          command={...initialDirectorState(record.request),messages:record.messages,revision:record.revision??0};
        } else if(pause && pause.id===record.resume?.interrupt_id)command=new Command({resume:record.resume});
        else if(recover && !pause && state.next.length)command=null;
        else if(pendingFor(record,state.values))command=followup(state,record.pending,record.messages);
        else if(!recover)throw conflict('导演任务已不在该等待点。');
      } else command=initialDirectorState(record.request);
      do {
        if(command!==undefined)await graph.invoke(command,cfg);
        const state=await graph.getState(cfg),pause=pauseOf(state);
        const info=progress(state.values);
        command=saver.transaction(()=>{
          const row=db.read(key),pending=pendingFor(row,state.values);
          const finished={...info,resume:null,inflight:null,waiting:null,interrupt_id:null};
          if(row.status==='stopping')return write(row,{...finished,status:'cancelled',message:'已停止后续决策，已受理的业务任务可在工作台查看。'});
          // 消息可能在模型返回之后、图进入等待或结束之前到达。和写入终态一起检查，始终只有一个执行者。
          if(pending && (pause || state.values.status==='completed'))return followup(state,pending);
          if(pause)return write(row,{...finished,status:'waiting',phase:'wait_for_user',interrupt_id:pause.id,
            waiting:publicResult(pause.value),message:pause.value.kind==='plan'?info.message:publicResult(pause.value.message)});
          if(state.values.status==='running')throw Error('导演图未返回有效终态');
          write(row,{...finished,status:state.values.status,phase:'end',error:state.values.error??null});
        });
      } while(command!==undefined);
    } catch(error) {
      const issue=nodeIssue(error);
      saver.transaction(()=>{
        const row=db.read(key);
        const status=row.status==='stopping'?'cancelled':error.statusCode===409?'blocked':'failed';
        const message=publicResult(issue.message);
        write(row,{status,phase:'end',error:issue.code,message,waiting:null,resume:null,inflight:null,
          messages:dialogue({...row,status,message,waiting:null})});
      });
    } finally {
      live.delete(id);
      saver.close();
    }
  }

  return async (action,body)=>{
    const input=directorCommand(action,body);
    const sid=input.session_id;
    const ws=await workspace(sid,{readOnly:true});
    if(ws?.session_id!==sid) throw missing('找不到导演项目');
    const thread=index(sid);
    // 只读咨询也需要保存对话。独立目录防止新建运行库掩盖丢失的业务检查点。
    const root=join(ws.run_dir,'.director');
    if(action==='status') {
      const id=input.run_id??readStages(root,thread,['latest']).latest;
      if(!id) return {status:'idle',session_id:sid};
      const key=runKey(id);
      const rows=readStages(root,thread,[key,'latest']);
      return statusOf(rows[key],rows.latest===id);
    }
    const saver=new SQLiteCheckpointer(root);
    let handedOff=false;
    try {
      const db=saver.stages(thread);
      let launch=false,recover=false;
      const record=saver.transaction(()=>{
        const requestKey='request/'+input.request_id;
        const fingerprint=digest([action,input]);
        const prior=input.request_id && db.read(requestKey);
        if(prior) {
          if(prior.fingerprint!==fingerprint)throw conflict('请求 ID 已用于其他导演操作');
          return {...db.read(runKey(prior.run_id)),replayed:true};
        }
        const latest=db.read('latest');
        const current=latest && active(db.read(runKey(latest)));
        let row;
        if(action==='start') {
          if(current && !terminal(current)) throw conflict('已有导演任务，请先继续或停止当前任务。');
          const id=randomUUID();
          row={session_id:sid,run_id:id,engine:'langgraph',request:input,started_at:now(),
            decisions:0,used:0,history:[],answers:[],plan:[],message:'正在读取项目',revision:0,messages:dialogue({request:input})};
          db.write('latest',id);
        } else {
          if(!current || current.run_id!==input.run_id) throw conflict('该项目当前任务已变化');
          row=current;
          if(action==='cancel') {
            if(terminal(row)) return row;
            const status=['running','stopping'].includes(row.status)?'stopping':'cancelled';
            row={...row,status,message:'停止后续决策，已提交的任务将保留。',waiting:null,interrupt_id:null,resume:null,updated_at:now()};
            if(status==='cancelled')row=discardPending(row);
            db.write(runKey(row.run_id),row);
            return row;
          }
          if(action==='message') {
            if(input.revision!==(row.revision??0) || (row.interrupt_id??undefined)!==input.interrupt_id)
              throw conflict('对话或等待点已变化，请刷新后再发送。');
            if(!canMessage(row))throw conflict('当前无法接收新消息，请核对任务状态和剩余额度。');
            row.pending=publicResult({revision:input.revision+1,text:input.message,mode:input.mode});
            row.message_request_id=input.request_id;
            row.unapplied=null;
            if(row.status==='running') {
              db.write(requestKey,{fingerprint,run_id:row.run_id});
              db.write(runKey(row.run_id),{...row,updated_at:now()});
              return row;
            }
          } else {
            if(!['waiting','interrupted'].includes(row.status) || row.interrupt_id!==input.interrupt_id)
              throw conflict('等待点已变化，请刷新任务');
            const kind=row.waiting.kind;
            const expected=kind==='plan'?'confirm':kind==='question'?'answer':'continue';
            if(input.action!==expected)throw conflict('恢复操作与当前等待事项不匹配');
            recover=kind==='recovery';
            if(input.action==='answer')row.pending={revision:(row.revision??0)+1,text:publicResult(input.answer)};
            else if(!recover)row.resume={kind,action:input.action,interrupt_id:input.interrupt_id};
          }
        }
        row={...row,status:'running',phase:action,error:null,waiting:null,interrupt_id:null,owner,pid:process.pid,updated_at:now()};
        db.write(requestKey,{fingerprint,run_id:row.run_id});
        db.write(runKey(row.run_id),row);
        launch=true;
        return row;
      });
      if(launch) {
        live.add(record.run_id);
        handedOff=true;
        void withCostTracking(ws.run_dir,{node:'director',job:record.run_id},()=>run(saver,db,record,recover))
          .catch(()=>console.error('导演任务状态写入失败，请检查项目运行库。'));
      }
      return statusOf(record,!record.replayed || db.read('latest')===record.run_id);
    } finally {if(!handedOff)saver.close();}
  };
}
