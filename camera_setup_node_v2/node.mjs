import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,readFile,writeFile,realpath,rename,unlink} from 'node:fs/promises';
import {createVision,parseDecision} from "./vision.mjs";
import {compare} from "./transition.mjs";
import {join,resolve,dirname,relative,isAbsolute} from 'node:path';
import {probeImageDimensions} from '../art_asset_node_v1/crop_grid.mjs';

const exec=promisify(execFile);
const json=async path=>JSON.parse(await readFile(path,'utf8'));
const scales=new Map(Object.entries({大远景:1,远景:1,全景:1,中全景:.88,中景:.76,中近景:.64,近景:.55,特写:.45}));

export function validateBox(box,size) {
  const {x,y,width,height}=box;
  if (![x,y,width,height].every(Number.isSafeInteger) || x<0 || y<0 || width<16 || height<9 ||
      x+width>size.width || y+height>size.height || width*9!==height*16)
    throw Error('裁剪框必须在原图内，使用整数像素且宽高比为 16:9');
  return {x,y,width,height};
}

function preview(size,shotSize) {
  if (!scales.has(shotSize)) throw Error('未知景别 '+shotSize);
  const units=Math.floor(Math.min(size.width/16,size.height/9)*scales.get(shotSize));
  const width=16*units,height=9*units;
  return {x:Math.floor((size.width-width)/2),y:Math.floor((size.height-height)/2),width,height};
}

export async function cropPNG(source,box,path) {
  const {x,y,width,height}=box;
  await exec('ffmpeg',['-nostdin','-n','-v','error','-noautorotate','-i',source,
    '-vf',`format=rgba,crop=${width}:${height}:${x}:${y}:exact=1`,'-frames:v','1',path],{timeout:30000});
  const size=await probeImageDimensions(path);
  if (size.width!==width || size.height!==height) throw Error('底图尺寸与裁剪框不一致');
}

async function sibling(file,name){
  try{return await json(join(dirname(file),name+'.json'))}
  catch(e){if(e.code!=='ENOENT')throw e;return {}}
}

export async function runCameraSetup({sceneFile,cameraFile,outputDir,boxes={},live=false,vision,
  review=false,concurrency=2,frames,specs,forceCuts=[],order}){
  if(!Number.isInteger(concurrency)||concurrency<1||concurrency>8)throw Error('并发数应为 1–8');
  const infer=vision??(live?createVision():null);
  if(review&&!infer)throw Error('视觉复核需要视觉模型');
  frames??=await sibling(cameraFile,'first_frame');
  specs??=await sibling(cameraFile,'shot_spec');
  const {locations}=await json(sceneFile);
  const cameras=await json(cameraFile);
  const root=await realpath(dirname(sceneFile)),out=resolve(outputDir);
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
      if(explicit!=null)job.box=validateBox(explicit,size);
      else if(infer&&(!camera.composition||!camera.shot_size))throw Error('视觉取景需要构图与景别');
      else if(!infer){
        job.draft=true;
        job.box=validateBox(preview(size,shot_size),size);
      }
    }catch(e){job.issue=e.message}
  }
  await mkdir(dirname(out),{recursive:true});
  await mkdir(out);
  const results=[];
  async function render(job){
    const {id,size,source,draft}=job;
    const pending=issue=>({shot_id:id,status:'needs_input',issue});
    if(job.issue)return pending(job.issue);
    const folder=join(out,draft?'preview':'camera_images');
    await mkdir(folder,{recursive:true});
    const path=join(folder,id+'.png'),temp=join(out,'.'+id+'.png');
    const spec=specs[id];
    const input={shot_id:id,source_size:size,target_aspect_ratio:'16:9',opening_camera:cameras[id],
      first_frame:frames[id],shot_spec:spec&&{camera_movement:spec.camera_movement,action_sequence:spec.action_sequence}};
    const manual=!!job.box;
    job.attempts=[];
    let feedback;
    for(let n=0;n<2;n++){
      const attempt={};
      job.attempts.push(attempt);
      if(!manual){
        delete job.box;
        const raw=await infer({source,input,feedback});
        try{
          const {decision,box}=parseDecision(raw,size);
          attempt.decision=decision;
          if(!box)return {...pending(decision.reason),match_level:decision.match_level,unmet_constraints:decision.unmet_constraints};
          job.box=validateBox(box,size);
        }catch(e){
          feedback=attempt.issue=e.message;
          if(n===1)return pending(feedback);
          continue;
        }
      }
      await cropPNG(source,job.box,temp);
      if(attempt.decision?.match_level==='partial'){
        const {match_level,unmet_constraints,reason}=attempt.decision;
        const candidates=join(out,'candidates');
        await mkdir(candidates,{recursive:true});
        const preview_image=join(candidates,id+'.png');
        await rename(temp,preview_image);
        return {...pending(reason),match_level,unmet_constraints,preview_image};
      }
      if(review){
        const raw=await infer({source,input,review:{path:temp,box:job.box}});
        const verdict=typeof raw==='string'?JSON.parse(raw):raw;
        if(typeof verdict?.accepted!=='boolean'||typeof verdict.reason!=='string')throw Error('复核响应格式错误');
        attempt.review=verdict;
        if(!verdict.accepted){
          await unlink(temp);
          feedback={previous:attempt.decision?.crop_box,issue:verdict.reason};
          if(n===1||manual)return pending(verdict.reason);
          continue;
        }
      }
      await rename(temp,path);
      if(draft)return {...pending('未提供裁剪框，仅生成居中预览'),preview_image:path};
      job.ready=true;
      return {shot_id:id,status:'succeeded',camera_base_image:path};
    }
  }
  let next=0;
  async function worker(){
    while(next<jobs.length){
      const i=next++,job=jobs[i];
      try{results[i]=await render(job)}
      catch(e){
        await unlink(join(out,'.'+job.id+'.png')).catch(()=>{});
        results[i]={shot_id:job.id,status:'failed',issue:e.message};
      }
    }
  }
  await Promise.all(Array.from({length:Math.min(concurrency,jobs.length)},worker));
  const manifest={};
  for(const [i,job] of jobs.entries()){
    job.result=results[i];
    job.analysis=compare(job,jobs[i+1]);
    if(job.ready){
      const {transition}=job.analysis;
      results[i].transition=transition;
      manifest[job.id]={camera_image:'camera_images/'+job.id+'.png',transition};
    }
  }
  const save=(name,value)=>writeFile(join(out,name),JSON.stringify(value,null,2)+'\n');
  await save('crop-log.json',jobs);
  if(jobs.every(j=>j.ready)){
    await save('.manifest.tmp',manifest);
    await rename(join(out,'.manifest.tmp'),join(out,'camera_setup.json'));
  }
  return results;
}
