import {conflict,hash} from './manager.mjs';
import {withStore} from './runs.mjs';

const digest=value=>hash(JSON.stringify(value));
const command=ws=>'video-review/'+ws.session_id;
const invalid=message=>Object.assign(Error(message),{statusCode:400});
const text=value=>typeof value==='string' && value.trim()===value && value.length>0;
export const changed=()=>conflict('视频版本或审核进度已变化，请重新检查后再审核');

// 业务回执是唯一的审核依据。按项目隔离，复制为新项目时不能继承原项目的签收。
// 批量通过只写一条回执，既保留历次退回原因，又能原子地还原所有镜头的最新决定。
export function reviewedClips(db,ws,clips) {
  const latest=new Map();
  const pending=new Set(clips.map(c=>c.revision_id));
  if(pending.size) {
    const rows=db.prepare('SELECT request_id,result_json FROM receipts WHERE command=? ORDER BY rowid DESC');
    for(const row of rows.iterate(command(ws))) {
      const {decision,reviewed_at,target,reason,clips:reviewed}=JSON.parse(row.result_json);
      for(const clip of reviewed) {
        if(!pending.delete(clip.revision_id)) continue;
        latest.set(clip.revision_id,{...clip,request_id:row.request_id,reviewed_at,
          status:decision==='approve'?'approved':'rejected',target,reason});
      }
      if(!pending.size) break;
    }
  }
  return clips.map(clip=>{
    const row=latest.get(clip.revision_id);
    if(row && row.shot_id===clip.shot_id && row.video_sha===clip.video_sha &&
        row.input_fingerprint===clip.input_fingerprint) return row;
    const {shot_id,revision_id,video_sha,input_fingerprint}=clip;
    return {shot_id,revision_id,video_sha,input_fingerprint,status:'pending_review'};
  });
}

function project(store,ws,{clips,report}) {
  if(store && store.head!==report.base_id) throw changed();
  const items=reviewedClips(store?.db,ws,clips);
  const ids=status=>items.filter(i=>i.status===status).map(i=>i.shot_id);
  const approved_shot_ids=ids('approved'),pending_shot_ids=ids('pending_review'),rejected_shot_ids=ids('rejected');
  const exportable=report.complete && !!items.length && items.length===report.expected_shot_ids.length &&
    report.expected_shot_ids.every((id,i)=>approved_shot_ids[i]===id);
  const evidence=digest([report.delivery_id,items.map(i=>[i.revision_id,i.status,i.request_id])]);
  const review={review_id:digest([report.base_id,evidence]),items,approved_shot_ids,pending_shot_ids,rejected_shot_ids,
    status:!items.length?'unavailable':pending_shot_ids.length || rejected_shot_ids.length?'waiting':'approved'};
  return {...report,review,exportable,approval_id:exportable?evidence:null,
    status:!report.complete?report.status:exportable?'ready':rejected_shot_ids.length?'rejected':'pending_review'};
}

export function reviewedReport(ws,snapshot) {
  return snapshot.clips.length?withStore(ws,store=>project(store,ws,snapshot)):project(null,ws,snapshot);
}

// 只接受用户明确点选的镜号和版本。文件摘要、输入、时间和通过范围都由服务端确定。
export function reviewRequest(body) {
  const {request_id,review_id,interrupt_id,decision,clips,target,reason=''}=body;
  if(!text(request_id) || !text(review_id) || !['approve','reject'].includes(decision) ||
      !Array.isArray(clips) || !clips.length || !clips.every(c=>text(c?.shot_id) && text(c.revision_id)) ||
      new Set(clips.map(c=>c.shot_id)).size!==clips.length) throw invalid('请明确选择镜头及其当前版本，不可重复');
  if(decision==='reject' && (clips.length!==1 || !['video','prompt','keyframe','storyboard'].includes(target) ||
      typeof reason!=='string' || reason.length>500)) throw invalid('退回时请选择一个镜头和修改环节，说明限 500 字');
  return {request_id,review_id,interrupt_id,decision,clips:clips.map(({shot_id,revision_id})=>({shot_id,revision_id})),
    ...(decision==='reject' && {target,reason:reason.trim()})};
}

export function replayedReview(ws,request) {
  return withStore(ws,store=>{
    const old=store.one('SELECT payload_hash FROM receipts WHERE command=? AND request_id=?',command(ws),request.request_id);
    if(old && old.payload_hash!==digest(request)) throw conflict('请求 ID 已用于不同操作');
    return !!old;
  });
}

export function validateReview(review,request) {
  if(review.review_id!==request.review_id) throw changed();
  const rows=new Map(review.items.map(i=>[i.shot_id,i]));
  for(const {shot_id,revision_id} of request.clips) {
    const item=rows.get(shot_id);
    if(!item || item.revision_id!==revision_id) throw changed();
    if(request.decision==='approve' && (item.status==='approved' ||
        request.clips.length>1 && item.status!=='pending_review')) throw conflict('批量通过只接受待审核镜头，已退回的版本须单独复审');
  }
}

export function recordReview(ws,snapshot,request) {
  const {request_id,decision,target,reason}=request;
  return withStore(ws,store=>store.command(command(ws),request_id,request,()=>{
    // 与写回执共用 BEGIN IMMEDIATE，防止不同窗口、不同进程覆盖其他人的审核。
    const report=project(store,ws,snapshot);
    validateReview(report.review,request);
    const selected=new Set(request.clips.map(c=>c.shot_id));
    const clips=snapshot.clips.filter(c=>selected.has(c.shot_id));
    return {publicationId:report.base_id,decision,clips,reviewed_at:new Date().toISOString(),target,reason};
  }));
}
