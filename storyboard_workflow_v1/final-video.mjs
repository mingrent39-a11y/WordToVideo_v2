import {execFile} from 'node:child_process';
import {mkdir,mkdtemp,readFile,realpath,rename,rm,writeFile} from 'node:fs/promises';
import {stageClip} from './state/object-files.mjs';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {checkedVideo,fileHash,verifiedFile} from './state/video-files.mjs';
import {conflict,hash} from './state/manager.mjs';
import {currentRequests} from './state/videos.mjs';
import {reviewedReport} from './state/video-reviews.mjs';
import {isSilent,ratioUnits} from '../shared/creative-fields.mjs';
import {productionReview} from './production-review.mjs';

const run=promisify(execFile);
const pending=new Map(), probes=new Map();

function duplicates(ids) {
  const seen=new Set(), repeated=new Set();
  for(const id of ids) {
    if(seen.has(id)) repeated.add(id);
    seen.add(id);
  }
  return repeated;
}

// 保留给只需列出可播放片段的调用方。正式交付还需检查当前采用版本和视频请求。
export function orderedClips(shots,results) {
  const repeated=duplicates(results.map(row=>row.shot_id));
  const byId=new Map(results.map(row=>[row.shot_id,row]));
  return shots.map(shot=>byId.get(shot.shot_id)).filter(row=>
    row?.status==='succeeded' && row.video?.file_path && !repeated.has(row.shot_id));
}

async function probe(path,sha) {
  if(sha && probes.has(sha)) return probes.get(sha);
  const {stdout,stderr}=await run('ffprobe',['-v','error','-count_packets','-show_entries',
    'stream=codec_type,codec_name,width,height,pix_fmt,time_base,sample_rate,channels,nb_read_packets,duration:format=duration',
    '-of','json',path],{timeout:60000});
  const info=JSON.parse(stdout);
  const streams=info.streams.filter(s=>['video','audio'].includes(s.codec_type));
  const video=streams.find(s=>s.codec_type==='video');
  const packets=Number(video?.nb_read_packets);
  if(stderr.trim() || !Number.isSafeInteger(packets) || packets<1) throw Error('视频轨为空或文件损坏');
  const spec=({nb_read_packets,duration,...stream})=>stream;
  const data={packets,width:video.width,height:video.height,hasAudio:streams.some(s=>s.codec_type==='audio'),
    duration:Number(video.duration??info.format?.duration),
    videoFormat:JSON.stringify(spec(video)),format:JSON.stringify(streams.map(spec))};
  if(sha) {
    if(probes.size>=512) probes.clear();
    probes.set(sha,data);
  }
  return data;
}

export async function inspectDelivery({view,pending:waiting,base_id}) {
  const board=view.storyboard_stage;
  const packet=view.script_stage?.script_input;
  const silent=isSilent(packet);
  const ratio=packet?.production_settings?.aspect_ratio;
  const shots=board?.storyboard_sheet?.shots??[];
  const ids=shots.map(s=>s.shot_id);
  const rows=view.seedance_stage?.results??[];
  const repeated=duplicates([...ids]);
  for(const id of duplicates(rows.map(row=>row.shot_id))) if(ids.includes(id)) repeated.add(id);
  const byId=new Map(rows.map(row=>[row.shot_id,row]));
  const requests=currentRequests(view,view.keyframe_stage);
  const issues=[],files=[],clips=[];
  const root=await realpath(view.run_dir);
  for(const [i,shot] of shots.entries()) {
    const id=shot.shot_id,row=byId.get(id);
    const issue=(kind,reason)=>issues.push({index:i+1,shot_id:id,kind,reason});
    if(typeof id!=='string' || !id.trim()) {issue('invalid','分镜缺少镜号');continue;}
    if(repeated.has(id)) {issue('duplicate','镜号重复');continue;}
    if(!row || ['failed','blocked','queued','running'].includes(row.status)) {
      issue('missing',row?.status==='failed'?'生成失败':'尚未生成');continue;
    }
    if(row.status==='missing') {issue('invalid','视频文件缺失或损坏');continue;}
    if(row.status!=='succeeded' || row.frame_invalidated || !row.revision_id ||
       !row.input_fingerprint || row.input_fingerprint!==requests.get(id)?.input_fingerprint ||
       !board.frame_scope || !base_id || waiting.has(id) || view.session?.stage!=='confirmed' ||
       board.pending_script?.[shot.scene_id]) {
      issue('stale',row.revision_id?'当前输入与视频版本不匹配':'旧视频缺少可核验的版本');continue;
    }
    try {
      const path=checkedVideo(view.run_dir,row.video_sha);
      if(!path || path!==row.video?.file_path) throw Error('文件与已采用版本不符');
      const media=await probe(path,row.video_sha);
      if(ratio) {
        const [x,y]=ratioUnits(ratio);
        if(Math.abs(media.width*y-media.height*x)>Math.max(x,y)){
          issue('invalid','视频实际画幅与定稿 '+ratio+' 不符');
          continue;
        }
      }
      files.push({path,...media});
      clips.push({shot_id:id,revision_id:row.revision_id,video_sha:row.video_sha,input_fingerprint:row.input_fingerprint});
    } catch(error) {
      if(error.code==='ENOENT' && error.syscall?.includes('ffprobe')) throw Error('请安装 ffprobe 后重新检查视频');
      issue('invalid','视频损坏或无法读取');
    }
  }
  const complete=ids.length>0 && !issues.length && board.all_ready!==false;
  const missing=kind=>issues.filter(i=>i.kind===kind).map(i=>i.shot_id);
  const production_review=productionReview(view.script_stage,board?.storyboard_sheet,{
    shots:clips.map((clip,i)=>({shot_id:clip.shot_id,duration_seconds:files[i].duration}))
  },undefined,{measured:true});
  const delivery_id=hash(JSON.stringify(['delivery-v1',view.session_id,ids,clips,issues,complete,
    ...(production_review?[production_review]:[])]));
  const report={engine:'langgraph',delivery_id,base_id,complete,
    ...(production_review && {production_review}),
    ...(silent && {silent:true}),
    status:complete?'ready':clips.length?'partial':'blocked',
    expected_shot_ids:ids,shot_ids:clips.map(c=>c.shot_id),issues,
    missing_shot_ids:missing('missing'),stale_shot_ids:missing('stale'),invalid_shot_ids:missing('invalid'),
    duplicate_shot_ids:[...repeated]};
  const snapshot={root,files,clips,report};
  snapshot.report=reviewedReport(view,snapshot);
  return snapshot;
}

