import {registry} from './registry.mjs';
// 单一协议定义，同时用于运行时白名单与 JSON Schema 导出。
import assert from 'node:assert/strict';
const str = (maxLength = 80, pattern = '\\S') => ({ type:'string', minLength:1, maxLength, pattern });
const obj = (properties, optional = []) => ({
  type:'object', additionalProperties:false, properties,
  required:Object.keys(properties).filter(k => !optional.includes(k)),
});
const list = (items, minItems = 0, maxItems = 1000) => ({ type:'array', items, minItems, maxItems });
const id = str(64, '^[a-z][a-z0-9_]*$');
const nullable = schema => ({...schema,type:[schema.type,'null'],...(schema.enum?{enum:[...schema.enum,null]}:{})});
const choice = values => ({type:'string',enum:values});
const text = n=>nullable(str(n));
const name = str(60);
const visibility=choice(['on_screen','mentioned_only','undetermined']);
const entity={id,name,visibility};
const relation=obj({subject_id:id,relation:choice(registry.relations),object_id:id});
const person={...entity,role:text(40)};
const look={appearance:text(160),costume:text(120),accessories:list(str()),age:nullable({type:'integer',minimum:0}),gender:text(20)};
const place={...entity,time_of_day:text(40)};
const atlas={type:nullable(choice(Object.keys(registry.scenes))),requirements:list(str())};
const prop={...entity,story_function:text(100)};
const propLook={appearance:text(160),needs_reference_image:nullable({type:'boolean'})};
const style={label:str(40),details:text(160)};
const visual={style_id:choice(Object.keys(registry.styles)),...style};
const seconds={type:'integer',minimum:1};
const range=obj({min_sec:seconds,max_sec:seconds});
const line=obj({id:str(32,'^L[0-9]+$'),speaker:id,text:str(100000)});
const direction={camera_feel:obj(style),pacing:text(40),directorial_constraints:list(str(120))};
const people=list(obj({...person,...look}));
const places=list(obj({...place,...atlas}));
const props=list(obj({...prop,...propLook}));
const relationships=list(relation);
export const fields={
  title:text(),logline:text(150),characters:people,relationships,locations:places,props,
  visual_style:obj({...visual,style_id:nullable(visual.style_id),label:text(40)}),
  ...direction,camera_feel:obj({...style,label:text(40)}),
  target_duration_range:obj({min_sec:nullable(seconds),max_sec:nullable(seconds)}),
  bindings:list(obj({line:seconds,speaker:id})),
};
export const draftSchema=obj(fields);
export const patch=obj(fields,Object.keys(fields));
export function emptyDraft(){
  return {title:null,logline:null,characters:[],relationships:[],locations:[],props:[],
    visual_style:{style_id:null,label:null,details:null},camera_feel:{label:null,details:null},
    pacing:null,directorial_constraints:[],target_duration_range:{min_sec:null,max_sec:null},bindings:[]};
}
export const defaults={
  characters:{role:null,age:null,gender:null,appearance:null,costume:null,accessories:[],visibility:'undetermined'},
  locations:{time_of_day:null,type:null,requirements:[],visibility:'undetermined'},
  props:{story_function:null,appearance:null,needs_reference_image:null,visibility:'undetermined'}
};
export const toolRequest=obj({tool_call:obj({
  name:choice(['resources','recall','source']),query:str(100),
  scenes:list(choice(Object.keys(registry.scenes)),0,20),style_id:choice(Object.keys(registry.styles)),
  line:seconds
},['query','scenes','style_id','line'])});
const creative=['visual_style','camera_feel','target_duration_range'];
export const turn = obj({
  intent:choice(['discuss','ask','advance']),
  defaults:obj({visual_style:choice(Object.keys(registry.styles)),
    camera_feel:obj(style,['details']),target_duration_range:range},creative),
  notes:list(obj({field:choice([...Object.keys(fields),'general']),topic:str(32),
    kind:choice(['preference','reason','rejection','forget']),summary:str(120),quote:str(160)}),0,6),
  updates:patch,
  assistant_reply:str(100),
  option_groups:list(obj({
    field:{type:'string',enum:Object.keys(fields)}, title:str(60),
    options:list(obj({label:str(40),value:{}}),2,3)
  }),0,2),
  proposal:obj({field:{type:'string',enum:Object.keys(fields)},label:str(40),value:{}})
},['proposal','intent','notes','defaults']);
export function check(schema, value, path = '$') {
  const fail = reason => { throw new Error(path+' '+reason); };
  if (Array.isArray(schema.type) && value===null) return;
  const type=Array.isArray(schema.type)?schema.type[0]:schema.type;
  if (type === 'object') {
    if (!value || Object.getPrototypeOf(value)!==Object.prototype) fail('应为对象');
    for (const k of schema.required) if (!Object.hasOwn(value,k)) fail('缺少 '+k);
    for (const [k,v] of Object.entries(value)) {
      if (!Object.hasOwn(schema.properties,k)) fail('禁止字段 '+k);
      check(schema.properties[k],v,path+'.'+k);
    }
  } else if (type === 'array') {
    if (!Array.isArray(value) || value.length<schema.minItems || value.length>schema.maxItems) fail('数组长度不合规');
    value.forEach((v,i)=>check(schema.items,v,path+'['+i+']'));
  } else if (type === 'string') {
    if (typeof value!=='string' || (schema.enum && !schema.enum.includes(value))
      || [...value].length>schema.maxLength || (schema.pattern && !new RegExp(schema.pattern).test(value))) fail('文本不合规');
  } else if (type === 'integer') {
    if (!Number.isSafeInteger(value) || value<schema.minimum) fail('数值不合规');
  } else if (type === 'boolean') assert.equal(typeof value,'boolean',path);
  else if (type) fail('未支持的类型');
}

