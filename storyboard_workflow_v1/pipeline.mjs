import {masterOf} from './state/scripts.mjs';
import {recoverScene,sceneProfile} from './scene-recovery.mjs';
import {scheduleScenes} from './unit-graph.mjs';
import {guardedCameraVision,guardedModel,imageGuard} from './state/model-calls.mjs';
import { annotateError, NodeFailure, nodeIssue } from '../shared/node-issue.mjs';
import { artIssues, sceneResult, visualResult } from './node-result.mjs';
import { SQLiteCheckpointer } from './state/checkpointer.mjs';
import { pipelineFingerprint } from './pipeline-checkpoints.mjs';
// 兼容旧 JS 入口，所有连续执行都经过同一个服务。
export {runWorkflow as runDownstreamPipeline} from './workflow-service.mjs';
import * as updated from './updated-nodes.mjs';
import {runAction} from '../action_sequence_node_v3/node.mjs';
import {recoverInference,correctedModel} from './graph-recovery.mjs';
import {buildDownstreamPackages} from '../outline_node_v2/node.mjs';
import {creativeBundle,creativeDirection,isCreative} from './creative-outline.mjs';
import {assemble as replayStoryboard} from '../storyboard_node_v2/node.mjs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  buildArtInput,
  buildDirectionSpec,
  buildFinalBundle as legacyBundle,
  buildScriptInput,
  buildScriptNodeInput,
  createSession as legacySession,
  runTurn as runOutlineTurn,
} from './compat/outline/node.mjs';
import {
  buildActionInputs,
  createScript,
  validateOutline,
} from './compat/script/node.mjs';
import { keyframeRepairRevisions, artFailure, runArtStage, matchSceneAtlas, atlasMedia, runCameraFallbackStage, attachVisualResults, runKeyframeStage } from './visual-stages.mjs';
import { ATLAS_STYLES } from '../scene_atlas_node_v2/library/node.mjs';

async function saveJson(filePath, value) {
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmpPath, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
  await rename(tmpPath, filePath);
}

function pad3(index) {
  return String(index + 1).padStart(3, '0');
}

function applyAtlasLayout(input, media) {
  const layout = media.scene_layout_by_location?.[input.location?.id];
  if (layout) {
    input.spatial_context = [
      `场景图集布局（固定布景以这些视图为准）：${layout}`,
      input.spatial_context && `本场表演空间要求（在图集提供的空间中安排）：${input.spatial_context}`,
    ].filter(Boolean).join('\n');
  }
}

function pad2(num) {
  return String(num).padStart(2, '0');
}

export {
  buildArtInput,
  buildDirectionSpec,
  buildFinalBundle,
  buildScriptInput,
  buildScriptNodeInput,
  legacySession as createLegacyOutlineSession,
};

export const createOutlineSession = updated.newSession;
function buildFinalBundle(session) {
  if(isCreative(session)) return creativeBundle(session);
  return session.node_state ? buildDownstreamPackages(session.node_state) : legacyBundle(session);
}

export async function stepOutlineTurn(session, turnInput, models, hooks = {}) {
  if (session?.schema_version === 2) return updated.outlineTurn(session, turnInput, models, hooks);
  const outlineModels = models?.complete
    ? models
    : {
        updaterModel: models.outlineUpdaterModel || models.updaterModel,
        guideModel: models.outlineGuideModel || models.guideModel,
      };
  return runOutlineTurn(session, turnInput, outlineModels, hooks);
}

/**
 * 将大纲、剧本、动作序列和逐场分镜汇总为面向用户的统一分镜表结构
 */
