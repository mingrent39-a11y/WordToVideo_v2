import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {needsScript} from './outlines.mjs';
import {readPendingTasks} from './paid-tasks.mjs';
import {graphVersion} from './runs.mjs';
import {currentRequests} from './videos.mjs';
import {reviewedClips} from './video-reviews.mjs';
import {cleanIssueMessage} from '../../shared/agent-error-log.mjs';

const stages = {
  outline:'session', script:'script_stage', action_sequence:'action_stage', scene_atlas:'atlas_stage',
  storyboard:'storyboard_stage', art_asset:'art_stage', camera_setup:'camera_fallback_stage',
  keyframe:'keyframe_stage', seedance:'seedance_stage',
};

function readPublication(ws) {
  const path=join(ws.run_dir,'state.sqlite');
  if(!existsSync(path)) return {head:null,rows:[],videos:[],runs:[]};
  const db=new DatabaseSync(path,{readOnly:true});
  try {
    db.exec('BEGIN');
    const project=db.prepare('SELECT id,head_id FROM project').get();
    if(project?.id!==ws.session_id) throw Error('数据库不属于当前项目');
    const head=project.head_id;
    const runs=db.prepare(`SELECT thread_id,base_id,status,created_at,
        json_extract(target_json,'$.job_id') job_id FROM runs
      WHERE graph_version=? AND thread_id IS NOT NULL AND status IN ('failed','interrupted','running')
      ORDER BY rowid DESC`).all(graphVersion);
    const rows=selected(db,head);
    const clips=(ws.seedance_stage?.results??[]).filter(c=>c.revision_id && c.status==='succeeded');
    const reviews=new Map(reviewedClips(db,ws,clips).map(c=>[c.revision_id,c.status]));
    for(const row of rows) if(row.node_id==='seedance')
      row.review_status=reviews.get(row.revision_id)??'stale';
    return {head,rows,videos:readPendingTasks(db),runs};
  } finally {db.close();}
}

function selected(db,head) {
  const rows=db.prepare(`SELECT s.node_id,s.kind,s.entity_ids,m.slot_id,m.revision_id,r.version,r.created_at
    FROM publication_members m JOIN artifact_slots s ON s.id=m.slot_id
    JOIN artifact_revisions r ON r.id=m.revision_id WHERE m.publication_id=? ORDER BY s.id`).all(head);
  const index=new Map(rows.map(row=>[row.revision_id,row]));
  for(const row of rows) {
    row.entities=JSON.parse(row.entity_ids);
    delete row.entity_ids;
    row.dependencies=[];
  }
  for(const dep of db.prepare(`SELECT d.revision_id,d.source_key,d.selector,d.mode,d.purpose,
      d.observed_revision,old.version AS observed,current.version AS active
    FROM publication_members m JOIN dependencies d ON d.revision_id=m.revision_id
    LEFT JOIN artifact_revisions old ON old.id=d.observed_revision
    LEFT JOIN publication_members src ON src.publication_id=m.publication_id AND src.slot_id=d.source_key
    LEFT JOIN artifact_revisions current ON current.id=src.revision_id
    WHERE m.publication_id=? ORDER BY d.ordinal`).all(head)) {
    index.get(dep.revision_id).dependencies.push(dep);
  }
  return rows;
}

function checks(ws) {
  const results=new Map();
  for(const item of [ws.script_stage,ws.action_stage,ws.storyboard_stage,
    ...ws.atlas_stage?.view_versions??[], ...ws.art_stage?.characters??[], ...ws.art_stage?.props??[],
    ...ws.camera_fallback_stage?.results??[], ...ws.keyframe_stage?.results??[], ...ws.seedance_stage?.results??[]]) {
    if(item?.revision_id) results.set(item.revision_id,item);
  }
  const board=ws.storyboard_stage;
  for(const shot of board?.storyboard_sheet?.shots??[]) {
    if(board.pending_script?.[shot.scene_id]) results.set(board.shot_versions?.[shot.shot_id]?.revision_id,
      {status:'stale',issue:'剧本已更新，请重新生成 '+shot.scene_id+' 的分镜'});
  }
  return results;
}

const threadOf=job=>job.thread_id || 'job/'+job.checkpoint_id;
const shotsOf=job=>job.shot_ids??(job.shot_id?[job.shot_id]:[]);

