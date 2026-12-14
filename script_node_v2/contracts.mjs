import {check, packages} from '../outline_node_v2/contracts.mjs';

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
const scene = object({script:text,estimated_duration_sec:{type:'integer',minimum:1}});
const withScenes = properties => ({
  ...object({...properties,scene_001:scene}),
  patternProperties:{'^scene_(?:00[1-9]|0[1-9][0-9]|[1-9][0-9]{2,})$':scene}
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

export const schemas = {
  model_output:withScenes({characters:list(object(portrait),1),...assets}),
  script:withScenes({logline:upstream.logline,...art,characters:list(object({name,role,...portrait}),1),locations:assets.locations}),
  action_input:withScenes({logline:upstream.logline}),
  art_input:object(art),
  scene_input:object({visual_style:art.visual_style,locations:assets.locations})
};

// 上游 check 只处理固定键。将场次按数量展开，额外检查连续编号。
export function validate(name,value) {
  const schema = schemas[name];
  if (!schema.patternProperties) return check(schema,value,name);
  const count = Object.keys(value ?? {}).filter(k=>k.startsWith('scene_')).length;
  const fields = {...schema.properties};
  for (let i=2;i<=count;i++) fields['scene_'+String(i).padStart(3,'0')] = scene;
  check(object(fields),value,name);
  return Object.keys(fields).filter(k=>k.startsWith('scene_'));
}
