import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {hash,conflict,checkPublicationBase} from './state/manager.mjs';
import {incrementalSnapshot,adoptIncrementalHistory} from './state/keyframes.mjs';
import {stageDecision} from './incremental-dependencies.mjs';
import {bindVideoSettings,currentRequests} from './state/videos.mjs';
import {pendingTasks} from './state/paid-tasks.mjs';
import {currentVideoPlan} from './seedance-plan.mjs';

const byShot=stage=>new Map((stage?.results??[]).map(row=>[row.shot_id,row]));
const good=row=>row?.status==='succeeded';
const digest=value=>hash(JSON.stringify(value));
const ready='当前输入与已采用版本匹配';
const waiting='上游更新后按实际内容复核';
const fields={duration:'时长',prompt:'提示词',model:'模型',first_frame:'首帧',last_frame:'尾帧',
  mode:'首尾帧模式',input_fingerprint:'最终请求参数'};
const stages=['script','atlas','action','storyboard','art','camera_fallback','keyframe','seedance'];

export function checkIncrementalBase(ws) {
  const path=join(ws.run_dir,'state.sqlite');
  if(!existsSync(path)) return checkPublicationBase(ws.run_dir,null);
  const db=new DatabaseSync(path,{readOnly:true});
  try {checkPublicationBase(ws.run_dir,db.prepare('SELECT head_id FROM project').get().head_id);}
  finally {db.close();}
}

// 计划和执行共用同一个版本投影。只有已通过基准校验的执行才允许采用历史匹配项。
export function projectPlan(ws,settings) {
  const snapshot=incrementalSnapshot(ws,settings);
  return describePlan(snapshot.view,settings,snapshot);
}

// 交付只能读取当前发布。即使历史版本完全匹配，也须先由增量执行或用户明确采用。
export function deliverySnapshot(ws,settings,{includePlan=false}={}) {
  const snapshot=incrementalSnapshot(ws,settings,{includeHistory:false});
  const {view}=snapshot;
  const pending=new Set();
  const managed=view.script_stage?.script_scope && view.storyboard_stage?.frame_scope;
  const plan=(managed || includePlan) && describePlan(view,settings,snapshot);
  if(managed) {
    for(const item of plan.items) {
      if(item.node==='seedance' && item.decision!=='reuse') pending.add(item.shot_id);
    }
  }
  return {view,pending,base_id:snapshot.base_id,...(includePlan && {plan})};
}

export function adoptIncrement(ws,settings,expected) {
  let snapshot=incrementalSnapshot(ws,settings);
  if(expected) verifyPlan(describePlan(snapshot.view,settings,snapshot),expected);
  if(Object.keys(snapshot.history).length) {
    snapshot=adoptIncrementalHistory(snapshot,settings);
  }
  syncProjectView(ws,snapshot.view,settings);
  return snapshot;
}

// 将已经解析过的工作区视图交给节点适配器。这里不选择版本，不写业务库。
export function syncProjectView(ws,view,settings) {
  for(const name of stages) ws[name+'_stage']=view[name+'_stage'];
  bindVideoSettings(ws,settings.video);
}

export function remainingPlan(ws,settings) {
  const snapshot=adoptIncrement(ws,settings);
  return describePlan(snapshot.view,settings,snapshot);
}

