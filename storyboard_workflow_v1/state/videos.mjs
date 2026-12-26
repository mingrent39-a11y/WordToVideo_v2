import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { buildRequest as buildV1 } from '../../seedance生成节点/seedance-node-v1/core.mjs';
import { buildRequest as buildV2 } from '../../seedance生成节点/seedance-node-v2/node.mjs';
import { currentVideoPlan } from '../seedance-plan.mjs';
import { productionVideoConfig } from '../production-review.mjs';
import { StateManager, conflict, hash } from './manager.mjs';
import { checkedVideo, storeVideo } from './video-files.mjs';
import {reviewedClips} from './video-reviews.mjs';

const settings = new WeakMap();
const scope = ws => ws.storyboard_stage?.frame_scope;
const key = (ws,id) => 'seedance/' + scope(ws) + '/' + id;
const digest = value => hash(JSON.stringify(value));

export function bindVideoSettings(ws, options) {
  // 不把运行时配置、网关地址、凭据附加到可序列化的工作台状态。
  settings.set(ws,options && {...options,config:productionVideoConfig(options.config,ws.script_stage?.script_input)});
}

function using(ws, fn) {
  if (!scope(ws) || !existsSync(join(ws.run_dir,'state.sqlite'))) throw conflict('尚未建立视频版本库');
  const store = new StateManager(ws.run_dir,ws.session_id);
  try { return fn(store); } finally { store.close(); }
}

// 把组包器的图片 URL 换成内容摘要，忽略路径、版本编号及任务 ID。
export function videoRequest(entry, stage, config) {
  if (!entry.input || entry.blocked) return null;
  const ids = [entry.shot_id];
  if (entry.mode === 'continuous') ids.push(entry.last_frame_from_shot_id);
  const frames = ids.map((id,index) => {
    const role = index ? 'last_frame' : 'first_frame';
    const frame = stage.results.find(f=>f.shot_id===id);
    if (frame?.freshness!=='fresh' || !frame.image_sha || !frame.revision_id ||
        entry[role]!==frame.first_frame_image) throw conflict('视频参考帧不属于当前发布');
    return {role,shot_id:id,sha:frame.image_sha,revision_id:frame.revision_id};
  });
  const refs = Object.fromEntries(frames.map(f=>[f.role,'sha256:'+f.sha]));
  const build = entry.input.shot_id ? buildV2 : buildV1;
  const payload = build(entry.input,config,refs);
  const prompt = payload.content.find(c=>c.type==='text').text;
  const delivery = config.transcode_delivery ? [config.delivery_pixel_resolution,config.delivery_fps] : null;
  const mode = entry.mode;
  return {frames,mode,model:payload.model,duration:payload.duration,prompt_hash:hash(prompt),
    input_fingerprint:digest([config.protocol,delivery,mode,ids,payload])};
}

export function currentRequests(ws,stage) {
  const options=settings.get(ws);
  const requests=new Map();
  if (!options || !stage?.storyboard_sheet) return requests;
  for (const entry of currentVideoPlan(stage.storyboard_sheet,options).shots) {
    try { requests.set(entry.shot_id,videoRequest(entry,stage,options.config)); }
    catch { requests.set(entry.shot_id,null); } // 本镜参数不可提交时，不能复用旧视频。
  }
  return requests;
}

function revisions(store,slot) {
  // 自动恢复只考虑实际发布过的版本。并发冲突留下的候选仍可在历史里手动查看。
  return store.all(`SELECT r.id,r.version,r.created_at,MAX(p.rowid) AS last_used
    FROM artifact_revisions r LEFT JOIN publication_members m ON m.slot_id=r.slot_id AND m.revision_id=r.id
    LEFT JOIN publications p ON p.id=m.publication_id WHERE r.slot_id=?
    GROUP BY r.id ORDER BY last_used DESC,r.version DESC`,slot);
}

// 用生成时保存的最终请求定位差异。不同的版本号可能仍对应同一张图。
function videoChanges(old,request) {
  const fields=[];
  for(const role of ['first_frame','last_frame']) {
    const before=old.frames.find(f=>f.role===role);
    const after=request.frames.find(f=>f.role===role);
    if(before?.sha!==after?.sha || before?.shot_id!==after?.shot_id) fields.push(role);
  }
  for(const field of ['mode','duration','model','prompt_hash'])
    if(old[field]!==request[field]) fields.push(field==='prompt_hash'?'prompt':field);
  return fields.length?fields:['input_fingerprint'];
}

function describe(store,rev,request) {
  const path=checkedVideo(store.root,rev.output_hash);
  const status=!path ? 'missing' : rev.data.legacy ? 'unverified' : !request ? 'pending_validation'
    : rev.data.input_fingerprint===request.input_fingerprint ? 'succeeded' : 'stale';
  return {shot_id:rev.data.shot_id,mode:rev.data.mode,task_id:rev.data.task_id,
    revision_id:rev.id,version:rev.version,video_sha:rev.output_hash,
    frame_inputs:rev.data.frames,duration_seconds:rev.data.duration,model:rev.data.model,
    input_fingerprint:rev.data.input_fingerprint,video:path?{file_path:path}:null,
    ...(status==='stale' && {changed_fields:videoChanges(rev.data,request)}),
    status,frame_invalidated:status!=='succeeded'};
}

