import {createHash, randomUUID} from 'node:crypto';
import {Annotation, Command, END, START, StateGraph, interrupt} from '@langchain/langgraph';
import {SQLiteCheckpointer,readStages} from './state/checkpointer.mjs';
import {adaptNode} from './node-result.mjs';
import {pendingTasks,validateResolution} from './state/paid-tasks.mjs';

const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const conflict=message=>Object.assign(new Error(message),{statusCode:409});
const config=thread_id=>({configurable:{thread_id}});
const pauseOf=snapshot=>snapshot.tasks.flatMap(task=>task.interrupts??[])[0];
const index=(store,sid)=>store.stages('interaction/'+sid);

// 业务库保存大纲和历史。图只保存当前轮次、输入摘要和等待点，不保存模型配置。
const Outline=Annotation.Root({turn:Annotation(),stage:Annotation(),reply:Annotation()});
function outlineGraph(checkpointer,execute,options) {
  const turn=adaptNode('outline','receipt',async state=>{
    const next=await execute(state.reply);
    if(next.turn_count!==state.turn+1) throw conflict('大纲交付轮次不匹配');
    return {data:{turn:next.turn_count,stage:next.stage}};
  },options);
  return new StateGraph(Outline)
    .addNode('wait_for_outline',state=>{
      const turn=state.turn+1;
      const reply=interrupt({kind:'outline',turn,stage:state.stage});
      if(reply.turn!==turn) throw conflict('大纲轮次已变化，请刷新');
      return {reply};
    })
    .addNode('outline',async state=>{
      const {receipt}=await turn(state);
      return {...receipt.data,reply:null};
    })
    .addEdge(START,'wait_for_outline')
    .addEdge('wait_for_outline','outline')
    .addConditionalEdges('outline',s=>s.stage==='confirmed'?END:'wait_for_outline',[END,'wait_for_outline'])
    .compile({checkpointer,name:'outline-dialogue'});
}

// 历史项目和恢复到其他版本的项目从业务轮次建立等待点。正常续轮只恢复原中断。
export async function outlineInteraction({root,session,input,execute},options) {
  const store=new SQLiteCheckpointer(root);
  try {
    const sid=session.session_id, thread_id='outline/'+sid, cfg=config(thread_id);
    const turn=session.turn_count, stage=session.stage;
    const pointers=index(store,sid);
    // 恢复的是已确认版本时没有下一轮等待点。用户主动改稿时再启动新一轮。
    if(!execute && stage==='confirmed') {
      const receipt={engine:'langgraph',thread_id,turn,stage,status:'confirmed'};
      pointers.write('outline',receipt);
      return receipt;
    }
    const reply={turn:turn+1,key:digest(input??null)};
    let result;
    const graph=outlineGraph(store,async saved=>{
      if(saved.turn!==reply.turn || saved.key!==reply.key) throw conflict('大纲输入已变化');
      result=await execute();
      return result.session;
    },options);
    let state=await graph.getState(cfg);
    const matches=state.values.turn===turn && state.values.stage===stage;
    const retry=matches && state.next.includes('outline') && state.values.reply?.key===reply.key;
    if(!retry && (!matches || !pauseOf(state))) {
      await graph.invoke({turn,stage,reply:null},cfg);
      state=await graph.getState(cfg);
    }
    const describe=()=>{
      const pause=pauseOf(state);
      return {engine:'langgraph',thread_id,turn:state.values.turn,stage:state.values.stage,
        status:pause?'waiting':state.values.stage==='confirmed'?'confirmed':'interrupted',...(pause && {interrupt_id:pause.id,next_turn:pause.value.turn})};
    };
    pointers.write('outline',describe());
    if(!execute) return describe();
    await graph.invoke(retry?null:new Command({resume:reply}),cfg);
    state=await graph.getState(cfg);
    const outline_graph=describe();
    pointers.write('outline',outline_graph);
    return {...result,outline_graph};
  } finally {store.close();}
}

const Review=Annotation.Root({review:Annotation(),decision:Annotation(),receipt:Annotation()});
function reviewGraph(checkpointer,run,options) {
  return new StateGraph(Review)
    .addNode('frame_review',({review})=>{
      const answer=interrupt({kind:'frame_review',...review});
      if(answer.review_id!==review.review_id || !['approve','cancel','revise'].includes(answer.decision))
        throw conflict('审核回执无效，请重新审核');
      return {decision:answer.decision};
    })
    .addNode('seedance',adaptNode('seedance','receipt',({review})=>run(review.target),options))
    .addEdge(START,'frame_review')
    .addConditionalEdges('frame_review',s=>s.decision==='approve'?'seedance':END,['seedance',END])
    .addEdge('seedance',END)
    .compile({checkpointer,name:'review-and-generate-video'});
}

