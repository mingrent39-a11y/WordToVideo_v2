import { NodeFailure } from '../shared/node-issue.mjs';
import {readFile, writeFile, mkdir, mkdtemp, lstat, rename, rm} from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import {dirname, resolve, join, basename} from 'node:path';
import {check} from '../outline_node_v2/contracts.mjs';
import {ATLAS_DIR, loadAtlasIndex, SCENE_TYPES,ATLAS_STYLES} from './library/node.mjs';
import {normalizePlace} from './library/local-atlas.mjs';
import {atlasSceneType} from './library/types.mjs';

const local = file => JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'));
const inputSchema = local('schemas/scene_input.schema.json');
const outputSchema = local('schemas/scene_output.schema.json');
const directions = outputSchema.properties.locations.items.properties.views.required;
const aliases = new Map();
for (const [type, names] of Object.entries(local('location_aliases.json'))) {
  for (const name of names) aliases.set(normalizePlace(name), type);
  aliases.set(type.replaceAll('_',' '),type);
  aliases.set(type,type);
}

export function validateInput(input) {
  check(inputSchema, input, 'scene_input');
  const ids = new Set();
  for (const {id} of input.locations) {
    if (ids.has(id)) throw Error('重复地点 ID ' + id);
    ids.add(id);
  }
}

export function validateOutput(input, scene) {
  validateInput(input);
  check(outputSchema, scene, 'scene');
  if (scene.locations.length !== input.locations.length) throw Error('地点数量不一致');
  for (const [i, {id, name, views}] of scene.locations.entries()) {
    const source = input.locations[i];
    if (id !== source.id || name !== source.name) throw Error('地点与剧本不一致 ' + id);
    for (const d of directions) {
      if (views[d].image !== id+'/'+d+'.png') throw Error('图片路径与地点不一致 ' + id);
    }
  }
}

async function select(input, atlasDir, overrides) {
  validateInput(input);
  if (!overrides || Object.getPrototypeOf(overrides) !== Object.prototype) throw Error('补选配置应为对象');
  for (const id of Object.keys(overrides)) {
    if (!input.locations.some(loc => loc.id === id)) throw Error('补选地点不存在 ' + id);
  }
  const {entries} = await loadAtlasIndex({atlasDir});
  const ready = entries.filter(e => e.status === 'ready');
  const style = input.visual_style.style_id;
  const selections = input.locations.map(({id,name}) => {
    const token=normalizePlace(name);
    // A script ID is stable across renames. It is not evidence that the new
    // place still looks like the old place. Use it as a suggestion only.
    const type=aliases.get(token);
    const samePlace=ready.filter(e=>e.custom_name?normalizePlace(e.custom_name)===token:e.scene_type===type);
    const matches=samePlace.filter(e=>e.style===style);
    const manual = Object.hasOwn(overrides,id);
    const entry = manual ? ready.find(e => e.atlas_id === overrides[id])
      : matches.find(e => e.default) ?? matches.find(e=>!e.custom_name) ?? (matches.length===1?matches[0]:null);
    if (manual && !entry) throw new NodeFailure('USER_INPUT_REQUIRED', '补选图集不存在或未验收 ' + id, {location_id:id});
    const selection={id,name,entry,manual,candidates:matches.map(e => e.atlas_id),requested_style:style};
    if(entry)return selection;
    const reason=matches.length>1?'ambiguous':samePlace.length?'style_unavailable':type?'missing_views':'unknown_location';
    const why={ambiguous:'有多套同名四视图',style_unavailable:'缺少「'+(ATLAS_STYLES[style]?.short??style)+'」画风',
      missing_views:'尚无已验收的四视图',unknown_location:'没有同名地点或已登记的别名'}[reason];
    // A partial textual match can suggest a substitute. It never changes the binding.
    const hint=type??atlasSceneType({name})??(Object.hasOwn(SCENE_TYPES,id)?id:undefined);
    const alternatives=[...new Set([...samePlace,...ready.filter(e=>hint && e.scene_type===hint)])]
      .sort((a,b)=>Number(b.style===style)-Number(a.style===style)||Number(b.default)-Number(a.default))
      .slice(0,5).map(e=>({atlas_id:e.atlas_id,name:e.name??e.label??e.variant,style:e.style,
        difference:samePlace.includes(e)?(e.style===style?'variant':'style'):'location'}));
    return {...selection,reason,message:'「'+name+'」'+why+'，请补选场景图集、手动生成或导入四视图。',alternatives};
  });
  return {selections,ready};
}

