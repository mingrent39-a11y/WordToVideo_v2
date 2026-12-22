import {Annotation,END,START,StateGraph,interrupt} from '@langchain/langgraph';
import {setTimeout as delay} from 'node:timers/promises';
import {AsyncLocalStorageProviderSingleton} from '@langchain/core/singletons';
import {decodeDecision,directorInput,directorSystem,observation,stepKey} from './director-decision.mjs';
import {dialogue,reviseDirector} from './director-dialogue.mjs';
import {publicResult} from './director-state.mjs';
import {hash} from './state/manager.mjs';
import {nodeIssue} from '../shared/node-issue.mjs';

const fields=['request','project','observations','answers','messages','revision','history','decisions','used','feedback',
  'plan','grants','message','choice','preview','result','waiting','hold','status','route','error'];
const Director=Annotation.Root(Object.fromEntries(fields.map(k=>[k,Annotation()])));
const next=(route,patch={})=>({...patch,route});
const stop=(status,message,error)=>next(END,{status,message,error,waiting:null});
const gate=(kind,message)=>next('wait_for_user',{waiting:{kind,message}});
const stale=()=>stop('blocked','项目在决策后已更新，请重新规划，未执行过期操作。','STALE_STATE');
const cancelled=()=>stop('cancelled','已停止后续决策。已提交的业务任务仍可在工作台查看。');
const limit=()=>stop('limit','已达到本次任务的调用上限，请核对已完成的步骤。','LIMIT_REACHED');
const digest=value=>hash(JSON.stringify(value));
const issueOf=error=>publicResult(nodeIssue(error));
const head=s=>s.plan[0];
function authorized(state) {
  const step=head(state);
  const editOutline=step.tool==='generate_outline' && state.project.turn_number>0;
  return state.request.mode==='execute' && !editOutline ||
    state.request.mode!=='discuss' && state.grants[0]===stepKey(step);
}
function overlaps(a,b) {
  if(!a || !b)return false;
  if(a.scope==='node' || b.scope==='node')return true;
  if(a.shot_ids)return a.shot_ids.some(id=>b.shot_ids?.includes(id));
  if(a.scene_id)return a.scene_id===b.scene_id;
  return !!a.asset_id && a.asset_id===b.asset_id && a.asset_kind===b.asset_kind;
}

export function initialDirectorState(request) {
  return {request,revision:0,messages:dialogue({request}),observations:[],answers:[],history:[],decisions:0,used:0,feedback:null,
    plan:[],grants:[],waiting:null,preview:null,result:null,status:'running',message:'正在读取项目'};
}

// 每个决策序号最多发出一次请求。只保存已校验的决策或错误摘要，中断后不猜测上次是否计费。
async function decideOnce(state,model,receipts) {
  const input=directorInput(state);
  const key='decision/'+(state.decisions+1);
  const fingerprint=digest([model.model,directorSystem,input]);
  const old=receipts.read(key);
  if(old?.fingerprint===fingerprint && old.output) return old.output;
  if(old || !receipts.claim(key,null,{fingerprint,status:'sending'}))
    return {halt:stop('blocked','上次导演推理的回执无法核对，已停止重发。','SUBMISSION_UNKNOWN')};
  let output;
  try {
    const raw=await model.complete({system:directorSystem,input});
    try {output={value:decodeDecision(raw,state.request)};}
    catch(error){output={feedback:issueOf(error).message};}
  } catch(error) {
    const issue=issueOf(error);
    output={halt:stop('failed','导演模型调用失败。'+issue.message,issue.code)};
  }
  receipts.write(key,{fingerprint,status:'received',output});
  return output;
}

function feedback(state,message) {
  return state.feedback ? stop('blocked',message,'INVALID_DECISION') :
    next('decide',{feedback:message,message:'计划未通过校验，正在重新判断',plan:[]});
}

