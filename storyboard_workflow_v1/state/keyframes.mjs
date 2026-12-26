import { isDeepStrictEqual as equal } from 'node:util';
import { scriptSlot, saveScript, resolveScript, rebuildScript, masterOf, listScripts, editScript, scriptHistorySources,
  reconcileActions, reconcileArt, reconcileAtlas, reconcileBoard } from './scripts.mjs';
import { actionDiff, actionManifest, actionPrefix, actionScope, editActions, listActions, resolveActions,
  saveActions, syncActionShots, validateActions } from './actions.mjs';
import { boardHistory, boardManifest, boardPrefix, boardScope, editBoard, incoming, materialize,
  resolveBoard, saveBoard, shotSlot, splitBoard } from './storyboards.mjs';
import { atlasManifest, atlasPrefix, atlasScope, atlasSlot, candidateView, layoutHash, readyAtlas,
  recordAtlas, manifestItem, resolveAtlas, viewOf, retainLocations, boardAtlasChange } from './atlas.mjs';
import { artGroup, artInputs, artPrefix, artScope, artSlot, recordArt, resolveArt } from './art.mjs';
import { bindVideoSettings, projectManagedVideos } from './videos.mjs';
import { imageType, readImage, portable, local } from './images.mjs';
import { cameraSlot, cameraContext, recordCameras, resolveCameras } from './cameras.mjs';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join, relative, sep } from 'node:path';
import { deliveredFrame, frameFields } from '../../keyframe_node_v1/handoff.mjs';
import { previousFrameContext } from '../../keyframe_node_v1/quality.mjs';
import {renderFrameConstraints} from '../../shared/scene-guards.mjs';
import { atlasMedia, attachVisualResults } from '../visual-stages.mjs';
import { assembleStoryboardSheet, renderStoryboardMarkdown } from '../storyboard-sheet.mjs';
import { StateManager, checkPublicationBase, conflict, hash, objectPath, storeObject } from './manager.mjs';

const scope = ws => ws.storyboard_stage?.frame_scope;
const prefix = ws => 'keyframe/' + scope(ws) + '/';
const slot = (ws,id) => prefix(ws) + id;
const sheet = ws => ws.storyboard_stage.storyboard_sheet;
const successful = stage => (stage?.results ?? []).filter(f=>deliveredFrame(f,f.shot_id));
function using(ws,fn,initialize=false) {
  if (!initialize && !existsSync(join(ws.run_dir,'state.sqlite'))) throw Error('缺少项目 state.sqlite');
  const store = new StateManager(ws.run_dir,ws.session_id);
  try { return fn(store); } finally { store.close(); }
}
function recordFrames(store,ws,frames,baseId,requestId,model,base=store.openSnapshot(baseId),pending=false) {
  const images=new Map(frames.map(frame=>{
    const data=readImage(ws.run_dir,pending?frame.candidate_image:deliveredFrame(frame,frame.shot_id));
    return [frame.shot_id,storeObject(store.root,data,imageType(data))];
  }));
  const art=artInputs(ws);
  const items=frames.map(frame=>{
    const id=frame.shot_id, image=images.get(id);
    const metadata=portable(frame,ws.run_dir);
    for (const key of ['reference_frames','first_frame_image','first_frame','revision_id','freshness','continuity_reference_image']) delete metadata[key];
    const dependencies=[];
    delete metadata.frame_references;
    delete metadata.image_sha;
    const add=(source,selector,digest,mode='current')=>{
      const revision=base.selections[source];
      dependencies.push({source,selector,hash:digest,mode,purpose:'generation',...(revision && store.one(
        'SELECT 1 FROM artifact_revisions WHERE id=? AND output_hash=?',revision,digest) && {revision})});
    };
    const artKey=(role,id)=>base.selections[artSlot(ws,role,id)] ? artSlot(ws,role,id) : 'art_asset/'+role+'/'+id;
    const references=frame.frame_references ?? frame.prompt_fields?.reference_roles ?? [];
    for (const {role,id:assetId,subject,image:path} of references) {
      if(!artGroup(role)) continue;
      const source=artKey(role,assetId??subject);
      const file=path??art.get(source)?.image;
      if (typeof file==='string' && existsSync(file)) {
        const selector=relative(ws.run_dir,file);
        if (!selector.startsWith('..'+sep)) add(source,base.selections[source]?'image':selector,hash(readImage(ws.run_dir,file)));
      }
    }
    for (const {role,id,selector,value} of frame.art_fields??[]) {
      const source=artKey(role,id);
      dependencies.push({source,selector,hash:hash(JSON.stringify(value)),revision:base.selections[source],purpose:'generation'});
    }
    delete metadata.art_fields;
    const ref=frame.continuity_reference_shot_id || frame.edit_reference?.shot_id;
    if (ref && ref!==id) {
      const path=frame.continuity_reference_image || frame.reference_source_image;
      const source=slot(ws,ref);
      const digest=path && existsSync(path) ? hash(readImage(ws.run_dir,path)) :
        images.get(ref)?.sha ?? store.one('SELECT output_hash FROM artifact_revisions WHERE id=?',base.selections[source]??null)?.output_hash;
      add(source,'image',digest ?? 'missing');
    }
    delete metadata.reference_source_image;
    if (frame.edit_reference?.mode==='repair' && frame.repair_source!=='candidate' && base.selections[slot(ws,id)]) {
      add(slot(ws,id),'image',store.getRevision(base.selections[slot(ws,id)]).output_hash,'pinned');
    }
    const shot=sheet(ws).shots.find(s=>s.shot_id===id);
    if(!shot) throw conflict('镜头不属于当前分镜');
    const board=shotSlot(ws,id);
    const field=(selector,value)=>dependencies.push({source:board,selector,revision:base.selections[board],
      hash:hash(JSON.stringify(value??null)),purpose:'generation'});
    field('first_frame',shot.first_frame);
    if(shot.frame_constraints)field('frame_constraints',shot.frame_constraints);
    // Prior deliveries only recorded frame_constraints. Add renderer-specific
    // dependencies to new frames without silently invalidating old approvals.
    if(shot.fixed_framing || shot.frame_text_exclusions?.length)field('render_constraints',renderFrameConstraints(shot));
    field('incoming',incoming(sheet(ws).shots,id,frame));
    if(frame.quality_review?.previous_shot_id){
      const prev=sheet(ws).shots.find(s=>s.shot_id===frame.quality_review.previous_shot_id);
      if(!prev)throw conflict('审核使用的前镜已变化');
      const source=shotSlot(ws,prev.shot_id);
      dependencies.push({source,selector:'previous_frame_context',revision:base.selections[source],
        hash:hash(JSON.stringify(previousFrameContext(prev))),purpose:'generation'});
    }
    const cast=shot.video_spec?.characters??shot.shot_spec?.shot?.characters??[];
    for(const actor of shot.first_frame?.characters??[]) {
      const name=actor.id??actor.name;
      if(name && !ws.art_stage?.downstream_bindings?.character_images?.[name]?.appearance)
        field('appearance/'+name,cast.find(c=>c.id===name)?.appearance);
    }
    const camera=ws.camera_fallback_stage?.results?.find(c=>c.shot_id===id);
    if(camera?.camera_base_image && existsSync(camera.camera_base_image)) {
      const source=cameraSlot(ws,id);
      add(source,'camera_base_image',hash(readImage(ws.run_dir,camera.camera_base_image)));
      dependencies.push({source,selector:'framing',hash:cameraContext(camera),revision:base.selections[source],purpose:'generation'});
    }
    const assets=[{...image,role:'image'}];
    // Compare the same pixels after reload, project copy, or cleanup of temporary render files.
    // Only the selected candidate is a publishable revision. Other attempts are evidence.
    for(const [index,attempt] of (frame.quality_review?.attempts??[]).entries()){
      const stored=metadata.quality_review.attempts[index];
      let asset=image;
      if(attempt.index!==frame.quality_review.selected){
        if(!attempt.image || !existsSync(attempt.image)){stored.image=null;continue;}
        const bytes=readImage(ws.run_dir,attempt.image);
        if(attempt.image_sha && hash(bytes)!==attempt.image_sha){stored.image=null;continue;}
        asset=storeObject(store.root,bytes,imageType(bytes));
        assets.push({...asset,role:'quality_candidate'});
      }else if(attempt.image_sha && image.sha!==attempt.image_sha){
        throw conflict('首帧图片与送审内容不一致，已停止采用');
      }
      stored.image='project:/'+relative(ws.run_dir,objectPath(ws.run_dir,asset.sha,asset.type));
      stored.image_sha=asset.sha;
    }
    if (frame.camera_override?.camera_base_image) {
      const view=viewOf(ws.atlas_stage,frame.camera_override.meta?.reference_view_id);
      if(view) {
        add(view.slot,'image',view.image_sha);
        metadata.camera_override.meta.source_image='project:/'+relative(ws.run_dir,view.image);
      }
      const path=frame.camera_override.camera_base_image;
      const bytes=readImage(ws.run_dir,path);
      const override=storeObject(store.root,bytes,imageType(bytes));
      metadata.camera_override.camera_base_image='project:/'+relative(ws.run_dir,objectPath(ws.run_dir,override.sha,override.type));
      metadata.camera_override.camera_image={file_path:metadata.camera_override.camera_base_image};
      metadata.camera_override.image_sha=override.sha;
      assets.push({...override,role:'camera_override'});
    }
    const inputs=dependencies.map(({source,hash,mode})=>[source,hash,mode]);
    const inputHash=hash(JSON.stringify([inputs,model,frame.used_route,frame.image_size,frame.prompt_fields]));
    return {slot:slot(ws,id),kind:'keyframe_image',entityIds:[id],outputHash:image.sha,inputHash,
      data:{metadata,image:image.sha,type:image.type,model:model??null,input_fingerprint:inputHash},
      assets,dependencies};
  });
  return store.saveCandidates({requestId,baseId,node:'keyframe',items}).revisions;
}