export function assembleStoryboardSheet({
  outline = null,
  script_outline,
  script,
  action_results,
  storyboard_results,
  media_results = [],
  scene_layout_by_location = null,
}) {
  const mediaByShotId = new Map(media_results.map(item => [item.shot_id, item]));
  const flatShots = [];
  const sceneSummaries = [];
  let totalDuration = 0;

  for (const [sceneIndex, scene] of script.scenes.entries()) {
    const actionRes = action_results[sceneIndex];
    const sbRes = storyboard_results[sceneIndex];
    const sceneShots = [];

    for (const [shotIndex, shot] of (sbRes?.shots || []).entries()) {
      const shotId = script.packages ? shot.shot_id : `S${pad2(sceneIndex + 1)}-${pad2(shotIndex + 1)}`;
      const source = shot.shot_spec;
      // Keep the original V2 shot in storyboard_results. The video editor reads a nested timeline.
      const spec = source.shot ? source : {
        scene_layout: source.scene_layout, camera_movement: source.camera_movement,
        shot: {duration_seconds:source.duration_sec, characters:source.characters, continuity_locks:source.continuity_locks,
          action_sequence: source.action_sequence.map(a=>({
            start_seconds:a.start_sec,end_seconds:a.end_sec,
            action:[a.action.replace(/\[(D\d+)\]/g, (_,id)=>{
              const d=a.dialogues.find(d=>d.id===id);
              return d ? d.speaker+'：“'+d.line+'”' : '';
            }),a.performance_direction].filter(Boolean).join(' '),
          }))},
      };
      const duration = spec?.shot?.duration_seconds ?? 0;
      totalDuration += duration;
      const media = mediaByShotId.get(shotId) || null;

      const entry = {
        shot_id: shotId,
        raw_shot_id: shot.shot_id || shotId,
        global_index: flatShots.length + 1,
        scene_index: sceneIndex + 1,
        scene_id: scene.id,
        location: scene.location,
        shot_index_in_scene: shotIndex + 1,
        duration_seconds: duration,
        transition_to_next: shot.transition_to_next || null,
        ...(shot.camera_change && { camera_change: shot.camera_change }),
        source_action_indices: shot.source_action_indices ?? source.action_sequence?.map(a=>Number(a.action_id.slice(7))),
        grouping_reason: shot.grouping_reason,
        opening_camera: shot.opening_camera,
        first_frame: shot.first_frame || null,
        camera_movement: spec.camera_movement,
        scene_layout: spec.scene_layout,
        music: spec.music ?? false,
        action_sequence: spec.shot.action_sequence,
        characters: spec.shot.characters,
        continuity_locks: spec.shot.continuity_locks,
        shot_spec: spec,
        ...(!source.shot && {video_spec:source}),
        media: media
          ? {
              camera_setup: media.camera_setup || null,
              keyframe: media.keyframe || null,
            }
          : null,
      };
      sceneShots.push(entry);
      flatShots.push(entry);
    }

    const atlasLayout = scene_layout_by_location?.[scene.location?.id] ?? scene_layout_by_location?.[scene.id];
    sceneSummaries.push({
      scene_index: sceneIndex + 1,
      scene_id: scene.id,
      location: scene.location,
      spatial_context: [
        atlasLayout && `场景图集布局（固定布景以这些视图为准）：${atlasLayout}`,
        scene.spatial_context,
      ].filter(Boolean).join('\n') || scene.spatial_context,
      characters: scene.characters,
      props: scene.props,
      script: scene.script,
      action_count: actionRes?.action_sequence?.length ?? 0,
      shot_count: sceneShots.length,
      duration_seconds: sceneShots.reduce((sum, s) => sum + s.duration_seconds, 0),
      shots: sceneShots,
    });
  }

  return {
    generated_at: new Date().toISOString(),
    meta: {
      title_zh: outline?.meta?.title_zh || outline?.title || '剧本分镜表',
      title_en: outline?.meta?.title_en || '',
      logline: outline?.meta?.logline || outline?.logline || script.logline || '',
      teaching_context: outline?.meta?.teaching_context || '',
      visual_style: outline?.direction?.visual_style || outline?.visual_style || null,
      camera_feel: outline?.direction?.camera_feel || outline?.camera_feel || null,
      target_duration_range: outline?.direction?.duration_range || outline?.target_duration_range || null,
      total_scenes: sceneSummaries.length,
      total_shots: flatShots.length,
      estimated_total_duration_seconds: totalDuration,
    },
    script_outline,
    outline,
    scenes: sceneSummaries,
    shots: flatShots,
  };
}

/**
 * 将完整分镜表渲染为易读的 Markdown 表格，方便复制到飞书/Notion/文档
 */
export function renderStoryboardMarkdown(sheet) {
  const m = sheet.meta;
  const lines = [];
  lines.push(`# ${m.title_zh}${m.title_en ? `（${m.title_en}）` : ''} — 完整分镜表`);
  lines.push('');
  if (m.logline) lines.push(`- **梗概**：${m.logline}`);
  const describe = value => value.details ? `${value.label}（${value.details}）` : value.label;
  if (m.visual_style?.label) lines.push(`- **画面风格**：${describe(m.visual_style)}`);
  if (m.camera_feel?.label) lines.push(`- **镜头感**：${describe(m.camera_feel)}`);
  if (m.target_duration_range) {
    lines.push(`- **目标时长范围**：约 ${m.target_duration_range.min_sec}~${m.target_duration_range.max_sec} 秒`);
  }
  lines.push(`- **分镜统计**：共 ${m.total_scenes} 场 / ${m.total_shots} 个镜头 / 估算总时长 ${m.estimated_total_duration_seconds} 秒`);
  lines.push('');

  const esc = s => String(s ?? '').replaceAll('|', '\\|').replaceAll('\n', '<br>');

  for (const scene of sheet.scenes) {
    lines.push(`## 第 ${scene.scene_index} 场：${scene.scene_id} · ${scene.location?.name ?? ''}（${scene.shot_count} 镜 / ${scene.duration_seconds}s）`);
    lines.push('');
    lines.push(`> **空间说明**：${scene.spatial_context || '无'}`);
    lines.push(`> **本场剧本**：${scene.script}`);
    lines.push('');
    lines.push('| 镜号 | 时长 | 景别与开场机位 | 构图与首帧布局 | 运镜 | 动作时间轴与道具 | 出场人物 | 分组切点理由 |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const shot of scene.shots) {
      const cam = `${shot.opening_camera?.shot_size ?? ''}；${shot.opening_camera?.angle || shot.opening_camera?.reference_view_id || ''}`;
      const comp = [shot.opening_camera?.empty_composition ?? shot.opening_camera?.composition?.description ?? shot.opening_camera?.composition, shot.first_frame?.content || shot.first_frame?.frame_layout || shot.first_frame?.scene_layout].filter(Boolean).join(' / ');
      const actions = (shot.action_sequence ?? [])
        .map(a => {
          const dlg = a.speaker && a.line ? ` [${a.speaker}: "${a.line}"]` : '';
          return `[${a.start_seconds}-${a.end_seconds}s] ${a.action}${dlg}${a.props ? `（道具：${a.props}）` : ''}`;
        })
        .join('<br>');
      const chars = (shot.characters ?? []).map(c => `${c.id}${c.appearance ? `(${c.appearance})` : ''}`).join('、') || '空镜';
      lines.push(
        `| ${esc(shot.shot_id)} | ${shot.duration_seconds}s | ${esc(cam)} | ${esc(comp)} | ${esc(shot.camera_movement)} | ${esc(actions)} | ${esc(chars)} | ${esc(shot.grouping_reason)} |`,
      );
    }
    lines.push('');
  }
  return lines.join('\n');
}

