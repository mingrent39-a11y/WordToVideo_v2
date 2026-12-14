import * as updated from './updated-nodes.mjs';
import {runAction} from '../action_sequence_node_v3/node.mjs';
import {buildDownstreamPackages} from '../outline_node_v2/node.mjs';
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
} from '../outline_node_v1/node.mjs';
import {
  buildActionInputs,
  createScript,
  validateOutline,
} from '../script_node_v1/node.mjs';
import { createActionSequence } from '../action_sequence_node_v2/node.mjs';
import {
  buildStoryboardInput,
  createStoryboard,
} from '../storyboard_node_v1/node.mjs';
import { check as checkStoryboard } from '../storyboard_node_v1/check.mjs';
import { artFailure, runArtStage, matchSceneAtlas, atlasMedia, runCameraFallbackStage, attachVisualResults, runKeyframeStage } from './visual-stages.mjs';
import { ATLAS_STYLES } from '../scene_atlas_v1/node.mjs';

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
  if (m.visual_style?.label) lines.push(`- **画面风格**：${m.visual_style.label}（${m.visual_style.details || ''}）`);
  if (m.camera_feel?.label) lines.push(`- **镜头感**：${m.camera_feel.label}（${m.camera_feel.details || ''}）`);
  if (m.target_duration_range) {
    lines.push(`- **目标时长范围**：约 ${m.target_duration_range.min_sec}~${m.target_duration_range.max_sec} 秒`);
  }
  lines.push(`- **分镜统计**：共 ${m.total_scenes} 场 / ${m.total_shots} 个镜头 / 估算总时长 ${m.estimated_total_duration_seconds} 秒`);
  lines.push('');

  const esc = s => String(s ?? '').replaceAll('|', '\\|').replaceAll('\n', '<br>');

  for (const scene of sheet.scenes) {
    lines.push(`## 第 ${scene.scene_index} 场：${scene.scene_id} · ${scene.location.name}（${scene.shot_count} 镜 / ${scene.duration_seconds}s）`);
    lines.push('');
    lines.push(`> **空间说明**：${scene.spatial_context || '无'}`);
    lines.push(`> **本场剧本**：${scene.script}`);
    lines.push('');
    lines.push('| 镜号 | 时长 | 景别与开场机位 | 构图与首帧布局 | 运镜 | 动作时间轴与道具 | 出场人物 | 分组切点理由 |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const shot of scene.shots) {
      const cam = `${shot.opening_camera.shot_size}；${shot.opening_camera.angle || shot.opening_camera.reference_view_id}`;
      const comp = [shot.opening_camera.empty_composition ?? shot.opening_camera.composition?.description ?? shot.opening_camera.composition, shot.first_frame?.content || shot.first_frame?.frame_layout || shot.first_frame?.scene_layout].filter(Boolean).join(' / ');
      const actions = shot.action_sequence
        .map(a => {
          const dlg = a.speaker && a.line ? ` [${a.speaker}: "${a.line}"]` : '';
          return `[${a.start_seconds}-${a.end_seconds}s] ${a.action}${dlg}${a.props ? `（道具：${a.props}）` : ''}`;
        })
        .join('<br>');
      const chars = shot.characters.map(c => `${c.id}${c.appearance ? `(${c.appearance})` : ''}`).join('、') || '空镜';
      lines.push(
        `| ${esc(shot.shot_id)} | ${shot.duration_seconds}s | ${esc(cam)} | ${esc(comp)} | ${esc(shot.camera_movement)} | ${esc(actions)} | ${esc(chars)} | ${esc(shot.grouping_reason)} |`,
      );
    }
    lines.push('');
  }
  return lines.join('\n');
}

/**
 * 端到端执行下游流水线：
 * script_outline → script_node_v1 → action_sequence_node_v2 → storyboard_node_v1 → (可选) camera_fallback / keyframe
 */
