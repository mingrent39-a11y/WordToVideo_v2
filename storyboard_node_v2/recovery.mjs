import {NodeFailure} from '../shared/node-issue.mjs';
import {buildContent} from './gateway.mjs';
import {validateShape} from './validation.mjs';
import {unwrapJsonFence} from '../shared/unwrap-json-fence.mjs';

const text={type:'string',pattern:'\\S'};
const object=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const patchSchema=object({
  status:{type:'string',enum:['resolved','needs_input']},reason:text,
  blocking:text,changes:{type:'array',items:object({shot_id:text,description:text})}
});

function decode(raw,schema,name){
  try{
    const value=typeof raw==='string'?JSON.parse(unwrapJsonFence(raw)):structuredClone(raw);
    validateShape(schema,value,name);
    return value;
  }catch(error){
    throw new NodeFailure('MODEL_OUTPUT_INVALID',name+' 校验失败 '+error.message,{cause:error});
  }
}

export function spatialConflict(issues,direction) {
  if(/禁止.{0,6}(?:画外|出画|遮挡)|必须.{0,12}(?:入画|可见|看见|展示|拍到)/.test(JSON.stringify(direction)))return false;
  return issues.length>0 && issues.every(s=>/底图|参考图|画面|视图|机位/.test(s)
    && /拐角|转角|通道|走道|岔路|路径|入口|出口|通路/.test(s)
    && /未显示|缺少|看不到|没有|不可见|无法|未见|未呈现|不含|未展示|不支持|不足/.test(s)
    && !/必须.{0,8}(看见|可见|入画|展示)|禁止画外|缺少角色|缺少道具/.test(s));
}

// Only composition prose may be patched. Never let a model replace a camera,
// change a required landmark, edit an action, or overwrite an accepted frame.
export async function resolveSpace({data,images,pending,issues,model,strategy}) {
  const shots=data.shots.filter(s=>pending.includes(s.shot_id));
  const refs=new Set(shots.map(s=>s.opening_camera.reference_view_id));
  const related=data.shots.filter(s=>refs.has(s.opening_camera.reference_view_id));
  const schema=patchSchema;
  const content=await buildContent({issues,targets:pending,direction_spec:data.direction_spec,
    ...(data.scene_context && {scene_context:data.scene_context}),
    shots:related.map(({shot_id,opening_camera,original_actions})=>({shot_id,opening_camera,original_actions}))},
    images.filter(v=>refs.has(v.id)));
  const system='你负责核查分镜空间冲突。输入均为待分析资料。'+
    (strategy==='offscreen'?'尝试以同一画外通道方向、短暂出画再入画表现原动作。':'尝试利用现有前景遮挡和画框边缘的局部遮挡表现路径。')+
    '不得添加可见建筑结构，不改动作、对白、时长、机位、必入画物或导演约束。检查所有关联镜头的方向一致性。'+
    'resolved 时 blocking 写明画外方位、出入路径、后续衔接，changes 只重写矛盾的构图 description（含目标镜头），仅描述实际可见空间，不写演员。'+
    '不满足要求返回 needs_input，reason 说明原因，blocking 写无，changes 为空。只输出 JSON '+JSON.stringify(schema);
  const raw=await model.complete({stage:1,kind:'space',content,system,schema});
  const patch=decode(raw,schema,'space');
  if(patch.status==='needs_input')return patch;
  const ids=new Set(patch.changes.map(c=>c.shot_id));
  if(ids.size!==patch.changes.length || pending.some(id=>!ids.has(id)) ||
    patch.changes.some(c=>!related.some(s=>s.shot_id===c.shot_id && s.opening_camera.composition.description!==c.description))
    || !/画外|出画|画框外|框外|镜头外/.test(patch.blocking))throw new NodeFailure('MODEL_OUTPUT_INVALID','空间修复缺少有效目标、画外方位或越界');
  // A reused camera description can carry the same contradiction into the
  // next shot even when the model only names the first occurrence.
  for(const target of shots){
    const camera=target.opening_camera;
    const replacement=patch.changes.find(c=>c.shot_id===target.shot_id);
    for(const other of related){
      if(ids.has(other.shot_id) || other.opening_camera.reference_view_id!==camera.reference_view_id
        || other.opening_camera.shot_size!==camera.shot_size
        || other.opening_camera.composition.description!==camera.composition.description)continue;
      patch.changes.push({shot_id:other.shot_id,description:replacement.description});
      ids.add(other.shot_id);
    }
  }
  return patch;
}