function describePlan(view,settings,{base_id,history}) {
  const {visual,video}=settings;
  const restored=new Set(Object.values(history));
  const items=[];
  function add(node,decision,reason,row={},scope={}) {
    const reused=decision==='reuse' && restored.has(row?.revision_id);
    items.push({node,decision,reason:reused?'历史版本与当前依赖匹配':reason,...scope,
      ...(row?.revision_id && {revision_id:row.revision_id}),...(reused && {historical:true}),
      ...(row?.changed_dependency && {field:row.changed_dependency.selector}),
      ...(row?.changed_fields && {fields:row.changed_fields})});
  }
  const confirmed=view.session.stage==='confirmed';
  add('outline',confirmed?'reuse':'blocked',confirmed?'大纲已定稿':'等待大纲定稿');
  const scriptDecision=stageDecision(view,'script',settings);
  const script=confirmed && scriptDecision.reuse;
  add('script',!confirmed?'recheck':script?'reuse':'run',!confirmed?waiting:scriptDecision.sync?'复用剧本正文，同步新的导演要求':script?ready:
    view.script_stage?'定稿输入已变化':'尚未生成剧本',view.script_stage);
  const usesAtlas=visual || !!view.script_stage?.script?.packages;
  const {reuse:atlas,field:atlasField,target:atlasTarget}=stageDecision(view,'atlas',settings);
  const waitingAtlas=scene=>usesAtlas && !atlas &&
    (!atlasTarget.location_ids || !scene?.location || atlasTarget.location_ids.includes(scene.location.id));
  if(usesAtlas || !script) add('atlas',!script?'recheck':atlas?'reuse':'run',
    !script?waiting:atlas?ready:atlasField?'场景图集匹配要求已变化':'场景图集缺失或不完整',
    view.atlas_stage,{...(atlasTarget.location_ids && {location_ids:atlasTarget.location_ids}),...(atlasField && {field:atlasField})});
  const scenes=view.script_stage?.script?.scenes??[];
  const dirtyScenes=new Set();
  for(const node of ['action','storyboard']) {
    const stage=view[node+'_stage'];
    const rows=new Map((stage?.[node+'_results']??[]).map(row=>[row.scene_id,row]));
    const {reuse:complete,target,fields}=stageDecision(view,node,settings);
    for(const scene of scenes.length?scenes:[{}]) {
      const row=rows.get(scene.id);
      const stale=scene.id?target.scene_ids.includes(scene.id):!complete;
      const field=fields.get(scene.id);
      const deferred=!script || node==='storyboard' && (dirtyScenes.has(scene.id) || waitingAtlas(scene));
      if(deferred || stale)dirtyScenes.add(scene.id);
      add(node,deferred?'recheck':stale?'run':'reuse',deferred?waiting:stale?
        field==='direction_spec'?'导演要求已变化':field?'本场上游输入已变化':
        row?.issues?.join('，') || '本场未生成或已过期':ready,stage,scene.id?{scene_id:scene.id,...(field && {field})}:{});
    }
  }
  const fingerprints=[];
  const art=view.art_stage;
  if(settings.art??visual) {
    const artDecision=stageDecision(view,'art',settings);
    const assets=[...(art?.characters??[]),...(art?.props??[]).filter(a=>a.needs_reference_image!==false)];
    assets.sort((a,b)=>a.id.localeCompare(b.id));
    for(const asset of assets.length?assets:[null]) {
      const reuse=asset?!artDecision.target.asset_ids.includes(asset.id):artDecision.reuse;
      add('art',!script?'recheck':reuse?'reuse':'run',!script?waiting:reuse?ready:'资产缺失或已过期',
        asset,asset?{asset_id:asset.id}:{});
    }
  }
  if(settings.camera??visual) {
    const shots=view.storyboard_stage?.storyboard_sheet?.shots??[];
    const cameras=byShot(view.camera_fallback_stage),frames=byShot(view.keyframe_stage),videos=byShot(view.seedance_stage);
    const pending=new Set();
    const camerasToRun=new Set(stageDecision(view,'camera',settings).target.shot_ids);
    const framesToRun=stageDecision(view,'keyframe',settings);
    const reroute=new Set(framesToRun.target.shot_ids);
    for(const shot of shots) {
      const {shot_id:id,scene_id}=shot, camera=cameras.get(id), frame=frames.get(id);
      const recheck=!script || dirtyScenes.has(scene_id);
      add('camera',recheck?'recheck':camerasToRun.has(id)?'run':'reuse',recheck?waiting:!camerasToRun.has(id)?ready:
        camera?.issue || '机位底图未生成',camera,{shot_id:id});
      if(!visual) continue;
      const source=frame?.continuity_reference_shot_id ?? frame?.edit_reference?.shot_id;
      const validate=pending.has(source) || recheck || !good(camera) || frame?.status==='pending_validation' ||
        !art?.all_ready && (!frame || !good(frame));
      if(validate || reroute.has(id))pending.add(id);
      add('keyframe',validate?'recheck':reroute.has(id)?'run':'reuse',validate?waiting:!reroute.has(id)?ready:
        good(frame)?'首帧路由、摆位或修订要求已变化':frame?.issue || '首帧未生成',frame,
        {shot_id:id,...(framesToRun.fields.has(id) && {field:framesToRun.fields.get(id)})});
    }
    if(!shots.length) for(const node of visual?['camera','keyframe','seedance']:['camera']) add(node,'recheck','分镜就绪后确定镜头范围');
    if(visual) {
      const sheet=view.keyframe_stage?.storyboard_sheet;
      const entries=new Map((sheet?currentVideoPlan(sheet,video).shots:[]).map(e=>[e.shot_id,e]));
      const requests=currentRequests(view,view.keyframe_stage);
      const tasks=entries.size?pendingTasks(view):[];
      for(const [i,shot] of shots.entries()) {
        const id=shot.shot_id,clip=videos.get(id),entry=entries.get(id);
        const transition=entry?.transition_to_next ?? video.modes?.[id] ?? settings.transitions[id] ?? shot.transition_to_next;
        const tail=entry?.last_frame_from_shot_id ?? (transition==='continuous'?shots[i+1]?.shot_id:null);
        const scope={shot_id:id,...(tail && {tail_shot_id:tail})};
        if(pending.has(id) || pending.has(tail) || !entry) {
          add('seedance','recheck',waiting,clip,scope);
          continue;
        }
        if(entry.blocked || !entry.input) {
          add('seedance','blocked','缺少有效的首尾帧或镜头输入',clip,scope);
          continue;
        }
        const fp=requests.get(id)?.input_fingerprint;
        fingerprints.push([id,fp]);
        if(!fp && view.storyboard_stage.frame_scope) {
          add('seedance','blocked','请检查参考帧、视频参数和模型配置',clip,scope);
          continue;
        }
        const task=tasks.find(t=>t.shot_id===id && fp===t.input_fingerprint);
        if(task && !task.remote_id) add('seedance','blocked','提交回执不明，请先核对平台任务',clip,scope);
        else if(good(clip) && fp && clip.input_fingerprint===fp) add('seedance','reuse',ready,clip,scope);
        else add('seedance','review',task?'已受理，审核后只续查原任务':clip?.status==='missing'?'视频文件缺失或损坏':
          clip?.changed_fields?.map(f=>fields[f]??f).join('、') || (clip?'旧视频无法验证当前输入':'尚未生成视频'),
          clip,{...scope,...(task && {resume:true})});
      }
    }
  }
  const review_shot_ids=items.filter(i=>i.decision==='review').map(i=>i.shot_id);
  const counts=Object.fromEntries(['run','reuse','recheck','review','blocked'].map(k=>[k,items.filter(i=>i.decision===k).length]));
  // 按已确定的生成单元估算首轮调用。图集匹配是本地操作，审核通过前没有视频提交。
  const estimate={generation_calls:0,video_submissions:0,video_resumes:0};
  for(const item of items) {
    if(item.decision==='review') estimate[item.resume?'video_resumes':'video_submissions']++;
    if(item.decision!=='run' || item.node==='atlas' ||
      item.node==='camera' && !view.atlas_stage?.sceneFile) continue;
    estimate.generation_calls+=item.node==='storyboard' && view.script_stage?.script?.packages ? 3 : 1;
  }
  const plan={estimate,session_id:view.session_id,turn_number:view.session.turn_count,base_id,include_visual:visual,
    items,counts,review_shot_ids,history_count:restored.size};
  return {...plan,plan_id:digest([plan,settings.options,settings.transitions,video.prompts,video.durations,video.modes,
    video.config.model,settings.placement,view.session.last_result?.script_input,view.storyboard_stage?.keyframe_routes,
    view.session.last_result?.direction_spec,settings.restart===true,fingerprints])};
}

export function verifyPlan(plan,body) {
  if((body.plan_id!==undefined && plan.plan_id!==body.plan_id) ||
    (body.base_id!==undefined && plan.base_id!==body.base_id))
    throw conflict('增量计划已过期，请刷新预览后再执行');
}