function waitMessage(result) {
  if(result.waiting_for==='outline') return result.reply || '请在大纲页面补充信息或确认定稿。';
  return '请在工作台核对参考图并决定是否提交视频。导演不能批准或代为提交。';
}

// 等待期间可插入只读查询。只更新本次人工事项对应的那一条制作记录。
function reviewHistory(state,status) {
  if(!state.result?.waiting_for)return state.history;
  const index=state.history.findLastIndex(row=>row.status==='waiting' && row.waiting_for===state.result.waiting_for);
  return state.history.map((row,i)=>i===index?{...row,status}:row);
}

export function createDirectorGraph({model,tools,checkpointer,runId,onProgress=()=>{},pendingMessage=()=>null,isCancelled=()=>false,
  pollMs=600,waitMs=15*60*1000}) {
  const registry=new Map(tools.map(t=>[t.name,t]));
  // 各业务图拥有自己的线程和中断。保留宿主上下文，避免 LangGraph 把业务图识别成导演的内嵌子图。
  const call=(name,args)=>AsyncLocalStorageProviderSingleton.runWithConfig({},()=>registry.get(name).invoke(args));
  const receipts=checkpointer.stages('director-decisions/'+runId);
  const graph=new StateGraph(Director);
  // 业务节点不直接嵌入导演图。所有执行都经过项目绑定工具、预检以及原图的审核边界。
  function add(name,fn,routes) {
    graph.addNode(name,async state=>{
      if(isCancelled()) return cancelled();
      const pending=onProgress(name,state);
      if(pending)return next('read_project',reviseDirector(state,pending));
      return fn(state);
    });
    graph.addConditionalEdges(name,s=>s.route,[...new Set([...routes,'read_project',END])]);
  }

  add('read_project',async state=>{
    const project=await call('get_project_state',{});
    // 人工等待期间也可以只读追问。回答后回到同一项业务审核，不能把聊天当作通过。
    function waitFor(kind,message) {
      if(state.request.mode==='discuss' && state.messages?.at(-1)?.role==='user' &&
          state.decisions<state.request.max_decisions)
        return next('decide',{project,hold:{kind,message},waiting:null,feedback:null,observations:[]});
      return gate(kind,message);
    }
    if((state.request.mode!=='discuss' || state.result?.waiting_for) && project.jobs.some(j=>j.status==='running'))
      return waitFor('busy','项目仍有任务在运行，请等任务结束后继续。');
    if(state.result?.waiting_for==='outline' && project.outline.stage!=='confirmed')
      return waitFor('outline','请在工作台完成大纲对话并确认定稿，再继续制作。');
    if(state.result?.waiting_for==='frame_review') {
      const ids=state.result.shots.map(row=>row.shot_id);
      const approval=project.video.frame_decision;
      const blocked=message=>({...stop('blocked',message,'HUMAN_REVIEW'),history:reviewHistory(state,'blocked')});
      if(!approval || approval.ref!==state.result.review_ref)
        return blocked('原预审已失效或已被替换，请核对工作台。');
      if(ids.some(id=>project.video.awaiting_confirmation.includes(id))) return waitFor('frame_review',waitMessage(state.result));
      if(approval.status!=='approve')
        return blocked('本次预审未通过，已停止后续执行。');
      if(approval.job_status!=='completed')
        return blocked('无法确认本次视频任务已完成，请在工作台核对任务和片段版本。');
      if(ids.some(id=>project.video.pending_shot_ids?.includes(id)))
        return waitFor('video_review','生成的视频需要你逐镜审核。请在工作台处理后再继续。');
      if(ids.some(id=>!project.video.approved_shot_ids.includes(id))) {
        return blocked('请先在工作台检查视频任务及逐镜审核结果。导演不会代替用户提交或签收。');
      }
    }
    const history=reviewHistory(state,'approved');
    return next('decide',{project,history,waiting:null,hold:null,observations:[],feedback:null,preview:null,result:null});
  },['decide','wait_for_user']);

  add('decide',async state=>{
    if(state.decisions>=state.request.max_decisions) return limit();
    const {value,feedback:invalid,halt}=await decideOnce(state,model,receipts);
    const decisions=state.decisions+1;
    if(isCancelled()) return {...cancelled(),decisions};
    if(halt) return {...halt,decisions};
    const pending=pendingMessage(state);
    if(pending)return next('read_project',{...reviseDirector(state,pending),decisions});
    if(invalid) return {...feedback(state,invalid),decisions};
    if(value.action==='finish') {
      if(state.hold)return {...gate(state.hold.kind,value.message+'\n\n'+state.hold.message),hold:null,decisions,plan:[]};
      return {...stop('completed',value.message),decisions,plan:[]};
    }
    if(value.action==='ask') {
      if(decisions>=state.request.max_decisions)return {...limit(),decisions,plan:[]};
      return {...gate('question',value.message),decisions,message:value.message,plan:[]};
    }
    if(value.action==='inspect') return next('inspect',{decisions,choice:value,message:value.purpose});
    if(state.used>=state.request.max_steps) return {...limit(),decisions};
    if(value.steps.length>state.request.max_steps-state.used)
      return {...feedback(state,'计划超过剩余业务步骤，请缩短当前计划。'),decisions};
    return next('preflight',{decisions,plan:value.steps,message:value.message,preview:null});
  },['decide','inspect','preflight','wait_for_user']);

  add('inspect',async state=>{
    const {tool,args,purpose}=state.choice;
    const signature=digest([tool,args]);
    if(state.observations.some(o=>o.signature===signature))
      return feedback(state,'已经读取这项资料，请使用现有结果或选择其他范围。');
    let value;
    try {value=await call(tool,args);}
    catch(error) {
      if([400,404].includes(error.statusCode))return feedback(state,issueOf(error).message);
      throw error;
    }
    if(value.state_id && value.state_id!==state.project.state_id) return stale();
    const row={signature,tool,args,data:observation(value)};
    return next('decide',{observations:[...state.observations.slice(-2),row],feedback:null,
      history:[...state.history,{tool,args,purpose,status:'read'}]});
  },['decide']);

  add('preflight',async state=>{
    const step=head(state);
    const thisTurn=state.history.filter(row=>(row.revision??0)===(state.revision??0));
    if(thisTurn.some(item=>item.step_id===stepKey(step)))
      return stop('blocked','该步骤已处理，已阻止对同一目标重复调用。','REPEATED_STEP');
    let check;
    try {check=await call(step.tool,{...step.args,mode:'preview',state_id:state.project.state_id});}
    catch(error) {
      if(error.statusCode===400) return feedback(state,issueOf(error).message);
      if(error.statusCode===409) return stale();
      throw error;
    }
    if(check.state_id!==state.project.state_id) return stale();
    const preview={target:check.target,decision:check.decision,reason:check.reason,total:check.total,revision:state.revision??0};
    if(check.decision==='blocked' && check.waiting_for==='outline' && state.project.turn_number)
      return {...gate('outline',check.reason),preview,result:{waiting_for:'outline'}};
    if(check.decision==='blocked' && check.can_replan)
      return {...feedback(state,step.tool+' 无法执行。'+check.reason),preview};
    if(check.decision==='blocked') return {...stop('blocked',check.reason,'TOOL_BLOCKED'),preview};
    if(check.decision==='reuse') return next('observe',{preview,result:{status:'skipped',target:check.target},
      grants:state.grants[0]===stepKey(step)?state.grants.slice(1):state.grants});
    if(!['run','review'].includes(check.decision)) return stop('blocked','工具预检无有效结论。','INVALID_PREVIEW');
    if(thisTurn.some(row=>row.tool===step.tool && ['completed','approved'].includes(row.status)
        && overlaps(row.target,preview.target)))
      return stop('blocked','本次任务已处理部分目标，已阻止再次提交重叠范围。','REPEATED_STEP');
    if(state.request.mode==='discuss') return stop('blocked','讨论模式不调用制作工具。','READ_ONLY');
    if(!authorized(state))
      return {...gate('plan','请核对本段计划、目标范围和预计执行的节点。'),preview};
    return next('execute',{preview});
  },['decide','observe','wait_for_user','execute']);

  add('wait_for_user',state=>{
    const answer=interrupt(state.waiting);
    const kind=state.waiting.kind;
    if(answer.kind!==kind) return stale();
    if(answer.action==='message') {
      const pending=pendingMessage(state);
      if(!pending)return stale();
      return next(kind==='job'?'wait_for_job':'read_project',reviseDirector(state,pending));
    }
    if(kind==='plan') {
      if(answer.action!=='confirm')return stale();
      return next('execute',{grants:state.plan.map(stepKey),waiting:null,
        messages:[...dialogue(state),{role:'user',kind:'confirm',text:'确认执行本段计划'}]});
    }
    if(kind==='question') {
      if(answer.action!=='answer' || !answer.answer) return stale();
      return next('read_project',reviseDirector(state,{text:answer.answer,revision:(state.revision??0)+1}));
    }
    if(answer.action!=='continue') return stale();
    return next(kind==='job'?'wait_for_job':'read_project',{messages:dialogue(state),waiting:null,grants:[]});
  },['execute','read_project','wait_for_job']);

  add('execute',async state=>{
    const step=head(state);
    if(state.used>=state.request.max_steps) return limit();
    if(!['run','review'].includes(state.preview?.decision) || !authorized(state))
      return stop('blocked','缺少有效的执行授权。','NOT_AUTHORIZED');
    // 宿主注入幂等号和预检版本。中断在工具返回与图落盘之间时，原请求只查回执。
    const request_id='agent-'+runId+'-'+state.decisions;
    const result=await call(step.tool,{...step.args,mode:'execute',request_id,state_id:state.project.state_id});
    return next(result.status==='running'?'wait_for_job':'observe',{
      used:state.used+1,result,grants:state.grants.slice(1),feedback:null,
    });
  },['wait_for_job','observe']);

  add('wait_for_job',async state=>{
    const {job_id}=state.result;
    if(!job_id) return stop('blocked','没有可核对的任务号。','JOB_UNKNOWN');
    const deadline=Date.now()+waitMs;
    while(!isCancelled()) {
      const result=await call('get_job_status',{job_id});
      if(result.job_id!==job_id) return stop('blocked','业务任务不匹配。','JOB_UNKNOWN');
      if(result.status!=='running') return next('observe',{result});
      if(Date.now()>=deadline)return gate('job','业务任务仍在运行，稍后继续查询本次任务。');
      await delay(pollMs);
    }
    return cancelled();
  },['observe','wait_for_user']);

  add('observe',state=>{
    const step=head(state),{status,job_id,error,waiting_for,target}=state.result;
    // 长任务等待期间可能已经收到下一轮反馈，应按原预检轮次归档。
    const row={step_id:stepKey(step),revision:state.preview.revision??0,tool:step.tool,purpose:step.purpose,target:target??state.preview.target,
      job_id,status,error,waiting_for};
    const patch={history:[...state.history,row],plan:state.plan.slice(1)};
    if(status==='waiting' && ['outline','frame_review'].includes(waiting_for))
      return {...patch,...gate(waiting_for,waitMessage(state.result))};
    if(!['completed','skipped'].includes(status))
      return {...patch,...stop(status==='failed'?'failed':'blocked',error || '业务步骤未完成，请在工作台核对。','TOOL_INCOMPLETE')};
    return next('read_project',patch);
  },['wait_for_user','read_project']);
  return graph.addEdge(START,'read_project').compile({name:'director-agent',checkpointer});
}