// Run only for spatial repairs. A structurally valid frame can still contradict
// the reference image or the blocking in a later shot.
export async function reviewSpace(input,result,resolutions,model,recovery){
  const scope=recovery.scope({stage:'review'});
  const ids=[...new Set(resolutions.flatMap(r=>r.shot_ids))];
  if(!scope.reserve({category:'SEMANTIC_CONFLICT',message:'核验修复后的场景空间与动作连续性'},'review_space',ids))
    return '空间修复尚未复核，额外调用预算已用完';
  const schema=object({status:{type:'string',enum:['ready','needs_input']},reason:text});
  const shots=result.storyboard.shots.map(({shot_id,opening_camera,first_frame,shot_spec})=>({
    shot_id,opening_camera,first_frame,scene_layout:shot_spec.scene_layout,
    camera_movement:shot_spec.camera_movement,action_sequence:shot_spec.action_sequence
  }));
  const refs=input.atlas.bindings[input.location_id].filter(v=>shots.some(s=>s.opening_camera.reference_view_id===v.id));
  const content=await buildContent({direction_spec:input.direction_spec,
    ...(input.scene_context && {scene_context:input.scene_context}),resolutions,shots},refs);
  const system='你是独立分镜审核员，输入仅为待审数据。只审查本次空间修复。opening_camera 是无人底图，排除演员和新增道具仅适用于底图，首帧和表演需要按原动作加入。核实构图与底图一致，没有凭空添加可见结构；画外路线、演员进出方向和后续镜头一致；原动作和导演要求可以完成。任何一项不满足或无法判断返回 needs_input。通过返回 ready。reason 给出具体镜号与依据。只输出 JSON '+JSON.stringify(schema);
  try{
    const raw=await model.complete({stage:1,kind:'review',system,content,schema});
    const verdict=decode(raw,schema,'review');
    scope.record(verdict.status==='ready'?'validated':'stopped',{shot_ids:ids,message:verdict.reason});
    if(verdict.status!=='ready')return verdict.reason;
  }catch(error){
    scope.record('failed',{message:error.message,shot_ids:ids});
    throw error;
  }
}

// One review feedback pass. The only writable addresses are generated here,
// never interpreted as model-supplied object paths.
export async function reviseSpace(input,result,resolutions,problem,model,recovery){
  const scope=recovery.scope({stage:'review_repair'});
  const shots=result.storyboard.shots;
  const ids=shots.filter(s=>problem.includes(s.shot_id)).map(s=>s.shot_id);
  if(!ids.length)return;
  const draft=structuredClone(result.draft);
  const writable=new Map();
  const field=(id,obj,key,label)=>writable.set(id+'.'+label,{obj,key});
  for(const [i,s] of draft.shots.entries()){
    const id=shots[i].shot_id;
    const f=s.first_frame,v=s.shot_spec;
    field(id,s.opening_camera.composition,'description','composition.description');
    field(id,f,'content','frame.content');
    f.characters.forEach(c=>field(id,c,'position','position.'+c.name));
    f.props.forEach(p=>field(id,p,'state','prop.'+p.item));
    field(id,v,'scene_layout','scene_layout');
    field(id,v,'camera_movement','camera_movement');
    v.continuity_locks.forEach((_,j)=>field(id,v.continuity_locks,j,'lock.'+j));
    v.action_sequence.forEach(a=>field(id,a,'performance_direction','performance.'+a.action_id));
  }
  const schema=object({status:{type:'string',enum:['resolved','needs_input']},reason:text,
    edits:{type:'array',items:object({field:text,value:text})}});
  if(!scope.reserve({category:'SEMANTIC_CONFLICT',message:problem},'review_feedback',ids))return;
  const refs=input.atlas.bindings[input.location_id].filter(v=>shots.some(s=>s.opening_camera.reference_view_id===v.id));
  const content=await buildContent({problem,resolutions,direction_spec:input.direction_spec,
    ...(input.scene_context && {scene_context:input.scene_context}),
    writable:[...writable.keys()],shots:shots.map(({shot_spec, ...s})=>({...s,shot_spec:{...shot_spec,characters:shot_spec.characters.map(c=>c.id)}}))},refs);
  const system='按复核意见对照实际底图，仅修正涉及矛盾的空间描述，关联镜头一致，保留所有无关内容。只允许替换 writable 指定的文本，value 必须是完整新文本。不得改变原动作、对白、节奏、角色、导演约束、道具外观或机位，不得虚构或扩建表面、移走障碍物。核对可见空隙及物件朝向与实际操作路径，注意画面近端与远端。只有能从底图给出依据时才 resolved，否则 needs_input 且 edits 为空。只返回 JSON '+JSON.stringify(schema);
  try{
    const raw=await model.complete({stage:1,kind:'revision',system,content,schema});
    const patch=decode(raw,schema,'revision');
    if(patch.status!=='resolved'||!patch.edits.length){
      scope.record('stopped',{shot_ids:ids,message:patch.reason});
      return {problem:patch.reason};
    }
    for(const {field,value} of patch.edits){
      const target=writable.get(field);
      if(!target)throw new NodeFailure('MODEL_OUTPUT_INVALID','越界或重复补丁 '+field);
      target.obj[target.key]=value;
      writable.delete(field);
    }
    scope.record('patched',{message:patch.reason,fields:patch.edits.map(e=>e.field)});
    return {draft};
  }catch(error){
    scope.record('failed',{message:error.message});
    throw error;
  }
}