export function prepareBatchWorkflow(input, models, options = {}) {
  const {
    runDir = null,
    shotConstraints = undefined,
    maxAttempts = 2,
    media: mediaOptions = {},
    onEvent = () => {},
  } = options;

  const allModels=typeof models.complete==='function'
    ? {scriptModel:models,actionModel:models,storyboardModel:models} : models;

  const outline = input?.draft_outline || input?.outline || null;
  const emit = (type,payload={}) => onEvent({type,timestamp:new Date().toISOString(),...payload});
  const enableKeyframe = Boolean(mediaOptions.enable_keyframe);
  const enableCamera = Boolean(mediaOptions.enable_camera_setup || enableKeyframe);
  const fingerprint=(options.threadId || options.resume && runDir) ? pipelineFingerprint(input,models,options) : null;
  const threadId=options.threadId ?? (fingerprint && 'cli-'+fingerprint);
  const saver=threadId ? new SQLiteCheckpointer(options.checkpointRoot??runDir) : null;
  const checkpoint=saver?.stages(threadId)??options.checkpoint;
  const guard=(model,label)=>saver ? guardedModel(model,checkpoint,label,options.checkBase) : model;
  const scriptModel=guard(allModels.scriptModel,'script');
  const actionModel=guard(allModels.actionModel,'action');
  const storyboardModel=guard(allModels.storyboardModel,'storyboard');
  if(saver) models={...models,
    artConfig:{...models.artConfig,imageGuard:imageGuard(checkpoint,'art',options.checkBase)},
    keyframeConfig:{...models.keyframeConfig,imageGuard:imageGuard(checkpoint,'keyframe',options.checkBase)},
    keyframeSceneModel:guard(models.keyframeSceneModel,'scene'),
  };
  const stageOptions = stage => ({
    runDir, onEvent, maxAttempts, autoRepair:options.autoRepair, logContext: options.logContext,
    // 动作、分镜均用 scene-001，机位和首帧均可能用 shot-0，不能混读。
    checkpoint: checkpoint && {
      read: key => checkpoint.read(stage + '-' + key),
      write: (key, value) => checkpoint.write(stage + '-' + key, value),
    },
  });

  function mediaFor(atlas) {
    if (!atlas) return mediaOptions;
    const style = atlas.styles_used.map(id => ATLAS_STYLES[id]?.prompt).filter(Boolean).join('；');
    return { ...mediaOptions, ...atlasMedia(atlas),
      ...(mediaOptions.visual_style || !style ? {} : { visual_style: style }) };
  }

  async function scriptStep() {
    const scriptStage = await runScriptStage(input, scriptModel, { ...options, ...stageOptions('script'),
      sceneBindings:mediaOptions.scene_views_by_location,profileModel:storyboardModel });
    if (runDir && outline) await saveJson(join(runDir, '01_outline.json'), outline);
    return { data: scriptStage, warnings: scriptStage.warnings ?? [] };
  }

  async function atlasStep({ scriptStage: { data: { script } } },scope) {
    if (!script.packages && !mediaOptions.enable_scene_atlas && !mediaOptions.enable_art_assets && !enableCamera) {
      return { data: null, status: 'skipped' };
    }
    const atlasStage = await matchSceneAtlas({
      outline, sceneInput: script.packages?.scene_input, locations: input.art_input?.locations, scenes: script.scenes,
    }, {
      style: scope?.target.atlas?.style ?? mediaOptions.scene_atlas_style ?? input.scene_atlas?.style ?? 'auto',
      allowAnyStyle: Boolean(mediaOptions.scene_atlas_allow_any_style ?? input.scene_atlas?.allow_any_style),
      variant: mediaOptions.scene_atlas_variant ?? input.scene_atlas?.variant,
      atlasByLocation: scope?.target.atlas?.atlasByLocation ?? mediaOptions.scene_atlas_by_location ?? input.scene_atlas?.atlas_by_location,
      runDir, logContext: options.logContext, onEvent: ({ type, ...event }) => emit(type, event),
    });
    if (!atlasStage.all_ready) {
      const error = atlasStage.errors.join('；');
      await emit('stage_error', { stage: 'scene_atlas', error });
      const errors = atlasStage.issues;
      return { data: atlasStage, errors, halt: true,
        status: errors.some(e => e.code === 'UPSTREAM_MISSING') ? 'blocked' : 'needs_input' };
    }
    return { data: atlasStage };
  }

  async function actionStep({ scriptStage: { data: scriptStage } },scope) {
    const actions = await runActionStage(scriptStage.action_inputs, actionModel, {...stageOptions('action'),
      reuseScenes:scope?.ws.action_stage?.action_results?.filter(r=>r.status==='ready' && !scope.target.scene_ids.includes(r.scene_id))});
    return sceneResult(actions.action_results, actions.failed_scenes);
  }

  async function artStep({ scriptStage: { data: { script } } },scope) {
    if (!mediaOptions.enable_art_assets && !(script.packages && enableKeyframe)) return { status: 'skipped', data: null };
    await emit('stage_start', { stage: 'art', label: '生成人物与道具参考图' });
    let artResult;
    try {
      const artInput = script.packages?.art_input || input.art_input || (outline && buildArtInput(outline));
      if (!artInput) throw new NodeFailure('UPSTREAM_MISSING', '生成美术资产需要定稿大纲或 art_input');
      const pending=new Set(scope?.target.asset_ids);
      const assets=pending.size ? {...artInput,...Object.fromEntries(['characters','props'].map(group=>
        [group,artInput[group].filter(asset=>pending.has(asset.id))]))} : artInput;
      artResult = await runArtStage(assets, models, { ...stageOptions('art'), scenes: script.scenes,
        plannerCheckpoint:checkpoint,checkBase:options.checkBase,restart:options.batch?.settings.restart });
    } catch (error) {
      artResult = { status: 'failed', all_ready: false, issue: error?.message || String(error), error: nodeIssue(error) };
    }
    const artError = artResult.all_ready ? null : artFailure(artResult);
    if (artError) await emit('stage_error', { stage: 'art', error: artError });
    else await emit('stage_done', { stage: 'art' });
    return { data: artResult, status: artError ? (artResult.status === 'partial' ? 'partial' : 'failed') : 'succeeded',
      errors: artError ? artIssues(artResult, artError) : [] };
  }

  async function storyboardStep({ scriptStage: { data: scriptStage }, actions, atlasStage },scope) {
    const plan = await runStoryboardStage({
      outline, scriptInput: scriptStage.script_input, script: scriptStage.script,
      actionInputs: scriptStage.action_inputs, actionResults: actions.data,
      directionSpec: scriptStage.direction_spec, shotConstraints, media: mediaFor(atlasStage.data),
    }, storyboardModel, {...stageOptions('storyboard'),
      reuseScenes:scope?.ws.storyboard_stage?.storyboard_results?.filter(r=>r.status==='ready' && !scope.target.scene_ids.includes(r.scene_id)),
      repairModels:options.autoRepair===false?null:{scriptModel,actionModel},scriptStage});
    return sceneResult(plan, plan.failed_scenes);
  }

  async function cameraStep({ plan, atlasStage },scope) {
    await emit('stage_start', { stage: 'media', label: '图集选图与裁剪' });
    const camera = await runCameraFallbackStage(plan.data.storyboard_sheet.shots, atlasStage.data, {
      ...stageOptions('camera'),projectRoot:scope?.ws.run_dir,previous:scope?.ws.camera_fallback_stage,
      onlyShotIds:scope?.target.shot_ids && new Set(scope.target.shot_ids),
      vision:guardedCameraVision(models,checkpoint,{checkBase:options.checkBase,restart:options.batch?.settings.restart}),
      cameraSource:'camera_fallback',
    });
    return visualResult(camera);
  }

  async function keyframeStep(state,scope) {
    const modern = Boolean(state.scriptStage.data.script.packages);
    const { shots, scenes } = state.plan.data.storyboard_sheet;
    const sceneAtlasStage = state.atlasStage.data;
    const artResult = state.artResult.data;
    const camera = state.camera.data;
    const media = mediaFor(sceneAtlasStage);
    const art = modern ? artResult : {
      visual_style: artResult?.visual_style || media.visual_style || outline?.direction?.visual_style,
      downstream_bindings: {
        character_images: media.character_images || {},
        prop_images: media.prop_images || {},
        ...artResult?.downstream_bindings,
        scene_views_by_location: sceneAtlasStage.bindings,
      },
    };
    const imageConfig = models.imageConfig || {};
    const frameModels = artResult ? models : {
      ...models,
      keyframeConfig: {
        ...models.keyframeConfig,
        apiKey: media.keyframe_api_key || models.keyframeConfig?.apiKey || imageConfig.keyframeApiKey,
        apiUrl: media.image_api_url || models.keyframeConfig?.apiUrl || imageConfig.imageApiUrl,
        model: media.image_model || models.keyframeConfig?.model || imageConfig.imageModel,
        textApiKey: media.text_api_key || models.keyframeConfig?.textApiKey || imageConfig.textApiKey,
        textApiUrl: media.text_api_url || models.keyframeConfig?.textApiUrl || imageConfig.textApiUrl,
        textModel: media.text_model || models.keyframeConfig?.textModel || imageConfig.textModel,
        visionModel: models.keyframeConfig?.visionModel || imageConfig.visionModel,
        visionApiUrl: models.keyframeConfig?.visionApiUrl || imageConfig.visionApiUrl,
        visionApiKey: models.keyframeConfig?.visionApiKey || imageConfig.visionApiKey,
      },
    };
    const keyframes = await runKeyframeStage(shots, art, camera, frameModels, {
      ...stageOptions('keyframe'), scenes, placement: media.keyframe_placement, cameraSource: 'camera_fallback',
      ...(scope && {previous:scope.ws.keyframe_stage,managedFrames:true,
        keyframeRoutes:scope.ws.storyboard_stage.keyframe_routes,atlasViews:sceneAtlasStage.view_versions,
        videoModes:{...scope.settings.transitions,...scope.settings.video.modes},
        repairRevisions:keyframeRepairRevisions(scope.settings.placement,shots),
        onlyShotIds:scope.target.shot_ids && new Set(scope.target.shot_ids)}),
    });
    if(keyframes.shot_attempts) {
      const results=keyframes.shot_attempts;
      return visualResult({...keyframes,results,all_ready:results.every(row=>row.status==='succeeded')});
    }
    return visualResult(keyframes);
  }

  async function publish(state) {
    const errors = [state.artResult, state.camera, state.keyframes].flatMap(result => result?.errors ?? []);
    const artError=options.batch && errors.length ? errors.map(e=>e.message).join('；')
      : state.artResult.errors.length ? artFailure(state.artResult.data) : null;
    const data = await publishStoryboard({
      scriptStage: state.plan.data.repaired?.scriptStage ?? state.scriptStage.data, atlasStage: state.atlasStage.data,
      actions: state.plan.data.repaired?.actions ?? state.actions.data,
      plan: state.plan.data, camera: state.camera?.data, keyframes: state.keyframes?.data,
      artResult: state.artResult.data, artError,
    }, runDir, emit,options.batch?.settings.transitions);
    return { data, status: data.visual_all_ready ? 'succeeded' : 'partial', errors };
  }

  try {
    if(saver) {
      const bound=checkpoint.read('input_fingerprint');
      if(bound!==fingerprint && (bound || !checkpoint.claim('input_fingerprint',null,fingerprint)))
        throw Error('工作流线程已绑定其他输入，请重新运行');
    }
    return {
      steps: {script:scriptStep, atlas:atlasStep, action:actionStep, art:artStep,
        storyboard:storyboardStep, camera:cameraStep, keyframe:keyframeStep, publish},
      options: {enableCamera,enableKeyframe,onEvent,onNodeResult:options.onNodeResult,
        saver,threadId,checkpoint,checkBase:options.checkBase},
    };
  } catch (error) {
    saver?.close();
    throw error;
  }
}

