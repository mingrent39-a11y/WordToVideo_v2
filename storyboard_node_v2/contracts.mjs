import {validateShape} from './validation.mjs';
import {check, packages} from '../outline_node_v2/contracts.mjs';
import {readArtCharacters} from '../script_node_v2/contracts.mjs';
import {VIEW_DIRECTIONS} from '../scene_atlas_node_v2/library/types.mjs';
import {checkSceneViews} from '../shared/storyboard/opening-camera.mjs';
import {sceneCast} from './subjects.mjs';
import {verifyActionContext,verifyFirstFrame,verifyPerformance} from '../shared/scene-guards.mjs';

const string = {type:'string'};
const text = {...string, pattern:'\\S'};
const integer = minimum => ({type:'integer',minimum});
const obj = properties => ({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const list = (items,minItems=0) => ({type:'array',items,minItems});
const choice = (...values) => ({...string,enum:values});
const dialogue = obj({id:text,speaker:text,line:text});
const action = obj({action_id:text,duration_sec:integer(2),action:text,dialogues:list(dialogue)});
const camera = obj({
  location_id:text,reference_view_id:text,
  shot_size:choice('大远景','远景','全景','中全景','中景','中近景','近景','特写'),
  composition:obj({description:text,must_include:list(text),must_exclude:list(text),reserved_space:string})
});
const frame = obj({
  content:text,
  characters:list(obj({name:text,pose:text,position:text})),
  props:list(obj({item:text,state:text}))
});
const performance = {action_id:text,performance_direction:string};
const spec = {
  scene_layout:text,characters:list(obj({id:text})),camera_movement:text,
  action_sequence:list(obj(performance),1),continuity_locks:list(text)
};
const shot = {
  opening_camera:camera,first_frame:frame,shot_spec:obj(spec),
  transition_to_next:choice('continuous','cut','scene_end')
};
const video = obj({
  ...spec,duration_sec:{...integer(2),maximum:15},characters:list(obj({id:text,appearance:text})),
  action_sequence:list(obj({...performance,start_sec:integer(0),end_sec:integer(2),action:text,dialogues:list(dialogue)}),1)
});
const stateMap={type:'object',properties:{},required:[],additionalProperties:text};
const state=obj({visible:stateMap,offscreen:stateMap,props:stateMap});
export const planSchema=obj({
  status:choice('ready','needs_input'),issues:list(text),
  shots:list(obj({shot_id:text,opening_camera:camera,start_state:state,end_state:state,
    camera_intent:text,transition_to_next:shot.transition_to_next,beats:list(obj({action_id:text,change:text}),1)}))
});
export const needsInputSchema=obj({status:choice('needs_input'),issues:list(text,1)});
export function stageSchema(stage,ids,strict=false){
  if(stage===0){
    if(!strict)return planSchema;
    // Strict providers need closed objects. Encode dynamic maps as key/value rows.
    const schema=structuredClone(planSchema);
    const fields=schema.properties.shots.items.properties;
    for(const key of ['visible','offscreen','props']){
      for(const state of [fields.start_state,fields.end_state])state.properties[key]=list(obj({key:text,value:text}));
    }
    return schema;
  }
  const entry=stage===1?obj({...frame.properties,visibility_reason:string}):shot.shot_spec;
  if(stage===1&&!strict)entry.required=frame.required;
  return obj(Object.fromEntries(ids.map(id=>[id,{anyOf:[entry,needsInputSchema]}])));
}

export const schemas = {
  plan:planSchema,
  model_output:obj({status:choice('ready','needs_input'),issues:list(text),shots:list(obj(shot))}),
  opening_camera:camera,first_frame:frame,shot_spec:video,
  storyboard:obj({scene_id:text,shots:list(obj({shot_id:text,...shot,shot_spec:video}),1)})
};

function unique(values,label) {
  if (new Set(values).size!==values.length) throw Error(label+'重复');
}
export function validateInput(input) {
  const {scene_id,location_id,action_output,art_input,atlas,direction_spec}=input;
  if (!/^scene_\d{3,}$/.test(scene_id) || !action_output?.[scene_id]) throw Error('找不到 Action 场次 '+scene_id);
  check(text,location_id,'location_id');
  const characters=readArtCharacters(art_input);
  if (direction_spec!==undefined) check(packages.direction_spec,direction_spec,'direction_spec');

  unique(characters.map(c=>c.id),'角色 ID');
  unique(characters.map(c=>c.name),'角色姓名');
  const speakers = new Set(characters.flatMap(c=>[c.name,c.id]));
  const actions=action_output[scene_id].action_sequence;
  check(list(action,1),actions,scene_id+'.action_sequence');
  unique(actions.map(a=>a.action_id),'action_id');
  const ids=[];
  for (const a of actions) {
    if (a.duration_sec>15) throw Error(a.action_id+' 单条超过 15 秒');
    const marks=Array.from(a.action.matchAll(/\[(D\d+)\]/g),m=>m[1]);
    if (marks.length!==a.dialogues.length || a.dialogues.some((d,i)=>d.id!==marks[i]))
      throw Error(a.action_id+' 的台词标记与 dialogues 不一致');
    for (const d of a.dialogues) {
      if (!speakers.has(d.speaker)) throw Error(d.id+' 未知说话人 '+d.speaker);
      ids.push(d.id);
    }
  }
  unique(ids,'台词编号');
  verifyActionContext(input.scene_context,actions);
  const views=atlas?.bindings?.[location_id];
  const errors=checkSceneViews(views);
  if (errors.length) throw Error(location_id+' '+errors.join('，'));
  for (const dir of VIEW_DIRECTIONS) {
    if (!views.some(v=>v.id===location_id+'-'+dir)) throw Error('缺少方向 '+dir);
  }
  for (const v of views) check(text,v.image,v.id+'.image');
  unique(views.map(v=>v.image),'视图文件');
  return {actions,views,characters:sceneCast(characters,input.scene_context,actions)};
}

export function validateDraft(input,draft) {
  const {actions,views,characters}=validateInput(input);
  validateShape(schemas.model_output,draft,'model_output');
  const {status,issues,shots}=draft;
  if (status==='needs_input') {
    if (shots.length || !issues.length) throw Error('needs_input 必须说明原因且 shots 为空');
    return;
  }
  if (issues.length || !shots.length) throw Error('ready 需要完整 shots 且 issues 为空');
  const cast=new Set(characters.map(c=>c.id));
  let cursor=0;
  for (const [i,s] of shots.entries()) {
    const {opening_camera:c,first_frame:f,shot_spec:v,transition_to_next:t}=s;
    const fail=reason=>{throw Error('镜头 '+(i+1)+' '+reason);};
    if (c.location_id!==input.location_id || !views.some(x=>x.id===c.reference_view_id)) fail('地点或视图不属于当前图集');
    checkCamera(c,t,shots[i+1],fail);
    checkCast(f,v,fail,cast);
    verifyFirstFrame(input.scene_context,f,actions.slice(0,cursor));
    let seconds=0;
    for (const part of v.action_sequence) {
      const a=actions[cursor++];
      if (a?.action_id!==part.action_id) fail('动作顺序错误，应为 '+(a?.action_id??'结束'));
      verifyPerformance(input.scene_context,part.performance_direction,a,actions.slice(0,cursor-1));
      for (const [,id] of part.performance_direction.matchAll(/\[(D\d+)\]/g))
        if (!a.dialogues.some(d=>d.id===id)) fail(a.action_id+' 引用了其他台词 '+id);
      seconds+=a.duration_sec;
    }
    if (seconds>15) fail('合镜后 '+seconds+' 秒，超过 15 秒');
  }
  if (cursor!==actions.length) throw Error('遗漏动作 '+actions[cursor].action_id);
}

export function checkCamera(c,t,next,fail){
  const {must_include,must_exclude}=c.composition;
  if (must_include.some(x=>must_exclude.some(y=>x.trim()===y.trim()))) fail('必入画与禁入画矛盾');
  if ((t==='scene_end')!==(!next)) fail('仅末镜须标 scene_end');
  if (t==='continuous' && next && next.opening_camera.reference_view_id!==c.reference_view_id)
    fail('continuous 不可更换原图');
}
export function checkCast(f,v,fail,cast){
  unique(f.props.map(p=>p.item.trim()),'首帧道具');
  unique(f.characters.map(p=>p.name),'首帧人物');
  const visible=v.characters.map(p=>p.id);
  unique(visible,'整镜人物');
  for (const id of visible) if (cast && !cast.has(id)) fail('未知人物 '+id);
  for (const p of f.characters) if (!visible.includes(p.name)) fail('首帧人物未列入整镜 '+p.name);
}

export function validateMaster(master){
  validateShape(schemas.storyboard,master,'storyboard');
  const {shots}=master;
  unique(shots.map(s=>s.shot_id.trim()),'母版镜号');
  const actions=[],dialogues=[];
  for(const [i,s] of shots.entries()){
    const fail=msg=>{throw Error(s.shot_id+' '+msg)};
    const spec=s.shot_spec;
    checkCamera(s.opening_camera,s.transition_to_next,shots[i+1],fail);
    checkCast(s.first_frame,spec,fail);
    let time=0;
    for(const a of spec.action_sequence){
      actions.push(a.action_id);
      if(a.start_sec!==time || a.end_sec-time<2 || a.end_sec>spec.duration_sec)
        fail(a.action_id+' 动作时间轴不连续或超出镜头时长');
      time=a.end_sec;
      const ids=a.dialogues.map(d=>d.id);
      dialogues.push(...ids);
      const marks=Array.from(a.action.matchAll(/\[(D\d+)\]/g),m=>m[1]);
      if(marks.length!==ids.length||marks.some((id,j)=>id!==ids[j]))fail(a.action_id+' 台词标记错误');
      for(const [,id] of a.performance_direction.matchAll(/\[(D\d+)\]/g))
        if(!ids.includes(id))fail(a.action_id+' 引用了其他台词 '+id);
    }
    if(time!==spec.duration_sec)fail('动作结束时间与镜头时长不符');
  }
  unique(actions,'动作 ID');
  unique(dialogues,'台词 ID');
}
