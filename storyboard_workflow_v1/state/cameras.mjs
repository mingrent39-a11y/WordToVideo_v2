import { framingActions } from '../visual-stages.mjs';
import { shotSlot } from './storyboards.mjs';
import { viewOf } from './atlas.mjs';
import { existsSync, realpathSync } from 'node:fs';
import { relative, sep } from 'node:path';
import { compare } from '../../camera_setup_node_v2/transition.mjs';
import { conflict, hash, objectPath, storeObject } from './manager.mjs';
import { imageType, readImage, portable, local } from './images.mjs';

export const cameraSlot = (ws,id) => 'camera_setup/'+ws.storyboard_stage.camera_scope+'/'+id;
const digest = value => hash(JSON.stringify(value ?? null));

// 机位诊断、耗时、路径和导出文件名不参与首帧失效判定。
export function cameraContext(camera) {
  const { framing, meta } = camera ?? {};
  return digest([framing?.frame_layout,framing?.character_states,
    meta?.source_size && [meta.reference_view_id,meta.crop_box,meta.source_size]]);
}

export function recordCameras(store,ws,results,baseId,requestId,model,selections=store.openSnapshot(baseId).selections) {
  const shots=new Map(ws.storyboard_stage.storyboard_sheet.shots.map(s=>[s.shot_id,s]));
  const sources=new Map();
  const items=results.filter(c=>c?.status==='succeeded' && !c.revision_id).map(c=>{
    const id=c.shot_id, shot=shots.get(id);
    if (!shot) throw conflict('机位不属于当前分镜');
    const bytes=readImage(ws.run_dir,c.camera_base_image);
    const image=storeObject(store.root,bytes,imageType(bytes));
    const metadata=portable(c,ws.run_dir);
    delete metadata.camera_base_image;
    delete metadata.camera_image;
    const dependencies=[];
    const add=(source,selector,value)=>dependencies.push({source,selector,hash:digest(value),
      revision:selections[source],purpose:'generation'});
    const source=shotSlot(ws,id);
    add(source,'opening_camera',shot.opening_camera);
    if(shot.aspect_ratio)add(source,'aspect_ratio',shot.aspect_ratio);
    if (!shot.opening_camera?.crop_box) add(source,'first_frame',shot.first_frame);
    if (shot.video_spec && !shot.opening_camera?.crop_box) {
      add(source,'video_spec.camera_movement',shot.video_spec.camera_movement);
      add(source,'framing_actions',framingActions(shot.video_spec.action_sequence));
    }
    const file=c.meta?.source_image;
    const view=viewOf(ws.atlas_stage,c.meta?.reference_view_id);
    if(view) {
      if(view.status!=='succeeded') throw conflict('机位引用的场景图已损坏');
      if(file && existsSync(file) && relative(realpathSync(ws.run_dir),realpathSync(file)).split(sep)[0]!=='..') {
        if(!sources.has(file)) sources.set(file,hash(readImage(ws.run_dir,file)));
        if(sources.get(file)!==view.image_sha) throw conflict('取景原图与当前图集不一致，请重新架设机位');
      }
      metadata.meta.source_image='project:/'+relative(ws.run_dir,view.image);
      dependencies.push({source:view.slot,selector:'image',hash:view.image_sha,
        revision:view.revision_id,purpose:'generation'});
    } else if (file && existsSync(file) && relative(realpathSync(ws.run_dir),realpathSync(file)).split(sep)[0]!=='..') {
      metadata.meta.source_image='project:/'+relative(realpathSync(ws.run_dir),realpathSync(file));
      if (!sources.has(file)) sources.set(file,hash(readImage(ws.run_dir,file)));
      dependencies.push({source:'scene_atlas/'+c.meta.reference_view_id,selector:'image',
        hash:sources.get(file),purpose:'generation'});
    }
    const inputHash=digest([dependencies,model,c.framing,c.meta?.crop_box]);
    return {slot:cameraSlot(ws,id),kind:'camera_image',entityIds:[id],inputHash,outputHash:image.sha,
      data:{metadata,image:image.sha,type:image.type,model:model??null,input_fingerprint:inputHash},
      assets:[{...image,role:'camera_base_image'}],dependencies};
  });
  return items.length ? store.saveCandidates({requestId,baseId,node:'camera_setup',items}).revisions : {};
}

// 单镜切换会影响与前、后镜之间的衔接。重新用已选的裁剪框计算，不能沿用旧邻镜的结论。
function transitionsFor(shots,results) {
  const byId=new Map(results.map(r=>[r.shot_id,r]));
  const jobs=shots.map(s=>{
    const camera=byId.get(s.shot_id);
    const meta=camera?.meta;
    return {camera,ready:camera?.status==='succeeded' && !!meta?.crop_box,
      location:s.opening_camera?.location_id,source:meta?.source_image,box:meta?.crop_box,
      movement:s.video_spec?.camera_movement,forceCut:s.transition_to_next!=='continuous'};
  });
  for (const [i,job] of jobs.entries()) {
    if (job.ready && Object.hasOwn(job.camera,'transition')) {
      job.camera.transition_analysis=compare(job,jobs[i+1]);
      job.camera.transition=job.camera.transition_analysis.transition;
    }
  }
}