function resolveFrames(store,ws,selections,previous,affected,changes) {
  const rows=new Map(), resolved=new Map(), visiting=new Set();
  const fileHashes=new Map();
  function fileDigest(file) {
    if(!file || !existsSync(file)) return null;
    if(!fileHashes.has(file)) fileHashes.set(file,hash(readImage(ws.run_dir,file)));
    return fileHashes.get(file);
  }
  for (const shot of sheet(ws).shots) {
    const key=slot(ws,shot.shot_id);
    if(selections[key]) rows.set(key,store.getRevision(selections[key]));
  }
  const art=artInputs(ws);
  const cameras=new Map((ws.camera_fallback_stage?.results??[]).map(c=>[c.shot_id,c]));
  function resolve(key) {
    if(resolved.has(key)) return resolved.get(key);
    const rev=rows.get(key);
    if(!rev || visiting.has(key)) return null;
    visiting.add(key);
    let frame=evaluate(rev);
    if (rev.dependencies.some(d=>d.mode==='current' && affected.has(d.source_key))) affected.add(key);
    const requested=ws.storyboard_stage.keyframe_routes?.[frame.shot_id]??'auto';
    if (affected.has(key) && (frame.freshness!=='fresh' || (frame.requested_route??'auto')!==requested)) {
      // 未采用的候选不参与回滚。按最后一次使用顺序尝试，逐项复核首帧依赖。
      for (const row of store.publishedRevisions(key)) {
        if (row.id===rev.id) continue;
        const alternative=store.getRevision(row.id);
        const metadata=alternative.data.metadata;
        if ((metadata.requested_route??'auto')!==requested) continue;
        if (!alternative.dependencies.some(d=>d.source_key.startsWith('camera_setup/'))) continue;
        const candidate=evaluate(alternative);
        if (candidate.freshness!=='fresh') continue;
        changes[key]=alternative.id;
        frame=candidate;
        break;
      }
    }
    visiting.delete(key);
    resolved.set(key,frame);
    return frame;
  }
  function evaluate(rev) {
    const {metadata,image,type}=rev.data;
    const path=objectPath(ws.run_dir,image,type);
    const frame={...local(metadata,ws.run_dir),...frameFields(path),revision_id:rev.id,image_sha:image,freshness:'fresh'};
    // Only selections enter this projection. Pending revisions are never auto-published or
    // pulled from unpublished history. Explicit adoption is checked in changeFrames.
    if(frame.quality_review?.status==='needs_review') {
      frame.quality_review={...frame.quality_review,status:'manual_pass'};
      frame.status='succeeded';
      for(const key of ['candidate_image','stage','error','issue'])delete frame[key];
    }
    try {
      store.readObject(image);
      if(frame.camera_override?.image_sha) store.readObject(frame.camera_override.image_sha);
    }
    catch { frame.freshness='missing'; frame.issue='首帧文件已丢失或损坏'; }
    const shot=sheet(ws).shots.find(s=>s.shot_id===frame.shot_id);
    if(frame.freshness==='fresh' && shot?.frame_constraints &&
        !rev.dependencies.some(d=>d.selector==='frame_constraints')) {
      frame.freshness='stale';
      frame.issue='本镜新增了首帧画面限制，请重新生成';
    }
    if(frame.freshness==='fresh' && ws.storyboard_stage.pending_script?.[shot?.scene_id]) {
      frame.freshness='stale';
      frame.issue='剧本已更新，请先更新本场分镜';
    }
    if(frame.freshness==='fresh' && frame.continuity_reference_shot_id &&
        !rev.dependencies.some(d=>d.selector==='incoming')) {
      const shots=sheet(ws).shots;
      const prev=shots[shots.findIndex(s=>s.shot_id===frame.shot_id)-1];
      if(prev?.shot_id!==frame.continuity_reference_shot_id) {
        frame.status=frame.freshness='stale';
        frame.issue='连续参考镜头的顺序已变化';
      }
    }
    for(const dep of rev.dependencies) {
      if(dep.mode!=='current') continue;
      if(!dep.source_key.startsWith('keyframe/')) {
        let actual;
        if(dep.source_key.startsWith('storyboard/')) {
          const cast=shot?.video_spec?.characters??shot?.shot_spec?.shot?.characters??[];
          const prev=dep.selector==='previous_frame_context' && sheet(ws).shots.find(s=>s.shot_id===frame.quality_review?.previous_shot_id);
          const value=dep.selector==='previous_frame_context' ? prev && previousFrameContext(prev)
            : dep.selector==='incoming' ? incoming(sheet(ws).shots,frame.shot_id,frame)
            : dep.selector==='frame_constraints' ? shot?.frame_constraints
            : dep.selector==='render_constraints' ? shot && renderFrameConstraints(shot)
            : dep.selector.startsWith('appearance/') ? cast.find(c=>c.id===dep.selector.slice(11))?.appearance
            : shot?.first_frame;
          actual=hash(JSON.stringify(value??null));
        } else if(dep.source_key.startsWith('camera_setup/')) {
          const camera=cameras.get(frame.shot_id);
          const legacy=dep.source_key==='camera_setup/'+frame.shot_id;
          actual=camera?.status!=='succeeded' ? null : dep.selector==='framing' ? cameraContext(camera)
            : legacy && frame.camera_override ? fileDigest(frame.camera_override.camera_base_image)
            : camera.image_sha ?? fileDigest(camera.camera_base_image);
        } else if(dep.source_key.startsWith('scene_atlas/')) {
          const view=ws.atlas_stage?.view_versions?.find(v=>v.slot===dep.source_key);
          actual=view?.status==='succeeded' ? view.image_sha : null;
        } else if(dep.source_key.startsWith('art_asset/')) {
          const asset=art.get(dep.source_key);
          if (dep.selector==='fixed_appearance' || dep.selector==='name') {
            actual=hash(JSON.stringify(asset?.[dep.selector]??null));
          } else if (asset?.revision_id || dep.selector==='image') {
            actual=asset?.status==='succeeded' ? asset.image_sha??fileDigest(asset.image) : null;
          } else actual=fileDigest(join(ws.run_dir,dep.selector));
        }
        if(actual!==undefined && actual!==dep.value_hash && frame.freshness==='fresh') {
          frame.freshness='stale';
          frame.issue='生成依据已变化：'+dep.source_key;
          frame.changed_dependency={source:dep.source_key,selector:dep.selector};
        }
        continue;
      }
      const source=resolve(dep.source_key);
      if(frame.freshness==='fresh') {
        if (!source || source.freshness!=='fresh') frame.freshness='pending_validation';
        else if(source.image_sha!==dep.value_hash) frame.freshness='stale';
        if(frame.freshness!=='fresh') {
          frame.issue='参考首帧已变化或不可用，请重新生成';
          frame.changed_dependency={source:dep.source_key,selector:dep.selector};
        }
      }
      if (source && frame.continuity_reference_shot_id) frame.continuity_reference_image=source.first_frame_image;
    }
    if(frame.freshness!=='fresh') {
      frame.status=frame.freshness;
      delete frame.camera_override;
    }
    return frame;
  }
  const failures=new Map((previous?.results??[]).filter(f=>f && !f.revision_id && f.status!=='succeeded').map(f=>[f.shot_id,f]));
  const results=sheet(ws).shots.map(({shot_id:id})=>resolve(slot(ws,id))??failures.get(id)).filter(Boolean);
  const failed_shots=results.filter(f=>f.status!=='succeeded').map(({shot_id,status,issue})=>({shot_id,status,issue}));
  return { ...previous, camera_source:'camera_fallback',results,failed_shots,
    all_ready:results.length===sheet(ws).shots.length && !failed_shots.length };
}

// 绑定视频实际消费的首尾帧。旧版结果只能依据当时保存的 mode 和镜头顺序推断。
export function videoInputs(ws,entry) {
  const frames=ws.keyframe_stage?.results??[];
  const ids=[entry.shot_id];
  if(entry.mode==='continuous') {
    const shots=sheet(ws).shots;
    ids.push(entry.last_frame_from_shot_id ?? shots[shots.findIndex(s=>s.shot_id===entry.shot_id)+1]?.shot_id);
  }
  return ids.map((id,i)=>{
    const frame=frames.find(f=>f.shot_id===id);
    const file=(i?entry.last_frame:entry.first_frame) || deliveredFrame(frame,id);
    const digest=frame?.image_sha ?? (file && existsSync(file) ? hash(readImage(ws.run_dir,file)) : null);
    return {shot_id:id,sha:digest};
  });
}
function legacyVideos(ws,stage) {
  if(!ws.seedance_stage) return null;
  const results=ws.seedance_stage.results.map(item=>{
    if (item.revision_id || item.status!=='succeeded' && !item.frame_invalidated) return item;
    const frame_inputs=item.frame_inputs??videoInputs(ws,item);
    const refs=frame_inputs.map(d=>stage.results.find(f=>f.shot_id===d.shot_id));
    // 旧项目缺少最终请求指纹。至少核对接入时的镜头规格和连续镜头的真实尾帧身份。
    const shots=stage.storyboard_sheet.shots, index=shots.findIndex(s=>s.shot_id===item.shot_id);
    const current=shots[index];
    const digest=hash(JSON.stringify([current?.video_spec??current?.shot_spec,current?.transition_to_next]));
    const legacy_board_hash=item.legacy_board_hash??digest;
    const stale=legacy_board_hash!==digest || (item.mode==='continuous' && frame_inputs[1]?.shot_id!==shots[index+1]?.shot_id) ||
      refs.some((r,i)=>r && r.image_sha!==frame_inputs[i].sha);
    const pending=refs.some(r=>!r || r.freshness!=='fresh');
    return {...item,frame_inputs,legacy_board_hash,frame_invalidated:stale||pending,status:stale?'stale':pending?'pending_validation':'succeeded'};
  });
  return {...ws.seedance_stage,results,all_ready:results.length>0 && results.every(r=>r.status==='succeeded')};
}
function project(store,ws,selections,previous,transitions,auto,autoFrames=false,board=ws.storyboard_stage,changedShots,atlasOverride,videoWorkspace=ws) {
  const frames={}, affected=new Set();
  const art=resolveArt(store,ws,selections,autoFrames?affected:null);
  const changedViews=new Set(), cameraChanges={};
  const atlas=resolveAtlas(store,ws,selections,autoFrames?changedViews:null,atlasOverride);
  if(!scope(ws) && !ws.storyboard_stage?.camera_scope)
    return {art,atlas,changes:{},restored:[],restoredFrames:[],restoredCameras:[]};
  const view={...ws,storyboard_stage:board,atlas_stage:atlas,art_stage:art};
  for(const id of changedShots??[]) {
    affected.add(shotSlot(view,id));
    affected.add('storyboard/'+id);
    affected.add(slot(view,id));
  }
  for(const id of changedViews) affected.add(viewOf(atlas,id).slot);
  const camera=resolveCameras(store,view,selections,changedViews,cameraChanges,changedShots);
  view.camera_fallback_stage=camera;
  const restoredCameras=[];
  if (autoFrames) {
    const old=new Map((ws.camera_fallback_stage?.results??[]).map(c=>[c.shot_id,c]));
    for (const c of camera?.results??[]) {
      const prior=old.get(c.shot_id);
      if (prior?.revision_id===c.revision_id && prior?.status===c.status) continue;
      if(c.status==='succeeded') restoredCameras.push(c.shot_id);
      affected.add(cameraSlot(ws,c.shot_id));
      affected.add('camera_setup/'+c.shot_id); // 早期首帧的依赖键不带范围
    }
  }
  const stage=resolveFrames(store,view,selections,previous,affected,frames);
  stage.storyboard_sheet=attachVisualResults(sheet(view),camera,stage,transitions);
  const video=projectManagedVideos(store,videoWorkspace,stage,selections,legacyVideos(ws,stage),auto);
  const restoredFrames=stage.results.filter(f=>{
    const old=ws.keyframe_stage?.results?.find(r=>r.shot_id===f.shot_id);
    return f.freshness==='fresh' && (old?.revision_id!==f.revision_id || old.freshness!=='fresh');
  }).map(f=>f.shot_id);
  return {art,atlas,camera,stage,...video,restoredCameras,restoredFrames,changes:{...cameraChanges,...frames,...video.changes}};
}
function apply(store,ws,previous=ws.keyframe_stage,transitions={},snapshot=store.openSnapshot(),history) {
  if(ws.script_stage?.script_scope && snapshot.selections[scriptSlot(ws)]!==ws.script_stage.revision_id)
    ws.script_stage=resolveScript(store,ws,snapshot);
  if(actionScope(ws)) {
    ws.action_stage={...resolveActions(store,ws,snapshot.selections),publication_id:snapshot.id};
    // 场次中的人物和地点只作为工作台上下文，不参与动作生成。
    if(ws.script_stage.script_scope) {
      const jobs=new Map(ws.script_stage.action_inputs.map(job=>[job.sceneKey,job]));
      ws.action_stage.action_inputs=ws.action_stage.action_inputs.map(job=>({...job,scene:jobs.get(job.sceneKey)?.scene}));
    }
  }
  if(boardScope(ws)) ws.storyboard_stage={...resolveBoard(store,ws,snapshot.selections),publication_id:snapshot.id};
  const board=ws.storyboard_stage;
  const ids=history && new Set(board?.storyboard_sheet?.shots.map(s=>s.shot_id));
  const {art,atlas,camera,stage,videos,changes}=project(store,ws,snapshot.selections,previous,transitions,
    !!history,!!history,board,ids);
  if(history) Object.assign(history,changes);
  if(atlas && atlasScope(ws)) ws.atlas_stage={...atlas,publication_id:snapshot.id};
  if(art && artScope(ws)) ws.art_stage={...art,publication_id:snapshot.id};
  if(!stage) return;
  ws.camera_fallback_stage=camera && {...camera,publication_id:snapshot.id};
  stage.publication_id=snapshot.id;
  ws.keyframe_stage=stage.results.length || previous?.camera_source==='camera_fallback' ? stage : null;
  ws.seedance_stage=videos && {...videos,publication_id:snapshot.id};
  return stage;
}
function adopt(store,ws,baseId,requestId,revisions,transitions,autoFrames=false) {
  const changes={...revisions};
  // 机位和美术可并行提交。只有另一支更新了 HEAD 时，才基于最新快照重算联动选择。
  if (baseId!==store.head && autoFrames) {
    const old=store.openSnapshot(baseId).selections, current=store.openSnapshot().selections;
    const own=Object.keys(revisions)[0].split('/')[0]+'/';
    if([...new Set([...Object.keys(old),...Object.keys(current)])]
        .every(k=>!k.startsWith(own) || old[k]===current[k])) baseId=store.head;
  }
  const base=store.openSnapshot(baseId);
  // 新分镜不能复用上一个范围内同名的首帧或视频。
  for(const key of Object.keys(base.selections)) {
    if ((key.startsWith('storyboard/') && !key.startsWith(boardPrefix(ws))) ||
        (atlasScope(ws) && key.startsWith('scene_atlas/') && !key.startsWith(atlasPrefix(ws))) ||
        (artScope(ws) && key.startsWith('art_asset/') && !key.startsWith(artPrefix(ws))) ||
        (key.startsWith('camera_setup/') && !key.startsWith('camera_setup/'+ws.storyboard_stage?.camera_scope+'/')) ||
        (key.startsWith('keyframe/') && !key.startsWith(prefix(ws))) ||
        (key.startsWith('seedance/') && !key.startsWith('seedance/'+scope(ws)+'/'))) changes[key]=null;
  }
  const target={...base.selections,...changes};
  const derived=project(store,ws,target,ws.keyframe_stage,transitions,true,autoFrames).changes;
  return store.publish({baseId,requestId,changes,derived});
}
// 工作台 JSON 可能来自首次登记前，或在发布后尚未来得及写入。仅从当前发布推断范围，
// 不从历史或未采用的候选猜测。没有剧本母版的旧项目仍走兼容路径。
export function recoverScopes(ws) {
  if(!existsSync(join(ws.run_dir,'state.sqlite'))) return;
  using(ws,store=>{
    const keys=Object.keys(store.openSnapshot().selections);
    function active(node) {
      const ids=new Set(keys.filter(k=>k.startsWith(node+'/')).map(k=>k.split('/')[1]));
      if(ids.size>1) throw conflict('当前发布包含多个范围：'+node);
      return [...ids][0];
    }
    const script=active('script');
    if(!script) return;
    const changed=ws.script_stage?.script_scope!==script;
    const stage=changed?{}:ws.script_stage;
    const newPlan=stage.action_scope && active('action_sequence')!==stage.action_scope;
    stage.script_scope=script;
    ws.script_stage=stage;
    for(const [node,field,key] of [['action_sequence','action_scope','action_stage'],
      ['scene_atlas','atlas_scope','atlas_stage'],['art_asset','art_scope','art_stage']]) {
      const id=active(node);
      if(changed || newPlan || id && id!==stage[field]) ws[key]=null;
      if(id) stage[field]=id;
      else if(newPlan) delete stage[field];
    }
    const board=active('storyboard');
    if(!board && !changed && !newPlan && !ws.storyboard_stage?.board_scope) return;
    if(changed || !board || ws.storyboard_stage?.board_scope!==board) {
      ws.storyboard_stage=board?{board_scope:board}:null;
      ws.camera_fallback_stage=ws.keyframe_stage=ws.seedance_stage=null;
    }
    if(board) {
      const b=ws.storyboard_stage;
      b.camera_scope=active('camera_setup')??b.camera_scope;
      b.frame_scope=active('keyframe')??active('seedance')??b.frame_scope;
    }
  });
}

