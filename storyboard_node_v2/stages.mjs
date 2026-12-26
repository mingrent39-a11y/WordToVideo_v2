import {createRecovery,diagnose} from '../shared/recovery.mjs';
import {resolveSpace,spatialConflict} from './recovery.mjs';
import {canReconcileSubjects,subjectFeedback} from './subjects.mjs';
import { NodeFailure } from '../shared/node-issue.mjs';
import {retryInference} from '../shared/retry-inference.mjs';
import {buildContent} from './gateway.mjs';
import {stageSchema,needsInputSchema} from './contracts.mjs';
import {validateShape} from './validation.mjs';
import {unwrapJsonFence} from '../shared/unwrap-json-fence.mjs';

const spatialInstruction='\n必须遵守 spatial_continuity 中核准的画外调度，优先于旧 staging 中的空间假设，不画出底图没有的结构。保留原动作、台词和走位因果。';

// Only relax a generated continuous transition when the actual cast sets
// disagree and the model explicitly reports a visibility conflict.
function visibilityCut(data,blocked,issues){
  if(!blocked?.length||/一镜到底|连续拍|连续镜|无切|不切|禁止切|不得切|长镜头|固定机位|不准切|no cuts|single take/i.test(JSON.stringify(data.direction_spec)))return;
  if(!issues.every(reason=>/landing_frame|衔接帧|落幅|下[一镜]|尾帧|连续/.test(reason)
    && /可见|画内|画外|出画|入画|不包含|未包含|visible/.test(reason)
    && !/用户|导演要求|强制|硬性/.test(reason)))return;
  const targets=data.shots.filter(s=>blocked.includes(s.shot_id));
  for(const shot of targets){
    if(shot.transition_to_next!=='continuous'||!shot.landing_frame)return;
    const end=Object.keys(shot.end_state.visible);
    const landing=shot.landing_frame.characters.map(c=>c.name);
    if(end.length===landing.length && end.every(id=>landing.includes(id)))return;
  }
  return targets;
}

const payloadKeys=['start_state','end_state','camera_intent','transition_to_next','beats'];

// A generator may concatenate complete shot_id/opening_camera pairs in
// one object. JSON.parse then silently discards all but the last pair.
// Recover only this exact spelling in the model's raw JSON. Never infer a
// shot, invent an ID or reinterpret an ordinary array of independent shots.
function unpackShots(plan,source) {
  if (!source || plan?.status!=='ready' || !Array.isArray(plan.shots) || plan.shots.length!==1) return plan;
  const row=plan.shots[0];
  if (!row?.opening_camera?.beats) return plan;
  const count=source.match(/"shot_id"\s*:/gu)?.length??0;
  if (count<2) return plan;
  const fail=()=>{throw Error('同一镜头对象重复包含镜号，请把每个镜头分别写成 shots 数组的一项');};
  if (source.match(/"opening_camera"\s*:/gu)?.length!==count)fail();
  // The literal key syntax cannot occur inside an escaped JSON string.
  const expanded=source.replace(/\}\s*,\s*(?="shot_id"\s*:\s*"scene_\d+_shot_\d+"\s*,\s*"opening_camera"\s*:)/gu,'}},{');
  let restored;
  try {restored=JSON.parse(expanded);} catch {fail();}
  if (restored.shots.length!==count ||
      JSON.stringify({...restored,shots:null})!==JSON.stringify({...plan,shots:null}) ||
      JSON.stringify(restored.shots.at(-1))!==JSON.stringify(row) ||
      restored.shots.some(s=>Object.keys(s).join(',')!=='shot_id,opening_camera' ||
        !s.opening_camera || !payloadKeys.every(k=>Object.hasOwn(s.opening_camera,k))))fail();
  return restored;
}

// A single misplaced brace can move the *entire* plan payload into the camera.
// Restore only a complete, non-overlapping group on the parsed copy. All values,
// camera fields, action coverage and intermediate transitions still get validated.
function normalizePlanEnvelope(plan) {
  if(plan?.status!=='ready' || !Array.isArray(plan.shots))return;
  for(const shot of plan.shots){
    const camera=shot?.opening_camera;
    if(!camera || typeof camera!=='object' || Array.isArray(camera) ||
       !payloadKeys.every(k=>Object.hasOwn(camera,k) && !Object.hasOwn(shot,k)))continue;
    for(const key of payloadKeys){
      shot[key]=camera[key];
      delete camera[key];
    }
  }
  const last=plan.shots.at(-1);
  if(last && typeof last==='object' && !Array.isArray(last) &&
     (last.transition_to_next==null || ['cut','continuous'].includes(last.transition_to_next)))
    last.transition_to_next='scene_end';
}

