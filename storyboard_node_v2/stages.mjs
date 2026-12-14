import {buildContent} from './gateway.mjs';
import {stageSchema,needsInputSchema} from './contracts.mjs';
import {validateShape} from './validation.mjs';
import {unwrapJsonFence} from '../shared/unwrap-json-fence.mjs';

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
        blocked.push(...values[id].issues.map(reason=>id+' '+reason));
        continue;
      }
      validateShape(success,values[id],id);
      checkOne(id,values[id]);
    }catch(e){
      failed.push(id);
      issues.push(e.message.startsWith(id)?e.message:id+' '+e.message);
    }
  }
  if(blocked.length)return {status:'needs_input',issues:blocked};
  if(issues.length)throw Object.assign(Error(issues.join('；')),{failed});
  return values;
}

// Each request has its own retry budget. Never include accepted shots in a repair.
export async function generateStage({stage,data,images,validate,system,model,batchSize=4,onValidation}){
  if(!Number.isSafeInteger(batchSize)||batchSize<1)throw Error('batchSize 必须是正整数');
  const ids=stage?data.shots.map(s=>s.shot_id):[];
  const accepted={};
  for(let offset=0;offset<Math.max(1,ids.length);offset+=batchSize){
    let pending=ids.slice(offset,offset+batchSize),feedback,previous;
    for(let n=0;n<2;n++){
      const request=stage?subset(data,pending):data;
      const views=stage?images.filter(v=>request.shots.some(s=>s.opening_camera.reference_view_id===v.id)):images;
      const content=await buildContent(request,views);
      const schema=stageSchema(stage,pending,model.strict);
      const raw=await model.complete({system,content,feedback,previous,schema});
      let value;
      try{
        value=typeof raw==='string'?JSON.parse(unwrapJsonFence(raw)):structuredClone(raw);
        if(!stage){
          if(model.strict){
            validateShape(schema,value,'plan');
            decodePlan(value);
          }
          const plan=validate(value);
          onValidation?.(null);
          return plan;
        }
        const batch=validate(value,pending,model.strict);
        onValidation?.(null);
        if(batch.status==='needs_input')return batch;
        Object.assign(accepted,value);
        break;
      }catch(error){
        onValidation?.(error);
        if(n)throw Error(['规划','首帧','视频'][stage]+'校验失败 '+error.message,{cause:error});
        feedback=error.message;
        if(error.failed?.length){
          for(const id of pending)if(!error.failed.includes(id))accepted[id]=value[id];
          pending=error.failed;
          previous=JSON.stringify(Object.fromEntries(pending.filter(id=>Object.hasOwn(value,id)).map(id=>[id,value[id]])));
        }else previous=typeof raw==='string'?raw:JSON.stringify(raw);
      }
    }
  }
  return Object.fromEntries(ids.map(id=>[id,accepted[id]]));
}