function paths({root,report},mode) {
  const dir=join(root,'07_final');
  const stem=join(dir,(mode==='export'?'final-':'preview-')+report.delivery_id);
  return {dir,output:stem+'.mp4',manifest:stem+'.json'};
}

function canRender({files,report},mode) {
  if(!files.length) return false;
  if(mode==='preview') return true;
  return mode==='export' && report.complete && report.exportable && !!report.approval_id &&
    files.length===report.expected_shot_ids.length;
}

export async function cachedMovie(snapshot,mode) {
  if(!canRender(snapshot,mode)) return null;
  const {output,manifest}=paths(snapshot,mode);
  try {
    const record=JSON.parse(await readFile(manifest,'utf8'));
    if(record.delivery_id!==snapshot.report.delivery_id || record.mode!==mode ||
       mode==='export' && (!record.approval_id || record.approval_id!==snapshot.report.approval_id) ||
       await realpath(output)!==output || !verifiedFile(output,record.output_sha)) return null;
    return output;
  } catch { return null; }
}

export async function renderMovie(snapshot,mode,beforePublish) {
  if(!canRender(snapshot,mode))
    throw conflict('请补齐镜头并逐镜审核通过后再正式交付');
  const {dir,output,manifest}=paths(snapshot,mode);
  if(await cachedMovie(snapshot,mode)) return output;
  if(!pending.has(output)) {
    pending.set(output,concatenate(snapshot,mode,dir,output,manifest,beforePublish).finally(()=>pending.delete(output)));
  }
  await pending.get(output);
  return output;
}

async function concatenate({files,clips,report},mode,dir,output,manifest,beforePublish) {
  await mkdir(dir,{recursive:true});
  if(await realpath(dir)!==dir) throw conflict('成片目录无效');
  const cwd=await mkdtemp(join(dir,'.concat-'));
  try {
    const lines=[];
    const format=file=>report.silent?file.videoFormat:file.format;
    for(const [i,file] of files.entries()) {
      if(format(file)!==format(files[0])) throw conflict('镜头 '+clips[i].shot_id+' 的音视频规格与首段不一致，无法直接拼接');
      const name=i+'.mp4';
      // Some providers return an audio track even when muted. Remove it before
      // concatenation so extra audio duration cannot shift the next scene.
      if(report.silent && file.hasAudio)
        await run('ffmpeg',['-nostdin','-v','error','-xerror','-i',file.path,'-map','0:v:0','-an','-c:v','copy',name],{cwd,timeout:60000});
      else await stageClip(file.path,join(cwd,name));
      lines.push('file '+name);
    }
    await writeFile(join(cwd,'list.txt'),lines.join('\n')+'\n');
    await run('ffmpeg',['-nostdin','-v','error','-xerror','-f','concat','-i','list.txt',
      '-map','0:v:0',...(report.silent?['-an']:['-map','0:a?']),'-c','copy','-movflags','+faststart','final.mp4'],{cwd,timeout:300000});
    const path=join(cwd,'final.mp4');
    const media=await probe(path);
    if(report.silent && media.hasAudio)throw conflict('静音成片仍含音轨，请重新拼接');
    if(media.packets!==files.reduce((sum,f)=>sum+f.packets,0)) throw conflict('拼接后视频帧数不一致，请重新拼接');
    // 预览只缓存媒体，审核进度每次从当前版本重新读取。正式清单同时留存逐镜通过的凭据。
    const {review,approval_id,exportable,status,...mediaReport}=report;
    const record={...(mode==='export'?report:mediaReport),mode,clips,output_sha:fileHash(path),created_at:new Date().toISOString()};
    await writeFile(join(cwd,'manifest.json'),JSON.stringify(record,null,2)+'\n');
    // 长片拼接期间用户可能退回某镜。先复核，再将临时文件发布到正式路径。
    await beforePublish?.();
    await rename(path,output);
    await rename(join(cwd,'manifest.json'),manifest);
  } finally {
    await rm(cwd,{recursive:true,force:true});
  }
}