function decodePlan(plan){
  for(const shot of plan.shots){
    for(const state of [shot.start_state,shot.end_state]){
      for(const [field,rows] of Object.entries(state)){
        const map=Object.fromEntries(rows.map(({key,value})=>[key,value]));
        if(Object.keys(map).length!==rows.length)throw Error(shot.shot_id+' '+field+' 键名重复');
        state[field]=map;
      }
    }
  }
  return plan;
}

function subset(data,ids){
  const shots=data.shots.filter(s=>ids.includes(s.shot_id));
  const batch={...data,shots};
  if(data.first_frames)batch.first_frames=Object.fromEntries(ids.map(id=>[id,data.first_frames[id]]));
  return batch;
}

export function checkBatch(stage,values,ids,checkOne,strict=false){
  const schema=stageSchema(stage,ids,strict);
  if(!values||typeof values!=='object'||Array.isArray(values))throw Error('需要按镜号索引的对象');
  if(values.status==='needs_input'){
    validateShape(needsInputSchema,values,'needs_input');
    return values;
  }
  const issues=[],failed=[],blocked=[];
  for(const key of Object.keys(values))if(!ids.includes(key))issues.push('禁止额外镜号或字段 '+key);
  for(const id of ids){
    try{
      if(!Object.hasOwn(values,id))throw Error('缺少镜号');
      const [success,missing]=schema.properties[id].anyOf;
      if(values[id]?.status==='needs_input'){
        validateShape(missing,values[id],id);
        blocked.push(id);
        continue;
      }
      validateShape(success,values[id],id);
      checkOne(id,values[id]);
    }catch(e){
      failed.push(id);
      issues.push(e.message.startsWith(id)?e.message:id+' '+e.message);
    }
  }
  if(blocked.length){
    const reasons=blocked.flatMap(id=>values[id].issues.map(r=>r.startsWith(id)?r:id+' '+r));
    return {status:'needs_input',issues:[...reasons,...issues],blocked,invalid:issues.length>0};
  }
  if(issues.length)throw Object.assign(Error(issues.join('；')),{failed});
  return values;
}

// Only infer empty maps from the cast and asset inventory. Never copy a prop
// state across a beat that might move it. Keep the original plan for patching.
function stateRepair(plan,data,schema,strict){
  if(plan?.status!=='ready'||!Array.isArray(plan.shots))return;
  const fields={},targets=[];
  for(const [i,shot] of plan.shots.entries()){
    for(const name of ['start_state','end_state']){
      const state=shot?.[name];
      if(!state||typeof state!=='object'||Array.isArray(state))continue;
      const visible=state.visible;
      const ids=new Set(strict && Array.isArray(visible)
        ? visible.map(row=>row?.key) : Object.keys(visible??{}));
      for(const key of ['offscreen','props']){
        if(Object.hasOwn(state,key))continue;
        if(key==='offscreen'?data.characters.every(c=>ids.has(c.id)):data.props.length===0){
          state[key]=strict?[]:{};
          continue;
        }
        const path='shot_'+(i+1)+'_'+name+'_'+key;
        fields[path]=schema.properties.shots.items.properties[name].properties[key];
        targets.push({path,state,key,shot_id:shot.shot_id});
      }
    }
  }
  if(!targets.length)return;
  const patchSchema={type:'object',properties:fields,required:Object.keys(fields),additionalProperties:false};
  return {
    schema:patchSchema,
    request:{characters:data.characters,props:data.props,action_sequence:data.action_sequence,
      ...(data.scene_context && {scene_context:data.scene_context}),
      direction_spec:data.direction_spec,shots:plan.shots,missing:targets.map(({path,shot_id})=>({path,shot_id}))},
    system:'只补全 missing 指定的镜头状态字段。按相邻镜头、原动作和道具变化推断，offscreen 只记画外人物，props 记录道具状态。只返回匹配以下 JSON Schema 的补丁，不能重写整场。'+JSON.stringify(patchSchema),
    preview(){
      const copy=structuredClone({plan,targets});
      for(const {state,key} of copy.targets)state[key]=strict?[]:{};
      return copy.plan;
    },
    apply(patch){
      validateShape(patchSchema,patch,'patch');
      for(const {path,state,key} of targets)state[key]=patch[path];
      return plan;
    }
  };
}

