import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {NodeFailure} from '../../shared/node-issue.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=value=>hash(JSON.stringify(value));
const uncertain=()=>new NodeFailure('SUBMISSION_UNKNOWN','上次请求没有可验证的回执，已停止自动重发。请核对供应商记录后再决定是否重新运行。');
const indeterminate=error=>['AbortError','TimeoutError'].includes(error?.name) ||
  [error?.code,error?.nodeCode].some(code=>['SUBMISSION_UNKNOWN','CANCELLED'].includes(code));
const httpStatus=error=>Number(error?.status ?? error?.http_status ?? /^(?:网关|视觉接口) HTTP (\d{3})\b/.exec(error?.message)?.[1]);

// 仅用于同步推理。超时、响应丢失、取消和图片任务不能据此重发。
export function rejectedInference(error,vision=false) {
  if(!error || indeterminate(error) || error instanceof NodeFailure || error.nodeCode)return false;
  const status=httpStatus(error);
  if(Number.isFinite(status))return [429,503].includes(status) || (vision && status===502);
  return ['EAI_AGAIN','ECONNREFUSED','UND_ERR_CONNECT_TIMEOUT'].includes(error.code ?? error.cause?.code);
}

// 回放回执不扣预算。发送前预留一次请求，包括节点内部的纠错和传输重试。
const withReservation=Symbol('withReservation');
export function budgetedModel(model,reserve) {
  if(model?.[withReservation])return model[withReservation](reserve);
  return {...model,async complete(args){
    await reserve();
    return model.complete(args);
  }};
}

// 同步模型没有可轮询的任务 ID。先记录提交意图，收到结果立即保存；中断时宁可暂停。
export function guardedModel(model,checkpoint,label,checkBase,{vision=false,restart=false,protectPending=vision}={}) {
  if(!model?.complete || !checkpoint) return model;
  async function invoke(args,reserve) {
    const key='call/'+label+'/'+digest([model.model,args]);
    const previous=await checkpoint.read(key);
    if(previous?.status==='received') return previous.result;
    if(previous?.status==='sending') throw uncertain();
    if(reserve)await reserve();
    checkBase?.();
    if(!checkpoint.claim(key,previous,{status:'sending'},{blockPending:protectPending && !restart})) throw uncertain();
    let result;
    try {result=await model.complete(args);}
    catch(error) {
      const status=httpStatus(error);
      if(rejectedInference(error,vision) || (!indeterminate(error) && status>=400 && status<500 && status!==408)
          || (protectPending && error?.code==='CONFIG_INVALID'))
        await checkpoint.write(key,{status:'rejected'});
      else if(protectPending)throw uncertain();
      throw error;
    }
    await checkpoint.write(key,{status:'received',result});
    return result;
  }
  return {...model,complete:args=>invoke(args),
    [withReservation]:reserve=>({...model,complete:args=>invoke(args,reserve)})};
}

// 长度截断已有模型回执。恢复时回放同一截断信号，让规划图沿原路径拆批。
export function guardedArtPlanner(planner,model,checkpoint,{checkBase,restart=false}={}) {
  if(!checkpoint?.claim)return planner;
  const inference=guardedModel({model,async complete(request){
    try{return {raw:await planner.complete(request)};}
    catch(error){
      if(error?.code==='ART_PLAN_TRUNCATED')return {truncated:error.message};
      throw error;
    }
  }},checkpoint,'art',checkBase,{protectPending:true,restart:restart===true});
  return {async complete(request){
    const response=await inference.complete(request);
    if(Object.hasOwn(response,'truncated'))throw Object.assign(Error(response.truncated),{code:'ART_PLAN_TRUNCATED'});
    return response.raw;
  }};
}

// 机位恢复时会生成新的临时裁剪目录。按图片内容、取景输入和反馈识别回执，不按路径识别。
export function guardedCameraVision({cameraVision,cameraModel},checkpoint,{checkBase,restart=false}={}) {
  if(!checkpoint?.claim)return cameraVision;
  return async request=>{
    const {source,input,feedback,review}=request;
    const vision=cameraVision ?? (await import('../../camera_setup_node_v2/vision.mjs')).createVision();
    const model=cameraModel ?? (cameraVision?undefined:process.env.WORKFLOW_MODEL);
    const inference=guardedModel({model,complete:()=>vision(request)},checkpoint,'camera',checkBase,{vision:true,restart:restart===true});
    return inference.complete({
      input,feedback,source_hash:hash(await readFile(source)),
      review:review && {box:review.box,unmet_constraints:review.unmet_constraints,image_hash:hash(await readFile(review.path))},
    });
  };
}

export function imageGuard(checkpoint,label,checkBase,{restart=false}={}) {
  return async (target,payload)=>{
    const key='image/'+label+'/'+digest(target);
    const input=digest(payload);
    const old=await checkpoint.read(key);
    if(old?.status==='received' && input===old.input) {
      if(hash(readFileSync(old.result.file_path))!==old.sha) throw Error('已付费图片校验失败，已停止重发');
      return {result:old.result};
    }
    if(old?.status==='sending') throw uncertain();
    checkBase?.();
    if(!checkpoint.claim(key,old,{status:'sending',input},{blockPending:restart!==true})) throw uncertain();
    return {
      reject:()=>checkpoint.write(key,{status:'rejected',input}),
      complete:result=>checkpoint.write(key,{status:'received',input,result,sha:hash(readFileSync(result.file_path))}),
    };
  };
}