async function publishStoryboard({ scriptStage, atlasStage, actions, plan, artResult, artError = null, camera, keyframes: keyframe }, runDir, emit,transitions) {
  if(runDir && plan.repaired){
    // Export the same revision that was selected by the graph, including on resume.
    await saveJson(join(runDir,'02_script','script.json'),masterOf(scriptStage));
    for(const [key,packet] of Object.entries(scriptStage.script.packages))
      await saveJson(join(runDir,'02_script','delivery_packages',key+'.json'),packet);
    for(const [i,result] of plan.storyboard_results.entries()){
      if(!result.scene_recovery)continue;
      await saveJson(join(runDir,'03_actions',pad3(i)+'_input.json'),scriptStage.action_inputs[i]);
      await saveJson(join(runDir,'03_actions',pad3(i)+'_result.json'),actions[i]);
    }
  }
  const baseSheet = plan.storyboard_sheet;
  let sheet = baseSheet;
  let visualAllReady = !artError;
  const mediaResults = [];
  if (camera) {
    sheet = attachVisualResults(baseSheet, camera, keyframe,transitions);
    const keyframes = new Map((keyframe?.results || []).map(result => [result.shot_id, result]));
    for (const result of camera.results) {
      const frame = keyframes.get(result.shot_id) || null;
      mediaResults.push({ shot_id: result.shot_id, camera_setup: result, keyframe: frame });
      await emit('media_shot_done', { stage: 'media', shot_id: result.shot_id,
        camera_status: result.status, keyframe_status: frame?.status || 'disabled' });
    }
    visualAllReady = !artError && camera.all_ready && (!keyframe || keyframe.all_ready);
    if (runDir) await saveJson(join(runDir, '05_media_results.json'), mediaResults);
    await emit(visualAllReady ? 'stage_done' : 'stage_error', {
      stage: 'media', total_processed: mediaResults.length,
      ...(visualAllReady ? {} : { error: artError || [...camera.failed_shots, ...(keyframe?.failed_shots || [])]
        .map(shot => shot.shot_id + '：' + shot.issue).join('；') }),
    });
  }

  const markdown = renderStoryboardMarkdown(sheet);

  if (runDir) {
    await saveJson(join(runDir, '05_final_storyboard_sheet.json'), sheet);
    await writeFile(join(runDir, '05_final_storyboard_sheet.md'), markdown, 'utf8');
  }

  if (visualAllReady) await emit('workflow_complete', {
    total_scenes: sheet.meta.total_scenes,
    total_shots: sheet.meta.total_shots,
    estimated_total_duration_seconds: sheet.meta.estimated_total_duration_seconds,
  });

  return {
    script_input: scriptStage.script_input,
    outline_review: scriptStage.outline_review,
    fidelity_review: scriptStage.fidelity_review,
    direction_spec: scriptStage.direction_spec || null,
    atlas_stage: atlasStage,
    art_error: artError,
    scene_plan: scriptStage.scene_plan,
    script: scriptStage.script,
    action_inputs: scriptStage.action_inputs,
    action_results: actions,
    storyboard_inputs: plan.storyboard_inputs,
    storyboard_results: plan.storyboard_results,
    art_result: artResult,
    media_results: mediaResults,
    visual_all_ready: visualAllReady,
    base_storyboard_sheet: baseSheet,
    storyboard_sheet: sheet,
    storyboard_markdown: markdown,
  };
}