// 在工作区副本上解析当前发布。历史匹配仅使用曾发布的健康产物，预览不改变选择。
export function incrementalSnapshot(ws,{transitions,video,visual,restart},{includeHistory=true}={}) {
  const view={...ws};
  bindVideoSettings(view,video);
  const history={};
  if(!existsSync(join(ws.run_dir,'state.sqlite'))) {
    checkPublicationBase(ws.run_dir,null);
    return {view,base_id:null,history};
  }
  return using(ws,store=>{
    const base=store.openSnapshot();
    checkPublicationBase(ws.run_dir,base.id);
    if(restart) {
      for(const name of ['script','action','atlas','storyboard','art','camera_fallback','keyframe','seedance'])
        view[name+'_stage']=null;
    } else {
      // CLI 可能在常驻服务之外首次发布了某个节点。
      if(view.script_stage) view.script_stage={...view.script_stage};
      if(view.storyboard_stage) view.storyboard_stage={...view.storyboard_stage};
      recoverScopes(view);
      apply(store,view,view.keyframe_stage,transitions,base,visual && includeHistory?history:null);
    }
    if(store.head!==base.id) throw conflict('项目已变化，请重新预览');
    return {view,base_id:base.id,history};
  });
}

export function adoptIncrementalHistory({view,base_id,history},{transitions}) {
  return using(view,store=>{
    const {publicationId}=store.publish({baseId:base_id,requestId:randomUUID(),changes:history});
    apply(store,view,view.keyframe_stage,transitions,store.openSnapshot(publicationId));
    return {view,base_id:publicationId,history:{}};
  });
}

export function restoreFrames(ws,transitions={}) {
  if (!ws.script_stage?.script_scope && !actionScope(ws) && !boardScope(ws) && !atlasScope(ws) && !artScope(ws) && !scope(ws) && !ws.storyboard_stage?.camera_scope) return;
  return using(ws,store=>{
    if(ws.script_stage?.script_scope) ws.script_stage=resolveScript(store,ws,store.openSnapshot());
    return apply(store,ws,ws.keyframe_stage,transitions);
  });
}

function importArt(ws) {
  if(!ws.script_stage || artScope(ws)) return;
  ws.script_stage.art_scope=randomUUID();
  try {
    using(ws,store=>{
      const base=store.head;
      const revisions=recordArt(store,ws,ws.art_stage,base,randomUUID());
      if(Object.keys(revisions).length) {
        // 此时旧机位和首帧可能尚未登记，先只替换美术引用。
        const changes={...revisions};
        for(const key of Object.keys(store.openSnapshot().selections))
          if(key.startsWith('art_asset/')) changes[key]=null;
        store.publish({baseId:base,requestId:randomUUID(),changes});
        ws.art_stage={...resolveArt(store,ws,store.openSnapshot().selections),publication_id:store.head};
      }
    },!scope(ws) && !ws.storyboard_stage?.camera_scope);
  } catch(error) { delete ws.script_stage.art_scope; throw error; }
}

// 旧项目先登记正在使用的美术和机位，再绑定首帧。
export function prepareFrames(ws,transitions={},cameraOnly=false) {
  if(ws.script_stage && readyAtlas(ws.atlas_stage) && !atlasScope(ws)) importAtlas(ws);
  if(ws.art_stage?.characters?.length || ws.art_stage?.props?.length) importArt(ws);
  if(!boardScope(ws) && ws.storyboard_stage?.all_ready && ws.storyboard_stage.storyboard_sheet?.meta)
    registerBoard(ws,'导入原分镜');
  const storyboard=ws.storyboard_stage;
  const legacy=!scope(ws), newCamera=!storyboard.camera_scope;
  const old=successful(ws.keyframe_stage);
  storyboard.camera_scope??=randomUUID();
  if (!cameraOnly || old.length) storyboard.frame_scope??=randomUUID();
  try {
    return using(ws,store=>{
      if (newCamera) {
        const base=store.head;
        const revisions=recordCameras(store,ws,ws.camera_fallback_stage?.results??[],base,randomUUID(),'import');
        if (Object.keys(revisions).length) adopt(store,ws,base,randomUUID(),revisions,transitions);
      }
      if (legacy && old.length) {
        const base=store.head;
        const revisions=recordFrames(store,ws,old,base,randomUUID(),'import');
        adopt(store,ws,base,randomUUID(),revisions,transitions);
      }
      apply(store,ws,ws.keyframe_stage,transitions);
      return {baseId:store.head,scope:scope(ws),cameraScope:storyboard.camera_scope};
    },legacy && newCamera);
  } catch(e) {
    if(legacy) delete storyboard.frame_scope;
    if(newCamera) delete storyboard.camera_scope;
    throw e;
  }
}
export function finishFrames(ws,prepared,result,{requestId,manual=false,transitions={}}) {
  if(prepared.scope!==scope(ws)) throw conflict('分镜已更新');
  return using(ws,store=>{
    const attempts=result.shot_attempts??result.results;
    const frames=successful({results:attempts}).filter(frame=>!frame.revision_id);
    const pending=attempts.filter(f=>f?.status==='needs_review' && f.candidate_image &&
      f.quality_review?.status==='needs_review' && !f.revision_id);
    const pendingReviews={...ws.keyframe_stage?.pending_reviews};
    for(const frame of frames)delete pendingReviews[slot(ws,frame.shot_id)];
    if(pending.length)Object.assign(pendingReviews,recordFrames(store,ws,pending,prepared.baseId,requestId+'/review',
      result.model,store.openSnapshot(prepared.baseId),true));
    let candidates={};
    if(frames.length) {
      candidates=recordFrames(store,ws,frames,prepared.baseId,requestId,result.model);
      if(!manual) adopt(store,ws,prepared.baseId,requestId,candidates,transitions);
    }
    return apply(store,ws,{...result,candidates:manual?candidates:{},pending_reviews:pendingReviews},transitions);
  });
}
export function frameHistory(ws,id) {
  if(!scope(ws)) return null;
  return using(ws,store=>{
    const snapshot=store.openSnapshot();
    const key=slot(ws,id);
    const published=new Set(store.publishedRevisions(key).map(row=>row.id));
    return {base_id:snapshot.id,selected:snapshot.selections[key]??null,
      revisions:store.listRevisions(key).map(r=>{
        const {image,type,metadata}=store.getRevision(r.id).data;
        const pending=metadata.quality_review?.status==='needs_review' && !published.has(r.id);
        const report=metadata.quality_review;
        const comparisons=report?.attempts?.filter(a=>a.image && a.index!==report.selected)
          .map(({index,route,image,score,status})=>({index,route,path:local(image,ws.run_dir),score,status}));
        return {...r,path:objectPath(ws.run_dir,image,type),...(pending && {requires_review:true,issue:metadata.issue}),
          ...(comparisons?.length && {comparisons})};
      })};
  });
}
export function changeFrames(ws,{base_id,request_id,shot_id,revision_id,restore_id,confirm_review},preview,transitions={}) {
  if(!scope(ws)) throw conflict('尚无首帧版本');
  return using(ws,store=>{
    const source=store.openSnapshot(restore_id??base_id);
    const key=slot(ws,shot_id);
    if(restore_id) {
      if(ws.script_stage?.script_scope && source.selections[scriptSlot(ws)]!==ws.script_stage.revision_id)
        throw conflict('跨剧本恢复请使用剧本版本历史');
      const keys=Object.keys(source.selections).filter(k=>k.startsWith('keyframe/'));
      if(!keys.length || keys.some(k=>!k.startsWith(prefix(ws)))) throw conflict('只能恢复本组分镜的首帧');
    } else if(!revision_id || store.getRevision(revision_id).slot_id!==key) throw conflict('版本与镜头不匹配');
    const pending=!restore_id && store.getRevision(revision_id).data.metadata.quality_review?.status==='needs_review' &&
      !store.publishedRevisions(key).some(r=>r.id===revision_id);
    if(pending && !preview && confirm_review!==true)throw conflict('这张首帧未通过自动审核，请先看图并确认人工采用');
    // 接入机位管理之前的快照没有机位成员，恢复时保留当前机位并重新检查依赖。
    const retained={outline:store.openSnapshot(base_id).selections.outline??null};
    if (restore_id && ws.storyboard_stage.camera_scope &&
        !Object.keys(source.selections).some(k=>k.startsWith(cameraSlot(ws,'')))) {
      for (const [name,id] of Object.entries(store.openSnapshot(base_id).selections)) {
        if (name.startsWith(cameraSlot(ws,''))) retained[name]=id;
      }
    }
    if(restore_id && actionScope(ws) && !source.selections[actionManifest(ws)]) {
      for(const [name,id] of Object.entries(store.openSnapshot(base_id).selections))
        if(name.startsWith(actionPrefix(ws))) retained[name]=id;
    }
    if(restore_id && boardScope(ws) && !source.selections[boardManifest(ws)]) {
      for(const [name,id] of Object.entries(store.openSnapshot(base_id).selections))
        if(name.startsWith(boardPrefix(ws))) retained[name]=id;
    }
    if(restore_id && atlasScope(ws) && !source.selections[atlasManifest(ws)]) {
      for(const [name,id] of Object.entries(store.openSnapshot(base_id).selections))
        if(name.startsWith(atlasPrefix(ws))) retained[name]=id;
    }
    if(restore_id && artScope(ws)) {
      for(const [name,id] of Object.entries(store.openSnapshot(base_id).selections))
        if(name.startsWith(artPrefix(ws)) && !source.selections[name]) retained[name]=id;
    }
    const selections=restore_id?{...source.selections,...retained}:{...source.selections,[key]:revision_id};
    const board=restore_id?resolveBoard(store,ws,selections):ws.storyboard_stage;
    const {stage:next,videos,changes:derived,restored,camera,art,atlas}=project(store,ws,selections,ws.keyframe_stage,transitions,true,false,board);
    if(restore_id && atlas?.status==='missing') throw conflict('快照引用的场景图缺失或损坏');
    if(restore_id && [...(art?.characters??[]),...(art?.props??[])].some(a=>a.status==='missing'))
      throw conflict('快照引用的美术图片缺失或损坏');
    if (restore_id && camera?.results.some(c=>c.freshness==='missing')) throw conflict('快照引用的机位底图缺失或损坏');
    if(next.results.some(f=>f.freshness==='missing' && (restore_id || f.shot_id===shot_id))) throw conflict('选中的首帧文件已丢失或损坏');
    if(pending) {
      const chosen=next.results.find(f=>f.shot_id===shot_id);
      if(chosen?.freshness!=='fresh' || chosen.revision_id!==revision_id ||
         (chosen.requested_route??'auto')!==(ws.storyboard_stage.keyframe_routes?.[shot_id]??'auto'))
        throw conflict('待审核候选的生成依据已经改变，请重新生成');
    }
    if(preview) {
      if(store.head!==base_id) throw conflict('项目已有新版本');
      return {frames:next.failed_shots,restored_videos:restored, videos:videos?.results.filter(r=>r.frame_invalidated).map(r=>r.shot_id)??[]};
    }
    const receipt=restore_id ? store.publish({baseId:base_id,requestId:request_id,restoreId:restore_id,derived:{...retained,...derived}})
      : store.publish({baseId:base_id,requestId:request_id,changes:{[key]:revision_id},derived});
    const pending_reviews={...ws.keyframe_stage.pending_reviews};
    delete pending_reviews[key];
    apply(store,ws,{...ws.keyframe_stage,candidates:{},pending_reviews,
      shot_attempts:ws.keyframe_stage.shot_attempts?.filter(row=>row.shot_id!==shot_id),
      shot_attempt:ws.keyframe_stage.shot_attempt?.shot_id===shot_id?undefined:ws.keyframe_stage.shot_attempt},transitions);
    return {publication_id:receipt.publicationId};
  });
}

