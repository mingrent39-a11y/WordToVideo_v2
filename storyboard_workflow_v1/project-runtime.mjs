import {Annotation,Command,END,START,StateGraph,interrupt} from '@langchain/langgraph';
import {SQLiteCheckpointer} from './state/checkpointer.mjs';
import {conflict} from './state/manager.mjs';
import {adoptIncrement,checkIncrementalBase,projectPlan,verifyPlan} from './incremental-plan.mjs';
import {executeDownstreamGraph} from './downstream-graph.mjs';
import {NodeFailure,nodeIssue} from '../shared/node-issue.mjs';

// 运行等待点与业务发布分开。只保留问题的类别和范围，模型配置和用户素材不进入中断载荷。
const Correction=Annotation.Root({request:Annotation(),plan_id:Annotation()});
const config=thread_id=>({configurable:{thread_id},durability:'sync'});
const paused=state=>state.tasks.flatMap(task=>task.interrupts??[])[0];
const stale=()=>conflict('人工处理记录已变化，请刷新项目后继续');

export function intervention(node,issue){
  const {code,scene_id,shot_id,location_id,asset_id}=issue;
  const kind=code==='SUBMISSION_UNKNOWN'?'verify_receipt':
    ['CONFIG_INVALID','AUTH_FAILED'].includes(code)?'configure_model':
    code==='REFRAME_REQUIRED'?'adjust_frame':
    code==='USER_INPUT_REQUIRED'?({atlas:'select_atlas',storyboard:'revise_scene',keyframe:'review_frame'}[node]??'provide_input'):null;
  if(kind)return {kind,node,code,scene_id,shot_id,location_id,asset_id};
}

function correctionGraph(saver,revalidate){
  return new StateGraph(Correction)
    .addNode('wait_for_input',({request})=>{
      const answer=interrupt(request);
      if(answer?.job_id!==request.job_id || answer?.decision!=='recheck')throw stale();
      // 付费回执由供应商核对流程处理，普通的继续按钮没有重发权限。
      if(request.items.some(i=>i.kind==='verify_receipt'))throw new NodeFailure('SUBMISSION_UNKNOWN','请求回执不明，请先核对供应商记录');
      return {};
    })
    .addNode('revalidate',()=>({plan_id:revalidate()}))
    .addEdge(START,'wait_for_input').addEdge('wait_for_input','revalidate').addEdge('revalidate',END)
    .compile({name:'project-correction',checkpointer:saver});
}

// 任务结束后外层仍可按原 HTTP 协议查询 failed/partial，图级等待点用 waiting 单独表达。
// 同一工作台任务允许人工补选后 HEAD 前进。批量运行则始终绑定原来的发布基准。
export async function runProjectGraph(context,batch,prepare){
  const {workspace:ws,job,settings}=context;
  const thread=job.thread_id??job.graph_thread;
  const saver=batch?.options.saver??new SQLiteCheckpointer(ws.run_dir);
  const checkpoint=saver.stages(thread);
  const gate=config('correction/'+(job.thread_id??job.continuation_id));
  const checkBase=batch?.options.checkBase??(()=>checkIncrementalBase(ws));
  const revalidate=()=>{
    checkBase();
    if(!batch || job.plan.base_id!==null)verifyPlan(projectPlan(ws,settings),job.plan);
    return job.plan.plan_id;
  };
  const graph=correctionGraph(saver,revalidate);
  const items=[];
  try {
    const prior=paused(await graph.getState(gate));
    if(prior || context.waiting){
      if(!prior || context.waiting && context.waiting.interrupt_id!==prior.id)throw stale();
      const request=prior.value;
      if(request.session_id!==ws.session_id || request.turn!==ws.session.turn_count ||
          request.visual!==settings.visual || !batch && request.job_id!==job.resume_from)throw stale();
      const unknown=request.items.filter(i=>i.kind==='verify_receipt');
      if(unknown.length){
        job.waiting={status:'waiting',interrupt_id:prior.id,items:request.items};
        const error=new NodeFailure('SUBMISSION_UNKNOWN','请求回执不明，请先核对供应商记录',{waiting:job.waiting});
        job.errors=unknown.map(item=>nodeIssue(error,item));
        throw error;
      }
      revalidate();
      const confirmed=await graph.invoke(new Command({resume:{decision:'recheck',job_id:request.job_id}}),gate);
      if(confirmed.plan_id!==job.plan.plan_id || confirmed.__interrupt__?.length)throw stale();
      job.resumed_interrupt=prior.id;
    }
    if(!batch)adoptIncrement(ws,settings,job.plan);
    const {steps,options}=prepare();
    const onNodeResult=result=>{
      if(result.node_id!=='publish')for(const error of result.errors){
        const item=intervention(result.node_id,error);
        if(item)items.push(item);
      }
      return options.onNodeResult?.(result);
    };
    let result,failure;
    try {
      result=await executeDownstreamGraph(steps,{...options,saver,threadId:thread,checkpoint,checkBase,onNodeResult});
    } catch(error) {failure=error;}
    if(items.length){
      const request={job_id:job.job_id,session_id:ws.session_id,turn:ws.session.turn_count,visual:settings.visual,items};
      const wait=await graph.invoke({request,plan_id:null},gate);
      const pause=wait.__interrupt__?.[0];
      if(!pause)throw Error('未能保存人工处理等待点');
      job.waiting={status:'waiting',interrupt_id:pause.id,items};
      if(result)result.waiting=job.waiting;
      if(failure instanceof Error && Object.isExtensible(failure))failure.waiting=job.waiting;
    }
    if(failure)throw failure;
    return result;
  }finally{
    if(!batch)saver.close();
  }
}