const script={
  logline:str(150),characters:{...people,minItems:1},relationships,locations:{...places,minItems:1},
  props,visual_style:obj(visual),locked_dialogue:list(line),target_duration_range:range,
  directorial_constraints:direction.directorial_constraints
};
const published=structuredClone(script);
for(const key of Object.keys(defaults)){
  published[key].items.properties.visibility=choice(['on_screen','mentioned_only']);
}
export const packages={script_input:obj(published),direction_spec:obj(direction)};
export const relationKey=r=>[r.relation,...[r.subject_id,r.object_id].sort()].join('/');
export function validateRelations(d,cast){
  const seen=new Set();
  for(const r of d.relationships){
    const {subject_id:a,object_id:b}=r;
    if(!cast.has(a)||!cast.has(b)||a===b) throw Error('无效人物关系 '+a+' → '+b);
    if(seen.has(relationKey(r))) throw Error('关系重复或方向冲突 '+relationKey(r));
    seen.add(relationKey(r));
  }
}

export const normalizeName = text => text.trim().toLowerCase().replace(/\s+/g,' ');

// 草稿与交付包共用跨字段约束。草稿阶段允许时长尚未填完。
export function validateStoryFields(d) {
  const ids = new Set(['narrator']);
  for (const item of [...d.characters,...d.locations,...d.props]) {
    if (ids.has(item.id)) throw Error('重复或保留 ID '+item.id);
    ids.add(item.id);
  }
  const names = new Map(), cast = new Map();
  for (const c of d.characters) {
    const name = normalizeName(c.name);
    if (names.has(name)) throw Error('人物重名，请区分说话人');
    names.set(name,c.id);
    cast.set(c.id,c);
  }
  validateRelations(d,cast);
  const {min_sec,max_sec} = d.target_duration_range;
  if (min_sec && max_sec && min_sec>=max_sec) throw Error('目标时长必须为递增区间');
  return {names,cast};
}

export function hasTypedLocations(locations) {
  const visible = locations.filter(x=>x.visibility==='on_screen');
  return visible.length>0 && visible.every(x=>x.type);
}

export function validateScriptInput(input) {
  check(packages.script_input,input,'script_input');
  const {cast} = validateStoryFields(input);
  if (!hasTypedLocations(input.locations)) throw Error('locations 需要出镜地点，且每个出镜地点须指定 type');
  const seen = new Set();
  for (const {id,speaker} of input.locked_dialogue) {
    if (seen.has(id)) throw Error('重复 ID '+id);
    seen.add(id);
    if (cast.get(speaker)?.visibility!=='on_screen') throw Error(id+' 的说话人无出镜权限');
  }
}

const pick=(o,keys)=>Object.fromEntries(keys.map(k=>[k,structuredClone(o[k])]));
export function project(draft,locked_dialogue){
  const result={
    script_input:pick({...draft,locked_dialogue},Object.keys(script)),
    direction_spec:pick(draft,Object.keys(direction))
  };
  validateScriptInput(result.script_input);
  check(packages.direction_spec,result.direction_spec,'direction_spec');
  return result;
}

// 剧本成稿后可用实际引用的 ID 再缩小范围，不能把仅提及的实体重新加入。
export function assetInputs(scriptInput,active={}){
  check(packages.script_input,scriptInput);
  const visible=(key,keys)=>scriptInput[key]
    .filter(x=>x.visibility==='on_screen' && (!active[key] || active[key].includes(x.id)))
    .map(x=>pick(x,keys));
  return {
    art_input:{visual_style:pick(scriptInput.visual_style,['label','details']),
      characters:visible('characters',['id','name','role',...Object.keys(look)]),
      props:visible('props',['id','name',...Object.keys(propLook)])},
    scene_atlas_input:{style_id:scriptInput.visual_style.style_id,
      locations:visible('locations',['id','name','type','requirements'])}
  };
}