export function interactionState(ws,{includeDecision=false}={}) {
  const {outline,review,video_review:video}=readStages(ws.run_dir,'interaction/'+ws.session_id,['outline','review','video_review']);
  return {
    ...(includeDecision && review?.review_id && {frame_decision:{status:review.status,ref:digest(review.review_id)}}),
    ...(outline?.turn===ws.session.turn_count && {outline_graph:outline}),
    ...(review?.status==='waiting' && review.turn===ws.session.turn_count &&
      review.base_id===(ws.keyframe_stage?.publication_id??null) && {pending_review:review}),
    ...(video?.status==='waiting' && video.turn===ws.session.turn_count &&
      video.base_id===ws.seedance_stage?.publication_id && {pending_video_review:video}),
  };
}

const stale=()=>conflict('参考图、视频参数或审核状态已变化，请重新审核。');

// 同一项目只保留一个活动审核。替换、取消或通过后，新预览不能沿用旧批准凭证。
export async function previewReview(ws,binding,expected) {
  const store=new SQLiteCheckpointer(ws.run_dir);
  try {
    const keys=index(store,ws.session_id), prior=keys.read('review');
    const graph=reviewGraph(store);
    const fingerprint=digest(binding);
    if(prior?.status==='waiting' && prior.fingerprint===fingerprint &&
        (!expected || prior.review_id===expected)) {
      const state=await graph.getState(config(prior.thread_id));
      if(pauseOf(state)?.id===prior.interrupt_id) return prior;
    }
    if(expected) throw stale();
    const thread_id='video/'+ws.session_id+'/'+randomUUID();
    const review={thread_id,review_id:digest([thread_id,fingerprint]),fingerprint,
      target:binding.target,base_id:binding.base_id,turn:binding.turn,shot_ids:binding.shot_ids};
    const result=await graph.invoke({review},config(thread_id));
    const waiting={...review,engine:'langgraph',status:'waiting',interrupt_id:result.__interrupt__[0].id};
    if(!keys.claim('review',prior,waiting)) throw stale();
    return waiting;
  } finally {store.close();}
}

export async function resumeReview({ws,review_id,decision,binding},run,options) {
  const store=new SQLiteCheckpointer(ws.run_dir);
  try {
    const keys=index(store,ws.session_id), prior=keys.read('review');
    if(!prior || prior.status!=='waiting' || prior.review_id!==review_id ||
      (decision==='approve' && prior.fingerprint!==digest(binding))) throw stale();
    const graph=reviewGraph(store,run,options), cfg=config(prior.thread_id);
    const pause=pauseOf(await graph.getState(cfg));
    if(!pause || pause.id!==prior.interrupt_id || pause.value.review_id!==review_id ||
      !keys.claim('review',prior,{...prior,status:decision})) throw stale();
    const result=await graph.invoke(new Command({resume:{decision,review_id}}),cfg);
    return result.receipt ?? {review_id,decision:result.decision,status:'closed'};
  } finally {store.close();}
}

// 回执核对只允许结算已有任务。恢复此图没有通往提交、轮询或付费节点的边。
const Receipt=Annotation.Root({task:Annotation(),settled:Annotation()});
export async function receiptInteraction({ws,task,body,resolve}){
  const row=task??pendingTasks(ws).find(t=>t.id===body.id && t.shot_id===body.shot_id);
  if(!row || row.remote_id || !['unknown','submitting'].includes(row.status))throw conflict('该任务不可人工核对');
  if(body)validateResolution(body);
  const store=new SQLiteCheckpointer(ws.run_dir);
  try{
    const cfg=config('receipt/'+row.id);
    const graph=new StateGraph(Receipt)
      .addNode('wait_for_receipt',({task})=>{
        const answer=interrupt(task);
        if(answer.id!==task.id || answer.shot_id!==task.shot_id || answer.key!==digest(body))
          throw conflict('待核对任务已变化');
        return {};
      })
      .addNode('settle',()=>({settled:resolve()}))
      .addEdge(START,'wait_for_receipt').addEdge('wait_for_receipt','settle').addEdge('settle',END)
      .compile({name:'verify-video-receipt',checkpointer:store});
    const request={kind:'verify_receipt',node:'seedance',id:row.id,shot_id:row.shot_id};
    // 服务可能在登记提交之后、创建等待点之前退出，以付费任务表为准补建等待点。
    const pause=pauseOf(await graph.getState(cfg))??
      (await graph.invoke({task:request},cfg)).__interrupt__?.[0];
    if(!pause || body?.interrupt_id!==undefined && pause.id!==body.interrupt_id)throw conflict('核对记录已变化，请刷新');
    if(!body)return {...request,interrupt_id:pause.id};
    const result=await graph.invoke(new Command({resume:{id:row.id,shot_id:row.shot_id,key:digest(body)}}),cfg);
    return result.settled;
  }finally{store.close();}
}