/**
 * 解析上游输入，生成标准 script_input 与可选 direction_spec
 */
export function resolveScriptStageInput(input, options = {}) {
  const outline = input?.draft_outline || input?.outline || null;
  let scriptInput;
  if (input?.script_input && typeof input.script_input === 'object') {
    scriptInput = structuredClone(input.script_input);
  } else if (typeof input?.script_outline === 'string') {
    scriptInput = {};
    for (const key of ['script_outline', 'characters', 'locations', 'locked_dialogue', 'target_duration_range']) {
      if (input[key] !== undefined) scriptInput[key] = structuredClone(input[key]);
    }
  } else {
    scriptInput = buildScriptInput(outline);
  }
  if (!scriptInput.logline) validateOutline(scriptInput);

  const directionSpec = options.directionSpec
    ?? input?.direction_spec
    ?? (scriptInput.schema_version===3 && scriptInput.creative_brief ? creativeDirection(scriptInput) : undefined)
    ?? (outline?.direction?.camera_feel?.label ? buildDirectionSpec(outline) : undefined);

  return { outline, scriptInput, directionSpec };
}

/**
 * 单独执行剧本阶段
 */
export async function runScriptStage(input, scriptModel, options = {}) {
  const startedAt = Date.now();
  const { runDir = null, onEvent = () => {}, checkpoint } = options;
  const { outline, scriptInput, directionSpec } = resolveScriptStageInput(input, options);
  if (scriptInput.logline) {
    const profiles={};
    if(options.sceneBindings && options.profileModel){
      for(const location of scriptInput.locations){
        if(location.visibility!=='on_screen'||!options.sceneBindings[location.id]?.length)continue;
        profiles[location.id]=await sceneProfile({location_id:location.id,atlas:{bindings:options.sceneBindings}},options.profileModel,checkpoint);
      }
    }
    const writer=Object.keys(profiles).length ? {...scriptModel,complete:args=>scriptModel.complete({...args,
      system:args.system+'\n下列是已选只读场景的可用空间资料。仅在确定可用的空间安排动作，不依赖未确认的设施或路径，保持原文与大纲。'+JSON.stringify(profiles)})} : scriptModel;
    return updated.scriptStage({script_input:scriptInput,direction_spec:directionSpec},writer,options);
  }
  const emit = async (type, payload = {}) => {
    await onEvent({ type, timestamp: new Date().toISOString(), ...payload });
  };

  if (runDir) {
    await mkdir(join(runDir, '02_script', 'scenes'), { recursive: true });
    if (outline) await saveJson(join(runDir, '01_outline.json'), outline);
    await saveJson(join(runDir, '01_script_input.json'), scriptInput);
    if (directionSpec) await saveJson(join(runDir, '01_direction_spec.json'), directionSpec);
  }

  await emit('stage_start', { stage: 'script', label: '剧本拆场与扩写（script_node_v1）' });
  let plannedScenes = [];
  const script = await createScript(scriptInput, scriptModel, {
    savedPlan: await checkpoint?.read('plan'),
    loadScene: index => checkpoint?.read('scene-' + pad3(index)),
    async onPlan(plans) {
      plannedScenes = plans;
      await checkpoint?.write('plan', plans);
      if (runDir) await saveJson(join(runDir, '02_script', 'scene_plan.json'), { scene_plan: plans });
      await emit('script_planned', {
        stage: 'script',
        total_scenes: plans.length,
        scene_ids: plans.map(p => p.id),
      });
    },
    async onScene(scene, index) {
      await checkpoint?.write('scene-' + pad3(index), scene);
      if (runDir) await saveJson(join(runDir, '02_script', 'scenes', pad3(index) + '.json'), scene);
      await emit('script_scene_done', {
        stage: 'script',
        scene_index: index + 1,
        total_scenes: plannedScenes.length,
        scene_id: scene.id,
        location: scene.location?.name,
      });
    },
  });
  if (runDir) await saveJson(join(runDir, '02_script', 'script.json'), script);
  const actionInputs = buildActionInputs(script);
  await emit('stage_done', {
    stage: 'script',
    total_scenes: script.scenes.length,
  });

  return {
    script_input: scriptInput,
    direction_spec: directionSpec || null,
    scene_plan: plannedScenes,
    script,
    action_inputs: actionInputs,
    duration_ms: Date.now() - startedAt,
  };
}

