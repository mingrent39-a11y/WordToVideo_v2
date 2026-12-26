import {readFileSync} from 'node:fs';
import {check} from '../outline_node_v2/contracts.mjs';
import {productionFields} from '../shared/creative-fields.mjs';
import {validateInput as validateSceneInput,validateOutput} from '../scene_atlas_node_v2/node.mjs';
import {getStyle} from '../scene_atlas_node_v2/library/styles.mjs';
import {NodeFailure} from '../shared/node-issue.mjs';
import {unwrapJsonFence} from '../shared/unwrap-json-fence.mjs';

const sceneInput = JSON.parse(readFileSync(new URL('../scene_atlas_node_v2/schemas/scene_input.schema.json',import.meta.url),'utf8'));
export const directions = ['front','back','left','right'];
const object = properties => ({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const text = maxLength => ({type:'string',pattern:'\\S',maxLength});
const line = maxLength => ({...text(maxLength),pattern:'^(?=.*\\S)[^\\x00-\\x1f\\u2028\\u2029]+$'});
const list = items => ({type:'array',items,minItems:0,maxItems:1000});

export const inputSchema = {...object({
  location:sceneInput.properties.locations.items,
  visual_style:sceneInput.properties.visual_style,
  aspect_ratio:{type:'string',enum:productionFields.aspect_ratio},
  requirements:list(text(2000)),
  excluded_props:list(text(60)),
  brief:{type:'string',maxLength:800},
}),required:['location','visual_style']};

export const designSchema = object({
  description:line(400),
  center:line(200),
  lighting:line(180),
  views:object(Object.fromEntries(directions.map(d=>[d,line(320)]))),
});

export function validateImageInput(input) {
  check(inputSchema,input,'scene_image_input');
  // A location ID also becomes a directory in the downstream package.
  if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(input.location.id) || /[\x00-\x1f]/.test(input.location.name))
    throw Error('地点 ID 或名称不适合导出场景包');
  return {aspect_ratio:'16:9',requirements:[],excluded_props:[],brief:'',...input};
}

export function buildSceneImageInput(scene,locationId,{
  style='auto',aspectRatio='16:9',requirements=[],excludedProps=[],brief='',
}={}) {
  validateSceneInput(scene);
  if(typeof style!=='string') throw Error('未知的场景画风');
  const location=scene.locations.find(place=>place.id===locationId);
  if (!location) throw Error('未找到出镜地点 '+locationId);
  const visual_style=structuredClone(scene.visual_style);
  if (style!=='auto' && style!==visual_style.style_id) {
    const selected=getStyle(style);
    if (!selected) throw Error('未知的场景画风');
    Object.assign(visual_style,{style_id:style,label:selected.label,details:null});
  }
  return validateImageInput({
    location:{...location},visual_style,aspect_ratio:aspectRatio,
    requirements:[...new Set(requirements)],excluded_props:[...new Set(excludedProps)],brief,
  });
}

export function parseDesign(raw) {
  try {
    const data=typeof raw==='string' ? JSON.parse(unwrapJsonFence(raw)) : raw;
    check(designSchema,data,'scene_design');
    const unique=new Set(directions.map(d=>data.views[d].normalize('NFKC').replace(/\s/g,'')));
    if(unique.size!==4) throw Error('四个方向需要不同的地标说明');
    return data;
  } catch(cause) {
    const reason=cause instanceof SyntaxError?'需要合法的 JSON 对象':cause.message;
    throw new NodeFailure('MODEL_OUTPUT_INVALID','场景设计未通过校验，未请求生图。'+reason,{cause});
  }
}

export function assembleScene(input,design) {
  const {location:{id,name},visual_style}=input;
  const description=[design.description,design.center,design.lighting].join(' ');
  const views=Object.fromEntries(directions.map(d=>[d,{image:id+'/'+d+'.png',description:design.views[d]}]));
  const scene={locations:[{id,name,description,views}]};
  validateOutput({visual_style,locations:[input.location]},scene);
  return scene;
}
