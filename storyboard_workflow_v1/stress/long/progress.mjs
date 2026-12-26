import {existsSync,appendFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {currentBench,cases,file,project,read,track,sourceBench} from './run.mjs';

export function inspect(row){
  const {id,target}=row;
  if(!existsSync(file(id,'project')))return {id,status:'new'};
  const bench=currentBench(id),sid=project(id,bench),folder=join(bench,sid);
  if(!existsSync(join(folder,'workspace_state.json')))return {id,status:'outline'};
  const w=read(join(folder,'workspace_state.json')), job=w.workflow_job??{},latest=w.latest_job??{};
  const local=latest.job_id&&latest.workflow_id!==job.job_id&&latest.started_at>=(job.finished_at||job.started_at);
  const active=local?latest:job;
  const actions=w.action_stage?.action_results??[],camera=w.camera_fallback_stage?.results??[];
  const frames=w.keyframe_stage?.results??[];
  const shots=w.storyboard_stage?.storyboard_sheet?.shots??[];
  const counts={};
  if(existsSync(join(folder,'checkpoints.sqlite'))){
    const db=new DatabaseSync(join(folder,'checkpoints.sqlite'),{readOnly:true,timeout:2500});
    try{
      const samples=db.prepare("SELECT substr(key,1,instr(key,'/')+instr(substr(key,instr(key,'/')+1),'/')-1) kind,json_extract(body,'$.status') status,count(*) n FROM stage_results WHERE key LIKE 'call/%' OR key LIKE 'image/%' GROUP BY kind,status").all();
      for(const {kind,status,n} of samples)(counts[kind]??={})[status]=n;
      const current=db.prepare("SELECT count(*) n,sum(json_array_length(body,'$.shots')) shots FROM stage_results WHERE thread=? AND key GLOB 'scene-[0-9][0-9][0-9]' AND json_extract(body,'$.status')='ready'").get('job/'+latest.checkpoint_id);
      if(latest.node==='storyboard'){
        const boardKeys=[...new Set([latest.checkpoint_id,...Object.values(job.pending_steps??{})])].filter(k=>k?.startsWith('job-storyboard-'));
        const previous=boardKeys.slice(1).map(k=>db.prepare("SELECT count(*) n,sum(json_array_length(body,'$.shots')) shots FROM stage_results WHERE thread=? AND key GLOB 'scene-[0-9][0-9][0-9]' AND json_extract(body,'$.status')='ready'").get('job/'+k)).sort((a,b)=>b.n-a.n)[0];
        const best=previous?.n>current.n?previous:current;
        counts.boards={scenes:best.n,shots:best.shots||0};
      }
      counts.cameraCheckpoints=db.prepare("SELECT count(*) n FROM stage_results WHERE thread=? AND key GLOB 'camera-*'").get('job/'+latest.checkpoint_id).n;
    }finally{db.close()}
  }
  const sum=arr=>arr.reduce((a,x)=>a+x,0);
  const good=arr=>arr.filter(x=>x.status==='succeeded'&&x.freshness!=='stale').length;
  const secs=sum(actions.flatMap(x=>x.action_sequence?.map(a=>a.duration_sec)??[]));
  return {id,sid,target,status:active.status??(bench!==sourceBench?'copied':'outline'),node:local?latest.node:job.current_stage,job:active.job_id,media:bench!==sourceBench,
    local:!!local,stage_status:latest.status,scenes:w.script_stage?.scene_plan?.length,
    atlas:w.atlas_stage?.matched?.length??0,actions:actions.length,action_s:secs,shots:shots.length,
    seconds:sum(shots.map(x=>x.duration_seconds)),cameras:good(camera),frames:good(frames),
    needs_review:frames.filter(x=>x.status==='needs_review').length,failed:frames.filter(x=>x.status==='failed').length,
    unknown:frames.filter(x=>x.status==='unknown').length,
    counts,waiting:active.waiting?.items?.map(x=>x.kind),error:active.error?.slice(0,230),
    elapsed_s:Math.round((Date.parse(active.finished_at||new Date())-Date.parse(active.started_at))/1000)};
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
const now=new Date().toISOString();
const rows=cases.map(inspect);
if(process.argv.includes('--record'))appendFileSync(join(track,'progress.jsonl'),JSON.stringify({now,rows})+'\n');
console.log(now,'  方案 秒 | 状态/节点 | 动作秒 | 分镜场次/场数/镜数 | 机位 首帧 | 待复核 失败 未知 | 分镜请求回执 首帧回执/进行中 审核回执');
for(const x of rows){
 const m=x.counts??{},frames=m['image/keyframe']??{};
 console.log([x.id,x.target,x.status+(x.local?'*':''),x.node||'-',x.action_s??0,
  [x.shots&&!m.boards?x.scenes:m.boards?.scenes||0,x.scenes||'-',Math.max(x.shots||0,m.boards?.shots||0)].join('/'),
  x.cameras||(m.cameraCheckpoints?'~'+m.cameraCheckpoints:0),x.frames||0,[x.needs_review||0,x.failed||0,x.unknown||0].join('/'),
  m['call/storyboard']?.received||0,[frames.received||0,frames.sending||0].join('/'),m['call/keyframe-review']?.received||0,
  x.waiting?.[0]??x.error??''].join(' '));
}
}
