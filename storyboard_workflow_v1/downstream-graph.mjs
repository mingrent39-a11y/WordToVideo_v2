import {createHash} from 'node:crypto';
import { z } from 'zod';
import { adaptNode,graphStage } from './node-result.mjs';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';

// 模型、密钥、事件处理器只存在于本次调用的闭包。并行分支写入不同字段。
const Planning = Annotation.Root({
  scriptStage: Annotation(),
  atlasStage: Annotation(),
  actions: Annotation(),
  plan: Annotation(),
  camera: Annotation(),
});
const Pipeline = Annotation.Root({
  ...Planning.spec,
  artResult: Annotation(),
  planningError: Annotation(),
  keyframes: Annotation(),
  delivery: Annotation(),
});

export async function executeDownstreamGraph(steps, options) {
  const {enableCamera,enableKeyframe,saver,threadId,checkpoint,checkBase}=options;
  const pending=new Set();
  const load=ref=>{
    if(!ref?.result_key) return ref;
    const value=checkpoint.read(ref.result_key);
    if(!value) throw Error('工作流交付引用丢失，已停止续跑');
    return value;
  };
  const reused=async(name,status)=>options.onEvent?.({type:'graph_step',node:name,
    stage:graphStage(name),status:status==='skipped'?'skipped':'done',
    reused:true,timestamp:new Date().toISOString(),duration_ms:0});
  const node=(name,channel)=>{
    const execute=adaptNode(name,channel,steps[name],options);
    const run=async state=>{
      if(!saver) return execute(state);
      checkBase?.();
      const cached=checkpoint.read('success/'+name);
      if(cached) {
        load(cached);
        await reused(name,cached.status);
        return {[channel]:cached};
      }
      const input=Object.fromEntries(Object.entries(state).map(([k,v])=>[k,load(v)]));
      const result=(await execute(input))[channel];
      const key='result/'+createHash('sha256').update(JSON.stringify(result)).digest('hex');
      checkpoint.write(key,result);
      const ref={result_key:key,status:result.status,node:name};
      if(['succeeded','skipped'].includes(result.status)) checkpoint.write('success/'+name,ref);
      return {[channel]:ref};
    };
    return async state=>{
      const task=run(state);
      pending.add(task);
      try {return await task;} finally {pending.delete(task);}
    };
  };

  // 同一 superstep 会等待所有分支。把动作、图集、分镜和机位放在同一个子图，
  // 与美术同时从剧本出发。分镜和机位只等自己的输入，首帧才汇合美术。
  const planning = new StateGraph(Planning)
    .addNode('action', node('action', 'actions'))
    .addNode('atlas', node('atlas', 'atlasStage'))
    .addNode('storyboard', node('storyboard', 'plan'))
    .addNode('crop', node('camera', 'camera'))
    .addEdge(START, 'action')
    .addEdge(START, 'atlas')
    .addEdge(['action','atlas'], 'storyboard')
    .addConditionalEdges('storyboard', () => enableCamera ? 'crop' : END, ['crop', END])
    .addEdge('crop', END)
    .compile({ name: 'shot-planning' });

  const workflow = new StateGraph(Pipeline)
    .addNode('script', node('script', 'scriptStage'))
    .addNode('art', node('art', 'artResult'))
    .addNode('shots', async state => {
      try {
        const { actions, atlasStage, plan, camera } = await planning.invoke({scriptStage:state.scriptStage});
        return { actions, atlasStage, plan, camera: camera ?? null };
      } catch (planningError) {
        // 已挂载检查点时必须让失败留在 shots 任务中，否则恢复会反复重放 join 的异常。
        if(saver) throw planningError;
        // 延迟抛错，避免调用方重试时美术分支还在写入同一目录。
        return { planningError };
      }
    })
    .addNode('join', ({ planningError }) => {
      if (planningError) throw planningError;
      return {};
    })
    .addNode('keyframe', node('keyframe', 'keyframes'))
    .addNode('publish', node('publish', 'delivery'))
    .addEdge(START, 'script')
    .addEdge('script', 'shots')
    .addEdge('script', 'art')
    .addEdge(['shots', 'art'], 'join')
    .addConditionalEdges('join', state => {
      const artReady = ['succeeded', 'skipped'].includes(state.artResult.status);
      const cameraReady = state.camera?.status === 'succeeded';
      return enableKeyframe && artReady && cameraReady ? 'keyframe' : 'publish';
    },
      ['keyframe', 'publish'])
    .addEdge('keyframe', 'publish')
    .addEdge('publish', END)
    .compile({name:'word-to-video',checkpointer:saver??undefined});

  if(!saver) {
    try {return (await workflow.invoke({atlasStage:null})).delivery.data;}
    finally {await Promise.allSettled([...pending]);}
  }
  const config={configurable:{thread_id:threadId},durability:'sync'};
  checkBase?.();
  const saved=await saver.getTuple(config);
  let input={atlasStage:null};
  if(saved) {
    const state=await workflow.getState(config);
    if(state.next.length || state.values.delivery?.status==='succeeded') {
      for(const ref of Object.values(state.values)) if(ref?.result_key) await reused(ref.node,ref.status);
      if(!state.next.length) return load(state.values.delivery).data;
      input=null;
    }
    // 已交付部分结果的图到达 END。重新调度时仅执行没有成功记录的节点。
  }
  try {
    const result=await workflow.invoke(input,config);
    checkBase?.();
    return load(result.delivery).data;
  } finally {
    await Promise.allSettled([...pending]);
  }
}