function runtime(ws,{head,videos,runs},outlineRunning) {
  const jobs=[ws.latest_job,ws.art_job].filter(j=>['running','failed','interrupted'].includes(j?.status));
  // 其他节点执行后 latest_job 可能已被替换。保留同一业务基准下的未完成图。
  for(const run of runs) {
    if(run.base_id!==head || jobs.some(j=>j.thread_id===run.thread_id)) continue;
    jobs.push({...run,node:'pipeline',retained:true});
  }
  const inputs=videos.length ? currentRequests(ws,ws.keyframe_stage) : null;
  const requests=videos.map(t=>{
    const input=inputs.get(t.shot_id);
    const running=jobs.some(j=>j.node==='seedance' && j.status==='running' &&
      (!shotsOf(j).length || shotsOf(j).includes(t.shot_id)));
    return {...t,node:'seedance',running:running && t.status!=='unknown',
      matches_input:input ? t.input_fingerprint===input.input_fingerprint : null};
  });
  const path=join(ws.run_dir,'checkpoints.sqlite');
  const outlineThread=ws.pending_outline && 'job/outline/'+ws.pending_outline.turn;
  let db,warning;
  const threads=new Set();
  try {
    if(existsSync(path)) {
      db=new DatabaseSync(path,{readOnly:true});
      db.exec('BEGIN');
      const pending=db.prepare(`SELECT thread,key FROM stage_results
        WHERE (key LIKE 'call/%' OR key LIKE 'image/%') AND json_extract(body,'$.status')='sending'`).all();
      for(const {thread,key} of pending) {
        const [type,label]=key.split('/');
        const node=label==='interaction'?'outline':label;
        const running=node==='outline'?outlineRunning && thread===outlineThread:
          jobs.some(j=>threadOf(j)===thread && j.status==='running');
        requests.push({thread,id:key,node,type,status:'sending',running});
      }
      const has=db.prepare("SELECT 1 FROM checkpoints WHERE thread=? AND ns='' LIMIT 1");
      for(const job of jobs) if(job.thread_id && has.get(job.thread_id)) threads.add(job.thread_id);
    }
  } catch {
    warning='检查点读取失败，任务和付费记录可能不完整，请核对平台记录后再运行。';
  } finally {db?.close();}
  const tasks=jobs.map(job=>{
    const shots=shotsOf(job);
    const related=requests.filter(r=>r.thread===threadOf(job) ||
      (job.node==='seedance' && r.shot_id && (!shots.length || shots.includes(r.shot_id))));
    let blocked;
    if(job.thread_id && job.base_id!==head) blocked='当前发布已变化，不能沿用原检查点';
    else if(job.node!=='seedance' && warning) blocked='无法验证工作流检查点';
    else if(job.thread_id && !threads.has(job.thread_id)) blocked='缺少匹配的工作流检查点';
    else if(job.node!=='seedance' && job.checkpoint_format==='sqlite' && !db) blocked='缺少检查点文件';
    else if(related.some(r=>!r.remote_id)) blocked='请先核对付费请求';
    else if(related.some(r=>r.matches_input!==true)) blocked='视频输入已变化或不可用，请先核对原任务';
    else if(job.node==='seedance' && !related.length) blocked='没有可续查的远端任务，重新提交可能收费';
    return {id:job.job_id,node:job.node,status:job.status,thread:job.thread_id,base:job.base_id,waiting:job.waiting,
      shots,retained:job.retained,blocked:job.status==='running'?undefined:blocked,
      error:job.error && cleanIssueMessage(job.error)};
  });
  const workflow = ws.workflow_job;
  if (workflow && (workflow.status === 'running' ||
      (['interrupted','failed'].includes(workflow.status) && workflow.turn_number === ws.session?.turn_count &&
       (!ws.latest_job || ws.latest_job.workflow_id === workflow.job_id)))) {
    tasks.unshift({id:workflow.job_id,node:'workflow',status:workflow.status,thread:workflow.graph_thread,waiting:workflow.waiting,
      error:workflow.error && cleanIssueMessage(workflow.error)});
  }
  if(ws.pending_outline || outlineRunning) {
    const unknown=requests.some(r=>r.node==='outline' && r.thread===outlineThread && !r.running);
    tasks.push({id:ws.pending_outline?'第 '+ws.pending_outline.turn+' 轮':'本轮大纲',
      node:'outline',status:outlineRunning?'running':'interrupted',
      ...(unknown && {blocked:'本轮大纲请求回执不明，请先核对供应商记录'})});
  }
  return {tasks,requests,warning};
}

const reasons={
  missing:'文件缺失或损坏',unverified:'旧版结果缺少完整请求记录',
  pending_validation:'等待上游结果可用后复核',stale:'生成依据已变化',failed:'生成失败',
};

function inspect(row,item) {
  row.status=item?.freshness??item?.status??'selected';
  row.issue=item?.issue && cleanIssueMessage(item.issue) || reasons[row.status];
  const change=item?.changed_dependency;
  for(const dep of row.dependencies) {
    if((change?.source===dep.source_key && change.selector===dep.selector) ||
        item?.changed_fields?.includes(dep.selector)) dep.changed=true;
  }
  if(change && row.issue?.startsWith('生成依据已变化')) row.issue='生成依据已变化';
  if(row.node_id==='seedance' && row.status==='stale') {
    const names={first_frame:'首帧',last_frame:'尾帧',prompt:'提示词',mode:'首尾帧模式',
      duration:'时长',model:'模型',input_fingerprint:'生成参数'};
    row.issue=(item.changed_fields?.map(k=>names[k]).join('、') || '参考帧或视频生成参数')+'已变化';
  }
}

export function dashboard(ws,outlineRunning=false) {
  const publication=readPublication(ws);
  const {head,rows}=publication;
  const lookup=checks(ws), changed=needsScript(ws);
  const nodes=Object.entries(stages).map(([id,key])=>{
    const stage=ws[key];
    const items=rows.filter(row=>row.node_id===id);
    for(const row of items) inspect(row,lookup.get(row.revision_id));
    const issues=[];
    if(changed && id!=='outline') issues.push('大纲已变更，请更新剧本后重新核对');
    if(id==='storyboard' && Object.keys(stage?.pending_script??{}).length)
      issues.push('剧本已更新，待重做场次 '+Object.keys(stage.pending_script).join('、'));
    for(const scene of stage?.failed_scenes??[])
      issues.push((scene.scene_id??'场次')+' · '+(scene.issues?.join?.('、')||'未完成'));
    const outputs=id==='art_asset'?[...stage?.characters??[],...stage?.props??[]]:stage?.results??[];
    for(const a of outputs) {
      const reason=a?.issue || a?.error?.message || reasons[a?.status];
      if(a && !a.revision_id && reason) issues.push((a.shot_id||a.id||'未发布')+' · '+cleanIssueMessage(reason));
    }
    if(stage?.all_ready===false && !issues.length && !items.some(i=>i.issue)) issues.push('部分结果尚未就绪');
    return {id,items,issues,has_stage:!!stage};
  });
  return {head,nodes,...runtime(ws,publication,outlineRunning)};
}