// Each request has its own retry budget. Never include accepted shots in a repair.
export async function generateStage({stage,data,images,validate,system,model,batchSize=4,onValidation,recovery=createRecovery(),resolutions=[],retryCall=retryInference}){
  if(!Number.isSafeInteger(batchSize)||batchSize<1)throw Error('batchSize 必须是正整数');
  const ids=stage?data.shots.map(s=>s.shot_id):[];
  const accepted={};
  for(let offset=0;offset<Math.max(1,ids.length);offset+=batchSize){
    let pending=ids.slice(offset,offset+batchSize),feedback,previous,repair;
    const loop=recovery.scope({stage:['plan','frames','video'][stage],batch:offset/batchSize+1});
    let corrected=false;
    for(let n=0;;n++){
      const request=repair?.request??(stage?subset(data,pending):data);
      if(stage && resolutions.length)request.spatial_continuity=resolutions;
      const views=repair?[]:stage?images.filter(v=>request.shots.some(s=>s.opening_camera.reference_view_id===v.id)):images;
      const content=await buildContent(request,views);
      const schema=stageSchema(stage,pending,model.strict);
      let raw;
      const instruction=resolutions.length && stage?spatialInstruction:'';
      const infer=()=>model.complete({system:repair?.system??system+instruction,content,feedback,previous,schema:repair?.schema??schema,stage});
      try {
        raw=await retryCall(infer,error=>loop.reserve(diagnose(error),'retry_transport',pending));
      } catch (error) {
        loop.record('failed',diagnose(error));
        const phase=['镜头规划','首帧设计','视频动作设计'][stage];
        const scope=pending.length?pending.join('、'):data.scene_id;
        throw new Error(`分镜 V2 ${phase}（${scope}，第 ${n+1} 次请求，${views.length} 张参考图）：${error.message}`,{cause:error});
      }
      let value,batch;
      try{
        const source=typeof raw==='string'?unwrapJsonFence(raw):null;
        value=source===null?structuredClone(raw):JSON.parse(source);
        if(!stage){
          if(repair)value=repair.apply(value);
          else {
            value=unpackShots(value,source);
            normalizePlanEnvelope(value);
            const missing=stateRepair(value,data,schema,model.strict);
            if(missing&&!n){
              // Validate a disposable copy before spending the retry on just the missing fields.
              const check=missing.preview();
              validateShape(schema,check,'plan');
              if(model.strict)decodePlan(check);
              validate(check);
              if(!loop.reserve({category:'INVALID_OUTPUT',message:'规划状态字段缺失'},'patch_fields',missing.request.missing.map(m=>m.shot_id)))throw Error('规划状态缺失且修复预算耗尽');
              corrected=true;
              repair=missing;
              continue;
            }
          }
          if(model.strict){
            validateShape(schema,value,'plan');
            decodePlan(value);
          }
          const plan=validate(value);
          onValidation?.(null);
          if(plan.status!=='needs_input'){
            if(n)loop.record('validated');
            return plan;
          }
          batch=plan;
        }else{
          batch=validate(value,pending,model.strict);
          onValidation?.(null);
          if(batch.status!=='needs_input'){
            Object.assign(accepted,value);
            if(n)loop.record('validated',{shot_ids:pending});
            break;
          }
        }
      }catch(error){
        onValidation?.(error);
        const targets=error.failed?.length?error.failed:pending;
        const diagnostic=diagnose({status:'invalid_output',message:error.message},error.failed?.length?'CONSTRAINT_VIOLATION':'INVALID_OUTPUT');
        if(!loop.reserve(diagnostic,corrected?null:'correct_output',targets))throw new NodeFailure('MODEL_OUTPUT_INVALID', ['规划','首帧','视频'][stage]+'校验失败 '+error.message,
          {cause:error,shot_id:error.failed?.length===1?error.failed[0]:undefined});
        corrected=true;
        feedback=error.message+(/未知人物|未知角色|同时在画内外/.test(error.message)?'。'+subjectFeedback(data.characters):'');
        if(error.failed?.length){
          for(const id of pending)if(!error.failed.includes(id))accepted[id]=value[id];
          pending=error.failed;
          previous=JSON.stringify(Object.fromEntries(pending.filter(id=>Object.hasOwn(value,id)).map(id=>[id,value[id]])));
        }else previous=typeof raw==='string'?raw:JSON.stringify(raw);
        continue;
      }
      const {issues,blocked,invalid}=batch;
      const stop=()=>stage?{status:'needs_input',issues}:batch;
      if(!invalid && canReconcileSubjects(issues,request)){
        const targets=blocked??pending;
        const diagnostic=diagnose({status:'needs_input',message:issues.join('；')},'SEMANTIC_CONFLICT');
        if(!loop.reserve(diagnostic,'reconcile_subjects',targets))return stop();
        if(blocked){
          for(const id of pending)if(!blocked.includes(id))accepted[id]=value[id];
          pending=blocked;
        }
        previous=JSON.stringify(blocked?Object.fromEntries(blocked.map(id=>[id,value[id]])):value);
        feedback=subjectFeedback(data.characters);
        repair=undefined;
        continue;
      }
      if(!stage){
        loop.reserve(diagnose({status:batch.status,message:issues.join('；')}),null);
        return stop();
      }
      const cuts=stage===2 && !invalid && visibilityCut(data,blocked,issues);
      if(cuts){
        const diagnostic=diagnose({status:'needs_input',message:issues.join('；')},'SEMANTIC_CONFLICT');
        if(!loop.reserve(diagnostic,'visibility_cut',blocked))return stop();
        for(const id of pending)if(!blocked.includes(id))accepted[id]=value[id];
        for(const shot of cuts){
          shot.transition_to_next='cut';
          delete shot.landing_frame;
          delete shot.landing_camera;
        }
        pending=blocked;
        resolutions.push({shot_ids:blocked,blocking:'所列镜头结束后切镜。按本镜 end_state 保留在画人物，不要求与下一镜首帧完全重合，不新增人物离开事件。'});
        feedback=previous=undefined;
        continue;
      }
      const spatial=stage===1 && blocked?.length && !invalid && spatialConflict(issues,data.direction_spec);
      const diagnosis=diagnose({status:'needs_input',message:issues.join('；')},
        spatial?'SEMANTIC_CONFLICT':/上游|衔接|互斥/.test(issues.join())?'UPSTREAM_CONFLICT':'MISSING_INPUT');
      if(!spatial){loop.reserve(diagnosis,null,blocked??pending);return stop();}
      for(const id of pending)if(!blocked.includes(id))accepted[id]=value[id];
      pending=blocked;
      const targets=data.shots.filter(s=>pending.includes(s.shot_id));
      const outcome=await loop.repair({
        diagnostic:diagnosis,strategies:['offscreen','occlusion'],shot_ids:pending,
        evidence:{action_ids:targets.flatMap(s=>s.original_actions.map(a=>a.action_id)),
          view_ids:targets.map(s=>s.opening_camera.reference_view_id)},
        propose:(strategy,message)=>resolveSpace({data,images,pending,issues:[...new Set([...issues,message])],model,strategy}),
        async verify(patch){
          const request=structuredClone(subset(data,pending));
          const changed=new Map(patch.changes.map(c=>[c.shot_id,c.description]));
          for(const s of request.shots)s.opening_camera.composition.description=changed.get(s.shot_id);
          request.spatial_continuity=[...resolutions,{shot_ids:pending,blocking:patch.blocking}];
          const refs=images.filter(v=>targets.some(s=>s.opening_camera.reference_view_id===v.id));
          const content=await buildContent(request,refs);
          const raw=await model.complete({stage,system:system+spatialInstruction,content,schema:stageSchema(stage,pending,model.strict)});
          try{
            const frames=typeof raw==='string'?JSON.parse(unwrapJsonFence(raw)):structuredClone(raw);
            const checked=validate(frames,pending,model.strict);
            if(checked.status==='needs_input')return {...checked,terminal:!spatialConflict(checked.issues)};
            return {status:'ready',frames};
          }catch(error){
            throw new NodeFailure('MODEL_OUTPUT_INVALID','修复首帧校验失败 '+error.message,{cause:error});
          }
        }
      });
      if(!outcome){
        const last=loop.lastEvent;
        const detail=last.reason==='budget_exhausted'?'空间修复预算已用完':last.message;
        return {status:'needs_input',issues:[...new Set([...issues,detail].filter(Boolean))]};
      }
      const {candidate:patch,result}=outcome;
      for(const {shot_id,description} of patch.changes){
        data.shots.find(s=>s.shot_id===shot_id).opening_camera.composition.description=description;
      }
      resolutions.push({shot_ids:pending,blocking:patch.blocking});
      loop.record('patched',{shot_ids:patch.changes.map(c=>c.shot_id),message:patch.blocking});
      Object.assign(accepted,result.frames);
      break;
    }
  }
  return Object.fromEntries(ids.map(id=>[id,accepted[id]]));
}
