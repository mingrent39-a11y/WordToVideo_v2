import {executeDelivery} from './delivery-graph.mjs';
import {withCostTracking} from './state/usage.mjs';
import {runProjectGraph} from './project-runtime.mjs';
import {randomUUID} from 'node:crypto';
import {stageDecision} from './incremental-dependencies.mjs';
import {stagePipeline,finishScript} from './state/keyframes.mjs';
import {checkIncrementalBase,projectPlan,adoptIncrement,remainingPlan} from './incremental-plan.mjs';
import {outlineInteraction,previewReview,resumeReview,receiptInteraction} from './interaction-graph.mjs';
export {interactionState} from './interaction-graph.mjs';
import { executeDownstreamGraph, executeLocalGraph, executeIncrement } from './downstream-graph.mjs';
import {prepareBatchWorkflow} from './batch-pipeline.mjs';
import {renderStoryboardMarkdown} from './storyboard-sheet.mjs';
import { needsScript } from './state/outlines.mjs';
import { nodeIssue } from '../shared/node-issue.mjs';
import { failureStatus, jobFailureStatus } from './node-result.mjs';

// CLI 和批量请求在隔离目录生成整批结果。工作台使用已采用的版本，逐步提交。
// 两种适配器采用同一份 downstream-graph 拓扑。只有服务端能传入 project。
export async function runWorkflow(input, models, options = {}) {
  const context = options.batch ?? options.project;
  const root = options.outline?.root ?? context?.workspace?.run_dir ?? options.checkpointRoot ?? options.runDir;
  const job = options.outline ? 'outline/'+(options.outline.session.turn_count+1)
    : context?.job?.job_id ?? options.logContext?.job_id ?? options.threadId;
  return withCostTracking(root,{job},()=>executeWorkflow(input,models,options));
}

async function executeWorkflow(input, models, options) {
  if (options.receipt) return receiptInteraction(options.receipt);
  if (options.delivery) return executeDelivery(input,options.delivery);
  if (options.preview) return projectPlan(input,options.preview);
  if (options.outline) return outlineInteraction(options.outline,options);
  if (options.review) {
    const {ws,binding,review_id,decision}=options.review;
    if (decision==='preview') return previewReview(ws,binding,review_id);
    if (!['approve','cancel','revise'].includes(decision) || (decision==='approve' && !options.local?.seedance))
      throw invalidTarget('无效的审核操作');
    return resumeReview(options.review,options.local?.seedance,options);
  }
  if (options.local) return executeLocalGraph(input, options.local, options);
  const batch=options.project ? null : prepareBatchWorkflow(input,models,options);
  try {
    const prepare=()=>options.batch ? prepareStagedWorkflow(batch,models,options)
      : options.project ? prepareProjectWorkflow(options) : batch;
    const context=options.batch??options.project;
    if(context?.job)return await runProjectGraph(context,batch,prepare);
    const graph=prepare();
    return await executeDownstreamGraph(graph.steps,graph.options);
  } finally {
    batch?.options.saver?.close();
  }
}

// 批量和 CLI 使用同一组选择边。节点输入来自隔离的候选版本，全部成功后才发布。
function prepareStagedWorkflow(batch,models,options) {
  const {workspace,settings,job}=options.batch;
  const staged=stagePipeline(workspace,settings,job,batch.options.checkpoint);
  const ws=staged.view;
  const model={script:models.scriptModel.model,action:models.actionModel.model,
    storyboard:models.storyboardModel.model,camera:models.cameraModel,keyframe:models.keyframeConfig?.model};
  const project={workspace:ws,visual:settings.visual,settings,batch,
    syncDirection(stage) {
      staged.record('script',stage,stage.model);
    },
    async execute(name,target,state) {
      const output=await batch.steps[name](state,{target,ws,settings});
      if(output.errors?.length || output.halt) return {...output,error:output.errors?.[0]?.message};
      staged.record(name,output.data,model[name],target);
    }};
  options.batch.publish=staged.publish;
  return prepareProjectWorkflow({...options,project});
}