export function resolveCameras(store,ws,selections,changedViews,changes,changedShots) {
  const previous=ws.camera_fallback_stage;
  if (!ws.storyboard_stage.camera_scope) return previous;
  const shots=ws.storyboard_stage.storyboard_sheet.shots;
  const failures=new Map((previous?.results??[]).filter(c=>c && !c.revision_id && c.status!=='succeeded')
    .map(c=>[c.shot_id,c]));
  const results=[], sources=new Map();
  for (const shot of shots) {
    const id=shot.shot_id;
    const selected=selections[cameraSlot(ws,id)];
    if (!selected) {
      if (failures.has(id)) results.push(failures.get(id));
      continue;
    }
    function evaluate(revision) {
      const {image,type,metadata}=revision.data;
      const path=objectPath(ws.run_dir,image,type);
      const result={...local(metadata,ws.run_dir),camera_base_image:path,camera_image:{file_path:path},
        image_sha:image,revision_id:revision.id,version:revision.version,freshness:'fresh'};
      try { store.readObject(image); }
      catch {
        result.status=result.freshness='missing';
        result.issue='机位底图丢失或损坏';
      }
      if(ws.storyboard_stage.pending_script?.[shot.scene_id]) {
        result.status=result.freshness='stale';
        result.issue='剧本已更新，请先更新本场分镜';
      }
      if((result.meta?.target_aspect_ratio??'16:9')!==(shot.aspect_ratio??'16:9')){
        result.status=result.freshness='stale';
        result.issue='画幅已变更，请重新取景';
      }
      const view=viewOf(ws.atlas_stage,result.meta?.reference_view_id);
      let dependencies=revision.dependencies;
      if(view && !dependencies.some(d=>d.source_key.startsWith('scene_atlas/'))) {
        // 早期本地取景只保留了库外路径。首次登记图集时的选图是这些旧机位的基准。
        const first=store.one('SELECT output_hash FROM artifact_revisions WHERE slot_id=? AND version=1',view.slot);
        dependencies=[...dependencies,{source_key:view.slot,value_hash:first?.output_hash}];
      }
      for (const dep of dependencies) {
        if (result.status!=='succeeded') break;
        let actual;
        if (dep.source_key.startsWith('storyboard/')) {
          actual=dep.selector==='framing_actions' ? digest(framingActions(shot.video_spec?.action_sequence))
            : digest(dep.selector.split('.').reduce((v,part)=>v?.[part],shot));
          // 旧机位记录的是完整动作。仅在能核实原分镜和原摘要时按取景字段比较。
          if(dep.selector==='video_spec.action_sequence' && dep.observed_revision && actual!==dep.value_hash) {
            const prior=store.getRevision(dep.observed_revision).data.raw?.shot_spec?.action_sequence;
            if(prior && digest(prior)===dep.value_hash &&
                digest(framingActions(prior))===digest(framingActions(shot.video_spec?.action_sequence))) continue;
          }
        } else if (dep.source_key.startsWith('scene_atlas/')) {
          if(view) {
            actual=view.status==='succeeded'?view.image_sha:null;
            if(actual===dep.value_hash) result.meta.source_image=view.image;
          } else {
            const file=result.meta?.source_image;
            if (!sources.has(file)) sources.set(file,file && existsSync(file) ? hash(readImage(ws.run_dir,file)) : null);
            actual=sources.get(file);
          }
        }
        if (actual!==undefined && actual!==dep.value_hash) {
          result.status=result.freshness='stale';
          result.issue='取景依据已变化，请重新架设机位';
          result.changed_dependency={source:dep.source_key,selector:dep.selector};
        }
      }
      return result;
    }
    let result=evaluate(store.getRevision(selected));
    const viewId=result.meta?.reference_view_id;
    if((changedViews?.has(viewId) || changedShots?.has(id)) && result.status!=='succeeded') {
      for(const row of store.publishedRevisions(cameraSlot(ws,id))) {
        if(row.id===selected) continue;
        const revision=store.getRevision(row.id);
        if(!changedShots?.has(id) && revision.data.metadata.meta?.reference_view_id!==viewId) continue;
        const candidate=evaluate(revision);
        if(candidate.status!=='succeeded') continue;
        changes[cameraSlot(ws,id)]=row.id;
        result=candidate;
        break;
      }
    }
    results.push(result);
  }
  if (!previous && !results.length) return null;
  transitionsFor(shots,results);
  const failed_shots=results.filter(c=>c.status!=='succeeded').map(({shot_id,status,issue})=>({shot_id,status,issue}));
  return {...previous,results,failed_shots,all_ready:results.length===shots.length && !failed_shots.length};
}