export function finishCameras(ws,prepared,result,{requestId,manual=false,transitions={}}) {
  if(prepared.cameraScope!==ws.storyboard_stage?.camera_scope) throw conflict('分镜已更新');
  return using(ws,store=>{
    const attempts=result.shot_attempts??result.results;
    const revisions=recordCameras(store,ws,attempts,prepared.baseId,requestId,result.model);
    if (!manual && Object.keys(revisions).length)
      adopt(store,ws,prepared.baseId,requestId,revisions,transitions,true);
    const previous=ws.camera_fallback_stage;
    const merged=new Map((previous?.results??[]).map(c=>[c.shot_id,c]));
    for(const c of attempts) if(c) merged.set(c.shot_id,c);
    ws.camera_fallback_stage={...result,results:[...merged.values()],candidates:manual?revisions:{}};
    apply(store,ws,ws.keyframe_stage,transitions);
    return ws.camera_fallback_stage;
  });
}

export function cameraHistory(ws,id) {
  if (!ws.storyboard_stage?.camera_scope) return {revisions:[]};
  return using(ws,store=>{
    const snapshot=store.openSnapshot();
    const key=cameraSlot(ws,id);
    return {base_id:snapshot.id,selected:snapshot.selections[key]??null,
      revisions:store.listRevisions(key).map(row=>{
        const {image,type,metadata}=store.getRevision(row.id).data;
        return {...row,path:objectPath(ws.run_dir,image,type),crop_box:metadata.meta?.crop_box,
          reference_view_id:metadata.meta?.reference_view_id};
      })};
  });
}

export function changeCamera(ws,{base_id,request_id,shot_id,revision_id},preview,transitions={}) {
  if (!ws.storyboard_stage?.camera_scope) throw conflict('尚无机位版本');
  return using(ws,store=>{
    const key=cameraSlot(ws,shot_id);
    if (!shot_id || !revision_id || store.getRevision(revision_id).slot_id!==key)
      throw conflict('机位版本与镜头不匹配');
    const base=store.openSnapshot(base_id);
    const changes={[key]:revision_id};
    const target=project(store,ws,{...base.selections,...changes},ws.keyframe_stage,transitions,true,true);
    const camera=target.camera?.results.find(c=>c.shot_id===shot_id);
    if (camera?.status!=='succeeded') throw conflict(camera?.issue || '所选机位不可用');
    if (preview && store.head!==base_id) throw conflict('项目已有新版本，请刷新');
    const impact={frames:target.stage.failed_shots,restored_frames:target.restoredFrames,
      videos:target.videos?.results.filter(r=>r.frame_invalidated).map(r=>r.shot_id)??[],
      restored_videos:target.restored};
    if (preview) return impact;
    const receipt=store.publish({baseId:base_id,requestId:request_id,changes,derived:target.changes});
    apply(store,ws,ws.keyframe_stage,transitions);
    ws.camera_fallback_stage.candidates={};
    return {...impact,publication_id:receipt.publicationId};
  });
}

export function prepareArt(ws,transitions={}) {
  if(!ws.script_stage) throw conflict('请先完成剧本节点');
  importArt(ws);
  if(!scope(ws) && ws.storyboard_stage?.storyboard_sheet && successful(ws.keyframe_stage).length)
    prepareFrames(ws,transitions);
  return using(ws,store=>({baseId:store.head,scope:artScope(ws)}));
}

export function finishArt(ws,prepared,result,{requestId,manual=false,target,transitions={}}) {
  if(!prepared.scope || prepared.scope!==artScope(ws)) throw conflict('剧本已更新');
  return using(ws,store=>{
    const revisions=recordArt(store,ws,result,prepared.baseId,requestId);
    const keys=Object.keys(revisions);
    if(target && keys.some(k=>k!==artSlot(ws,target.kind,target.id))) throw conflict('美术结果与请求不匹配');
    if(keys.length && !manual) adopt(store,ws,prepared.baseId,requestId,revisions,transitions,true);
    if(!target && (result.asset_plan || !ws.art_stage?.asset_plan)) ws.art_stage=result;
    apply(store,ws,ws.keyframe_stage,transitions);
    ws.art_stage={...ws.art_stage,candidates:manual?revisions:{}};
    return ws.art_stage;
  });
}

export function artHistory(ws,kind,id) {
  if(!artScope(ws) || !artGroup(kind) || !id) return {revisions:[]};
  return using(ws,store=>{
    const snapshot=store.openSnapshot(),key=artSlot(ws,kind,id);
    return {base_id:snapshot.id,selected:snapshot.selections[key]??null,
      revisions:store.listRevisions(key).map(row=>{
        const {image,type,metadata}=store.getRevision(row.id).data;
        return {...row,path:objectPath(ws.run_dir,image,type),fixed_appearance:metadata.fixed_appearance};
      })};
  });
}

export function changeArt(ws,{base_id,request_id,asset_kind,asset_id,revision_id},preview,transitions={}) {
  if(!artScope(ws) || !artGroup(asset_kind) || !asset_id) throw conflict('尚无美术版本');
  return using(ws,store=>{
    const group=artGroup(asset_kind);
    if(ws.script_stage?.script_scope && !ws.script_stage.script[group].some(a=>a.id===asset_id))
      throw conflict('当前剧本中没有该资产');
    const key=artSlot(ws,asset_kind,asset_id);
    if(!revision_id || store.getRevision(revision_id).slot_id!==key) throw conflict('美术版本与资产不匹配');
    const base=store.openSnapshot(base_id);
    const changes={[key]:revision_id};
    const target=project(store,ws,{...base.selections,...changes},ws.keyframe_stage,transitions,true,true);
    const asset=target.art[artGroup(asset_kind)].find(a=>a.id===asset_id);
    if(asset?.status!=='succeeded') throw conflict(asset?.issue || '所选美术图片不可用');
    // 预览本次切换新增的影响，排除其他资产已经失效的镜头。
    const readyIds=stage=>new Set(stage?.results?.filter(r=>r.status==='succeeded').map(r=>r.shot_id));
    const frames=readyIds(ws.keyframe_stage), videos=readyIds(ws.seedance_stage);
    const impact={frames:target.stage?.failed_shots.filter(f=>frames.has(f.shot_id))??[],
      restored_frames:target.restoredFrames,
      videos:target.videos?.results.filter(r=>r.frame_invalidated && videos.has(r.shot_id)).map(r=>r.shot_id)??[],
      restored_videos:target.restored};
    if(preview) {
      if(store.head!==base_id) throw conflict('项目已有新版本，请刷新');
      return impact;
    }
    const receipt=store.publish({baseId:base_id,requestId:request_id,changes,derived:target.changes});
    apply(store,ws,ws.keyframe_stage,transitions);
    ws.art_stage.candidates={};
    return {...impact,publication_id:receipt.publicationId};
  });
}

// 登记旧项目时，先保存当前图集。后续导入机位时才能绑定它实际选用的视角。
function importAtlas(ws) {
  ws.script_stage.atlas_scope=randomUUID();
  try {
    using(ws,store=>{
      const changes=recordAtlas(store,ws,ws.atlas_stage,randomUUID());
      for(const key of Object.keys(store.openSnapshot().selections))
        if(key.startsWith('scene_atlas/') && !key.startsWith(atlasPrefix(ws))) changes[key]=null;
      store.publish({baseId:store.head,requestId:randomUUID(),changes});
      ws.atlas_stage={...resolveAtlas(store,ws,store.openSnapshot().selections),publication_id:store.head};
    },!scope(ws) && !ws.storyboard_stage?.camera_scope && !artScope(ws));
  } catch(error) {delete ws.script_stage.atlas_scope;throw error;}
}