function prepareProjectWorkflow({project, onEvent, onNodeResult}) {
  const { workspace: ws, execute, visual, settings, batch } = project;
  const checkBase=()=>batch ? batch.options.checkBase() : checkIncrementalBase(ws);
  const usesAtlas = () => visual || Boolean(ws.script_stage?.script?.packages);
  const selected = {
    script: () => !needsScript(ws) && ws.script_stage,
    atlas: () => ws.atlas_stage,
    action: () => ws.action_stage,
    art: () => ws.art_stage,
    storyboard: () => Boolean(ws.storyboard_stage?.uses_atlas) === usesAtlas() && ws.storyboard_stage,
    camera: () => ws.camera_fallback_stage,
    keyframe: () => ws.keyframe_stage,
  };
  const reused = new Set();
  const steps = {};
  for (const [name, read] of Object.entries(selected)) {
    steps[name] = async state => {
      if ((name === 'art' && !(settings.art??visual)) || (name === 'atlas' && !usesAtlas()))
        return {status:'skipped', data:null};
      let failure;
      try {
        const board=ws.storyboard_stage;
        failure=await executeIncrement({
          limit:Math.max(board?.storyboard_sheet?.shots.length??0,ws.script_stage?.script?.scenes?.length??0),
          select(done) {
            checkBase();
            const {reuse,target,sync}=stageDecision(ws,name,settings);
            if(reuse) {
              if(!done.length) reused.add(name);
              return sync ? {node:name,sync} : null;
            }
            if(name==='keyframe' || name==='camera') {
              target.shot_ids=target.shot_ids.filter(id=>!done.includes(id));
              if(!target.shot_ids.length) return null;
              // 首次全量沿用原检查点和并发调度。局部补齐只传缺失镜号。
              if(!read()?.results?.length && target.shot_ids.length===board.storyboard_sheet.shots.length)
                return {node:name};
              return {node:name,...target,recheck:name==='keyframe'};
            }
            if(!batch && name==='storyboard' && board?.board_scope && target.scene_ids.length &&
                target.scene_ids.every(id=>board.storyboard_results.some(row=>row.scene_id===id))) {
              const scene_id=target.scene_ids.find(id=>!done.includes(id));
              return scene_id?{node:name,scene_id,recheck:true}:null;
            }
            return {node:name,...target};
          },
          sync() {
            // 只同步透传给分镜的导演要求，沿用剧本正文及逐场版本联动规则。
            checkBase();
            const stage={...ws.script_stage,direction_spec:ws.session.last_result.direction_spec??null};
            if(batch) project.syncDirection(stage);
            else finishScript(ws,stage,randomUUID(),settings.transitions);
          },
          async execute(target) {
            await onEvent?.({type:batch?'increment_target':'stage_start',node:name,target,timestamp:new Date().toISOString()});
            checkBase();
            return execute(name,target,state);
          },
          refresh(){
            // 首帧汇合后再检查历史匹配，避免覆盖并行分支尚在生成的临时状态。
            if(!batch && name==='keyframe') adoptIncrement(ws,settings);
          },
        });
      } catch (error) {
        failure = {error:error.message, errors:[nodeIssue(error)]};
      }
      const stage = read();
      if (failure || !stage || !stageDecision(ws,name,settings).reuse) {
        const errors = failure?.errors?.length ? failure.errors :
          [nodeIssue(failure?.error || stage?.errors?.join('；') || '节点未交付可用结果')];
        // 美术和机位失败时保留另一支已完成的成果。其余上游失败立即阻断。
        const visualNode = ['art','camera','keyframe'].includes(name);
        return {data:failure?.data ?? stage ?? null, errors, halt:!visualNode,
          status:failure?.status==='partial'?'partial':failureStatus(errors)};
      }
      return {data:name === 'action' ? stage.action_results : stage};
    };
  }
  steps.publish = batch ? state=>batch.steps.publish({...state,
    scriptStage:{...state.scriptStage,data:ws.script_stage},actions:{...state.actions,data:ws.action_stage.action_results},
    plan:{...state.plan,data:ws.storyboard_stage}}) : async state => {
    const errors = [state.artResult,state.camera,state.keyframes].flatMap(r => r?.errors ?? []);
    // 等并行分支全部交付后，再用实际首尾帧计算人工审核范围。
    const remaining_plan=remainingPlan(ws,settings);
    const sheet = state.plan.data.storyboard_sheet;
    return {status:errors.length ? 'partial' : 'succeeded', errors, data:{
      storyboard_sheet:sheet, storyboard_markdown:state.plan.data.storyboard_markdown ?? renderStoryboardMarkdown(sheet),
      visual_all_ready:!errors.length,remaining_plan,
    }};
  };
  return {steps, options:{
    ...batch?.options,enableCamera:settings.camera??visual, enableKeyframe:visual, onNodeResult,
    onEvent:event => onEvent?.(reused.has(event.node) ? {...event,reused:true} : event),
  }};
}

const invalidTarget = message => Object.assign(new Error(message), {statusCode:400});
const validId = id => typeof id === 'string' && id.trim() === id && id.length > 0;

