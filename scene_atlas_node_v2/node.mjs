import { NodeFailure } from '../shared/node-issue.mjs';
import {readFile, writeFile, mkdir, mkdtemp, lstat, rename, rm} from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import {dirname, resolve, join, basename} from 'node:path';
import {check} from '../outline_node_v2/contracts.mjs';
import {ATLAS_DIR, loadAtlasIndex, SCENE_TYPES} from './library/node.mjs';

const local = file => JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'));
const inputSchema = local('schemas/scene_input.schema.json');
const outputSchema = local('schemas/scene_output.schema.json');
const directions = outputSchema.properties.locations.items.properties.views.required;
const aliases = new Map();
for (const [type, names] of Object.entries(local('location_aliases.json'))) {
  for (const name of names) aliases.set(name, type);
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
    const type = Object.hasOwn(SCENE_TYPES,id) ? id : aliases.get(name.trim());
    const matches = ready.filter(e => e.scene_type === type && e.style === style);
    const manual = Object.hasOwn(overrides,id);
    const entry = manual ? ready.find(e => e.atlas_id === overrides[id])
      : matches.find(e => e.default) ?? matches[0];
    if (manual && !entry) throw new NodeFailure('USER_INPUT_REQUIRED', '补选图集不存在或未验收 ' + id, {location_id:id});
    return {id,name,entry,manual,candidates:matches.map(e => e.atlas_id)};
  });
  return {selections,ready};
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
