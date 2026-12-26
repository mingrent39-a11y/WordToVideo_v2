import { nodeIssue } from '../shared/node-issue.mjs';
import {ratioUnits} from '../shared/creative-fields.mjs';
import {retryInference} from '../shared/retry-inference.mjs';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,readFile,writeFile,realpath,rename,unlink} from 'node:fs/promises';
import {createVision,parseDecision,propSpaceFeedback} from "./vision.mjs";
import {compare} from "./transition.mjs";
import {join,resolve,dirname,relative,isAbsolute} from 'node:path';
import {probeImageDimensions} from '../art_asset_node_v1/crop_grid.mjs';

const exec=promisify(execFile);
const json=async path=>JSON.parse(await readFile(path,'utf8'));
const scales=new Map(Object.entries({大远景:1,远景:1,全景:1,中全景:.88,中景:.76,中近景:.64,近景:.55,特写:.45}));

export function validateBox(box,size,ratio='16:9') {
  const [u,v]=ratioUnits(ratio);
  const {x,y,width,height}=box;
  if (![x,y,width,height].every(Number.isSafeInteger) || x<0 || y<0 || width<u || height<v ||
      x+width>size.width || y+height>size.height || width*v!==height*u)
    throw Error('裁剪框必须在原图内，使用整数像素且宽高比为 '+ratio);
  return {x,y,width,height};
}

function preview(size,shotSize,ratio) {
  if (!scales.has(shotSize)) throw Error('未知景别 '+shotSize);
  const [u,v]=ratioUnits(ratio);
  const units=Math.floor(Math.min(size.width/u,size.height/v)*scales.get(shotSize));
  const width=u*units,height=v*units;
  return {x:Math.floor((size.width-width)/2),y:Math.floor((size.height-height)/2),width,height};
}

export async function cropPNG(source,box,path) {
  const {x,y,width,height}=box;
  await exec('ffmpeg',['-nostdin','-n','-v','error','-noautorotate','-i',source,
    '-vf',`format=rgba,crop=${width}:${height}:${x}:${y}:exact=1`,'-frames:v','1',path],{timeout:30000});
  const size=await probeImageDimensions(path);
  if (size.width!==width || size.height!==height) throw Error('底图尺寸与裁剪框不一致');
}

// One local reframe, preserving the view, production ratio and every pixel of the selected crop.
// It never changes the published camera or uses a synthesized replacement for a missing landmark.
export async function widenCameraCrop(camera,path) {
  const {source_image:source,crop_box:box,target_aspect_ratio:ratio='16:9'}=camera.meta;
  const size=await probeImageDimensions(source);
  validateBox(box,size,ratio);
  const [u,v]=ratioUnits(ratio);
  const units=Math.floor(Math.min(size.width/u,size.height/v));
  const width=units*u,height=units*v;
  if(width<=box.width)return null;
  const origin=(old,start,span,max)=>Math.max(0,Math.min(max-span,Math.round(start+(old-span)/2)));
  const crop_box={x:origin(box.width,box.x,width,size.width),y:origin(box.height,box.y,height,size.height),width,height};
  await mkdir(dirname(path),{recursive:true});
  await cropPNG(source,crop_box,path);
  return {
    shot_id:camera.shot_id,status:'succeeded',camera_base_image:path,
    ...(camera.transition && {transition:camera.transition}),
    meta:{...camera.meta,crop_box,source_size:size,note:'同一视角放宽至最大可用画幅'},
  };
}

async function sibling(file,name){
  try{return await json(join(dirname(file),name+'.json'))}
  catch(e){if(e.code!=='ENOENT')throw e;return {}}
}

// 独立命令行保持无框架依赖。工作流传入 LangGraph 调度器，两种入口共用单镜处理逻辑。
async function standaloneShots({count,concurrency,run}){
  const results=new Array(count);
  let next=0;
  async function worker(){
    while(next<count){
      const index=next++;
      const row=await run(index);
      results[index]=row.retry==null ? row : await run(index,row.retry);
    }
  }
  await Promise.all(Array.from({length:Math.min(concurrency,count)},worker));
  return results;
}