export async function runDownstreamPipeline(input, models, options = {}) {
  const {
    runDir = null,
    shotConstraints = undefined,
    maxAttempts = 2,
    media: mediaOptions = {},
    onEvent = () => {},
  } = options;

  const { scriptModel, actionModel, storyboardModel } = typeof models.complete === 'function'
    ? { scriptModel: models, actionModel: models, storyboardModel: models } : models;

  const outline = input?.draft_outline || input?.outline || null;
  const emit = (type,payload={}) => onEvent({type,timestamp:new Date().toISOString(),...payload});
  const {script_input:scriptInput, direction_spec:directionSpec, script, scene_plan:plannedScenes,
    action_inputs:actionInputs} = await runScriptStage(input,scriptModel,options);
  const modern = Boolean(script.packages);
  if(runDir && outline) await saveJson(join(runDir,'01_outline.json'),outline);
  const enableKeyframe = Boolean(mediaOptions.enable_keyframe);
  // 兼容旧开关，所有机位都从图集中本地取景。
  const enableCamera = Boolean(mediaOptions.enable_camera_setup || enableKeyframe);
  const useAtlas = modern || mediaOptions.enable_scene_atlas || mediaOptions.enable_art_assets || enableCamera;
  const sceneEvents = { runDir, logContext: options.logContext, onEvent: ({ type, ...event }) => emit(type, event) };
  const sceneAtlasStage = useAtlas ? await matchSceneAtlas({
    outline, sceneInput: script.packages?.scene_input, locations: input.art_input?.locations, scenes: script.scenes,
  }, {
    style: mediaOptions.scene_atlas_style ?? input?.scene_atlas?.style ?? 'auto',
    allowAnyStyle: Boolean(mediaOptions.scene_atlas_allow_any_style ?? input?.scene_atlas?.allow_any_style),
    variant: mediaOptions.scene_atlas_variant ?? input?.scene_atlas?.variant,
    atlasByLocation: mediaOptions.scene_atlas_by_location ?? input?.scene_atlas?.atlas_by_location,
    ...sceneEvents,
  }) : null;
  if (sceneAtlasStage && !sceneAtlasStage.all_ready) {
    const error = sceneAtlasStage.errors.join('；');
    await emit('stage_error', { stage: 'scene_atlas', error });
    throw new Error(error);
  }

  const actions = await runActionStage(actionInputs,actionModel,{runDir,onEvent,maxAttempts});
  if (!actions.all_ready) throw Error(actions.failed_scenes.map(f=>f.reason).join('；'));
  const actionResults = actions.action_results;

  async function generateArt() {
    if (!mediaOptions.enable_art_assets && !(modern && enableKeyframe)) return null;
    await emit('stage_start', { stage: 'art', label: '生成人物与道具参考图' });
    const artInput = script.packages?.art_input || input.art_input || (outline && buildArtInput(outline));
    if (!artInput) throw new Error('生成美术资产需要定稿大纲或 art_input');
    const result = await runArtStage(artInput, models, { runDir, onEvent, scenes: script.scenes });
    if (result.all_ready) await emit('stage_done', { stage: 'art' });
    return result;
  }

  let media = mediaOptions;
  if (sceneAtlasStage) {
    const atlasVisualStyle = sceneAtlasStage.styles_used
      .map(id => ATLAS_STYLES[id]?.prompt)
      .filter(Boolean)
      .join('；');
    media = {
      ...media,
      ...atlasMedia(sceneAtlasStage),
      ...(media.visual_style || !atlasVisualStyle ? {} : { visual_style: atlasVisualStyle }),
    };
  }

  const runOptions = {
    runDir, onEvent, vision: models.cameraVision, placement: media.keyframe_placement,
    logContext: options.logContext, cameraSource: 'camera_fallback',
  };
  async function planShots() {
    const plan = await runStoryboardStage({outline,scriptInput,script,actionInputs,actionResults,
      directionSpec,shotConstraints,media},storyboardModel,{runDir,onEvent,maxAttempts});
    if (!plan.all_ready) throw Error(plan.failed_scenes.map(f=>f.reason).join('；'));
    const {storyboard_inputs:storyboardInputs,storyboard_results:storyboardResults,storyboard_sheet:baseSheet}=plan;
    let camera = null;
    if (enableCamera) {
      await emit('stage_start', { stage: 'media', label: '图集选图与裁剪' });
      camera = await runCameraFallbackStage(baseSheet.shots, sceneAtlasStage, runOptions);
    }
    return { storyboardInputs, storyboardResults, baseSheet, camera };
  }

  // 两支都收尾后才结束任务，避免失败重试与仍在写文件的旧任务冲突。
  const [planning, artwork] = await Promise.allSettled([planShots(), generateArt()]);
  const artResult = artwork.status === 'fulfilled' ? artwork.value
    : { status: 'failed', all_ready: false, issue: artwork.reason?.message || String(artwork.reason) };
  const artError = artResult && !artResult.all_ready ? artFailure(artResult) : null;
  if (artError) await emit('stage_error', { stage: 'art', error: artError });
  if (planning.status === 'rejected') throw planning.reason;
  const { storyboardInputs, storyboardResults, baseSheet, camera } = planning.value;
  let sheet = baseSheet;
  let visualAllReady = !artError;
  const mediaResults = [];
  if (enableCamera) {
    const { shots, scenes } = baseSheet;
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
    const keyframe = enableKeyframe && !artError
      ? await runKeyframeStage(shots, art, camera, frameModels, { ...runOptions, scenes }) : null;
    sheet = attachVisualResults(baseSheet, camera, keyframe);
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
    script_input: scriptInput,
    direction_spec: directionSpec || null,
    atlas_stage: sceneAtlasStage,
    art_error: artError,
    scene_plan: plannedScenes,
    script,
    action_inputs: actionInputs,
    action_results: actionResults,
    storyboard_inputs: storyboardInputs,
    storyboard_results: storyboardResults,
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
    ?? (outline?.direction?.camera_feel?.label ? buildDirectionSpec(outline) : undefined);

  return { outline, scriptInput, directionSpec };
}

/**
 * 单独执行：剧本 node（script_node_v1）
 */
export async function runScriptStage(input, scriptModel, options = {}) {
  const startedAt = Date.now();
  const { runDir = null, onEvent = () => {}, checkpoint } = options;
  const { outline, scriptInput, directionSpec } = resolveScriptStageInput(input, options);
  if (scriptInput.logline) return updated.scriptStage({script_input:scriptInput,direction_spec:directionSpec},scriptModel,options);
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
 * 单独执行：Action node（action_sequence_node_v2）
 */
export async function runActionStage(actionInputs, actionModel, options = {}) {
  const startedAt = Date.now();
  const { runDir = null, maxAttempts = 2, onEvent = () => {}, checkpoint } = options;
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
  for (const [index, actionInput] of actionInputs.entries()) {
    if (runDir) await saveJson(join(runDir, '03_actions', `${pad3(index)}_input.json`), actionInput);
    const sceneStart = Date.now();
    await emit('action_scene_start', {
      stage: 'action_sequence',
      scene_index: index + 1,
      total_scenes: actionInputs.length,
      scene_id: actionInput.scene.id,
    });

    const checkpointKey = 'scene-' + pad3(index);
    const saved = await checkpoint?.read(checkpointKey);
    const actionRes = saved ?? await (actionInput.sceneKey ? runAction : createActionSequence)(actionInput, actionModel, { maxAttempts });
    const enrichedRes = saved ?? { ...actionRes, duration_ms: Date.now() - sceneStart };
    if (!saved && actionRes.status === 'ready') await checkpoint?.write(checkpointKey, enrichedRes);
    if (runDir) await saveJson(join(runDir, '03_actions', `${pad3(index)}_result.json`), enrichedRes);
    actionResults.push(enrichedRes);

    if (actionRes.status !== 'ready') {
      const reason = `场次 ${actionInput.scene.id} 动作拆解未就绪（${actionRes.status}）：${(actionRes.issues || []).join('；')}`;
      failedScenes.push({ scene_id: actionInput.scene.id, status: actionRes.status, issues: actionRes.issues || [], reason });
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
 * 单独执行：分镜 node（storyboard_node_v1）并汇总分镜表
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
    throw new Error('分镜需要对应的剧本场次、动作输入和动作结果，请检查上游场次数量');
  }
  for (const [index, scene] of script.scenes.entries()) {
    if (!scene?.id || actionInputs[index]?.scene?.id !== scene.id || actionResults[index]?.scene_id !== scene.id) {
      throw new Error(`第 ${index + 1} 场的剧本和动作序列场次不一致，请检查上游场次顺序`);
    }
  }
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

  const storyboardInputs = [];
  const storyboardResults = [];
  const failedScenes = [];

  for (const [index, actionInput] of actionInputs.entries()) {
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
      : buildStoryboardInput(
      actionInput,
      actionRes,
      Object.keys(sbExtra).length ? sbExtra : undefined,
    );
    if (!script.packages) applyAtlasLayout(sbInput, media);
    if (!hasViewsByLoc && Array.isArray(media.scene_views) && media.scene_views.length === 4) {
      sbInput.scene_views = media.scene_views.map(({ id, angle, adjacent_view_ids }) =>
        adjacent_view_ids === undefined ? { id, angle } : { id, angle, adjacent_view_ids });
    }
    storyboardInputs.push(sbInput);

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
    const saved = candidate?.status === 'ready' && candidate.scene_id === sbInput.scene_id
      && (script.packages ? candidate.draft && replayStoryboard(sbInput,candidate.draft).status==='ready'
        : !checkStoryboard(sbInput, candidate).length) ? candidate : null;
    const sbRes = saved ?? (script.packages ? await updated.storyboardStage(sbInput,storyboardModel,maxAttempts) : await createStoryboard(sbInput, storyboardModel, {
      maxAttempts,
      onProgress: event => emit('storyboard_model_progress', { stage: 'storyboard', scene_id: sbInput.scene_id, ...event }),
      onAttempt: event => emit('storyboard_attempt', { stage: 'storyboard', scene_id: sbInput.scene_id, ...event }),
    }));
    const enrichedRes = saved ?? {
      ...sbRes,
      scene_id: actionInput.scene.id,
      duration_ms: Date.now() - sceneStart,
    };
    if (!saved && sbRes.status === 'ready') await checkpoint?.write(checkpointKey, enrichedRes);
    if (runDir) await saveJson(join(runDir, '04_storyboard', `${pad3(index)}_result.json`), enrichedRes);
    storyboardResults.push(enrichedRes);

    if (sbRes.status !== 'ready') {
      const reason = `场次 ${actionInput.scene.id} 分镜规划未就绪（${sbRes.status}）：${(sbRes.issues || []).join('；')}`;
      failedScenes.push({ scene_id: actionInput.scene.id, status: sbRes.status, issues: sbRes.issues || [], reason });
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

  const allReady = failedScenes.length === 0;
  let sheet = null;
  let markdown = '';
  if (allReady) {
    sheet = assembleStoryboardSheet({
      outline,
      script_outline: scriptInput?.script_outline || script.script_outline,
      script,
      action_results: actionResults,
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
    storyboard_inputs: storyboardInputs,
    storyboard_results: storyboardResults,
    all_ready: allReady,
    failed_scenes: failedScenes,
    storyboard_sheet: sheet,
    storyboard_markdown: markdown,
    duration_ms: Date.now() - startedAt,
  };
}