// 先在目标首帧快照上计算，再与首帧一起发布。优先保留当前选择，其次查找最近采用的匹配版本。
export function projectManagedVideos(store,ws,stage,selections,legacy,auto=false) {
  const changes={}, restored=[];
  const rows=new Map((legacy?.results??[]).filter(r=>!r.revision_id).map(r=>[r.shot_id,r]));
  // 未接入视频的项目无需为每次首帧操作组装视频请求。
  const hasSlots=store.one("SELECT 1 FROM artifact_slots WHERE node_id='seedance' LIMIT 1");
  const requests=hasSlots ? currentRequests(ws,stage) : new Map();
  for (const {shot_id:id} of stage.storyboard_sheet.shots) {
    const slot=key(ws,id);
    const selected=selections[slot];
    const request=requests.get(id);
    let item=selected ? describe(store,store.getRevision(selected),request) : null;
    if (auto && request && item?.status!=='succeeded') {
      for (const row of revisions(store,slot)) {
        if (!row.last_used || row.id===selected) continue;
        const rev=store.getRevision(row.id);
        if (rev.data.input_fingerprint!==request.input_fingerprint) continue;
        const candidate=describe(store,rev,request);
        if (candidate.status!=='succeeded') continue;
        item=candidate;
        changes[slot]=row.id;
        break;
      }
    }
    if (!item) continue;
    const old=ws.seedance_stage?.results?.find(r=>r.shot_id===id);
    if (item.status==='succeeded' && (old?.revision_id!==item.revision_id || old.status!=='succeeded')) restored.push(id);
    rows.set(id,item);
  }
  const results=stage.storyboard_sheet.shots.map(s=>rows.get(s.shot_id)).filter(Boolean);
  const videos=results.length || legacy ? {...legacy,results,all_ready:results.length>0 && results.length===stage.storyboard_sheet.shots.length && results.every(r=>r.status==='succeeded')} : null;
  return {videos,changes,restored};
}

function update(ws,store) {
  const snapshot=store.openSnapshot();
  const {videos}=projectManagedVideos(store,ws,ws.keyframe_stage,snapshot.selections,ws.seedance_stage);
  if (ws.storyboard_stage?.board_scope) ws.storyboard_stage={...ws.storyboard_stage,publication_id:snapshot.id};
  if (ws.atlas_stage?.publication_id) ws.atlas_stage={...ws.atlas_stage,publication_id:snapshot.id};
  if (ws.art_stage?.publication_id) ws.art_stage={...ws.art_stage,publication_id:snapshot.id};
  if (ws.camera_fallback_stage?.publication_id)
    ws.camera_fallback_stage={...ws.camera_fallback_stage,publication_id:snapshot.id};
  ws.keyframe_stage={...ws.keyframe_stage,publication_id:snapshot.id};
  ws.seedance_stage=videos && {...videos,publication_id:snapshot.id};
  return ws.seedance_stage;
}

export function refreshVideoSelection(ws) {
  if (!scope(ws) || !ws.keyframe_stage) return;
  return using(ws,store=>{
    const base=store.openSnapshot();
    if (base.id!==ws.keyframe_stage.publication_id) throw conflict('项目已有新版本，请刷新');
    const {changes}=projectManagedVideos(store,ws,ws.keyframe_stage,base.selections,ws.seedance_stage,true);
    if (Object.keys(changes).length) store.publish({baseId:base.id,requestId:randomUUID(),changes});
    return update(ws,store);
  });
}

// 旧版没有保存完整的请求指纹。首次被新视频替换时保留原片供回看，不能据此猜测当前生成参数。
function archiveLegacy(store,ws,id,baseId) {
  const old=ws.seedance_stage?.results?.find(r=>r.shot_id===id);
  const path=old?.video?.file_path;
  const slot=key(ws,id);
  if (!path || old.revision_id || !existsSync(path) || store.listRevisions(slot).length) return;
  const asset=storeVideo(ws.run_dir,path);
  const frames=(old.frame_inputs??[]).map((f,i)=>({...f,role:i?'last_frame':'first_frame'}));
  const data={legacy:true,shot_id:id,task_id:old.task_id??null,mode:old.mode,frames};
  const item={slot,kind:'video_clip',entityIds:[id],outputHash:asset.sha,inputHash:digest(data),
    assets:[asset],data,dependencies:frames.filter(f=>f.sha).map(f=>({
      source:'keyframe/'+scope(ws)+'/'+f.shot_id,selector:f.role,hash:f.sha,purpose:'generation'
    }))};
  store.saveCandidates({requestId:'import/'+slot,baseId,node:'seedance',items:[item]});
}