export async function runCameraSetup({scene,sceneRoot,cameras,sceneFile,cameraFile,outputDir,boxes={},live=false,vision,
  diagnostics=true,scheduleShots=standaloneShots,aspectRatio='16:9',fixedFraming=false,
  review=false,checkpoint,concurrency=2,frames,specs,forceCuts=[],order,retryCall=call=>retryInference(call),onCorrection}){
  ratioUnits(aspectRatio);
  if(!Number.isInteger(concurrency)||concurrency<1||concurrency>8)throw Error('并发数应为 1–8');
  const infer=vision??(live?createVision():null);
  if(review&&!infer)throw Error('视觉复核需要视觉模型');
  // 仅文件入口兼容相邻的旧交付包。内存入口不扫描目录。
  if (cameras == null) {
    if (!cameraFile) throw Error('需要 cameras 或 cameraFile');
    cameras=await json(cameraFile);
    frames??=await sibling(cameraFile,'first_frame');
    specs??=await sibling(cameraFile,'shot_spec');
  }
  frames??={};
  specs??={};
  if (scene == null) {
    if (!sceneFile) throw Error('需要 scene 或 sceneFile');
    scene=await json(sceneFile);
  }
  sceneRoot??=sceneFile && dirname(sceneFile);
  if (!sceneRoot || !Array.isArray(scene.locations)) throw Error('需要场景包根目录 sceneRoot 和 scene.locations');
  const {locations}=scene;
  const root=await realpath(sceneRoot),out=resolve(outputDir);
  const jobs=[],sizes=new Map(),names=new Set();
  const ids=order??Object.keys(cameras).sort((a,b)=>a.localeCompare(b,'en',{numeric:true}));
  if(!ids.length||new Set(ids).size!==Object.keys(cameras).length)throw Error('镜头顺序必须覆盖全部分镜');
  for(const id of [...Object.keys(boxes),...forceCuts,...ids]){
    if(!Object.hasOwn(cameras,id))throw Error('未知镜号 '+id);
  }
  for(const id of ids){
    if(!/^[a-zA-Z0-9_-]+$/.test(id)||names.has(id.toLowerCase()))throw Error('镜号无效或重复 '+id);
    names.add(id.toLowerCase());
    const camera=cameras[id],spec=specs[id];
    const job={id,ready:false,forceCut:forceCuts.includes(id),movement:spec?.camera_movement};
    jobs.push(job);
    try{
      const {location_id,reference_view_id,shot_size}=camera;
      const location=locations.find(item=>item.id===location_id);
      const view=Object.entries(location?.views??{}).find(([key])=>location_id+'-'+key===reference_view_id)?.[1];
      if(!view?.image)throw Error('指定视图不存在');
      const source=await realpath(resolve(root,view.image));
      const rel=relative(root,source);
      if(isAbsolute(rel)||rel.startsWith('..'))throw Error('原图必须在场景包内');
      if(!sizes.has(source))sizes.set(source,await probeImageDimensions(source));
      const size=sizes.get(source);
      const explicit=camera.crop_box??(Object.hasOwn(boxes,id)?boxes[id]:undefined);
      Object.assign(job,{source,location:location_id,reference_view_id,size});
      if(explicit!=null)job.box=validateBox(explicit,size,aspectRatio);
      else if(infer&&(!camera.composition||!camera.shot_size))throw Error('视觉取景需要构图与景别');
      else if(!infer){
        job.draft=true;
        job.box=validateBox(preview(size,shot_size,aspectRatio),size,aspectRatio);
      }
    }catch(e){job.issue=e.message}
  }
  await mkdir(dirname(out),{recursive:true});
  await mkdir(out);
  const sourceHashes=new Map();
  async function render(job,feedback){
    const {id,size,source,draft}=job;
    const pending=issue=>({shot_id:id,status:'needs_input',issue});
    if(job.issue)return pending(job.issue);
    const folder=join(out,draft?'preview':'camera_images');
    await mkdir(folder,{recursive:true});
    const path=join(folder,id+'.png'),temp=join(out,'.'+id+'.png');
    const spec=specs[id];
    const input={shot_id:id,source_size:size,target_aspect_ratio:aspectRatio,opening_camera:cameras[id],
      first_frame:frames[id],shot_spec:spec&&{camera_movement:spec.camera_movement,action_sequence:spec.action_sequence}};
    const correcting=feedback!=null;
    const manual=!correcting && !!job.box;
    // Only reuse delivered automatic crops for this exact input and source image.
    let key;
    if(checkpoint&&!manual){
      if(!sourceHashes.has(source))sourceHashes.set(source,readFile(source).then(bytes=>
        createHash('sha256').update(bytes).digest('hex')));
      key='camera-'+createHash('sha256').update(JSON.stringify([input,review,await sourceHashes.get(source)])).digest('hex');
      const saved=!correcting && await checkpoint.read(key);
      if(saved?.attempts?.length){
        job.box=validateBox(saved.box,size,aspectRatio);
        await cropPNG(source,job.box,temp);
        await rename(temp,path);
        job.attempts=saved.attempts;
        job.resumed=job.ready=true;
        return {shot_id:id,status:'succeeded',camera_base_image:path,...saved.details};
      }
    }
    if(!correcting)job.attempts=[];
    const attempt={};
    job.attempts.push(attempt);
    if(!manual){
      delete job.box;
      if(feedback)await onCorrection?.(id,feedback.issue ?? feedback);
      const raw=await retryCall(()=>infer({source,input,feedback}),id);
      try{
        const {decision,box}=parseDecision(raw,size,aspectRatio);
        attempt.decision=decision;
        if(!box){
          const issue=decision.unmet_constraints.join('；');
          const hint=!correcting && propSpaceFeedback(input,decision.reason+'；'+issue);
          if(hint)return {retry:{issue:hint,previous_issue:issue}};
          return {...pending(issue),match_level:decision.match_level,unmet_constraints:decision.unmet_constraints};
        }
        job.box=validateBox(box,size,aspectRatio);
      }catch(e){
        attempt.issue=e.message;
        if(correcting)return {shot_id:id,status:'failed',issue:e.message,
          error:nodeIssue(e,{code:'MODEL_OUTPUT_INVALID',shot_id:id})};
        return {retry:attempt.issue};
      }
    }
    await cropPNG(source,job.box,temp);
    const partial=attempt.decision?.match_level==='partial';
    const gaps=partial ? attempt.decision.unmet_constraints : undefined;
    if(review||partial||job.attempts[0].review?.accepted===false){
      let verdict;
      try{
        const raw=await retryCall(()=>infer({source,input,review:{path:temp,box:job.box,unmet_constraints:gaps}}),id);
        verdict=typeof raw==='string'?JSON.parse(raw):raw;
        if(typeof verdict?.accepted!=='boolean'||typeof verdict.reason!=='string'||!verdict.reason.trim())
          throw Error('复核响应格式错误');
        attempt.review=verdict;
      }catch(e){
        if(!partial || e.code==='SUBMISSION_UNKNOWN')throw e;
        attempt.issue='复核未完成：'+e.message;
        verdict={accepted:false,reason:attempt.issue};
      }
      // A valid partial frame is deliverable. Review is advisory even if unavailable.
      if(!partial&&!verdict.accepted){
        await unlink(temp);
        if(correcting||manual)return pending(verdict.reason);
        const hint=propSpaceFeedback(input,verdict.reason);
        return {retry:{previous:attempt.decision?.crop_box,issue:hint?hint+' 上次复核意见：'+verdict.reason:verdict.reason}};
      }
    }
    await rename(temp,path);
    if(draft)return {...pending('未提供裁剪框，仅生成居中预览'),preview_image:path};
    const details={};
    if(partial){
      const note=attempt.issue || (attempt.review.accepted ? '' : '复核意见：'+attempt.review.reason);
      Object.assign(details,{match_level:'partial',unmet_constraints:gaps,
        warning:['部分匹配：'+gaps.join('；'),note].filter(Boolean).join('；')});
    }
    if(key)await checkpoint.write(key,{box:job.box,attempts:job.attempts,details});
    job.ready=true;
    return {shot_id:id,status:'succeeded',camera_base_image:path,...details};
  }
  const batch=items=>scheduleShots({count:items.length,concurrency,async run(index,feedback){
    const job=items[index];
    try{return await render(job,feedback)}
    catch(e){
      await unlink(join(out,'.'+job.id+'.png')).catch(()=>{});
      return {shot_id:job.id,status:'failed',issue:e.message,error:nodeIssue(e,{shot_id:job.id})};
    }
  }});
  let results;
  if (fixedFraming && jobs.length>1) {
    const anchor=jobs.find(j=>j.box && !j.draft)??jobs[0];
    if(jobs.some(j=>j.source!==anchor.source || j.reference_view_id!==anchor.reference_view_id ||
        cameras[j.id].shot_size!==cameras[anchor.id].shot_size ||
        (j.box && !j.draft && JSON.stringify(j.box)!==JSON.stringify(anchor.box))))
      throw Error('固定机位的参考图、景别或手工裁剪不一致');
    // Use the regular retry and review pipeline once. Render each subsequent
    // PNG from the same source and exact pixels, keeping independent shot IDs.
    const [first]=await batch([anchor]);
    const rest=jobs.filter(j=>j!==anchor);
    if(anchor.ready)for(const job of rest)job.box=anchor.box;
    const other=anchor.ready?await batch(rest):rest.map(j=>({shot_id:j.id,status:'needs_input',
      issue:'等待固定机位 '+anchor.id+' 完成取景'}));
    results=[...other];
    results.splice(jobs.indexOf(anchor),0,first);
    if(first.warning) for(const row of other)if(row.status==='succeeded')
      Object.assign(row,{warning:first.warning,match_level:first.match_level,unmet_constraints:first.unmet_constraints});
  } else results=await batch(jobs);
  const manifest={};
  for(const [i,job] of jobs.entries()){
    const result=results[i];
    result.meta={source_image:job.source,reference_view_id:job.reference_view_id,crop_box:job.box,
      method:'crop',target_shot_size:cameras[job.id]?.shot_size,target_aspect_ratio:aspectRatio,
      note:result.warning || job.attempts?.at(-1)?.decision?.reason};
    job.result=result;
    job.analysis=compare(job,jobs[i+1]);
    if(job.ready){
      const {transition}=job.analysis;
      results[i].transition=transition;
      results[i].transition_analysis=job.analysis;
      manifest[job.id]={camera_image:'camera_images/'+job.id+'.png',transition};
    }
  }
  const save=(name,value)=>writeFile(join(out,name),JSON.stringify(value,null,2)+'\n');
  if(diagnostics)await save('crop-log.json',jobs);
  if(jobs.every(j=>j.ready)){
    await save('.manifest.tmp',manifest);
    await rename(join(out,'.manifest.tmp'),join(out,'camera_setup.json'));
  }
  return results;
}
