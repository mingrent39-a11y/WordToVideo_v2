import {Annotation,END,START,StateGraph} from '@langchain/langgraph';
import {deliverySnapshot} from './incremental-plan.mjs';
import {cachedMovie,inspectDelivery,renderMovie} from './final-video.mjs';
import {conflict} from './state/manager.mjs';
import {reviewVideos} from './video-review-graph.mjs';

const Delivery=Annotation.Root({mode:Annotation(),report:Annotation(),file_path:Annotation()});

// 检查和拼接不提交付费任务、不采用候选。图中只传交付报告，文件和运行配置留在本次调用内。
export async function executeDelivery(ws,{mode='preview',settings,delivery_id,readFile,review}) {
  if(review ? mode!=='review' || readFile : !['check','preview','export','status'].includes(mode))
    throw Object.assign(Error('未知成片操作'),{statusCode:400});
  const inspect=async()=>inspectDelivery(deliverySnapshot(ws,await settings()));
  let snapshot;
  const stale=()=>conflict('成片依据已变化，请刷新预览后重新导出');
  const revalidate=async report=>{
    const latest=await inspect();
    if(latest.report.delivery_id!==report.delivery_id || latest.report.review.review_id!==report.review.review_id ||
        mode==='export' && latest.report.approval_id!==report.approval_id) throw stale();
    return latest;
  };
  const graph=new StateGraph(Delivery)
    .addNode('inspect',async()=>{
      snapshot=await inspect();
      if(delivery_id!==undefined && delivery_id!==snapshot.report.delivery_id) throw stale();
      return {report:snapshot.report};
    })
    .addNode('video_review',async()=>{
      snapshot.report=await reviewVideos(ws,snapshot,review);
      return {report:snapshot.report};
    })
    .addNode('blocked',({report})=>{
      if(mode==='export') {
        const ids=[...report.issues.map(item=>item.shot_id),...report.review.pending_shot_ids,
          ...report.review.rejected_shot_ids].join('、');
        throw Object.assign(conflict('正式交付需要全部镜头有效且经人工审核通过，请检查'+(ids?'镜头 '+ids:'已定稿的分镜表')),{delivery:report});
      }
      return {};
    })
    .addNode('preview',async()=>({file_path:await renderMovie(snapshot,'preview')}))
    .addNode('export',async({report})=>({file_path:await renderMovie(snapshot,'export',()=>revalidate(report))}))
    .addNode('verify',async({report,file_path})=>{
      const latest=readFile?snapshot:await revalidate(report);
      if(await cachedMovie(latest,mode)!==(readFile??file_path)) throw stale();
      return {report,file_path:readFile??file_path};
    })
    .addEdge(START,'inspect')
    .addConditionalEdges('inspect',()=>readFile?'verify':mode==='status'?END:'video_review',['verify','video_review',END])
    .addConditionalEdges('video_review',({report})=>{
      if(mode==='check' || mode==='review') return END;
      if(!report.shot_ids.length || mode==='export' && !report.exportable) return 'blocked';
      return mode;
    },['blocked','preview','export',END])
    .addEdge('preview','verify').addEdge('export','verify')
    .addEdge('blocked',END).addEdge('verify',END)
    .compile({name:'video-delivery',checkpointer:false});
  const {report,file_path}=await graph.invoke({mode});
  if(['check','status'].includes(mode) && report.exportable) {
    const exported=await cachedMovie(snapshot,'export');
    if(exported) return {...report,mode,exported_file:exported};
  }
  return {...report,mode,...(file_path && {file_path,status:mode==='export'?'delivered':report.status})};
}
