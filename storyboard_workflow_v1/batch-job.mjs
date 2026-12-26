import {mkdir} from 'node:fs/promises';
import {projectPlan,verifyPlan} from './incremental-plan.mjs';
import {join} from 'node:path';
import {runWorkflow} from './workflow-service.mjs';
import {renderStoryboardMarkdown} from './storyboard-sheet.mjs';
import {assertRun} from './state/runs.mjs';
import {finishAtlas, prepareArt, openStoryboard, prepareFrames, finishFrames} from './state/keyframes.mjs';

// 同一任务内只写候选和检查点。主图结束后校验基准，再原子采用本次变化。
export async function runProjectBatch(input,models,options,{workspace,job,settings}) {
  if(job.plan.base_id!==null) verifyPlan(projectPlan(workspace,settings),job.plan);
  await mkdir(options.runDir,{recursive:true});
  const batch={workspace,job,settings};
  const result=await runWorkflow(input,models,{...options,batch,
    threadId:job.thread_id,checkpointRoot:workspace.run_dir,checkBase:()=>assertRun(workspace,job)});
  if(result.visual_all_ready) {
    assertRun(workspace,job);
    result.publication_id=batch.publish();
    job.remaining_plan=projectPlan(workspace,{...settings,restart:false});
    result.review_shot_ids=job.remaining_plan.review_shot_ids;
  }
  return result;
}

// 纯复用只读取已选版本的来源，不要求用户为了检查结果配置网关。
export function reuseModels(ws) {
  return Object.fromEntries(['script','action','storyboard'].map(node=>[node+'Model',{model:ws[node+'_stage']?.model}]));
}

export function planBatch(workspace,settings,body) {
  const plan=projectPlan(workspace,settings);
  verifyPlan(plan,body);
  return plan;
}

