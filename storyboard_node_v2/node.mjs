import { NodeFailure } from '../shared/node-issue.mjs';
import {upgradeLayout} from '../shared/first-frame.mjs';
import {readFile,writeFile,mkdir,mkdtemp,rename,rm,lstat} from 'node:fs/promises';
import {resolve,join,dirname} from 'node:path';
import {resolveSceneAtlas} from '../scene_atlas_node_v2/library/node.mjs';

import {unwrapJsonFence} from '../shared/unwrap-json-fence.mjs';
import {validateMaster,schemas,validateDraft,validateInput} from './contracts.mjs';
import {buildContent} from './gateway.mjs';
import {canReconcileSubjects,subjectFeedback,subjectRules} from './subjects.mjs';

export {validateDraft,validateInput,schemas};
export const continuity=(await readFile(new URL('prompts/continuity.txt',import.meta.url),'utf8'))+'\n'+subjectRules;
export const system=(await readFile(new URL('prompts/system.txt',import.meta.url),'utf8'))+'\n'+continuity;

export async function prepareInput(input) {
  if (input.atlas) return input;
  const {location_id:id,atlas_id}=input;
  if (!atlas_id) throw Error('需要 atlas.bindings 或明确指定 atlas_id');
  const atlas=await resolveSceneAtlas([{id}],{atlasByLocation:{[id]:atlas_id}});
  if (!atlas.bindings[id]) throw Error('图集不可用 '+atlas_id);
  return {...input,atlas};
}

export function modelInput(input) {
  const {actions,views,characters}=validateInput(input);
  const {scene_id,location_id,direction_spec,art_input}=input;
  return {scene_id,location_id,direction_spec,action_sequence:actions,
    ...(input.scene_context && {scene_context:structuredClone(input.scene_context)}),
    characters:characters.map(({id,name})=>({id,name})),
    props:art_input.props.map(({id,name})=>({id,name})),
    bindings:{[location_id]:views.map(({id,angle,adjacent_view_ids})=>({id,angle,adjacent_view_ids}))}};
}

function parse(raw) {
  return typeof raw==='string'?JSON.parse(unwrapJsonFence(raw)):structuredClone(raw);
}

export function buildPackages(storyboard) {
  validateMaster(storyboard);
  return Object.fromEntries(['opening_camera','first_frame','shot_spec'].map(field=>[
    field,Object.fromEntries(storyboard.shots.map(s=>[s.shot_id,structuredClone(s[field])]))
  ]));
}

// Deterministic replay also lets art finish in parallel with planning.
export function assemble(input,raw) {
  const draft=parse(raw);
  if (Array.isArray(draft?.shots)) for (const shot of draft.shots) {
    if (shot?.first_frame) shot.first_frame=upgradeLayout(shot.first_frame);
  }
  validateDraft(input,draft);
  return deliver(input,draft);
}

function deliver(input,draft) {
  if (draft.status==='needs_input') return {status:draft.status,issues:draft.issues,draft};
  const {scene_id,art_result,art_input}=input;
  const actions=new Map(input.action_output[scene_id].action_sequence.map(a=>[a.action_id,a]));
  const portraits=new Map(art_input.characters.map(c=>[c.id,c.appearance]));
  for (const [id,asset] of Object.entries(art_result?.downstream_bindings?.character_images??{})) {
    if (asset?.id!==undefined && asset.id!==id) throw Error('美术角色 ID 不匹配 '+id);
    if (typeof asset?.appearance==='string' && asset.appearance.trim()) portraits.set(id,asset.appearance);
  }
  const missing=new Set();
  const shots=structuredClone(draft.shots).map((shot,i)=>{
    for (const prop of shot.first_frame.props) prop.item=prop.item.trim();
    const spec=shot.shot_spec;
    spec.characters=spec.characters.map(({id})=>{
      const appearance=portraits.get(id);
      if (!appearance?.trim()) missing.add(id);
      return {id,appearance};
    });
    let time=0;
    spec.action_sequence=spec.action_sequence.map(part=>{
      const {duration_sec,action,dialogues}=actions.get(part.action_id);
      const start_sec=time;
      time+=duration_sec;
      return {...part,start_sec,end_sec:time,action,dialogues:structuredClone(dialogues)};
    });
    spec.duration_sec=time;
    return {shot_id:scene_id+'_shot_'+String(i+1).padStart(3,'0'),...shot};
  });
  if (missing.size) return {status:'needs_input',issues:['缺少角色外观 '+[...missing].join('、')],draft};
  const storyboard={scene_id,shots};
  return {status:'ready',issues:[],draft,storyboard,packages:buildPackages(storyboard)};
}

export async function runStoryboard(source,model,{maxAttempts=2}={}) {
  if (![1,2,3].includes(maxAttempts)) throw Error('maxAttempts 应为 1–3');
  const input=await prepareInput(source);
  const request=modelInput(input);
  const content=await buildContent(request,input.atlas.bindings[input.location_id]);
  let previous,feedback,reconciled=false;
  for (let attempt=1;attempt<=maxAttempts;attempt++) {
    const raw=await model.complete({system,schema:schemas.model_output,input:request,content,previous,feedback});
    let draft;
    try {
      draft=parse(raw);
      validateDraft(input,draft);
    } catch (error) {
      if (attempt===maxAttempts) throw new NodeFailure('MODEL_OUTPUT_INVALID','分镜校验失败：'+error.message,{cause:error});
      previous=typeof raw==='string'?raw:JSON.stringify(raw);
      feedback=error.message+(/未知人物/.test(error.message)?'。'+subjectFeedback(request.characters):'');
      continue;
    }
    if(draft.status==='needs_input' && attempt<maxAttempts && !reconciled && canReconcileSubjects(draft.issues,request)){
      reconciled=true;
      previous=JSON.stringify(draft);
      feedback=subjectFeedback(request.characters);
      continue;
    }
    return {...deliver(input,draft),attempts:attempt};
  }
}

export async function ensureNew(dir) {
  try {await lstat(dir);} catch (e) {if (e.code==='ENOENT') return; throw e;}
  throw Error('输出目录已存在 '+dir);
}

export async function saveStoryboard(result,dir) {
  // Snapshot before I/O so the master and all deliveries always describe the same revision.
  const {draft,storyboard,packages:cachedPackages,...info}=result;
  const master=info.status==='ready'?structuredClone(storyboard):null;
  const deliveries=info.status==='ready'?buildPackages(master):null;
  const target=resolve(dir);
  await ensureNew(target);
  await mkdir(dirname(target),{recursive:true});
  const temp=await mkdtemp(join(dirname(target),'.storyboard-'));
  const save=(file,obj)=>writeFile(join(temp,file+'.json'),JSON.stringify(obj,null,2)+'\n');
  try {
    await save('result',info);
    await save('model_output',draft);
    if (deliveries) {
      await save('storyboard',master);
      await mkdir(join(temp,'delivery_packages'));
      for (const [key,value] of Object.entries(deliveries)) await save('delivery_packages/'+key,value);
    }
    await ensureNew(target);
    await rename(temp,target);
  } catch (error) {
    await rm(temp,{recursive:true,force:true});
    throw error;
  }
}