/**
 * 单独执行动作阶段
 */
export async function runActionStage(actionInputs, actionModel, options = {}) {
  const startedAt = Date.now();
  const { runDir = null, maxAttempts = 2, onEvent = () => {}, checkpoint } = options;
  if(actionInputs[0]?.sceneKey && (!Number.isInteger(maxAttempts) || maxAttempts<1))
    throw new NodeFailure('INVALID_INPUT','maxAttempts 必须是正整数');
  const emit = async (type, payload = {}) => {
    await onEvent({ type, timestamp: new Date().toISOString(), ...payload });
  };

  if (runDir) {
    await mkdir(join(runDir, '03_actions'), { recursive: true });
  }

  await emit('stage_start', {
    stage: 'action_sequence',
    label: actionInputs[0]?.sceneKey ? '动作序列 V3' : '动作单元拆解（action_sequence_node_v2）',
    total_scenes: actionInputs.length,
  });

  const actionResults = [];
  const failedScenes = [];
  async function prepare(index) {
    const actionInput = actionInputs[index];
    if (runDir) await saveJson(join(runDir, '03_actions', `${pad3(index)}_input.json`), actionInput);
    const sceneStart = Date.now();
    await emit('action_scene_start', {
      stage: 'action_sequence',
      scene_index: index + 1,
      total_scenes: actionInputs.length,
      scene_id: actionInput.scene.id,
    });

    const checkpointKey = 'scene-' + pad3(index);
    const candidate = options.reuseScenes?.find(s=>s.scene_id===actionInput.scene.id && s.status==='ready')
      ?? await checkpoint?.read(checkpointKey);
    const saved = candidate?.status==='ready' && candidate.scene_id===actionInput.scene.id ? candidate : null;
    return {actionInput,checkpointKey,sceneStart,saved};
  }

  async function generate(index,{actionInput}) {
    const executeAction = actionInput.sceneKey ? ()=>recoverInference({
      node:'action',scene_id:actionInput.scene.id,onEvent,
      corrections:options.autoRepair===false ? 0 : Math.min(2,maxAttempts-1),
      execute:feedback=>runAction(actionInput,correctedModel(actionModel,feedback),{maxAttempts:1}),
      validate:result=>result.error,
    }) : async()=> (await import('./compat/action/node.mjs')).createActionSequence(actionInput,actionModel,{maxAttempts});
    return executeAction()
      .catch(error => { throw annotateError(error, {scene_id:actionInput.scene.id}); });
  }

  async function record(index,{actionInput,sceneStart,checkpointKey,saved},actionRes) {
    const enrichedRes = saved ?? { ...actionRes, duration_ms: Date.now() - sceneStart };
    if (!saved && actionRes.status === 'ready') await checkpoint?.write(checkpointKey, enrichedRes);
    if (runDir) await saveJson(join(runDir, '03_actions', `${pad3(index)}_result.json`), enrichedRes);
    actionResults[index]=enrichedRes;

    if (actionRes.status !== 'ready') {
      const reason = `场次 ${actionInput.scene.id} 动作拆解未就绪（${actionRes.status}）：${(actionRes.issues || []).join('；')}`;
      failedScenes.push({ scene_id: actionInput.scene.id, status: actionRes.status, issues: actionRes.issues || [], reason,
        error: nodeIssue({status:actionRes.status, reason}, {scene_id:actionInput.scene.id, code:actionRes.error?.code}) });
      await emit('stage_error', { stage: 'action_sequence', scene_id: actionInput.scene.id, error: reason });
    } else {
      await emit('action_scene_done', {
        stage: 'action_sequence',
        scene_index: index + 1,
        total_scenes: actionInputs.length,
        scene_id: actionRes.scene_id,
        action_count: actionRes.action_sequence.length,
      });
    }
  }

  await scheduleScenes({name:'action',count:actionInputs.length,prepare,generate,record});
  const totalActions = actionResults.reduce((s, r) => s + (r.action_sequence?.length || 0), 0);
  await emit('stage_done', {
    stage: 'action_sequence',
    total_actions: totalActions,
    all_ready: failedScenes.length === 0,
  });

  return {
    action_inputs: actionInputs,
    action_results: actionResults,
    all_ready: failedScenes.length === 0,
    failed_scenes: failedScenes,
    duration_ms: Date.now() - startedAt,
  };
}

