import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {keyframeReviewModel} from '../keyframe_node_v1/node.mjs';
import {deliveredFrame,frameFields} from '../keyframe_node_v1/handoff.mjs';
import {frameReviewMessages,parseFrameReview} from '../keyframe_node_v1/quality.mjs';
import {NodeFailure,nodeIssue} from '../shared/node-issue.mjs';
import {guardedModel} from './state/model-calls.mjs';

const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const fingerprint=value=>digest(JSON.stringify(value));

// Do not build many full-resolution multi-image messages at once in an all-shot run.
function reviewQueue(limit) {
  let active=0;
  const queue=[];
  return async task=>{
    if(active>=limit)await new Promise(resolve=>queue.push(resolve));
    else active++;
    try{return await task();}
    finally{
      if(queue.length)queue.shift()();
      else active--;
    }
  };
}

export function frameQualityPolicy(models,options={}) {
  const config=models.keyframeConfig??{};
  const {enabled=!models.keyframeFn || Boolean(models.keyframeReviewer),maxImages=2,targetPasses=1}=config.frameQuality??{};
  if(!enabled)return null;
  const limit=Number(maxImages),target=Number(targetPasses);
  if(!Number.isInteger(limit) || limit<1 || limit>4 || !Number.isInteger(target) || target<1 || target>limit)
    throw new NodeFailure('CONFIG_INVALID','首帧每镜上限应为 1–4 张，目标合格数应在 1 到上限之间');
  const model=models.keyframeReviewer??keyframeReviewModel(config);
  const checkpoint=options.reviewCheckpoint??options.checkpoint;
  const reviewer=checkpoint?.claim ?
    guardedModel(model,checkpoint,'keyframe',options.checkBase,{vision:true,restart:options.restart}) : model;
  return {
    maxImages:options.autoRepair===false?1:limit,
    targetPasses:options.autoRepair===false?1:target,
    reviewer,inputDir:config.inputDir,
    schedule:reviewQueue(Number.isInteger(options.concurrency) && options.concurrency>0?options.concurrency:3),
  };
}

// Save the paid result BEFORE asking the reviewer. Resuming an interrupted review must not
// recompute a stochastic placement or overwrite a different candidate's payment receipt.
export async function renderCandidate({checkpoint,slot,identity,generate}) {
  if(!checkpoint)return generate();
  const key='quality-candidate-'+fingerprint([slot,identity]);
  const saved=await checkpoint.read(key);
  if(saved) {
    const path=deliveredFrame(saved.frame,identity.id);
    if(!path || await readFile(path).then(bytes=>digest(bytes)!==saved.sha,()=>true))
      throw new NodeFailure('DELIVERY_INVALID','首帧候选已丢失或内容改变，停止自动重发');
    return saved.frame;
  }
  const frame=await generate();
  const path=deliveredFrame(frame,identity.id);
  if(path)await checkpoint.write(key,{sha:digest(await readFile(path)),frame});
  return frame;
}

export function frameQualityLoop({policy,shot,previous,repair,onEvent}) {
  const candidates=[];
  let stopReason;
  const emit=(type,data)=>onEvent?.({type,node:'keyframe',stage:'keyframe',shot_id:shot.shot_id,...data});
  async function assess(frame,route,plate,firstFrame=shot.first_frame) {
    const image=deliveredFrame(frame,shot.shot_id);
    const index=candidates.length+1;
    const summary={index,route,image};
    await emit('frame_review_start',{index,route});
    try {
      const raw=await policy.schedule(async()=>{
        const messages=await frameReviewMessages({
          shot:{...shot,first_frame:firstFrame},image,plate,previous,repair,
          references:frame.frame_references,fields:frame.prompt_fields,
        },policy.inputDir);
        const source=messages[1].content[1].image_url.url;
        if(source.startsWith('data:'))summary.image_sha=digest(Buffer.from(source.slice(source.indexOf(',')+1),'base64'));
        return policy.reviewer.complete(messages);
      });
      Object.assign(summary,parseFrameReview(raw,Boolean(previous)));
    } catch(error) {
      const failure=nodeIssue(error,{shot_id:shot.shot_id});
      Object.assign(summary,{status:'error',error:failure,issues:[]});
    }
    candidates.push({frame,summary});
    await emit('frame_review_done',{index,route,status:summary.status,score:summary.score,
      issues:summary.issues.map(item=>item.check)});
    if(summary.status==='error' || summary.status==='uncertain') {
      stopReason=summary.status;
      return null;
    }
    const passed=candidates.filter(row=>row.summary.status==='pass').length;
    if(passed>=policy.targetPasses){stopReason='target';return null;}
    if(index>=policy.maxImages){stopReason='budget';return null;}
    if(summary.status==='pass')return {sample:true};
    const failed=new Set(summary.issues.map(item=>item.check));
    const feedback=summary.issues.map(({check,evidence,fix})=>({check,evidence,fix}));
    if(failed.has('framing')) {
      stopReason='reframe';
      return {widen:true,feedback};
    }
    if(previous && (failed.has('layout') || failed.has('continuity'))) {
      const multiple=(frame.prompt_fields?.characters??shot.first_frame?.characters??[]).length>1;
      const layout=multiple && failed.has('layout') || route==='D1' || route==='D2';
      return {route:layout?'D2':'D1',feedback};
    }
    return {route:'repair',original:image,feedback};
  }

  function finish(result) {
    if(!candidates.length)return result;
    const ranked=[...candidates].sort((a,b)=>
      Number(b.summary.status==='pass')-Number(a.summary.status==='pass') ||
      (b.summary.score??-1)-(a.summary.score??-1) || a.summary.index-b.summary.index);
    const {frame,summary}=ranked[0];
    const last=candidates.at(-1).summary;
    const interrupted=result.status!=='succeeded';
    const unknown=result.status==='unknown' || result.error?.code==='SUBMISSION_UNKNOWN' ||
      last.error?.code==='SUBMISSION_UNKNOWN';
    const approved=summary.status==='pass' && !unknown;
    const quality_review={
      version:1,status:unknown?'unknown':approved?'pass':'needs_review',model:policy.reviewer.model,
      ...(previous && {previous_shot_id:previous.shot.shot_id}),
      selected:summary.index,score:summary.score,max_images:policy.maxImages,target_passes:policy.targetPasses,
      stop_reason:interrupted?'render_failed':stopReason??'stopped',
      attempts:candidates.map(row=>row.summary),
      ...(interrupted && {render_error:nodeIssue(result,{shot_id:shot.shot_id})}),
    };
    if(approved)return {...frame,quality_review};
    const issue=interrupted?result.issue:last.error?.message ??
      summary.issues.map(item=>item.evidence).join('；');
    return {
      ...frame,...frameFields(null),status:unknown?'unknown':'needs_review',stage:'quality_review',
      candidate_image:summary.image,quality_review,
      issue:(unknown?'首帧请求回执不明，请先核对供应商记录 · ':'首帧待人工复核 · ')+(issue||'未通过成图审核'),
      ...(interrupted && result.error && {error:result.error}),
      ...(last.error && last.error.code!=='MODEL_OUTPUT_INVALID' && {error:last.error}),
    };
  }
  return {assess,finish,get slot(){return candidates.length+1;}};
}