// 兼容旧单镜接口。空列表、混用不同维度、拼错范围都不能降级为全量。
export function localTarget(node, body, required) {
  if (!body || typeof body!=='object' || Array.isArray(body) ||
      ['sceneId','sceneIds','shotId','shotIds','assetId','assetKind'].some(key=>key in body))
    throw invalidTarget('请使用 scene_id、shot_id、shot_ids 或资产字段指定范围');
  const scene = 'scene_id' in body;
  const shots = 'shot_ids' in body || 'shot_id' in body;
  const asset = 'asset_id' in body || 'asset_kind' in body;
  if (Number(scene)+Number(shots)+Number(asset)>1 || 'scene_ids' in body ||
      'asset_ids' in body || 'scope' in body || 'target' in body)
    throw invalidTarget('一次只能指定一个执行范围');
  if ((required==='shot' && !shots) || (required==='scene' && !scene))
    throw invalidTarget('缺少指定的场次或镜号');
  if (scene) {
    if (!['action','storyboard'].includes(node) || !validId(body.scene_id))
      throw invalidTarget('该节点不支持此场次');
    return {node,scope:'scene',scene_id:body.scene_id};
  }
  if (shots) {
    const ids = 'shot_ids' in body ? body.shot_ids : [body.shot_id];
    if (!['camera','keyframe','seedance'].includes(node) || !Array.isArray(ids) ||
        !ids.length || !ids.every(validId) || ('shot_id' in body && body.shot_id!==ids[0]))
      throw invalidTarget('请选择有效的镜头，单镜号须与选镜列表首项一致');
    const shot_ids = [...new Set(ids)];
    return {node,scope:shot_ids.length===1?'shot':'shots',shot_ids};
  }
  if (asset) {
    if (node!=='art' || !validId(body.asset_id) || !['character','prop'].includes(body.asset_kind))
      throw invalidTarget('请选择有效的角色或道具');
    return {node,scope:'asset',asset_kind:body.asset_kind,asset_id:body.asset_id};
  }
  return {node,scope:'node'};
}

// 旧 HTTP 客户端在任务落盘后立即拿到 job_id。图内等待实际执行和发布，
// 结束后才写终态。同步图集匹配和幂等重放直接返回原协议的响应。
export function startLocalWorkflow(target, adapters, finish, review) {
  if (!Object.hasOwn(adapters,target.node)) throw invalidTarget('没有可用的节点适配器');
  const accepted = Promise.withResolvers();
  let task, event;
  const handlers = Object.fromEntries(Object.entries(adapters).map(([name,prepare]) => [name,async scope => {
    task = await prepare(scope);
    const {job,run,response} = task;
    const data = {scope:scope.scope,job_id:response.job_id};
    if (!job) {
      if (response.atlas_stage?.all_ready===false)
        return {data,status:'needs_input',errors:response.errors?.length ? response.errors :
          [nodeIssue('请补齐场景图集',{code:'USER_INPUT_REQUIRED'})]};
      return {data,status:response.replayed?'skipped':'succeeded'};
    }
    accepted.resolve({...response,engine:'langgraph',target:scope});
    await withCostTracking(task.workspace?.run_dir,{job:job.job_id,node:name},run);
    if(!job.error)return {data};
    const errors=job.errors?.length ? job.errors : [nodeIssue(job.error)];
    return {data,status:jobFailureStatus(job,errors),errors};
  }]));
  const execute = async () => {
    let failure;
    try {
      await runWorkflow(target,null,{local:handlers,review,onEvent:step=>{
        event={...step,target,message:'LangGraph · '+step.node+' · '+step.status+' · '+step.duration_ms+' ms'};
      }});
    } catch (error) {
      if (!task?.job) throw error;
      failure = error;
    }
    const {job,workspace,response} = task;
    if (!job) {
      accepted.resolve(response.atlas_stage ? {...response,engine:'langgraph',target,events:[event]} : response);
      return;
    }
    if (event) job.events.push(event);
    if(task.receipts && (failure || job.error)){
      try {
        const items=await Promise.all(task.receipts().map(task=>receiptInteraction({ws:workspace,task})));
        if(items.length)job.waiting={status:'waiting',items};
      }catch(error){failure??=error;}
    }
    await finish(workspace,job,failure ?? job.error);
  };
  void execute().catch(error => {
    if (!task?.job) accepted.reject(error);
    else {
      task.job.status='failed';
      task.job.error=error.message;
    }
  });
  return accepted.promise;
}