// 局部图只有一个入口和出口。范围是数据，禁止从单节点沿主图自动触发后继。
// 模型、工作区对象和 HTTP 回调只放闭包。子任务沿用项目节点自己的检查点。
const Local = Annotation.Root({target:Annotation(), receipt:Annotation()});

// 局部节点交付任务回执，实际产物由项目版本库保管。选中一场完成时全剧可以仍未就绪。
const localReceipt = z.object({
  scope:z.enum(['node','scene','shot','shots','asset']),
  job_id:z.string().min(1).optional(),
});

export async function executeLocalGraph(target, handlers, {onEvent,onNodeResult}={}) {
  const names = Object.keys(handlers);
  const graph = new StateGraph(Local);
  for (const name of names) {
    graph.addNode(name, adaptNode(name,'receipt',state=>handlers[name](state.target),
      {onEvent,onNodeResult,deliverySchema:localReceipt}));
    graph.addEdge(name, END);
  }
  graph.addConditionalEdges(START, state => state.target.node, names);
  const result = await graph.compile({name:'word-to-video-local'}).invoke({target});
  return result.receipt;
}

// 连续工作流在各节点真正开始时读取已采用版本。依赖前镜的首帧等待该镜交付，
// 复核后可能直接结束，不能提前把整条连续镜都加入生成批次。
const Increment=Annotation.Root({target:Annotation(),failure:Annotation(),done:Annotation()});
export async function executeIncrement({select,sync,execute,refresh,limit}) {
  const graph=new StateGraph(Increment)
    .addNode('select',({done})=>({target:select(done)}))
    .addNode('sync',({target})=>{sync(target);return {};})
    .addNode('generate',async({target,done})=>{
      const failure=await execute(target);
      return {failure:failure??null,done:[...done,...(target.shot_ids??[]),...(target.scene_id?[target.scene_id]:[])]};
    })
    .addNode('recheck',()=>{refresh();return {};})
    .addEdge(START,'select')
    .addConditionalEdges('select',({target})=>!target?END:target.sync?'sync':'generate',['sync','generate',END])
    .addEdge('sync',END)
    .addConditionalEdges('generate',s=>s.failure || !s.target.recheck?END:'recheck',['recheck',END])
    .addEdge('recheck','select')
    .compile({name:'incremental-selection',checkpointer:false});
  return (await graph.invoke({done:[]},{recursionLimit:Math.max(25,limit*3+6)})).failure;
}