function save(store,ws,result,request,baseId,requestId) {
  const id=result.shot_id, slot=key(ws,id);
  const selected=store.openSnapshot(baseId).selections;
  const dependencies=request.frames.map(frame=>{
    const source='keyframe/'+scope(ws)+'/'+frame.shot_id;
    if (selected[source]!==frame.revision_id || store.getRevision(frame.revision_id).output_hash!==frame.sha)
      throw conflict('首尾帧与任务基准版本不匹配');
    return {source,selector:frame.role,hash:frame.sha,revision:frame.revision_id,purpose:'generation'};
  });
  for (const [selector,value] of Object.entries({prompt:request.prompt_hash,mode:request.mode,
    duration:request.duration,model:request.model,input_fingerprint:request.input_fingerprint})) {
    dependencies.push({source:'video_request/'+id,selector,hash:selector==='prompt'||selector==='input_fingerprint'?value:digest(value),purpose:'generation'});
  }
  if(ws.storyboard_stage.board_scope) {
    const source='storyboard/'+ws.storyboard_stage.board_scope+'/shot/'+id;
    const revision=selected[source];
    if(revision) dependencies.push({source,revision,selector:'shot_spec',purpose:'generation',
      hash:digest(store.getRevision(revision).data.raw.shot_spec)});
  }
  const asset=storeVideo(ws.run_dir,result.video.file_path);
  const item={slot,kind:'video_clip',entityIds:[id],outputHash:asset.sha,inputHash:request.input_fingerprint,
    assets:[asset],dependencies,data:{...request,shot_id:id,task_id:result.task_id??null}};
  return store.saveCandidates({requestId,baseId,node:'seedance',items:[item]}).revisions;
}

// 下载后校验文件与基准帧，写入未采用候选。中断后复用同一任务的候选回执。
function videoCandidateChanges(store,ws,result,request,{baseId,requestId,taskId}) {
  if (result.status!=='succeeded' || !request || request.frames[0].shot_id!==result.shot_id)
    throw conflict('视频未成功交付或镜头不匹配');
  archiveLegacy(store,ws,result.shot_id,baseId);
  const saved=taskId && store.one("SELECT result_json FROM receipts WHERE command='save' AND request_id=?",requestId);
  const changes=saved ? JSON.parse(saved.result_json).revisions : save(store,ws,result,request,baseId,requestId);
  if(saved) {
    const id=changes[key(ws,result.shot_id)];
    if(!id || store.getRevision(id).data.input_fingerprint!==request.input_fingerprint)
      throw conflict('视频候选与当前任务不匹配');
  }
  return changes;
}

export function stageVideo(ws,result,request,options) {
  return using(ws,store=>videoCandidateChanges(store,ws,result,request,options));
}

// 同批各镜以各自完成顺序追加发布，记录的依赖始终取自提交前冻结的基准。
export function publishVideo(ws,result,request,{baseId,requestId,taskId}) {
  return using(ws,store=>{
    const changes=videoCandidateChanges(store,ws,result,request,{baseId,requestId,taskId});
    const current=currentRequests(ws,ws.keyframe_stage).get(result.shot_id);
    if (request.input_fingerprint!==current?.input_fingerprint) throw conflict('视频输入已经变化，结果已保存为候选');
    store.publish({requestId,baseId:ws.keyframe_stage.publication_id,changes,taskId});
    return update(ws,store);
  });
}

export function videoHistory(ws,id) {
  if (!scope(ws)) return {revisions:[]};
  return using(ws,store=>{
    const slot=key(ws,id), snapshot=store.openSnapshot();
    const request=currentRequests(ws,ws.keyframe_stage).get(id);
    const rows=revisions(store,slot).sort((a,b)=>b.version-a.version).map(row=>({
      ...describe(store,store.getRevision(row.id),request),created_at:row.created_at,
    }));
    const reviews=reviewedClips(store.db,ws,rows);
    return {base_id:snapshot.id,selected:snapshot.selections[slot]??null,revisions:rows.map((row,i)=>({
      ...row,review_status:row.status==='succeeded'?reviews[i].status:'stale',review_reason:reviews[i].reason,
    }))};
  });
}

export function changeVideo(ws,{base_id,request_id,shot_id,revision_id}) {
  return using(ws,store=>{
    const slot=key(ws,shot_id);
    const revision=store.getRevision(revision_id);
    if (revision.slot_id!==slot) throw conflict('视频版本与镜头不匹配');
    const request=currentRequests(ws,ws.keyframe_stage).get(shot_id);
    if (describe(store,revision,request).status!=='succeeded') throw conflict('视频文件不可用或当前生成输入不匹配');
    const receipt=store.publish({baseId:base_id,requestId:request_id,changes:{[slot]:revision_id}});
    update(ws,store);
    return {publication_id:receipt.publicationId};
  });
}
