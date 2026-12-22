import {Annotation,END,START,Send,StateGraph} from '@langchain/langgraph';

const Scenes=Annotation.Root({
  index:Annotation(),reused:Annotation(),status:Annotation(),
});

// 逐场提交成功检查点后再进入下一场。后一场修订必须基于前一场已复核的剧本。
// 未就绪的业务结果也要记录，再继续检查其余场次。抛出的请求异常直接中止调度。
export async function scheduleScenes({name,count,prepare,generate,repair,record}){
  if(!count)return;
  let context,result;
  const graph=new StateGraph(Scenes)
    .addNode('select',async({index})=>{
      context=await prepare(index);
      result=context.saved;
      return {reused:result!=null,status:result?.status??'pending'};
    })
    .addNode('generate',async({index})=>{
      result=await generate(index,context);
      return {status:result.status};
    })
    .addNode('record',async({index})=>{
      await record(index,context,result);
      return {index:index+1};
    })
    .addEdge(START,'select')
    .addConditionalEdges('select',s=>s.reused?'record':'generate',['record','generate'])
    .addConditionalEdges('record',s=>s.index<count?'select':END,['select',END]);
  if(repair){
    graph.addNode('repair',async({index})=>{
      result=await repair(index,context,result);
      return {status:result.status};
    })
      .addConditionalEdges('generate',s=>s.status==='needs_input'?'repair':'record',['repair','record'])
      .addEdge('repair','record');
  }else graph.addEdge('generate','record');
  await graph.compile({name:name+'-scenes',checkpointer:false})
    .invoke({index:0},{recursionLimit:Math.max(25,count*4+3)});
}

const Cameras=Annotation.Root({completed:Annotation({default:()=>0,reducer:(sum,n)=>sum+n})});
const Camera=Annotation.Root({index:Annotation(),feedback:Annotation()});

// 每个 Send 对应一镜。纠错沿用该镜的并发名额，全部镜头结束后再按原顺序计算转场。
export async function scheduleCameraShots({count,concurrency,run}){
  const results=new Array(count);
  const render=async({index,feedback})=>{
    const row=await run(index,feedback);
    if(row.retry!=null)return {feedback:row.retry};
    results[index]=row;
    return {feedback:null};
  };
  const shot=new StateGraph(Camera)
    .addNode('render',render)
    .addNode('correct',render)
    .addEdge(START,'render')
    .addConditionalEdges('render',s=>s.feedback!=null?'correct':END,['correct',END])
    .addEdge('correct',END)
    .compile({name:'camera-shot',checkpointer:false});
  const batch=new StateGraph(Cameras)
    .addNode('dispatch',()=>({}))
    .addNode('frame',async input=>{await shot.invoke(input);return {completed:1};})
    .addEdge(START,'dispatch')
    .addConditionalEdges('dispatch',({completed})=>{
      if(completed===count)return END;
      // LangGraph 1.8.1 的 maxConcurrency=1 只运行第一个 Send，串行模式逐镜派发。
      const length=concurrency===1?1:count-completed;
      return Array.from({length},(_,n)=>new Send('frame',{index:completed+n}));
    },['frame',END])
    .addEdge('frame','dispatch')
    .compile({name:'camera-batch',checkpointer:false});
  await batch.invoke({completed:0},{maxConcurrency:concurrency,recursionLimit:Math.max(25,count*2+3)});
  return results;
}