// A lightweight check before approval. The actual export still validates the
// manifest, PNGs and descriptions, and never silently substitutes an asset.
export async function previewAtlas(packet,{atlasDir=ATLAS_DIR}={}) {
  const locations=packet.locations.filter(loc=>loc.visibility!=='mentioned_only').map(({id,name})=>({id,name}));
  if(!locations.length)return {status:'pending_script',selections:[]};
  const {selections}=await select({visual_style:packet.visual_style,locations},atlasDir,{});
  const available=new Map();
  const check=async entry=>{
    const paths=[entry.scene_json,...directions.map(d=>entry.views?.[d]?.image)];
    for(const file of paths) {
      if(!file)return false;
      const info=await lstat(resolve(atlasDir,file)).catch(()=>null);
      if(!info?.isFile() || info.size<(file===entry.scene_json?2:45))return false;
    }
    return true;
  };
  const report=await Promise.all(selections.map(async({entry,...rest})=>{
    if(!entry)return {...rest,atlas_id:null};
    if(!available.has(entry.atlas_id))available.set(entry.atlas_id,check(entry));
    if(await available.get(entry.atlas_id))return {...rest,atlas_id:entry.atlas_id};
    return {...rest,atlas_id:null,reason:'missing_views',
      message:'「'+rest.name+'」的场景文件或四视图不完整，请补齐文件或另选图集。'};
  }));
  return {status:report.every(s=>s.atlas_id)?'ready':'needs_input',selections:report};
}

async function assemble({id,name,entry}, atlasDir, stage) {
  if (!entry.scene_json) throw Error(entry.atlas_id + ' 缺少 scene_json');
  const manifest = resolve(atlasDir,entry.scene_json);
  const {locations} = JSON.parse(await readFile(manifest,'utf8'));
  if (!Array.isArray(locations) || locations.length !== 1 || locations[0]?.id !== entry.scene_type)
    throw Error('图集地点与索引不一致 ' + entry.atlas_id);
  const asset = locations[0];
  const views = {};
  const files = new Set();
  if (stage) await mkdir(join(stage,id));
  for (const d of directions) {
    const view = asset.views?.[d];
    if (!view?.image || basename(view.image) !== view.image || !view.image.endsWith('.png'))
      throw Error(id+' 缺少有效图片 '+d);
    const file = join(dirname(manifest),view.image);
    if (file !== resolve(atlasDir,entry.views[d].image) || files.has(file))
      throw Error(id+' 图集图片重复或与索引不一致 '+d);
    files.add(file);
    const bytes = await readFile(file);
    if (bytes.length < 45 || bytes.readBigUInt64BE() !== 0x89504e470d0a1a0an ||
        bytes.toString('ascii',bytes.length-8,bytes.length-4) !== 'IEND')
      throw Error('PNG 文件无效或截断 '+file);
    const image = id+'/'+d+'.png';
    if (stage) await writeFile(join(stage,image),bytes,{flag:'wx'});
    views[d] = {image,description:view.description};
  }
  return {id,name,description:asset.description,views};
}

// outputDir 指向交付包本身。省略时只做预检。
export async function runSceneAtlas(input, {atlasDir=ATLAS_DIR, overrides={}, outputDir}={}) {
  const {selections,ready} = await select(input,atlasDir,overrides);
  const report = selections.map(({entry,...rest}) => ({...rest,atlas_id:entry?.atlas_id ?? null}));
  if (selections.some(s => !s.entry)) {
    return {status:'needs_input',selections:report,available:ready.map(e => e.atlas_id)};
  }
  let stage;
  try {
    if (outputDir !== undefined) {
      if (typeof outputDir !== 'string' || !outputDir.trim()) throw Error('输出目录无效');
      outputDir = resolve(outputDir);
      const existing = await lstat(outputDir).catch(err => {
        if (err.code !== 'ENOENT') throw err;
      });
      if (existing) throw Error('输出目录已存在 '+outputDir);
      await mkdir(dirname(outputDir),{recursive:true});
      stage = await mkdtemp(join(dirname(outputDir),'.scene-'));
    }
    const scene = {locations:[]};
    for (const selected of selections) scene.locations.push(await assemble(selected,atlasDir,stage));
    validateOutput(input,scene);
    if (stage) {
      await writeFile(join(stage,'scene.json'),JSON.stringify(scene,null,2)+'\n');
      await rename(stage,outputDir);
      stage = undefined;
    }
    return {status:outputDir?'published':'ready',selections:report,scene,outputDir};
  } finally {
    if (stage) await rm(stage,{recursive:true,force:true});
  }
}
