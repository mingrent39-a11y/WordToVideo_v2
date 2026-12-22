import {check, packages} from '../outline_node_v2/contracts.mjs';
import {creativeInputSchema,referenceId,validateCreativeInput} from './creative-input.mjs';

const text = {type:'string',pattern:'\\S'};
const nullable = {...text,type:['string','null']};
const object = properties => ({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const list = (items,minItems=0) => ({type:'array',items,minItems});
const upstream = packages.script_input.properties;
const {id,name,role,age} = upstream.characters.items.properties;
const gender = {type:'string',enum:['male','female']};
export function canonicalGender(value) {
  const label = typeof value==='string' ? value.trim().toLowerCase() : '';
  if (['男','男性','男孩','男生','male'].includes(label)) return 'male';
  if (['女','女性','女孩','女生','female'].includes(label)) return 'female';
  throw new Error('gender 无法转换为 male 或 female');
}

const portrait = {
  id, age:{...age,type:'integer'}, gender, appearance:text
};
const assets = {
  locations:list(object({id,name}),1),
  props:list(object({id,name,story_function:text,appearance:nullable}))
};
const actionScene = object({script:text,estimated_duration_sec:{type:'integer',minimum:1}});
const scene = object({location_id:id,...actionScene.properties});
const withScenes = (properties,entry=scene) => ({
  ...object({...properties,scene_001:entry}),
  patternProperties:{'^scene_(?:00[1-9]|0[1-9][0-9]|[1-9][0-9]{2,})$':entry}
});
const art = {
  visual_style:upstream.visual_style,
  characters:list(object({id,name,role,age,gender,appearance:nullable})),
  props:assets.props
};
// 只在消费历史包时兼容旧值。新交付仍由严格协议校验。
const legacyArt = object({...art,characters:list(object({id,name,role,age,gender:upstream.characters.items.properties.gender,appearance:nullable}))});
export function readArtCharacters(packet) {
  check(legacyArt,packet,'art_input');
  return packet.characters.map(c=>({...c,gender:c.gender===null ? null : canonicalGender(c.gender)}));
}

const modelOutput = withScenes({characters:list(object(portrait),1),...assets});
const master = minCast => withScenes({logline:upstream.logline,...art,
  characters:list(object({name,role,...portrait}),minCast),locations:assets.locations});
// Optional so existing saved responses can still be replayed.
modelOutput.properties.visibility_changes = list(object({id,visibility:upstream.characters.items.properties.visibility}));
export const schemas = {
  model_output:modelOutput,
  script:master(1),
  action_input:withScenes({logline:upstream.logline},actionScene),
  art_input:object(art),
  scene_input:object({visual_style:art.visual_style,locations:assets.locations})
};

// beat_id 只存在于创作模型的响应，母版和三个交付包均不含该字段。
export const creativeSchemas = {
  creative_script_input:creativeInputSchema,
  creative_model_output:withScenes({characters:list(object(portrait)),...assets},
    object({beat_id:referenceId,...scene.properties})),
  creative_script:master(0)
};

// 上游 check 只处理固定键。将场次按数量展开，额外检查连续编号。
export function validate(name,value) {
  if (name==='creative_script_input') return validateCreativeInput(value);
  const schema = schemas[name]??creativeSchemas[name];
  if (!schema.patternProperties) return check(schema,value,name);
  const count = Object.keys(value ?? {}).filter(k=>k.startsWith('scene_')).length;
  const fields = {...schema.properties};
  for (let i=2;i<=count;i++) fields['scene_'+String(i).padStart(3,'0')] = schema.properties.scene_001;
  const expanded = object(fields);
  expanded.required = expanded.required.filter(k=>schema.required.includes(k) || k.startsWith('scene_'));
  check(expanded,value,name);
  const keys = Object.keys(fields).filter(k=>k.startsWith('scene_'));
  if (schema.properties.locations) {
    const ids = new Set(value.locations.map(location => location.id));
    for (const key of keys) {
      if (!ids.has(value[key].location_id)) throw Error(key+' 的 location_id 未登记在 locations 中');
    }
  }
  return keys;
}
