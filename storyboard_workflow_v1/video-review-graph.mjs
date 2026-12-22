import {AsyncLocalStorageProviderSingleton} from '@langchain/core/singletons';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {Annotation,Command,END,START,StateGraph,interrupt} from '@langchain/langgraph';
import {SQLiteCheckpointer} from './state/checkpointer.mjs';
import {changed,recordReview,replayedReview,reviewedReport,reviewRequest,validateReview} from './state/video-reviews.mjs';

const Review=Annotation.Root({gate:Annotation(),decision:Annotation()});
const pauseOf=state=>state.tasks.flatMap(t=>t.interrupts??[])[0];
const active=new Map();

// 审核在视频批次结算后独立等待。隔离父图上下文，避免把 interrupt 冒泡到已完成的付费任务。
// 同一项目的多窗口顺序推进检查点，跨进程写入由业务库内的版本校验兜底。
export async function reviewVideos(ws,snapshot,body) {
  const prior=active.get(ws.run_dir);
  const task=AsyncLocalStorageProviderSingleton.runWithConfig({},async()=>{
    if(prior) await prior.catch(()=>{});
    return advance(ws,snapshot,body);
  });
  active.set(ws.run_dir,task);
  try {return await task;}
  finally {if(active.get(ws.run_dir)===task) active.delete(ws.run_dir);}
}

async function advance(ws,snapshot,body) {
  let report=reviewedReport(ws,snapshot);
  const request=body && reviewRequest(body);
  if(request && !report.base_id) throw changed();
  const replayed=request && replayedReview(ws,request);
  if(request && !replayed) validateReview(report.review,request);
  if(!snapshot.clips.length && !existsSync(join(ws.run_dir,'checkpoints.sqlite'))) return report;

  const saver=new SQLiteCheckpointer(ws.run_dir);
  try {
    const index=saver.stages('interaction/'+ws.session_id);
    if(!snapshot.clips.length) {
      // 文件可能在未改变发布编号的情况下丢失。仅撤下总览入口，保留原版本的决定和等待点。
      if(index.read('video_review')?.status==='waiting') index.write('video_review',{status:'unavailable'});
      return report;
    }
    const thread_id='video-review/'+ws.session_id+'/'+report.base_id+'/'+report.delivery_id;
    const config={configurable:{thread_id},durability:'sync'};
    const save=decision=>()=>{
      if(request?.decision!==decision) throw changed();
      recordReview(ws,snapshot,request);
      report=reviewedReport(ws,snapshot);
      return {decision:null};
    };
    const graph=new StateGraph(Review)
      .addNode('check_reviews',()=>{
        const {review_id,status,pending_shot_ids,rejected_shot_ids}=report.review;
        return {gate:{kind:'video_review',review_id,status,pending_shot_ids,rejected_shot_ids}};
      })
      .addNode('wait_for_video_review',({gate})=>{
        const answer=interrupt(gate);
        if(answer.review_id!==gate.review_id || answer.request_id!==request?.request_id ||
            answer.decision!==request.decision) throw changed();
        return {decision:answer.decision};
      })
      .addNode('approve_clips',save('approve'))
      .addNode('return_clip',save('reject'))
      // 已结束的审核仍可由用户主动撤回某一镜的通过，重新进入等待。
      .addConditionalEdges(START,s=>s.decision==='reject'?'return_clip':'check_reviews',['return_clip','check_reviews'])
      .addConditionalEdges('check_reviews',s=>s.gate.status==='waiting'?'wait_for_video_review':END,['wait_for_video_review',END])
      .addConditionalEdges('wait_for_video_review',s=>s.decision==='approve'?'approve_clips':'return_clip',['approve_clips','return_clip'])
      .addEdge('approve_clips','check_reviews').addEdge('return_clip','check_reviews')
      .compile({name:'video-review',checkpointer:saver});

    let pause;
    if(report.review.status==='waiting') {
      pause=pauseOf(await graph.getState(config));
      // 崩溃可能发生在事务提交和写下一次中断之间。仅从已提交的回执重建，不重放旧操作。
      if(pause?.value.review_id!==report.review.review_id)
        pause=(await graph.invoke({decision:null},config)).__interrupt__?.[0];
    }
    if(request && !replayed) {
      if(pause?.id!==request.interrupt_id || (!pause && report.review.status==='waiting')) throw changed();
      const {review_id,request_id,decision}=request;
      const input=pause?new Command({resume:{review_id,request_id,decision}}):{decision};
      pause=(await graph.invoke(input,config)).__interrupt__?.[0];
    }
    const review=report.review;
    if(review.status==='waiting' && pause?.value.review_id!==review.review_id) throw changed();
    const progress={thread_id,status:review.status,base_id:report.base_id,turn:ws.session.turn_count,
      pending_shot_ids:review.pending_shot_ids,rejected_shot_ids:review.rejected_shot_ids,
      ...(pause && {interrupt_id:pause.id})};
    index.write('video_review',progress);
    return {...report,review:{...review,...progress},...(request && {replayed})};
  } finally {saver.close();}
}
