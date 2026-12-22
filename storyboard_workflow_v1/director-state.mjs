import {dashboard} from './state/dashboard.mjs';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {conflict,hash} from './state/manager.mjs';
import {withStore} from './state/runs.mjs';
import {needsScript} from './state/outlines.mjs';
import {deliverySnapshot} from './incremental-plan.mjs';
import {inspectDelivery} from './final-video.mjs';
import {interactionState,runWorkflow} from './workflow-service.mjs';
import {intervention} from './project-runtime.mjs';
import {badInput,directorNodes,generationTools} from './director-tools.mjs';
import {cleanIssueMessage} from '../shared/agent-error-log.mjs';

const names={action_sequence:'action',scene_atlas:'atlas',art_asset:'art',camera_setup:'camera',camera_fallback:'camera'};
export const nodeName=name=>names[name]??name;
const pick=(obj,keys)=>Object.fromEntries(keys.filter(k=>obj?.[k]!=null).map(k=>[k,obj[k]]));
const version=row=>pick(row,['status','revision_id','version']);
const groupCounts=(items,key)=>Object.fromEntries(Object.entries(Object.groupBy(items,i=>i[key])).map(([k,v])=>[k,v.length]));
const digest=data=>hash(JSON.stringify(data));
const index=(items,key='shot_id')=>new Map(items?.map(row=>[row[key],row]));

