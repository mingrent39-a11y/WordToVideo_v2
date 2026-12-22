import {Annotation, END, START, Send, StateGraph} from '@langchain/langgraph';
import {failureResult, blockedMessage, summarize} from '../seedance生成节点/seedance-node-v1/sequence.mjs';
import {recordWorkflowNodeIssues} from '../shared/agent-error-log.mjs';
import {nodeIssue} from '../shared/node-issue.mjs';

const Batch=Annotation.Root({
  order:Annotation(),delivery:Annotation(),
  outcomes:Annotation({default:()=>[],reducer:(rows,next)=>rows.concat(next)}),
  delivered:Annotation({default:()=>0,reducer:(total,count)=>total+count}),
});
const Shot=Annotation.Root({index:Annotation(),status:Annotation()});

export function videoConcurrency(value=process.env.SEEDANCE_CONCURRENT_TASKS) {
  const parsed=Number(value);
  return Number.isSafeInteger(parsed) && parsed>0 ? Math.min(8,parsed) : 4;
}

// 每镜的付费回执以 external_tasks 为准。普通检查点无法覆盖 POST 与收到响应之间的窗口。
// 下载地址、字节流和带密钥的客户端只留在本次执行中，图通道只传镜头序号和状态。
export async function executeVideoShots({plan,makeNode,onShot,validate,logContext,onPhase,checkDelivery,concurrency}) {
  const limit=videoConcurrency(concurrency);
  const items=plan.shots.map(entry=>({entry}));
  const update=(item,phase,result)=>{
    item.result=result;
    onPhase?.(item.entry.shot_id,phase,result.status);
    return {status:result.status};
  };
  const submit=async item=>{
    const {entry}=item;
    if(entry.blocked || !entry.input) {
      return update(item,'blocked',{status:'blocked',error:{code:'SHOT_NOT_GENERATABLE',
        message:blockedMessage(entry),stage:'plan',details:null}});
    }
    try {
      await onShot({phase:'start',entry});
      const {node,remoteId}=await makeNode(entry);
      item.node=node;
      if(!node.submit) return update(item,'reuse',await node.run(entry.input));
      if(remoteId) return update(item,'resume',{status:'submitted',task_id:remoteId});
      update(item,'submit',await node.submit(entry.input));
    } catch(error) {update(item,'submit',failureResult(error));}
  };
  const phase=(name,execute)=>async({index})=>{
    const item=items[index];
    try {return update(item,name,await execute(item));}
    catch(error) {return update(item,name,{status:'failed',task_id:item.result.task_id,
      error:nodeIssue(error,{shot_id:item.entry.shot_id,retryable:false})});}
  };
  const shot=new StateGraph(Shot)
    .addNode('poll',phase('poll',item=>item.node.poll(item.result.task_id)))
    .addNode('download',phase('download',item=>item.node.deliver(item.result.task_id,item.result.content)))
    .addNode('validate',phase('validate',async item=>{
      await validate({...item.result,shot_id:item.entry.shot_id});
      return item.result;
    }))
    .addNode('publish',async({index})=>{
      const {entry,result}=items[index];
      const row={shot_id:entry.shot_id,mode:entry.mode,status:result.status,
        video:result.video??null,task_id:result.task_id??null,error:result.error??null};
      try {await onShot({phase:'done',entry,result:row});}
      catch(error){
        row.status='failed';
        row.error=nodeIssue(error,{shot_id:entry.shot_id,retryable:false});
      }
      recordWorkflowNodeIssues('seedance','视频序列逐镜执行',row,logContext);
      return update(items[index],'publish',row);
    })
    .addConditionalEdges(START,s=>s.status==='submitted'?'poll':'publish',['poll','publish'])
    .addConditionalEdges('poll',s=>s.status==='generated'?'download':'publish',['download','publish'])
    .addConditionalEdges('download',s=>s.status==='succeeded'?'validate':'publish',['validate','publish'])
    .addEdge('validate','publish').addEdge('publish',END)
    .compile({name:'video-shot',checkpointer:false});

  // 提交和查询分别限流。串行时一次只发一个 Send，避免遗漏后续镜头。
  const dispatch=({order,outcomes,delivered})=>{
    if(outcomes.length<order.length){
      const start=outcomes.length;
      return order.slice(start,limit===1?start+1:undefined).map(index=>new Send('submit',{index}));
    }
    if(delivered<outcomes.length)
      return outcomes.slice(delivered,limit===1?delivered+1:undefined).map(input=>new Send('deliver',input));
    return 'check_delivery';
  };
  const batch=new StateGraph(Batch)
    .addEdge(START,'join')
    .addNode('submit',async({index})=>{
      await submit(items[index]);
      return {outcomes:[{index,status:items[index].result.status}]};
    })
    .addNode('join',()=>({}))
    .addEdge('submit','join')
    .addConditionalEdges('join',dispatch,['submit','deliver','check_delivery'])
    .addNode('deliver',async input=>{await shot.invoke(input);return {delivered:1};})
    .addNode('check_delivery',async()=>{
      if(!checkDelivery) return {};
      // 拼接工具异常不能令已付费并发布的视频任务失败或重发。
      try {return {delivery:await checkDelivery()};}
      catch(error) {return {delivery:{status:'blocked',complete:false,error:error.message}};}
    })
    .addEdge('deliver','join').addEdge('check_delivery',END)
    .compile({name:'video-batch',checkpointer:false});
  const {delivery}=await batch.invoke({order:items.map((_,i)=>i)},
    {maxConcurrency:limit,recursionLimit:Math.max(25,items.length*4+5)});
  const shots=items.map(item=>item.result);
  return {...summarize(shots,{dryRun:false}),shots,delivery};
}