export function finishAtlas(ws,stage,transitions={},locationIds) {
  const previous=ws.atlas_stage;
  // 剧本一次改了多个地点时，可以逐个采用生成的候选。禁止丢弃已经采用的地点。
  const supplement=atlasScope(ws) && locationIds?.length && stage.scene && stage.status==='needs_input' &&
    stage.unmatched?.length && stage.unmatched.every(p=>previous?.unmatched?.some(q=>q.location_id===p.location_id)) &&
    locationIds.every(id=>stage.bindings[id]?.length===4) &&
    Object.keys(previous.bindings).every(id=>stage.bindings[id]?.length===4);
  if(!readyAtlas(stage) && !supplement) {
    if(atlasScope(ws)) throw conflict(stage.errors?.join('；') || '图集不完整，已保留原版本');
    ws.atlas_stage=stage;
    return false;
  }
  // 剧本只改部分地点时，补配保留其他地点已采用的单张底图。
  const filling=Boolean(!locationIds && previous?.unmatched?.length && atlasScope(ws) && previous.scene);
  const retain=retainLocations(previous,stage,locationIds);
  let replacedLayout=false;
  if(filling) {
    for(const [id,views] of Object.entries(previous.bindings)) {
      if(!stage.bindings[id]) continue;
      const old=previous.matched.find(m=>m.location_id===id);
      if(stage.input.atlasByLocation?.[id] && stage.input.atlasByLocation[id]!==old?.atlas_id) {
        replacedLayout ||= layoutHash({bindings:{[id]:views}})!==layoutHash({bindings:{[id]:stage.bindings[id]}});
        continue;
      }
      stage.bindings[id]=views;
      stage.matched=stage.matched.map(m=>m.location_id===id?old:m);
      stage.scene.locations=stage.scene.locations.map(l=>l.id===id?previous.scene.locations.find(x=>x.id===id):l);
      retain.add(id);
    }
  }
  const invalidated=Boolean(ws.storyboard_stage?.uses_atlas && (filling?replacedLayout:
    !readyAtlas(previous) || layoutHash(previous)!==layoutHash(stage)));
  if(!atlasScope(ws) && readyAtlas(previous)) importAtlas(ws);
  if(!invalidated && ws.storyboard_stage?.storyboard_sheet && ws.camera_fallback_stage?.results?.length &&
      (!ws.storyboard_stage.camera_scope || !scope(ws) && successful(ws.keyframe_stage).length)) prepareFrames(ws,transitions,true);
  const initial=!atlasScope(ws);
  if(initial) ws.script_stage.atlas_scope=randomUUID();
  try {
    return using(ws,store=>{
      const base=store.openSnapshot();
      const changes=recordAtlas(store,ws,stage,randomUUID(),retain);
      // 连续任务逐场保留分镜和下游版本，只有依赖发生变化的场次等待重做。
      const scoped=locationIds && boardScope(ws) && ws.script_stage.script_scope;
      if(scoped) {
        const next=resolveAtlas(store,ws,{...base.selections,...changes});
        const plan=splitBoard(ws.storyboard_stage);
        const pending={...plan.manifest.pending_script};
        let dirty=false;
        for(const input of plan.manifest.storyboard_inputs??[]) {
          const {location_id:id,scene_id:scene}=input;
          if(!locationIds.includes(id) || pending[scene] && !pending[scene].atlas) continue;
          const field=boardAtlasChange(input,next);
          if(!field && !pending[scene]) continue;
          if(field) pending[scene]={atlas:field};
          else delete pending[scene];
          dirty=true;
        }
        if(dirty) {
          plan.manifest.pending_script=pending;
          Object.assign(changes,saveBoard(store,ws,plan,base,randomUUID(),'更新图集，等待重新分镜'));
        }
      }
      const keep=new Set([atlasManifest(ws)]);
      for(const [location,views] of Object.entries(stage.bindings))
        for(const v of views) keep.add(atlasSlot(ws,location,v.id.slice(location.length+1)));
      for(const key of Object.keys(base.selections)) {
        if(key.startsWith('scene_atlas/') && !keep.has(key)) changes[key]=null;
        if(invalidated && !scoped && /^(storyboard|camera_setup|keyframe|seedance)\//.test(key)) changes[key]=null;
      }
      if(Object.keys(changes).length) {
        const derived=invalidated ? {} : project(store,ws,{...base.selections,...changes},
          ws.keyframe_stage,transitions,true,true).changes;
        store.publish({baseId:base.id,requestId:randomUUID(),changes,derived});
      }
      if(invalidated && !scoped) {
        for(const key of ['storyboard_stage','camera_fallback_stage','keyframe_stage','seedance_stage']) ws[key]=null;
        if(['storyboard','camera_fallback','keyframe'].includes(ws.latest_job?.node)) ws.latest_job=null;
      }
      apply(store,ws,ws.keyframe_stage,transitions);
      return invalidated;
    },initial && !artScope(ws) && !scope(ws) && !ws.storyboard_stage?.camera_scope);
  } catch(error) {if(initial) delete ws.script_stage.atlas_scope; throw error;}
}

export function atlasHistory(ws,location,direction) {
  if(!atlasScope(ws)) return {revisions:[]};
  return using(ws,store=>{
    const snapshot=store.openSnapshot(),key=atlasSlot(ws,location,direction);
    return {base_id:snapshot.id,selected:snapshot.selections[key]??null,
      revisions:store.listRevisions(key).map(row=>{
        const {image,type,atlas_id}=store.getRevision(row.id).data;
        return {...row,atlas_id,path:objectPath(ws.run_dir,image,type)};
      })};
  });
}

export function saveAtlasCandidate(ws,body) {
  if(!atlasScope(ws)) throw conflict('请先匹配场景图集');
  return using(ws,store=>({revision_id:candidateView(store,ws,body)}));
}

export function changeAtlas(ws,{base_id,request_id,location_id,direction,revision_id},preview,transitions={}) {
  if(!atlasScope(ws)) throw conflict('尚无图集版本');
  return using(ws,store=>{
    const key=atlasSlot(ws,location_id,direction), base=store.openSnapshot(base_id);
    if(!base.selections[key] || store.getRevision(revision_id).slot_id!==key) throw conflict('图集版本与地点或视角不匹配');
    const changes={[key]:revision_id};
    const target=project(store,ws,{...base.selections,...changes},ws.keyframe_stage,transitions,true,true);
    const view=viewOf(target.atlas,location_id+'-'+direction);
    if(view?.status!=='succeeded') throw conflict('所选场景图丢失或损坏');
    const ready=stage=>new Set(stage?.results?.filter(r=>r.status==='succeeded').map(r=>r.shot_id));
    const cameras=ready(ws.camera_fallback_stage),frames=ready(ws.keyframe_stage),videos=ready(ws.seedance_stage);
    const impact={
      cameras:target.camera?.failed_shots?.filter(c=>cameras.has(c.shot_id)).map(c=>c.shot_id)??[],
      restored_cameras:target.restoredCameras,
      frames:target.stage?.failed_shots.filter(f=>frames.has(f.shot_id))??[],restored_frames:target.restoredFrames,
      videos:target.videos?.results.filter(r=>r.frame_invalidated && videos.has(r.shot_id)).map(r=>r.shot_id)??[],
      restored_videos:target.restored};
    if(preview) {
      if(store.head!==base_id) throw conflict('项目已有新版本，请刷新');
      return impact;
    }
    const receipt=store.publish({baseId:base_id,requestId:request_id,changes,derived:target.changes});
    apply(store,ws,ws.keyframe_stage,transitions);
    return {...impact,publication_id:receipt.publicationId};
  });
}

function registerBoard(ws,label) {
  const stage=ws.storyboard_stage;
  if(!stage?.all_ready || !stage.storyboard_sheet?.shots?.length) throw conflict('请先完成分镜');
  if(boardScope(ws)) return;
  if(ws.action_stage?.all_ready && ws.action_stage.node_id==='action_sequence_node_v3')
    registerActions(ws,ws.action_stage,'导入原动作');
  stage.board_scope=randomUUID();
  try {
    const plan=splitBoard(stage);
    materialize(ws,plan);
    using(ws,store=>{
      const base=store.openSnapshot();
      const changes=saveBoard(store,ws,plan,base,randomUUID(),label);
      for(const key of Object.keys(base.selections)) {
        if(key.startsWith('storyboard/') ||
          (key.startsWith('camera_setup/') && !key.startsWith('camera_setup/'+stage.camera_scope+'/')) ||
          (key.startsWith('keyframe/') && !key.startsWith(prefix(ws))) ||
          (key.startsWith('seedance/') && !key.startsWith('seedance/'+scope(ws)+'/'))) changes[key]=null;
      }
      store.publish({baseId:base.id,requestId:randomUUID(),changes});
    },!scope(ws) && !stage.camera_scope && !artScope(ws) && !atlasScope(ws));
  } catch(e) {delete stage.board_scope; throw e;}
}

// 只有旧项目首次打开编辑器才需登记。随后所有查询和预览都从已发布快照读取。
export function openStoryboard(ws,transitions={},shotId) {
  if(ws.storyboard_stage?.pending_script && !ws.storyboard_stage.all_ready) throw conflict('请先更新剧本影响的分镜');
  if(!boardScope(ws)) {
    if(!ws.storyboard_stage?.all_ready) throw conflict('请先完成分镜');
    if(ws.script_stage && readyAtlas(ws.atlas_stage) && !atlasScope(ws)) importAtlas(ws);
    registerBoard(ws,'导入原分镜');
  }
  prepareFrames(ws,transitions);
  return storyboardHistory(ws,shotId);
}

export function storyboardHistory(ws,shotId) {
  if(!boardScope(ws)) return {revisions:[]};
  return using(ws,store=>boardHistory(store,ws,shotId));
}

function downstreamKeys(ws,id) {
  return [cameraSlot(ws,id),slot(ws,id),'seedance/'+scope(ws)+'/'+id];
}

function publishBoard(store,ws,base,plan,{requestId,label,preview,transitions,restore,actions}) {
  const proposed=materialize(ws,plan);
  const old=resolveBoard(store,ws,base.selections);
  const current=old.storyboard_sheet.shots, next=proposed.storyboard_sheet.shots;
  const ids=new Set(next.map(s=>s.shot_id));
  const oldIds=new Set(current.map(s=>s.shot_id));
  const added=[...ids].filter(id=>!oldIds.has(id));
  const removed=[...oldIds].filter(id=>!ids.has(id));
  const changes={};
  for(const id of removed) {
    changes[shotSlot(ws,id)]=null;
    for(const key of downstreamKeys(ws,id)) changes[key]=null;
  }
  // 删除后回滚时，先找回最后采用的下游选择，再用目标分镜逐层核验。
  for(const id of added) {
    for(const key of downstreamKeys(ws,id)) {
      const rev=restore?.selections[key]??store.publishedRevisions(key)[0]?.id;
      if(rev) changes[key]=rev;
    }
  }
  const changed=new Set(added);
  const oldById=new Map(splitBoard(old).items.map(s=>[s.raw.shot_id,s]));
  for(const {raw,scene_id} of plan.items) {
    const last=oldById.get(raw.shot_id);
    if(last?.scene_id!==scene_id || JSON.stringify(last.raw)!==JSON.stringify(raw)) changed.add(raw.shot_id);
  }
  const previous=(list,i)=>i>0 && list[i-1].scene_id===list[i].scene_id?list[i-1]:null;
  for(const [i,s] of next.entries()) {
    const a=previous(current,current.findIndex(x=>x.shot_id===s.shot_id)), b=previous(next,i);
    if(a?.shot_id!==b?.shot_id || a?.transition_to_next!==b?.transition_to_next) {
      const frame=ws.keyframe_stage?.results.find(f=>f.shot_id===s.shot_id);
      if(frame?.continuity_reference_shot_id || frame?.edit_reference?.shot_id || a?.transition_to_next==='continuous' ||
          b?.transition_to_next==='continuous') changed.add(s.shot_id);
    }
  }
  const target=project(store,ws,{...base.selections,...changes},ws.keyframe_stage,transitions,true,true,proposed,changed);
  const lost=(old,stage)=>{
    const ready=new Set(old?.results?.filter(r=>r.status==='succeeded').map(r=>r.shot_id));
    return stage?.results.filter(r=>ready.has(r.shot_id) && r.status!=='succeeded').map(r=>r.shot_id)??[];
  };
  const impact={added,removed,order:[...ids],cameras:lost(ws.camera_fallback_stage,target.camera),
    frames:lost(ws.keyframe_stage,target.stage),videos:lost(ws.seedance_stage,target.videos),
    restored_cameras:target.restoredCameras,restored_frames:target.restoredFrames,restored_videos:target.restored};
  if(preview) return impact;
  // 先完成所有业务校验。动作和分镜候选分别写入，同一次 HEAD 发布才对读者生效。
  const units=actions ? saveActions(store,ws,actions,base,requestId,label) : {};
  const revisions=saveBoard(store,ws,plan,{...base,selections:{...base.selections,...units}},requestId,label);
  const receipt=store.publish({baseId:base.id,requestId,changes:{...units,...revisions,...changes},derived:target.changes});
  apply(store,ws,ws.keyframe_stage,transitions);
  return {...impact,publication_id:receipt.publicationId};
}

export function changeStoryboard(ws,command,preview,transitions={}) {
  if(!boardScope(ws) || !ws.storyboard_stage.all_ready) throw conflict('请先完成并打开分镜版本');
  const {operation,base_id,request_id,restore_id,shot_id,new_shot_id}=command;
  return using(ws,store=>{
    const base=store.openSnapshot(base_id);
    if(!base.selections[boardManifest(ws)]) throw conflict('分镜范围不匹配');
    if(base.id!==store.head && (preview || !store.one("SELECT 1 FROM receipts WHERE command='publish' AND request_id=?",request_id)))
      throw conflict('项目已有新版本，请刷新');
    const old=resolveBoard(store,ws,base.selections);
    const restore=['restore','revert_shot'].includes(operation)?store.openSnapshot(restore_id):null;
    if(restore && (!restore_id || !restore.selections[boardManifest(ws)])) throw conflict('只能恢复本组分镜版本');
    const history=restore && resolveBoard(store,ws,restore.selections);
    if(history && (!history.all_ready || ws.script_stage?.script_scope &&
        restore.selections[scriptSlot(ws)]!==base.selections[scriptSlot(ws)]))
      throw conflict('请先恢复对应的剧本版本');
    if(operation==='insert' && typeof new_shot_id==='string' && store.head===base_id &&
      store.listRevisions(shotSlot(ws,new_shot_id)).length) throw conflict('镜号已有历史版本，请使用新镜号');
    const plan=editBoard(ws,old,command,history);
    // 分镜历史可以早于动作管理。按该版的真实输入重放之后的动作修改，
    // 单镜恢复不能顺手覆盖其他镜头的手工修改。
    if(history && actionScope(ws) && history.storyboard_inputs?.length) {
      const before={action_results:history.storyboard_inputs.map(({scene_id,action_output})=>({
        scene_id,...action_output[scene_id]
      }))};
      const current=resolveActions(store,ws,base.selections);
      const items=operation==='restore'?plan.items:plan.items.filter(item=>item.raw.shot_id===shot_id);
      syncActionShots({...plan,items},before,current,actionDiff(before,current));
    }
    const label={edit:'编辑 '+shot_id,insert:'新增 '+new_shot_id,delete:'删除 '+shot_id,
      up:'上移 '+shot_id,down:'下移 '+shot_id,restore:'恢复 v'+history?.version,
      revert_shot:'恢复 '+shot_id+' 至 v'+history?.version}[operation];
    return publishBoard(store,ws,base,plan,{requestId:request_id,label,preview,transitions,restore});
  });
}

// 局部生成只提交本场。尚未生成的场次保留占位，禁止把单场交付标成全剧完成。
export function finishActionScene(ws,result,sceneId,requestId,transitions) {
  const previous=ws.action_stage;
  validateActions(result);
  const [generated]=result.action_results;
  if (generated.scene_id!==sceneId) throw conflict('返回的动作不属于所选场次');
  const action_inputs=ws.script_stage.action_inputs;
  const action_results=action_inputs.map(({sceneKey:id})=>id===sceneId ? generated :
    previous?.action_results?.find(row=>row.scene_id===id) ??
      {scene_id:id,status:'stale',issues:['尚未生成本场动作'],action_sequence:[]});
  const failed_scenes=action_results.filter(row=>row.status!=='ready');
  const merged={...result,action_inputs,action_results,failed_scenes,all_ready:!failed_scenes.length};
  if (merged.all_ready) return finishActions(ws,merged,requestId,transitions);
  if (!actionScope(ws)) {
    ws.action_stage=merged;
    return merged;
  }
  using(ws,store=>{
    const base=store.openSnapshot();
    // 未选的场次可能仍在等剧本更新。仅改写已就绪的本场时同步其分镜引用。
    if (previous.action_results.some(row=>row.scene_id===sceneId && row.status==='ready')) {
      publishValidatedActions(store,ws,base,previous,merged,
        {requestId,label:'重新生成动作 '+sceneId,transitions,rerun:true});
      return;
    }
    const changes=saveActions(store,ws,merged,base,requestId,'生成动作 '+sceneId);
    store.publish({baseId:base.id,requestId,changes});
    apply(store,ws,ws.keyframe_stage,transitions);
  });
  return ws.action_stage;
}

function generatedScene(result,sceneId) {
  const generated=splitBoard(result);
  if (generated.manifest.scenes.length!==1 || generated.manifest.scenes[0].scene_id!==sceneId ||
      generated.manifest.storyboard_inputs?.[0]?.scene_id!==sceneId ||
      generated.manifest.results?.[0]?.scene_id!==sceneId ||
      !generated.items.length || generated.items.some(item=>item.scene_id!==sceneId)) throw conflict('返回的分镜不属于所选场次');
  return generated;
}

// 在原分镜顺序内替换选中场次，保留其他场的手工镜号、镜头版本和输入。
function mergeBoardScene(store,ws,base,generated,sceneId) {
  const plan=splitBoard(resolveBoard(store,ws,base.selections));
  const m=plan.manifest;
  const index=m.scenes.findIndex(scene=>scene.scene_id===sceneId);
  if (index<0) throw conflict('当前分镜没有该场次');
  for (const key of ['scenes','storyboard_inputs','results']) m[key][index]=generated.manifest[key][0];
  if (m.pending_script) delete m.pending_script[sceneId];
  plan.items=m.scenes.flatMap(scene=>scene.scene_id===sceneId ? generated.items :
    plan.items.filter(item=>item.scene_id===scene.scene_id));
  return plan;
}

export function finishBoardScene(ws,result,sceneId,requestId,transitions) {
  const generated=generatedScene(result,sceneId);
  if (ws.storyboard_stage?.all_ready && !boardScope(ws)) openStoryboard(ws,transitions);
  if (boardScope(ws)) {
    return using(ws,store=>{
      const base=store.openSnapshot();
      const plan=mergeBoardScene(store,ws,base,generated,sceneId);
      publishBoard(store,ws,base,plan,{requestId,label:'生成分镜 '+sceneId,transitions});
      return ws.storyboard_stage;
    });
  }
  // 首次按场生成时，场次未齐只保存工作台进度，不创建残缺的分镜发布。
  const prior=ws.storyboard_stage;
  const scenes=ws.script_stage.script.scenes;
  const rows=scenes.map(({id})=>id===sceneId ? result.storyboard_results[0] :
    prior?.storyboard_results?.find(row=>row.scene_id===id && row.status==='ready') ??
      {scene_id:id,status:'stale',issues:['尚未生成本场分镜'],shots:[]});
  const inputs=scenes.map(({id})=>id===sceneId ? result.storyboard_inputs[0] :
    prior?.storyboard_inputs?.find(row=>row.scene_id===id) ?? {scene_id:id});
  const failed_scenes=rows.filter(row=>row.status!=='ready');
  const merged={...result,storyboard_results:rows,storyboard_inputs:inputs,
    failed_scenes,all_ready:!failed_scenes.length};
  if (failed_scenes.length) {
    ws.storyboard_stage={...merged,scene_draft:true,storyboard_sheet:null,storyboard_markdown:''};
    return ws.storyboard_stage;
  }
  const {outline,script_outline}=result.storyboard_sheet;
  merged.storyboard_sheet=assembleStoryboardSheet({
    outline,script_outline,script:ws.script_stage.script,action_results:ws.action_stage.action_results,
    storyboard_results:rows,scene_layout_by_location:atlasMedia(ws.atlas_stage).scene_layout_by_location,
  });
  merged.storyboard_markdown=renderStoryboardMarkdown(merged.storyboard_sheet);
  return finishStoryboard(ws,merged,requestId,transitions);
}

export function finishStoryboard(ws,result,requestId,transitions={}) {
  if(!result?.all_ready) throw conflict('分镜生成未完成');
  if(boardScope(ws) && !ws.storyboard_stage.all_ready) {
    using(ws,store=>publishBoard(store,ws,store.openSnapshot(),splitBoard(result),
      {requestId,label:'更新受剧本影响的分镜',transitions}));
  } else if(!ws.storyboard_stage?.all_ready) {
    const previous=ws.storyboard_stage;
    ws.storyboard_stage=result;
    try {
      registerBoard(ws,'生成分镜');
      prepareFrames(ws,transitions);
    } catch(e) {ws.storyboard_stage=previous; throw e;}
  } else {
    openStoryboard(ws,transitions);
    using(ws,store=>publishBoard(store,ws,store.openSnapshot(),splitBoard(result),
      {requestId,label:'重新生成分镜',transitions}));
  }
  return ws.storyboard_stage;
}

function registerActions(ws,stage,label) {
  if(actionScope(ws)) return;
  if(!ws.script_stage) throw conflict('缺少上游剧本');
  validateActions(stage);
  ws.script_stage.action_scope=randomUUID();
  try {
    using(ws,store=>{
      const base=store.openSnapshot(),requestId=randomUUID();
      const changes=saveActions(store,ws,stage,base,requestId,label);
      store.publish({baseId:base.id,requestId,changes});
      ws.action_stage={...resolveActions(store,ws,store.openSnapshot().selections),publication_id:store.head};
    },!boardScope(ws) && !artScope(ws) && !atlasScope(ws) && !scope(ws) && !ws.storyboard_stage?.camera_scope);
  } catch(e) {delete ws.script_stage.action_scope;throw e;}
}

export function openActions(ws,transitions={},scene,id) {
  registerActions(ws,ws.action_stage,'导入原动作');
  if(ws.storyboard_stage?.all_ready && (!boardScope(ws) || !scope(ws))) openStoryboard(ws,transitions);
  return actionHistory(ws,scene,id);
}

export function actionHistory(ws,scene,id) {
  if(!actionScope(ws)) return {revisions:[]};
  return using(ws,store=>listActions(store,ws,scene,id));
}

function publishActions(store,ws,base,before,after,options) {
  validateActions(after);
  return publishValidatedActions(store,ws,base,before,after,options);
}

function publishValidatedActions(store,ws,base,before,after,{requestId,label,preview,transitions,rerun}) {
  const diff=actionDiff(before,after);
  if(!diff.changes.length && !diff.structural) {
    if(rerun) return;
    throw conflict('动作序列没有变化');
  }
  const impact={changes:diff.changes,shots:[],cameras:[],frames:[],videos:[],
    restored_cameras:[],restored_frames:[],restored_videos:[]};
  if(boardScope(ws)) {
    const plan=structuredClone(splitBoard(resolveBoard(store,ws,base.selections)));
    syncActionShots(plan,before,after,diff);
    const affected=new Set(diff.changes.flatMap(c=>c.shots));
    impact.shots=plan.items.map(s=>s.raw.shot_id).filter(id=>affected.has(id));
    return {...impact,...publishBoard(store,ws,base,plan,{requestId,label,preview,transitions,actions:after})};
  }
  if(preview) return impact;
  const changes=saveActions(store,ws,after,base,requestId,label);
  const receipt=store.publish({baseId:base.id,requestId,changes});
  apply(store,ws,ws.keyframe_stage,transitions);
  return {...impact,publication_id:receipt.publicationId};
}

export function changeActions(ws,command,preview,transitions={}) {
  if(!ws.action_stage?.all_ready || (boardScope(ws) && !ws.storyboard_stage.all_ready) || !actionScope(ws) || (ws.storyboard_stage?.all_ready && !boardScope(ws))) throw conflict('请先打开动作版本');
  const {operation,base_id,request_id,restore_id,scene_id,action_id}=command;
  return using(ws,store=>{
    const base=store.openSnapshot(base_id);
    if(base.id!==store.head && (preview || !store.one("SELECT 1 FROM receipts WHERE command='publish' AND request_id=?",request_id)))
      throw conflict('项目已有新版本，请刷新');
    const before=resolveActions(store,ws,base.selections);
    if(ws.script_stage.script_scope) before.action_inputs=resolveScript(store,ws,base).action_inputs;
    let history;
    if(operation==='restore' || operation==='revert_action') {
      if(!restore_id) throw conflict('请选择历史动作版本');
      history=resolveActions(store,ws,store.openSnapshot(restore_id).selections);
      if(!history.all_ready || !equal(history.action_inputs.map(a=>a.input),before.action_inputs.map(a=>a.input)))
        throw conflict('动作来源已变化，请先恢复对应的剧本版本');
      history.action_inputs=before.action_inputs;
    }
    const after=editActions(before,command,history);
    const label=operation==='restore'?'恢复动作序列 v'+history.version:
      (history?'恢复 ':'编辑 ')+scene_id+' / '+action_id;
    return publishActions(store,ws,base,before,after,{requestId:request_id,label,preview,transitions});
  });
}

export function finishActions(ws,result,requestId,transitions={}) {
  if(actionScope(ws) && !ws.action_stage?.all_ready) {
    validateActions(result);
    using(ws,store=>{
      const base=store.openSnapshot();
      const changes=saveActions(store,ws,result,base,requestId,'更新受剧本影响的动作');
      store.publish({baseId:base.id,requestId,changes});
      apply(store,ws,ws.keyframe_stage,transitions);
    });
  } else if(!ws.action_stage?.all_ready) {
    registerActions(ws,result,'生成动作序列');
  } else {
    openActions(ws,transitions);
    using(ws,store=>{
      const base=store.openSnapshot();
      publishActions(store,ws,base,resolveActions(store,ws,base.selections),result,
        {requestId,label:'重新生成动作序列',transitions,rerun:true});
    });
  }
  return ws.action_stage;
}

export function scriptHistory(ws) {
  if(!ws.script_stage?.script_scope) return {revisions:[]};
  return using(ws,store=>listScripts(store,ws));
}

export function openScript(ws,transitions={}) {
  const stage=ws.script_stage;
  if(!stage?.script?.packages?.action_input) throw conflict('请先完成剧本 V2');
  if(!stage.script_scope) {
    // 先检查可导入的母版，避免旧项目导入失败时写入半套版本。
    rebuildScript(stage,masterOf(stage));
    if(ws.action_stage?.all_ready) registerActions(ws,ws.action_stage,'导入原动作');
    if(readyAtlas(ws.atlas_stage) && !atlasScope(ws)) importAtlas(ws);
    if(ws.art_stage) importArt(ws);
    if(ws.storyboard_stage?.all_ready) openStoryboard(ws,transitions);
    stage.script_scope=randomUUID();
    try {
      using(ws,store=>{
        const base=store.openSnapshot(),requestId=randomUUID();
        const changes=saveScript(store,ws,stage,base,requestId,'初始剧本');
        for(const key of Object.keys(base.selections)) if(key.startsWith('script/')) changes[key]=null;
        store.publish({baseId:base.id,requestId,changes});
        apply(store,ws,ws.keyframe_stage,transitions);
      },true);
    } catch(error) {delete stage.script_scope;throw error;}
  }
  return scriptHistory(ws);
}

export function changeScript(ws,command,preview,transitions={},generated,outlineChanges={},stageOnly=false) {
  if(!ws.script_stage?.script_scope) throw conflict('请先打开剧本版本');
  const {base_id,request_id,operation,scene_id}=command;
  return using(ws,store=>{
    const base=store.openSnapshot(base_id);
    const before=resolveScript(store,ws,base);
    const after=generated?rebuildScript(generated,masterOf(generated)):editScript(store,ws,before,command);
    if(generated?.warnings) after.warnings=generated.warnings;
    const label=generated?'重新生成剧本':operation==='restore'?'恢复剧本 v'+after.version:
      operation==='revert_scene'?'恢复 '+scene_id:'编辑 '+(scene_id??'剧本');
    if(base.id!==store.head) {
      if(!preview && request_id) {
        const old=store.one("SELECT publication_id FROM receipts WHERE command='publish' AND request_id=?",request_id);
        if(old) {
          const changes=saveScript(store,ws,after,base,request_id,label);
          if(store.openSnapshot(old.publication_id).selections[scriptSlot(ws)]===changes[scriptSlot(ws)])
            return {publication_id:old.publication_id};
        }
      }
      throw conflict('项目已有新版本，请刷新');
    }
    if(!generated && !equal(before.script_input,after.script_input)) throw conflict('请从大纲历史恢复对应的剧本输入');
    if(!generated) after.direction_spec=before.direction_spec;
    if(equal(masterOf(before),masterOf(after)) && equal(before.direction_spec,after.direction_spec) && equal(before.script_input,after.script_input)) {
      if(generated) return;
      throw conflict('剧本没有变化');
    }
    const impact={actions:[],dialogues:[],removed_scenes:[],restored_actions:[],atlas:[],removed_atlas:[],
      restored_atlas:[],art:[],removed_art:[],restored_art:[],shots:[],storyboards:[],restored_storyboards:[]};
    const sources=scriptHistorySources(store,ws);
    const changes={...outlineChanges};
    const actions=actionScope(ws) && reconcileActions(ws.action_stage,after,sources,impact);
    const artChanged=!equal(before.packages.art_input,after.packages.art_input);
    if(artScope(ws) && artChanged) reconcileArt(store,ws,before.script,after.script,sources,changes,impact);
    let atlas;
    if(atlasScope(ws) && !equal(before.packages.scene_input,after.packages.scene_input))
      atlas=manifestItem(ws,reconcileAtlas(store,ws,after,sources,changes,impact));
    const selected={...base.selections,...changes};
    const proposedAtlas=atlas ? resolveAtlas(store,ws,selected,null,structuredClone(atlas.data)) : ws.atlas_stage;
    const plan=boardScope(ws) && reconcileBoard(ws.storyboard_stage,before,after,actions,impact,sources,proposedAtlas);
    const board=plan && materialize(ws,plan);
    const view={...ws,script_stage:{...ws.script_stage,...after}};
    const changed=new Set(impact.shots);
    if(board && impact.restored_storyboards.length) {
      const old=new Set(sheet(ws).shots.map(s=>s.shot_id));
      const next=new Set(board.storyboard_sheet.shots.map(s=>s.shot_id));
      for(const id of old) if(!next.has(id)) {
        changes[shotSlot(ws,id)]=null;
        for(const key of downstreamKeys(ws,id)) changes[key]=null;
      }
      for(const id of next) if(!old.has(id)) {
        for(const key of downstreamKeys(ws,id)) changes[key]=store.publishedRevisions(key)[0]?.id??null;
      }
    }
    for(const shot of board?.storyboard_sheet.shots??[]) {
      if(impact.storyboards.includes(shot.scene_id) || impact.restored_storyboards.includes(shot.scene_id))
        changed.add(shot.shot_id);
    }
    const target=project(store,view,{...base.selections,...changes},ws.keyframe_stage,transitions,true,true,board,changed,atlas && structuredClone(atlas.data),ws);
    for(const [key,old,next,restored] of [['cameras',ws.camera_fallback_stage,target.camera,target.restoredCameras],
      ['frames',ws.keyframe_stage,target.stage,target.restoredFrames],['videos',ws.seedance_stage,target.videos,target.restored]]) {
      const ready=new Set(next?.results?.filter(r=>r.status==='succeeded').map(r=>r.shot_id));
      impact[key]=(old?.results??[]).filter(r=>r.status==='succeeded' && !ready.has(r.shot_id)).map(r=>r.shot_id);
      impact['restored_'+key]=restored;
    }
    if(preview) return impact;
    Object.assign(changes,saveScript(store,ws,after,base,request_id,label));
    if(atlas) Object.assign(changes,store.saveCandidates({baseId:base.id,requestId:'atlas/'+request_id,
      node:'scene_atlas',items:[atlas]}).revisions);
    if(actions && !equal(before.packages.action_input,after.packages.action_input))
      Object.assign(changes,saveActions(store,ws,actions,{...base,selections:{...base.selections,...changes}},request_id,label));
    if(plan) Object.assign(changes,saveBoard(store,ws,plan,{...base,selections:{...base.selections,...changes}},request_id,label));
    if(stageOnly)return {...changes,...target.changes};
    const receipt=store.publish({baseId:base.id,requestId:request_id,changes,derived:target.changes});
    if(!actionScope(ws)) ws.action_stage=null;
    if(!boardScope(ws)) ws.storyboard_stage=null;
    if(!atlasScope(ws) && !equal(before.packages.scene_input,after.packages.scene_input)) ws.atlas_stage=null;
    if(artChanged && ws.art_stage) ws.art_stage={...ws.art_stage,candidates:{}};
    apply(store,ws,ws.keyframe_stage,transitions);
    return {...impact,publication_id:receipt.publicationId};
  });
}

export function finishScript(ws,result,requestId,transitions={}) {
  if(!ws.script_stage?.script?.packages?.action_input) {
    const previous=ws.script_stage;
    ws.script_stage=result;
    try {openScript(ws,transitions);}
    catch(error) { ws.script_stage=previous;throw error; }
  } else {
    const {base_id}=openScript(ws,transitions);
    changeScript(ws,{base_id,request_id:requestId},false,transitions,result);
  }
  return ws.script_stage;
}

export function pipelineBase(ws) {
  return using(ws,store=>store.head,true);
}

export function publishedOverrides(ws,id) {
  if(!existsSync(join(ws.run_dir,'state.sqlite'))) return;
  return using(ws,store=>store.readOverrides(id));
}

export function publishOverrides(ws,previous,video,config) {
  if(!existsSync(join(ws.run_dir,'state.sqlite'))) return;
  return using(ws,store=>{
    const base=store.openSnapshot();
    const current=store.readOverrides();
    if(current && !equal(previous,current)) throw conflict('视频设置已更新，请刷新');
    if(equal(previous,video)) return base.id;
    const staged={...ws};
    const settings={...video,config};
    bindVideoSettings(staged,settings);
    const {transitions}=video;
    const {changes}=project(store,staged,base.selections,ws.keyframe_stage,transitions,true);
    const overrides=current?{video}:{video,legacy:previous};
    const {publicationId}=store.publish({baseId:base.id,requestId:randomUUID(),changes,overrides});
    bindVideoSettings(ws,settings);
    apply(store,ws,ws.keyframe_stage,transitions);
    return publicationId;
  });
}

// 批量执行将每个节点的候选叠加在固定发布上，供下一条边复核。
// 检查点只记选中的版本引用。失败或进程退出都不会切换业务 HEAD。
export function stagePipeline(ws,settings,job,checkpoint) {
  const {thread_id:thread,base_id:baseId}=job;
  const {transitions,video}=settings;
  const {view,history}=incrementalSnapshot(ws,settings);
  const base=using(ws,store=>store.openSnapshot(baseId));
  const saved=checkpoint.read('incremental/selection');
  const changes={...(saved?.changes??history)};
  const target={id:baseId,selections:{...base.selections,...changes}};
  const fields=['script','atlas','action','storyboard','art','camera_fallback','keyframe','seedance'];
  const assign=(values)=>{
    Object.assign(changes,values);
    Object.assign(target.selections,values);
  };
  function clear() {
    for(const name of fields) view[name+'_stage']=null;
    for(const key of Object.keys(target.selections))
      if(/^(script|action_sequence|scene_atlas|art_asset|storyboard|camera_setup|keyframe|seedance)\//.test(key))
        assign({[key]:null});
  }
  function refresh(store) {
    if(store.head!==baseId) throw conflict('批量生成期间项目已更新，请刷新');
    const linked={};
    apply(store,view,view.keyframe_stage,transitions,target,settings.visual?linked:null);
    assign(linked);
  }
  if(saved) {
    if(saved.baseId!==baseId) throw conflict('增量检查点基准不匹配');
    if(saved.reset) clear();
    assign(saved.changes);
    view.script_stage={...view.script_stage,...saved.script};
    if(saved.board) view.storyboard_stage={...view.storyboard_stage,...saved.board};
    using(ws,refresh);
  }
  let reset=Boolean(saved?.reset);
  function record(name,data,model,scope) {
    using(ws,store=>{
      if(store.head!==baseId) throw conflict('批量生成期间项目已更新，请刷新');
      const requestId='stage/'+thread+'/'+name+'/'+randomUUID();
      const label='增量生成';
      const script=view.script_stage,board=view.storyboard_stage;
      if(name==='script' && script?.script_scope) {
        // 定稿输入变化时，比对新剧本各场、图集和美术输入，与工作台重生成共用联动规则。
        assign(changeScript(view,{base_id:baseId,request_id:requestId},false,transitions,
          {...data,node_id:'script_node_v2',model},{},true)??{});
      } else if(name==='script') {
        clear();
        reset=true;
        view.script_stage={...data,node_id:'script_node_v2',model,script_scope:script?.script_scope??thread};
        assign(saveScript(store,view,view.script_stage,target,requestId,label));
      } else if(name==='action') {
        script.action_scope??=thread;
        const stage={node_id:'action_sequence_node_v3',model,all_ready:true,action_results:data,action_inputs:script.action_inputs};
        validateActions(stage);
        assign(saveActions(store,view,stage,target,requestId,label));
      } else if(name==='atlas') {
        script.atlas_scope??=thread;
        const retain=retainLocations(view.atlas_stage,data,scope?.location_ids);
        assign(recordAtlas(store,view,data,requestId,retain,target));
      } else if(name==='art') {
        script.art_scope??=thread;
        view.art_stage=data;
        assign(recordArt(store,view,data,baseId,requestId));
      } else if(name==='storyboard') {
        if(data.repaired) {
          const repaired=rebuildScript(script,masterOf(data.repaired.scriptStage));
          assign(saveScript(store,view,repaired,target,requestId,label));
          const actions={...view.action_stage,action_inputs:repaired.action_inputs,action_results:data.repaired.actions};
          validateActions(actions);
          assign(saveActions(store,view,actions,target,requestId,label));
        }
        view.storyboard_stage={...board,board_scope:board?.board_scope??thread};
        const plan=splitBoard({...data,node_id:'storyboard_node_v2',uses_atlas:true,model});
        const ids=new Set(plan.items.map(i=>i.raw.shot_id));
        for(const key of Object.keys(target.selections)) {
          if((key.startsWith(boardPrefix(view)) && key!==boardManifest(view) ||
              /^(camera_setup|keyframe|seedance)\//.test(key)) && !ids.has(key.split('/').at(-1)))assign({[key]:null});
        }
        assign(saveBoard(store,view,plan,target,requestId,label));
      } else if(name==='camera') {
        board.camera_scope??=thread;
        assign(recordCameras(store,view,data.shot_attempts??data.results,baseId,requestId,model,target.selections));
      } else if(name==='keyframe') {
        board.frame_scope??=thread;
        assign(recordFrames(store,view,data.shot_attempts??data.results,baseId,requestId,model,target));
      }
      refresh(store);
      const scopes=(stage,keys)=>stage && Object.fromEntries(keys.map(k=>[k,stage[k]]));
      checkpoint.write('incremental/selection',{baseId,changes,reset,
        script:scopes(view.script_stage,['script_scope','action_scope','art_scope','atlas_scope']),
        board:scopes(view.storyboard_stage,['board_scope','camera_scope','frame_scope','keyframe_routes'])});
    });
  }
  function publish() {
    return using(ws,store=>{
      refresh(store);
      if(!view.action_stage?.all_ready || !view.storyboard_stage?.all_ready || !view.atlas_stage?.all_ready ||
        settings.art && !view.art_stage?.all_ready || settings.camera && !view.camera_fallback_stage?.all_ready ||
        settings.visual && !view.keyframe_stage?.all_ready) throw conflict('批量结果未通过依赖校验，保留原版本');
      const delta=Object.fromEntries(Object.entries(changes).filter(([slot,id])=>(base.selections[slot]??null)!==id));
      const {publicationId}=store.publish({baseId,requestId:'pipeline/'+thread,changes:delta,runId:thread});
      for(const name of fields) {
        const key=name+'_stage';
        ws[key]=view[key] && {...view[key],publication_id:publicationId};
      }
      bindVideoSettings(ws,video);
      return publicationId;
    });
  }
  return {view,record,publish};
}

// 整批重新规划沿用剧本历史，下游使用新的范围。每一步只写候选，按生成顺序
// 将同一批次的版本传给依赖方。最终校验完成后一次性移动 HEAD。
export function publishPipeline(ws,stages,baseId,requestId,transitions={},runId) {
  return using(ws,store=>{
    const base=store.openSnapshot();
    if(base.id!==baseId) throw conflict('批量生成期间项目已更新，请刷新');
    const next={...stages,session_id:ws.session_id,run_dir:ws.run_dir};
    // 进程可能在保存部分候选后中断。续跑必须重用相同的槽位和请求回执。
    const batchScope=runId??randomUUID();
    const script=rebuildScript(next.script_stage,masterOf(next.script_stage));
    script.script_scope=ws.script_stage?.script_scope??batchScope;
    script.action_scope=batchScope;
    next.script_stage=script;
    const board=next.storyboard_stage={...next.storyboard_stage,board_scope:batchScope};
    if(next.camera_fallback_stage) board.camera_scope=batchScope;
    if(next.keyframe_stage) board.frame_scope=batchScope;
    validateActions(next.action_stage);
    const plan=splitBoard(board);
    materialize(next,plan);
    const changes={},target={id:baseId,selections:{}};
    for(const [key,id] of Object.entries(base.selections)) {
      if(/^(script|action_sequence|scene_atlas|art_asset|storyboard|camera_setup|keyframe|seedance)\//.test(key))
        changes[key]=null;
      else target.selections[key]=id;
    }
    function add(revisions) {
      Object.assign(changes,revisions);
      Object.assign(target.selections,revisions);
    }
    const label='批量生成';
    add(saveScript(store,next,script,target,requestId,label));
    add(saveActions(store,next,next.action_stage,target,requestId,label));
    if(next.atlas_stage) {
      script.atlas_scope=batchScope;
      add(recordAtlas(store,next,next.atlas_stage,'atlas/'+requestId));
      next.atlas_stage=resolveAtlas(store,next,target.selections);
    }
    if(next.art_stage) {
      script.art_scope=batchScope;
      add(recordArt(store,next,next.art_stage,baseId,'art/'+requestId));
    }
    add(saveBoard(store,next,plan,target,'board/'+requestId,label));
    if(next.camera_fallback_stage)
      add(recordCameras(store,next,next.camera_fallback_stage.results,baseId,'camera/'+requestId,'pipeline',target.selections));
    if(next.keyframe_stage)
      add(recordFrames(store,next,successful(next.keyframe_stage),baseId,'frames/'+requestId,next.keyframe_stage.model,target));
    apply(store,next,next.keyframe_stage,transitions,target);
    for(const stage of [next.atlas_stage,next.camera_fallback_stage,next.keyframe_stage])
      if(stage && !stage.all_ready) throw conflict('批量结果未通过依赖校验，保留原版本');
    const {publicationId}=store.publish({baseId,requestId,changes,runId});
    for(const key of Object.keys(stages)) {
      ws[key]=next[key];
      if(ws[key]) ws[key].publication_id=publicationId;
    }
    return publicationId;
  });
}

// 在模型调用前固定基准。只允许同一次连续执行的并行美术分支先发布一次。
export function sceneRepairBase(ws){
  if(!ws?.script_stage?.script_scope || !actionScope(ws))return null;
  return using(ws,store=>store.head);
}

export function publishSceneRepair(ws,result,baseId,requestId,transitions={},sceneId){
  if(!result.all_ready||!result.repaired||!baseId)throw conflict('缺少完整修复结果');
  return using(ws,store=>{
    const base=store.openSnapshot();
    const owner=ws.workflow_job;
    if(base.parent_id===baseId && owner?.status==='running' && owner.job_id &&
        ws.latest_job?.workflow_id===owner.job_id && ws.latest_job.job_id===requestId &&
        ws.art_job?.workflow_id===owner.job_id && ws.art_job.job_id &&
        store.one("SELECT 1 FROM receipts WHERE command='publish' AND request_id=? AND publication_id=?",ws.art_job.job_id,base.id))
      baseId=base.id;
    if(base.id!==baseId||base.selections[scriptSlot(ws)]!==ws.script_stage.revision_id)
      throw conflict('修复期间项目已有新版本，保留原项目');
    const {repaired,...generated}=result;
    const master=masterOf(repaired.scriptStage);
    let rows=repaired.actions;
    if(sceneId){
      // 局部结果只含一场。发布前在同一基准上拼回全剧，其他场可能仍在等待重新生成。
      const prior=masterOf(ws.script_stage);
      if(!boardScope(ws) || !prior[sceneId] || !master[sceneId] || rows?.length!==1 || rows[0].scene_id!==sceneId)
        throw conflict('修复结果与所选场次不匹配');
      prior[sceneId].script=master[sceneId].script;
      if(!equal(prior,master))throw conflict('单场修复不能修改其他场次或资产');
      rows=ws.action_stage.action_results.map(row=>row.scene_id===sceneId ? repaired.actions[0] : row);
    }
    const script=rebuildScript(ws.script_stage,master);
    const before=ws.script_stage.script.packages;
    if(!equal(before.art_input,script.packages.art_input)||!equal(before.scene_input,script.packages.scene_input)
      || !equal(ws.script_stage.action_inputs.map(a=>a.lines),script.action_inputs.map(a=>a.lines)))
      throw conflict('修复不能改变资产或对白');
    const actions={...ws.action_stage,action_inputs:script.action_inputs,action_results:rows,all_ready:true,failed_scenes:[]};
    validateActions(actions);
    const plan=sceneId ? mergeBoardScene(store,ws,base,generatedScene(generated,sceneId),sceneId) : splitBoard(generated);
    const board=materialize({...ws,storyboard_stage:{...ws.storyboard_stage,board_scope:boardScope(ws)??randomUUID()}},plan);
    for(const [i,a] of actions.action_results.entries()){
      if(sceneId && sceneId!==a.scene_id)continue;
      const input=board.storyboard_inputs[i];
      const intact=!sceneId && equal(script.script[a.scene_id],ws.script_stage.script[a.scene_id]) &&
        equal(a,ws.action_stage.action_results[i]);
      if(!equal(a.action_sequence,input?.action_output?.[a.scene_id]?.action_sequence)
        || (!intact && !equal(a.action_sequence.flatMap(row=>row.dialogues),actions.action_inputs[i].lines)))
        throw conflict('修复后动作与剧本或分镜不一致');
    }
    const label='场景约束修复';
    const view={...ws,script_stage:script,action_stage:actions,storyboard_stage:board};
    const changes=saveScript(store,view,script,base,requestId,label);
    const target=()=>({...base,selections:{...base.selections,...changes}});
    Object.assign(changes,saveActions(store,view,actions,target(),requestId,label));
    Object.assign(changes,saveBoard(store,view,plan,target(),requestId,label));
    const old=ws.storyboard_stage?.storyboard_sheet?.shots??[];
    const changed=new Set();
    const ids=new Set(board.storyboard_sheet.shots.map(s=>s.shot_id));
    for(const shot of old){
      if(!ids.has(shot.shot_id)){
        changes[shotSlot(view,shot.shot_id)]=null;
        for(const key of downstreamKeys(view,shot.shot_id))changes[key]=null;
      }
    }
    for(const [i,s] of board.storyboard_sheet.shots.entries()){
      if(sceneId && s.scene_id!==sceneId)continue;
      if(!equal(s,old[i])||!equal(old[i-1],board.storyboard_sheet.shots[i-1]))changed.add(s.shot_id);
    }
    const derived=project(store,view,target().selections,ws.keyframe_stage,transitions,true,true,view.storyboard_stage,changed).changes;
    apply(store,view,ws.keyframe_stage,transitions,{...base,selections:{...target().selections,...derived}});
    const receipt=store.publish({baseId,requestId,changes,derived});
    for(const key of ['script_stage','action_stage','storyboard_stage','atlas_stage','art_stage','camera_fallback_stage','keyframe_stage','seedance_stage']){
      if(view[key])ws[key]={...view[key],publication_id:receipt.publicationId};
      else ws[key]=view[key];
    }
    return ws.storyboard_stage;
  });
}