// HTTP 批量模式先暂存整张图的结果，成功后核对业务基准并一次发布。
export function runBatchJob({pipelineInput, models, job, workspace, jobRunDir, checkpoint, managed,
  shotConstraints, mediaOptions, autoRepair, settings, formatEventMessage, finishJob}) {
  const options={
      runDir: managed ? join(jobRunDir,'staging','pipeline',workspace.latest_job.checkpoint_id) : jobRunDir,
      checkpoint,autoRepair,
      logContext: job,
      shotConstraints,
      media: mediaOptions,
      onNodeResult(result) {
        if (result.node_id !== 'publish' && result.errors.length) {
          (job.errors ??= []).push(...result.errors);
        }
      },
      onEvent(ev) {
        const msg = formatEventMessage(ev);
        job.events.push({ ...ev, message: msg });
        const stage=['camera_fallback','keyframe'].includes(ev.stage) ? 'media' : ev.stage;
        if (stage && job.stages[stage]) {
          job.current_stage = stage;
          if(ev.type==='graph_step'){
            // 批量面板将机位和首帧合并展示。图的终态优先于节点内较早的 stage_error。
            const pendingFrame=ev.node==='camera' && mediaOptions.enable_keyframe && ev.status==='done';
            job.stages[stage]={status:pendingFrame?'running':ev.status,
              detail:ev.errors?.map(e=>e.message).join('；') || msg,reused:Boolean(ev.reused)};
          } else if (ev.type === 'stage_start') {
            job.stages[stage] = { status: 'running', detail: msg };
          } else if (['stage_done', 'scene_atlas_done'].includes(ev.type)) {
            const failed = ev.all_ready === false || (ev.status && ev.status !== 'ready');
            job.stages[stage] = { status: failed ? 'failed' : 'done', detail: msg };
          } else if (ev.type === 'stage_error') {
            job.stages[stage] = { status: 'failed', detail: ev.error || msg };
          } else {
            job.stages[stage] = { status: 'running', detail: msg };
          }
        }
      },
    };
  const task=managed ? runProjectBatch(pipelineInput,models,options,{workspace,job,settings})
    : runWorkflow(pipelineInput,models,options);
  return task.then(async pipelineResult => {
      job.current_stage = pipelineResult.visual_all_ready ? 'done' : 'media';
      if (!pipelineResult.visual_all_ready) job.error = pipelineResult.art_error || job.stages.media.detail;
      job.result = {
        script_input: pipelineResult.script_input,
        outline_review: pipelineResult.outline_review,
        scene_contexts: pipelineResult.scene_contexts,
        scene_bindings: pipelineResult.scene_bindings,
        fidelity_review: pipelineResult.fidelity_review,
        direction_spec: pipelineResult.direction_spec,
        atlas_stage: pipelineResult.atlas_stage,
        scene_plan: pipelineResult.scene_plan,
        script: pipelineResult.script,
        action_inputs: pipelineResult.action_inputs,
        action_results: pipelineResult.action_results,
        storyboard_inputs: pipelineResult.storyboard_inputs,
        storyboard_results: pipelineResult.storyboard_results,
        art_result: pipelineResult.art_result,
        media_results: pipelineResult.media_results,
        storyboard_sheet: pipelineResult.storyboard_sheet,
        storyboard_markdown: pipelineResult.storyboard_markdown,
        models: {
          script: models.scriptModel.model,
          action: models.actionModel.model,
          storyboard: models.storyboardModel.model,
        },
      };
      if(managed) {
        job.result.publication_id=pipelineResult.publication_id;
        job.result.review_shot_ids=pipelineResult.review_shot_ids;
      } else if (workspace) {
        const ws=workspace;
        ws.script_stage = {
          node_id: pipelineResult.script.packages ? 'script_node_v2' : 'script_node_v1',
          model: models.scriptModel.model,
          script_input: pipelineResult.script_input,
          outline_review: pipelineResult.outline_review,
          scene_contexts: pipelineResult.scene_contexts,
          scene_bindings: pipelineResult.scene_bindings,
          fidelity_review: pipelineResult.fidelity_review,
          direction_spec: pipelineResult.direction_spec,
          scene_plan: pipelineResult.scene_plan,
          script: pipelineResult.script,
          action_inputs: pipelineResult.action_inputs,
        };
        ws.action_stage = {
          node_id: pipelineResult.script.packages ? 'action_sequence_node_v3' : 'action_sequence_node_v2',
          model: models.actionModel.model,
          action_inputs: pipelineResult.action_inputs,
          action_results: pipelineResult.action_results,
          all_ready: true,
          failed_scenes: [],
        };
        if(pipelineResult.atlas_stage) finishAtlas(ws,pipelineResult.atlas_stage);
        ws.storyboard_stage = {
          uses_atlas: Boolean(pipelineResult.atlas_stage),
          node_id: pipelineResult.script.packages ? 'storyboard_node_v2' : 'storyboard_node_v1',
          model: models.storyboardModel.model,
          storyboard_inputs: pipelineResult.storyboard_inputs,
          storyboard_results: pipelineResult.storyboard_results,
          all_ready: true,
          failed_scenes: [],
          storyboard_sheet: pipelineResult.base_storyboard_sheet,
          storyboard_markdown: renderStoryboardMarkdown(pipelineResult.base_storyboard_sheet),
        };
        ws.art_stage = pipelineResult.art_result;
        const results = pipelineResult.media_results;
        if(ws.art_stage?.asset_plan) prepareArt(ws);
        if(!results.length) openStoryboard(ws);
        if (results.length) {
          ws.camera_fallback_stage = { results: results.map(item => item.camera_setup), all_ready: results.every(item => item.camera_setup?.status === 'succeeded') };
          const prepared = prepareFrames(ws,{},!mediaOptions.enable_keyframe);
          if (mediaOptions.enable_keyframe && !pipelineResult.art_error) {
            finishFrames(ws, prepared, { camera_source: 'camera_fallback', results: results.map(item => item.keyframe).filter(Boolean),
              all_ready:pipelineResult.visual_all_ready, model:models.keyframeConfig?.model }, {requestId:job.job_id});
          }
        }
      }
      await finishJob(workspace, job);
    })
    .catch(err => {
      const error = err.message || '流水线执行失败';
      if (job.current_stage && job.stages[job.current_stage]?.status === 'running') {
        job.stages[job.current_stage] = { status: 'failed', detail: error };
      }
      return finishJob(workspace, job, err);
    });
}