/**
 * 单独执行分镜阶段并汇总分镜表
 */
export async function runStoryboardStage(params, storyboardModel, options = {}) {
  const startedAt = Date.now();
  const {
    outline = null,
    scriptInput = null,
    script,
    actionInputs,
    actionResults,
    directionSpec = undefined,
    shotConstraints = undefined,
    media = {},
  } = params;
  const { runDir = null, maxAttempts = 2, onEvent = () => {}, checkpoint } = options;
  if (!Array.isArray(script?.scenes) || !script.scenes.length || !Array.isArray(actionInputs) || !Array.isArray(actionResults)
      || script.scenes.length !== actionInputs.length || actionInputs.length !== actionResults.length) {
    throw new NodeFailure('UPSTREAM_MISSING', '分镜需要对应的剧本场次、动作输入和动作结果，请检查上游场次数量');
  }
  for (const [index, scene] of script.scenes.entries()) {
    if (!scene?.id || actionInputs[index]?.scene?.id !== scene.id || actionResults[index]?.scene_id !== scene.id) {
      throw new NodeFailure('INVALID_INPUT', `第 ${index + 1} 场的剧本和动作序列场次不一致，请检查上游场次顺序`);
    }
  }
  const legacy = script.packages ? null : await import('./compat/storyboard/node.mjs');
  const emit = async (type, payload = {}) => {
    await onEvent({ type, timestamp: new Date().toISOString(), ...payload });
  };

  if (runDir) {
    await mkdir(join(runDir, '04_storyboard'), { recursive: true });
  }

  await emit('stage_start', {
    stage: 'storyboard',
    label: script.packages ? '分镜 V2' : '分镜与运镜规划（storyboard_node_v1）',
    total_scenes: actionInputs.length,
  });

  let repaired;
  const storyboardInputs = [];
  const storyboardResults = [];
  const failedScenes = [];

  async function prepare(index) {
    const actionInput = actionInputs[index];
    const actionRes = actionResults[index];
    const hasViewsByLoc = media.scene_views_by_location
      && typeof media.scene_views_by_location === 'object'
      && Object.keys(media.scene_views_by_location).length > 0;
    const sbExtra = {};
    if (shotConstraints !== undefined) sbExtra.shotConstraints = shotConstraints;
    if (directionSpec !== undefined) sbExtra.directionSpec = directionSpec;
    if (hasViewsByLoc) sbExtra.sceneViewsByLocation = media.scene_views_by_location;

    const sbInput = script.packages
      ? updated.storyboardInput(script.scenes[index], script, actionRes, directionSpec, media)
      : legacy.buildStoryboardInput(
      actionInput,
      actionRes,
      Object.keys(sbExtra).length ? sbExtra : undefined,
    );
    if (!script.packages) applyAtlasLayout(sbInput, media);
    if (!hasViewsByLoc && Array.isArray(media.scene_views) && media.scene_views.length === 4) {
      sbInput.scene_views = media.scene_views.map(({ id, angle, adjacent_view_ids }) =>
        adjacent_view_ids === undefined ? { id, angle } : { id, angle, adjacent_view_ids });
    }
    storyboardInputs[index]=sbInput;

    if (runDir) await saveJson(join(runDir, '04_storyboard', `${pad3(index)}_input.json`), sbInput);
    const sceneStart = Date.now();
    await emit('storyboard_scene_start', {
      stage: 'storyboard',
      scene_index: index + 1,
      total_scenes: actionInputs.length,
      scene_id: actionInput.scene.id,
    });

    const checkpointKey = 'scene-' + pad3(index);
    const candidate = await checkpoint?.read(checkpointKey);
    const saved = options.reuseScenes?.find(s=>s.scene_id===sbInput.scene_id && s.status==='ready')
      ?? (candidate?.status === 'ready' && candidate.scene_id === sbInput.scene_id
      && (script.packages ? candidate.draft && replayStoryboard(sbInput,candidate.draft).status==='ready'
        : !legacy.check(sbInput, candidate).length) ? candidate : null);
    return {actionInput,sbInput,sceneStart,checkpointKey,saved};
  }

  async function generate(index,{actionInput,sbInput}) {
    return (script.packages ? updated.storyboardStage(sbInput,storyboardModel,maxAttempts,
      runDir && join(runDir,'04_storyboard','traces',pad3(index)+'-'+Date.now()),onEvent) : legacy.createStoryboard(sbInput, storyboardModel, {
      maxAttempts,
      onProgress: event => emit('storyboard_model_progress', { stage: 'storyboard', scene_id: sbInput.scene_id, ...event }),
      onAttempt: event => emit('storyboard_attempt', { stage: 'storyboard', scene_id: sbInput.scene_id, ...event }),
    })).catch(error => { throw annotateError(error, {scene_id:actionInput.scene.id}); });
  }

  async function repair(index,{sbInput},failure) {
    // 增量图可能只派发一个场次。剧本母版仍按全剧索引访问，动作和分镜按本次派发顺序记录。
    const stage=repaired?.scriptStage??options.scriptStage;
    const candidate=await recoverScene({stage,index:options.repairIndex??index,input:sbInput,failure,checkpoint,
      models:{...options.repairModels,storyboardModel},onEvent,
      dir:runDir&&join(runDir,'04_storyboard','recovery',sbInput.scene_id)});
    if(!candidate)return failure;
    if(!candidate.result)return {...failure,scene_recovery:candidate.report,issues:[...failure.issues,candidate.report.reason]};
    const actions=(repaired?.actions??actionResults).slice();
    actions[index]=candidate.action;
    repaired={scriptStage:candidate.stage,actions};
    storyboardInputs[index]=candidate.input;
    return {...candidate.result,scene_recovery:candidate.report};
  }

  async function record(index,{actionInput,sceneStart,checkpointKey,saved},sbRes) {
    const recovered=!saved && sbRes.scene_recovery?.status==='ready';
    const enrichedRes = saved ?? {
      ...sbRes,
      scene_id: actionInput.scene.id,
      duration_ms: Date.now() - sceneStart,
    };
    if (!saved && !recovered && sbRes.status === 'ready') await checkpoint?.write(checkpointKey, enrichedRes);
    if (runDir && recovered) await saveJson(join(runDir,'04_storyboard',pad3(index)+'_input.json'),storyboardInputs[index]);
    if (runDir) await saveJson(join(runDir, '04_storyboard', `${pad3(index)}_result.json`), enrichedRes);
    storyboardResults[index]=enrichedRes;

    if (sbRes.status !== 'ready') {
      const reason = `场次 ${actionInput.scene.id} 分镜规划未就绪（${sbRes.status}）：${(sbRes.issues || []).join('；')}`;
      failedScenes.push({ scene_id: actionInput.scene.id, status: sbRes.status, issues: sbRes.issues || [], reason,
        error: nodeIssue({status:sbRes.status, reason}, {scene_id:actionInput.scene.id, code:sbRes.error?.code}) });
      await emit('stage_error', { stage: 'storyboard', scene_id: actionInput.scene.id, error: reason });
    } else {
      await emit('storyboard_scene_done', {
        stage: 'storyboard',
        scene_index: index + 1,
        total_scenes: actionInputs.length,
        scene_id: actionInput.scene.id,
        shot_count: sbRes.shots.length,
      });
    }
  }

  const allowRepair=script.packages && options.autoRepair!==false && options.repairModels && options.scriptStage;
  await scheduleScenes({name:'storyboard',count:actionInputs.length,prepare,generate,repair:allowRepair?repair:null,record});
  const allReady = failedScenes.length === 0;
  let sheet = null;
  let markdown = '';
  if (allReady) {
    sheet = assembleStoryboardSheet({
      outline,
      script_outline: scriptInput?.script_outline || script.script_outline,
      script:repaired && options.repairIndex!=null
        ? {...script,scenes:[repaired.scriptStage.script.scenes[options.repairIndex]]}
        : repaired?.scriptStage.script??script,
      action_results: repaired?.actions??actionResults,
      storyboard_results: storyboardResults,
      media_results: [],
      scene_layout_by_location: media.scene_layout_by_location,
    });
    markdown = renderStoryboardMarkdown(sheet);
    if (runDir) {
      await saveJson(join(runDir, '05_final_storyboard_sheet.json'), sheet);
      await writeFile(join(runDir, '05_final_storyboard_sheet.md'), markdown, 'utf8');
    }
  }

  await emit(allReady ? 'stage_done' : 'stage_error', {
    stage: 'storyboard',
    total_shots: storyboardResults.reduce((s, r) => s + (r.shots?.length || 0), 0),
    all_ready: allReady,
    ...(!allReady && { error: failedScenes.map(scene => scene.reason).join('；') }),
  });

  return {
    ...(allReady && repaired && {repaired}),
    storyboard_inputs: storyboardInputs,
    storyboard_results: storyboardResults,
    all_ready: allReady,
    failed_scenes: failedScenes,
    storyboard_sheet: sheet,
    storyboard_markdown: markdown,
    duration_ms: Date.now() - startedAt,
  };
}