// 工具只返回创作字段和可追溯的版本引用。避免把模型配置、文件、网关响应、回执凭证送进上下文。
export function publicResult(value) {
  if(typeof value==='string') return value
    .replace(/(?:https?:\/\/|file:\/\/|data:|project:\/|\/(?:Users|private|tmp|var|home|opt|mnt)\/)[^\s<>"']+/gi,'[地址已隐藏]')
    .replace(/\bBearer\s+[^\s,;]+/gi,'Bearer [已隐藏]')
    .replace(/\b(?:api[_ -]?key|token|secret|password)\s*[:=]\s*["']?[^\s"',;]+/gi,'[凭据已隐藏]')
    .slice(0,8000);
  if(Array.isArray(value)) return value.map(publicResult);
  if(!value || typeof value!=='object') return value;
  return Object.fromEntries(Object.entries(value).filter(([k,v])=>v!==undefined &&
    !/(?:^|_)(?:key|token|secret|password|url|image|path|dir|config|provider|headers|review_id|interrupt_id|authorization|base64)$/i.test(k))
    .map(([k,v])=>[k,publicResult(v)]));
}

export function jobSummary(job) {
  const requests=job.waiting?.items??job.errors?.map(e=>intervention(nodeName(job.failed_node??job.node),e)).filter(Boolean)??[];
  return {job_id:job.job_id??job.id,node:nodeName(job.node),status:job.status,
    ...pick(job,['target','started_at','finished_at','current_stage','blocked']),
    ...(requests.length && {needs_attention:requests.slice(0,10).map(row=>
      pick(row,['kind','node','code','scene_id','shot_id','location_id','asset_id']))}),
    ...(job.waiting && {waiting:true}),...(job.error && {error:cleanIssueMessage(job.error)}),
    ...(job.errors?.length && {issues:job.errors.slice(0,10).map(e=>({
      ...pick(e,['code','shot_id','scene_id','asset_id','location_id']),message:cleanIssueMessage(e.message),
    }))})};
}

function assets(view,versions) {
  const input=view.script_stage?.script?.packages?.art_input??view.session.last_result?.art_input??view.session.draft_outline;
  const art=view.art_stage;
  return ['character','prop'].flatMap(kind=>{
    const group=kind+'s', designs=index(art?.asset_plan?.[group],'id'),results=index(art?.[group],'id');
    const source=index(input?.[group],'id');
    return [...new Set([...source.keys(),...designs.keys(),...results.keys()])].map(id=>{
      const design=designs.get(id),row=results.get(id);
      const refs=versions.filter(v=>v.node==='keyframe' && v.dependencies.some(d=>
        d.source_key.startsWith('art_asset/') && d.source_key.endsWith('/'+kind+'/'+id)));
      return {asset_kind:kind,asset_id:id,...pick(source.get(id),['name','role','story_function','appearance','visibility']),
        ...pick(design,['name','appearance','fixed_appearance']),...version(row),
        can_redraw:!!design && design.needs_reference_image!==false,
        referenced_by_shot_ids:refs.map(v=>v.entities[0])};
    });
  });
}

function locations(view) {
  const atlas=view.atlas_stage;
  const source=view.script_stage?.script?.packages?.scene_input?.locations??view.script_stage?.script?.locations??
    view.session.draft_outline?.locations??[];
  return source.map(({id,name,type})=>({location_id:id,name,type,
    atlas_id:atlas?.matched?.find(row=>row.location_id===id)?.atlas_id,
    views:(atlas?.view_versions??[]).filter(v=>v.location_id===id).map(v=>({direction:v.direction,...version(v)})),
  }));
}

function shotsOf(view,settings,report,plan) {
  const byStage=stage=>index(stage?.results);
  const cameras=byStage(view.camera_fallback_stage),frames=byStage(view.keyframe_stage),videos=byStage(view.seedance_stage);
  const reviews=index(report.review.items),issues=index(report.issues);
  const plans=index(plan.items.filter(i=>i.node==='seedance'));
  const {transitions,video}=settings;
  return (view.storyboard_stage?.storyboard_sheet?.shots??[]).map(shot=>{
    const id=shot.shot_id,frame=frames.get(id),camera=cameras.get(id),review=reviews.get(id);
    return {shot_id:id,...pick(shot,['global_index','scene_id','duration_seconds','shot_index_in_scene','camera_movement']),
      location_id:shot.location?.id,transition_to_next:transitions[id]??shot.transition_to_next,
      ...version(view.storyboard_stage.shot_versions?.[id]),
      camera:{...version(camera),...pick(camera?.meta,['reference_view_id','crop_box'])},
      keyframe:{...version(frame),...pick(frame,['used_route','continuity_reference_shot_id']),
        requested_route:view.storyboard_stage.keyframe_routes?.[id]??'auto'},
      video:{...version(videos.get(id)),decision:plans.get(id)?.decision,tail_shot_id:plans.get(id)?.tail_shot_id,
        mode_override:video.modes?.[id],duration_override:video.durations?.[id],
        review:pick(review,['status','target','reason','reviewed_at']),issue:issues.get(id)?.kind}};
  });
}

function sceneRows(view,shots) {
  const actions=index(view.action_stage?.action_results,'scene_id'),boards=index(view.storyboard_stage?.storyboard_results,'scene_id');
  return (view.script_stage?.script?.scenes??[]).map(s=>({
    scene_id:s.id,location_id:s.location?.id??s.location_id,location:s.location?.name,
    estimated_duration_sec:s.estimated_duration_sec,action:actions.get(s.id)?.status,storyboard:boards.get(s.id)?.status,
    shot_ids:shots.filter(shot=>shot.scene_id===s.id).map(s=>s.shot_id),
  }));
}

// 当前采用版本决定局部执行条件。增量预览另含历史匹配项，不能拿它们冒充已采用的素材。
export async function inspectDirectorProject(ws,settings,{name,outlineRunning=false}={}) {
  const snapshot=deliverySnapshot(ws,settings,{includePlan:true});
  const {view,plan,base_id}=snapshot;
  const incremental=await runWorkflow(ws,null,{preview:settings});
  const {report}=await inspectDelivery(snapshot);
  const info=dashboard(view,outlineRunning);
  if(info.head!==base_id || incremental.base_id!==base_id || ws.session!==view.session)
    throw conflict('项目在读取时已更新，请重新查询');
  const {pending_review,outline_graph,frame_decision}=interactionState(view,{includeDecision:true});
  if(frame_decision && ws.latest_job?.review_id && digest(ws.latest_job.review_id)===frame_decision.ref)
    frame_decision.job_status=ws.latest_job.status;
  const versions=info.nodes.flatMap(group=>group.items.map(item=>({...item,node:nodeName(group.id)})));
  const shots=shotsOf(view,settings,report,plan);
  const scenes=sceneRows(view,shots);
  const art=assets(view,versions);
  const places=locations(view);
  const recent=[ws.workflow_job,ws.latest_job,ws.art_job].filter(Boolean);
  if(!existsSync(join(ws.run_dir,'checkpoints.sqlite')) &&
      recent.some(j=>['failed','interrupted'].includes(j.status) && (j.checkpoint_format==='sqlite' || j.graph_thread)))
    info.warning='缺少工作流检查点，请在工作台核对付费记录后再运行';
  const jobs=recent.map(jobSummary);
  for(const row of info.tasks) {
    const known=jobs.find(j=>j.job_id===row.id);
    if(!known) jobs.push(jobSummary(row));
    else if(row.blocked) known.blocked=row.blocked;
  }
  const pending=info.requests.map(r=>({node:nodeName(r.node),shot_id:r.shot_id,status:r.status,
    running:r.running,accepted:!!r.remote_id,matches_input:r.matches_input}));
  // 旧工作台可能只有 JSON，没有发布 ID。仍须将实际正文、选镜和结果绑定到本次操作。
  const snapshotOnly=!base_id && !!(view.script_stage || view.session.turn_count);
  const legacy=snapshotOnly && [view.script_stage,view.action_stage,view.atlas_stage,view.art_stage,
    view.storyboard_stage,view.camera_fallback_stage,view.keyframe_stage,view.seedance_stage];
  const state_id=digest([view.session_id,view.session.turn_count,view.session.stage,view.session.draft_outline,legacy,
    plan.plan_id,incremental.plan_id,report.delivery_id,report.review.review_id,
    pending_review?.fingerprint,frame_decision,jobs.map(j=>[j.job_id,j.status]),pending,info.warning]);
  const header={session_id:view.session_id,state_id,base_id,turn_number:view.session.turn_count,
    version_source:base_id?'publication':snapshotOnly?'snapshot_only':'empty'};
  const nodes=directorNodes.map(node=>{
    const rows=plan.items.filter(i=>i.node===node);
    const group=info.nodes.find(g=>nodeName(g.id)===node);
    const has_stage=node==='outline'?!!view.session.turn_count:group.has_stage;
    return {node,tool:generationTools[node],has_stage,
      version_source:group.items.length?'publication':has_stage?'snapshot_only':'empty',
      decisions:groupCounts(rows,'decision'),reason:rows.find(r=>r.decision!=='reuse')?.reason,
      issues:group.issues.slice(0,3),versions:group.items.length};
  });
  const outline={stage:view.session.stage,title:view.session.draft_outline?.title,logline:view.session.draft_outline?.logline,
    waiting:!!outline_graph && outline_graph.status==='waiting',missing:view.session.last_result?.missing_items};
  const overview={name,outline,script_pending:needsScript(view),nodes,
    ...(snapshotOnly && {version_note:'旧项目只有保存的工作区快照。缺少已发布版本记录的片段不能正式交付。'}),
    counts:{scenes:scenes.length,shots:shots.length,assets:art.length,locations:places.length},
    jobs:jobs.slice(0,10),unresolved_requests:pending.length,warning:info.warning,
    incremental:{counts:incremental.counts,history_count:incremental.history_count,estimate:incremental.estimate},
    video:{awaiting_confirmation:pending_review?.shot_ids??[],frame_decision,needs_preview:plan.review_shot_ids,
      ...pick(report,['status','complete','exportable','missing_shot_ids','stale_shot_ids','invalid_shot_ids']),
      ...pick(report.review,['approved_shot_ids','pending_shot_ids','rejected_shot_ids'])}};
  return {view,settings,header,overview,nodes,jobs,pending,versions,plan,incremental,scenes,shots,assets:art,locations:places};
}

function versionRows(ctx,{node,slot_id}) {
  const rows=ctx.versions.filter(item=>!node || item.node===node);
  if(!slot_id) return rows.map(row=>({
    ...pick(row,['node','kind','entities','slot_id','created_at','review_status','issue']),...version(row),
    dependencies:row.dependencies.map(dep=>({source:dep.source_key,
      ...pick(dep,['selector','mode','purpose','observed','active','changed'])})),
  }));
  const selected=rows.find(row=>row.slot_id===slot_id);
  if(!selected) throw badInput('该产物不属于当前项目或节点');
  return withStore(ctx.view,store=>{
    if(store.head!==ctx.header.base_id) throw conflict('版本已变化，请重新读取');
    const published=new Set(store.publishedRevisions(slot_id).map(row=>row.id));
    return store.listRevisions(slot_id).filter(row=>published.has(row.id)).map(({id,version,created_at})=>({
      slot_id,revision_id:id,version,created_at,selected:id===selected.revision_id,
    }));
  });
}

export function projectState(ctx,args) {
  const {view='overview',node,scene_id,shot_id,asset_id,slot_id,offset=0,limit=15}=args;
  const {header,overview,settings,view:ws}=ctx;
  const result={...header,view};
  if((node && !['plan','versions'].includes(view)) || (slot_id && view!=='versions') ||
     (scene_id && !['scenes','shots'].includes(view)) || (shot_id && view!=='shots') || (asset_id && view!=='assets'))
    throw badInput('筛选条件与查询类型不匹配');
  if(view==='overview') return {...result,...overview};
  if(view==='outline') {
    const session=ws.session, last=session.last_result;
    return {...result,...overview.outline,source_text:session.source_text,draft:session.draft_outline,reply:last?.assistant_reply,
      locked_dialogue:last?.script_input?.locked_dialogue??session.node_state?.draft?.locked_dialogue??session.node_state?.locked_dialogue,
      ...(last?.phase && {phase:last.phase,guidance:last.guidance,preflight:last.script_preflight}),
      direction_spec:last?.direction_spec,questions:last?.option_groups?.map(g=>({
        group_id:g.group_id,title:g.title,options:g.options.map(o=>pick(o,['option_id','label','description'])),
      }))};
  }
  let rows;
  if(view==='versions') rows=versionRows(ctx,args);
  if(view==='scenes') {
    rows=ctx.scenes.filter(s=>!scene_id || s.scene_id===scene_id);
    if(scene_id && rows.length) {
      const scene=ws.script_stage.script.scenes.find(s=>s.id===scene_id);
      const actions=ws.action_stage?.action_results?.find(s=>s.scene_id===scene_id);
      rows=[{...rows[0],script:scene.script,action_sequence:actions?.action_sequence}];
    }
  }
  if(view==='shots') {
    if(scene_id && !ctx.scenes.some(s=>s.scene_id===scene_id)) throw badInput('未知场次');
    rows=ctx.shots.filter(s=>(!scene_id || s.scene_id===scene_id) && (!shot_id || s.shot_id===shot_id));
    if(shot_id && rows.length) {
      const shot=ws.storyboard_stage.storyboard_sheet.shots.find(s=>s.shot_id===shot_id);
      rows=[{...rows[0],...pick(shot,['opening_camera','first_frame','characters','scene_layout','action_sequence','continuity_locks']),
        prompt_override:settings.video.prompts?.[shot_id]}];
    }
  }
  if(view==='assets') rows=ctx.assets.filter(row=>!asset_id || row.asset_id===asset_id);
  if(view==='locations') rows=ctx.locations;
  if(view==='plan') {
    rows=ctx.plan.items.filter(r=>!node || r.node===node);
    result.incremental=overview.incremental;
    const key=i=>JSON.stringify([i.node,i.scene_id,i.shot_id,i.asset_id]);
    const matches=new Map(ctx.incremental.items.filter(i=>i.historical).map(i=>[key(i),i.revision_id]));
    rows=rows.map(row=>({...row,historical_revision_id:matches.get(key(row))}));
  }
  if(view==='jobs') {
    rows=ctx.jobs;
    result.unresolved=ctx.pending;
    result.warning=overview.warning;
  }
  if(!rows.length && (shot_id || asset_id || scene_id && view==='scenes')) throw badInput('当前项目没有指定的查询目标');
  return {...result,items:rows.slice(offset,offset+limit),total:rows.length,
    next_offset:offset+limit<rows.length?offset+limit:null};
}
