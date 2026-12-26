// Each user-supplied set lives in its own directory. No editing index.json,
// no shell commands, no file paths or URLs supplied by the browser.
import {createHash} from 'node:crypto';
import {crc32} from 'node:zlib';
import {readdirSync,readFileSync} from 'node:fs';
import {mkdir,mkdtemp,rename,rm,writeFile,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {VIEW_DIRECTIONS,BASELINE_ANGLES} from './types.mjs';
import {ATLAS_STYLES} from './styles.mjs';

const digest=data=>createHash('sha256').update(data).digest('hex');
const bad=message=>{throw Object.assign(Error(message),{statusCode:400});};
export const normalizePlace=name=>name.normalize('NFKC').trim().replace(/\s+/gu,' ').toLowerCase();
const customType=name=>'custom_'+digest(normalizePlace(name)).slice(0,20);

function text(value,label,max) {
  if(typeof value!=='string'||!value.trim()||[...value].length>max||/[\x00-\x1f]/u.test(value))bad(label+'格式不正确');
  return value.trim();
}
function png(input,dir) {
  const message=dir+' 需要完整的 PNG 文件，每张不超过 10 MB';
  if(!Buffer.isBuffer(input) && !(typeof input==='string' && input.startsWith('data:image/png;base64,') &&
      input.length<=22+Math.ceil(10*1024*1024/3)*4 && /^[A-Za-z0-9+/]+={0,2}$/.test(input.slice(22))))bad(message);
  const data=Buffer.isBuffer(input)?input:Buffer.from(input.slice(22),'base64');
  if(data.length<57 || data.length>10*1024*1024 || data.readBigUInt64BE()!==0x89504e470d0a1a0an)bad(message);
  let offset=8,hasData=false;
  while(offset+12<=data.length) {
    const length=data.readUInt32BE(offset),end=offset+8+length;
    if(end+4>data.length || crc32(data.subarray(offset+4,end))!==data.readUInt32BE(end))bad(message);
    const type=data.toString('ascii',offset+4,offset+8);
    if(offset===8) {
      if(type!=='IHDR' || length!==13)bad(message);
      const w=data.readUInt32BE(16),h=data.readUInt32BE(20);
      if(w<16||h<16||w*h>32000000||Math.max(w,h)>8192)bad(dir+' 尺寸不支持，请使用边长 16 至 8192 像素、总计不超过 3200 万像素的图片');
    }
    if(type==='IDAT' && length)hasData=true;
    if(type==='IEND') {
      if(!hasData || length || end+4!==data.length)bad(message);
      return data;
    }
    offset=end+4;
  }
  bad(message);
}

export function localEntries(atlasDir) {
  const root=join(atlasDir,'local');
  let folders;
  try { folders=readdirSync(root,{withFileTypes:true}); }
  catch(e) { if(e.code==='ENOENT')return [];throw e; }
  return folders.filter(f=>f.isDirectory() && /^[a-f0-9]{64}$/.test(f.name)).map(f=>{
    const path='local/'+f.name+'/';
    const entry=JSON.parse(readFileSync(join(root,f.name,'entry.json'),'utf8'));
    if(!isCustomEntry(entry) || entry.scene_json!==path+'scene.json' ||
       VIEW_DIRECTIONS.some(d=>entry.views?.[d]?.image!==path+d+'.png'))throw Error('本地图集记录损坏 '+f.name);
    return entry;
  }).sort((a,b)=>a.atlas_id.localeCompare(b.atlas_id));
}
export function isCustomEntry(entry) {
  return typeof entry?.custom_name==='string' && !!entry.custom_name.trim() &&
    entry.scene_type===customType(entry.custom_name) && Object.hasOwn(ATLAS_STYLES,entry.style);
}

export async function importLocalAtlas(input,{atlasDir,dryRun=false}) {
  if(!input || typeof input!=='object')bad('请提交完整的四视图信息');
  let {name,style,description,views}=input;
  name=text(name,'地点名称',60);
  if(typeof style!=='string' || !Object.hasOwn(ATLAS_STYLES,style))bad('请选择支持的制作画风');
  if(!views || Object.keys(views).length!==4 || !VIEW_DIRECTIONS.every(d=>Object.hasOwn(views,d)))bad('请分别提供正面、反面、左侧和右侧四张图');
  const images={},angles={},hashes=[];
  for(const d of VIEW_DIRECTIONS) {
    images[d]=png(views[d]?.image,d);
    angles[d]=text(views[d].description||BASELINE_ANGLES[d],d+' 视角说明',500);
    hashes.push(digest(images[d]));
  }
  if(new Set(hashes).size!==4)bad('四个视角不能重复使用同一张图');
  const details=text(description||name,'空间说明',1000);
  const id=customType(name);
  const key=digest(JSON.stringify([name,style,details,angles,hashes]));
  const prefix='local/'+key+'/';
  const title=name+'+'+ATLAS_STYLES[style].short+' · '+key.slice(0,6);
  const entry={atlas_id:id+'@'+style+'/'+key,scene_type:id,custom_name:name,name:title,label:title,
    variant:key,style,status:'ready',default:false,scene_json:prefix+'scene.json',views:{}};
  const location={id,name,description:details,views:{}};
  for(const d of VIEW_DIRECTIONS) {
    entry.views[d]={image:prefix+d+'.png',angle:angles[d]};
    location.views[d]={image:d+'.png',description:angles[d]};
  }
  if(dryRun)return entry;
  const root=join(atlasDir,'local');
  await mkdir(root,{recursive:true});
  const temp=await mkdtemp(join(root,'.upload-')),dest=join(root,key);
  try {
    for(const d of VIEW_DIRECTIONS)await writeFile(join(temp,d+'.png'),images[d]);
    await writeFile(join(temp,'scene.json'),JSON.stringify({locations:[location]},null,2));
    await writeFile(join(temp,'entry.json'),JSON.stringify(entry,null,2));
    try { await rename(temp,dest); }
    catch(e) {
      if(!['EEXIST','EPERM','ENOTEMPTY'].includes(e.code))throw e;
      // Idempotent re-import, never overwrite a damaged or different asset.
      if(JSON.stringify(JSON.parse(await readFile(join(dest,'entry.json'),'utf8')))!==JSON.stringify(entry))throw e;
      if(JSON.stringify(JSON.parse(await readFile(join(dest,'scene.json'),'utf8')))!==JSON.stringify({locations:[location]}))
        throw Error('同名本地图集清单损坏，请核对视角描述');
      for(const [i,d] of VIEW_DIRECTIONS.entries())
        if(digest(await readFile(join(dest,d+'.png')))!==hashes[i])throw Error('同名本地图集文件损坏，请先核对原图');
    }
  } finally { await rm(temp,{recursive:true,force:true}); }
  return entry;
}
