import {Annotation,END,START,Send,StateGraph} from '@langchain/langgraph';

const Batch=Annotation.Root({completed:Annotation({reducer:(sum,n)=>sum+n,default:()=>0})});
const Plan=Annotation.Root({route:Annotation(),remaining:Annotation()});
const Image=Annotation.Root({index:Annotation(),selected:Annotation()});

// 规划每三批汇合一次，图片按配置持续补充并发名额。异常只在本轮已发出的任务都落盘后抛出。
async function distribute(name,count,concurrency,width,run){
  const failures=new Map();
  const graph=new StateGraph(Batch)
    .addNode('dispatch',()=>{
      if(failures.size)throw failures.get(Math.min(...failures.keys()));
      return {};
    })
    .addConditionalEdges('dispatch',({completed})=>{
      if(completed===count)return END;
      // LangGraph 1.8.1 在 maxConcurrency=1 时只执行第一个 Send。
      const length=concurrency===1?1:Math.min(width,count-completed);
      return Array.from({length},(_,n)=>new Send('asset',{index:completed+n}));
    },['asset',END])
    .addNode('asset',async({index})=>{
      if(!failures.size) {
        try{await run(index);}
        catch(error){failures.set(index,error);}
      }
      return {completed:1};
    })
    .addEdge(START,'dispatch')
    .addEdge('asset','dispatch')
    .compile({name,checkpointer:false});
  await graph.invoke({completed:0},{maxConcurrency:concurrency,recursionLimit:Math.max(25,count*2+3)});
}

// 子批次按左、右顺序完成，不能因拆批增加并发。校验失败只允许在同一批次内纠错一次。
async function planGroup(entries,attempt,split){
  const pending=[{entries}],plans=[];
  let request,step;
  const graph=new StateGraph(Plan)
    .addNode('select',()=>{
      request=pending.shift();
      return {remaining:pending.length};
    })
    .addNode('request_plan',async()=>{
      step=await attempt(request);
      return {route:step.route};
    })
    .addNode('correct',()=>{
      request=step.request;
      return {};
    })
    .addNode('split',async()=>{
      pending.unshift(...await split(request,step.issue));
      return {remaining:pending.length};
    })
    .addNode('accept',()=>{
      plans.push(step.plan);
      return {};
    })
    .addEdge(START,'select')
    .addEdge('select','request_plan')
    .addConditionalEdges('request_plan',s=>s.route,['correct','split','accept'])
    .addEdge('correct','request_plan')
    .addEdge('split','select')
    .addConditionalEdges('accept',s=>s.remaining?'select':END,['select',END])
    .compile({name:'art-plan-group',checkpointer:false});
  await graph.invoke({remaining:1},{recursionLimit:Math.max(25,entries.length*12+3)});
  return plans;
}

async function plans({batches,attempt,split}){
  const result=[];
  await distribute('art-plan',batches.length,3,3,async index=>{
    result[index]=await planGroup(batches[index],attempt,split);
  });
  return result.flat();
}

async function images(jobs,concurrency){
  const results=[];
  const image=new StateGraph(Image)
    .addNode('select',async({index})=>{
      results[index]=await jobs[index].select();
      return {selected:results[index]!=null};
    })
    .addNode('generate',async({index})=>{
      results[index]=await jobs[index].generate();
      return {};
    })
    .addNode('record',async({index})=>{
      await jobs[index].record(results[index]);
      return {};
    })
    .addEdge(START,'select')
    .addConditionalEdges('select',s=>s.selected?'record':'generate',['record','generate'])
    .addEdge('generate','record')
    .addEdge('record',END)
    .compile({name:'art-image',checkpointer:false});
  await distribute('art-images',jobs.length,concurrency,jobs.length,index=>image.invoke({index}));
}

export const artScheduler={plans,images};
