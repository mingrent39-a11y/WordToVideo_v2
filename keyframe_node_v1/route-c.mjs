import {execFile} from 'node:child_process';
import {python} from './python.mjs';
import {randomUUID} from 'node:crypto';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const run=promisify(execFile);
const script=fileURLToPath(new URL('route_c.py',import.meta.url));
const valid=b=>b && [b.x,b.y,b.width,b.height].every(Number.isSafeInteger)
  && b.x>=0 && b.y>=0 && b.width>0 && b.height>0 && b.width*9===b.height*16;

export async function routeCCrop(previous,current,image,dir){
  const a=previous?.meta,b=current?.meta;
  if(!a?.source_image || a.source_image!==b?.source_image ||
      !a.reference_view_id || a.reference_view_id!==b.reference_view_id)
    return {reason:'母图或视角不同'};
  const p=a.crop_box,q=b.crop_box;
  if(!valid(p)||!valid(q)||!dir)return {reason:'缺少有效机位坐标或输出目录'};
  if(q.width>=p.width || q.x<p.x || q.y<p.y ||
      q.x+q.width>p.x+p.width || q.y+q.height>p.y+p.height)
    return {reason:'当前构图不是前镜内的推近'};
  const rect=[(q.x-p.x)/p.width,(q.y-p.y)/p.height,q.width/p.width,q.height/p.height];
  try{
    await mkdir(dir,{recursive:true});
    const path=join(dir,'route-c-'+randomUUID()+'.png');
    const {stdout}=await run(python,['-B',script,previous.camera_base_image,image,path,JSON.stringify(rect)],{timeout:20000});
    const result=JSON.parse(stdout);
    return result.box ? {...result,path} : result;
  }catch(error){
    return {reason:error.stderr?.includes('ModuleNotFoundError')?'缺少 OpenCV 或 NumPy':'裁切未完成 '+(error.code??'')};
  }
}

export function motionContext(shot){
  const spec=shot.video_spec ?? shot.shot_spec;
  const actions=spec?.action_sequence?.map(a=>a.performance_direction || a.action).filter(Boolean);
  return '图1是上镜起点按本镜取景裁出的编辑底图。按上镜已完成的动作推演落点，只画本镜第0秒。站定者保持与地标的关系，走动者移至动作结束处，修复原位背景。不要重演上镜。上镜动作记录 '+JSON.stringify(actions??[]);
}
