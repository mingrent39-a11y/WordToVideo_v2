import {execFile} from 'node:child_process';
import {mkdir,readFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import '../shared/media-env.mjs';
import {ratioUnits} from '../shared/creative-fields.mjs';
import {importLocalAtlas} from '../scene_atlas_node_v2/library/local-atlas.mjs';
import {directions} from './contracts.mjs';

const exec=promisify(execFile);
const options={windowsHide:true,timeout:30_000};
export async function checkImageTools() {
  for(const binary of ['ffmpeg','ffprobe']) {
    try { await exec(binary,['-version'],options); }
    catch { throw Error('场景图需要可执行的 '+binary+'，请检查安装和 PATH'); }
  }
}

// 以每格为单位等比例内收，避开四宫格的中缝。奇数尺寸把中心像素留在两格之外。
export function gridBoxes(width,height,aspectRatio) {
  const [x,y]=ratioUnits(aspectRatio);
  if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<=0||height<=0||
      width*height>32_000_000 || Math.max(width,height)>8192)
    throw Error('四宫格尺寸无效或超限');
  if(Math.abs(width*y/(height*x)-1)>0.06)
    throw Error('四宫格画幅不符，收到 '+width+'×'+height+'，要求 '+aspectRatio);
  const halfW=Math.floor(width/2),halfH=Math.floor(height/2);
  const unit=Math.floor(Math.min(halfW/x,halfH/y)*0.98);
  const w=unit*x,h=unit*y;
  if(Math.min(w,h)<256) throw Error('四宫格分辨率过低，每个视角短边至少需要 256 像素');
  const left=Math.floor((halfW-w)/2),top=Math.floor((halfH-h)/2);
  return Object.fromEntries(directions.map((direction,i)=>[direction,{
    x:left+(i%2?width-halfW:0),y:top+(i>=2?height-halfH:0),width:w,height:h,
  }]));
}

export async function splitGrid(source,folder,input,scene) {
  const {stdout}=await exec('ffprobe',['-v','error','-select_streams','v:0','-show_entries',
    'stream=width,height','-of','csv=p=0:s=x',source],options);
  const [width,height]=stdout.trim().split('x').map(Number);
  const boxes=gridBoxes(width,height,input.aspect_ratio);
  const location=scene.locations[0];
  await mkdir(join(folder,location.id));
  const labels=directions.map(d=>'['+d+']').join('');
  const filters=['[0:v]format=rgb24,split=4'+labels];
  const outputs=[];
  for(const d of directions) {
    const b=boxes[d];
    filters.push('['+d+']crop='+[b.width,b.height,b.x,b.y].join(':')+'['+d+'_out]');
    outputs.push('-map','['+d+'_out]','-frames:v','1','-update','1','-threads','1',location.views[d].image);
  }
  await exec('ffmpeg',['-nostdin','-v','error','-xerror','-n','-i',resolve(source),
    '-filter_complex',filters.join(';'),...outputs],{...options,cwd:folder});
  const views={};
  for(const d of directions) {
    const {image,description}=location.views[d];
    views[d]={image:await readFile(join(folder,image)),description};
  }
  // 使用正式入库的同一套无副作用校验，提前拦截损坏、过大或重复的 PNG。
  await importLocalAtlas({name:location.name,style:input.visual_style.style_id,
    description:location.description,views},{dryRun:true});
  return {width,height,boxes};
}
