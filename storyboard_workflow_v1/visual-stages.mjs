import {executeFrameBatch, executeFrameRoute} from './keyframe-graph.mjs';
import {frameQualityPolicy,frameQualityLoop,renderCandidate} from './keyframe-quality.mjs';
import {scheduleCameraShots} from './unit-graph.mjs';
import {artScheduler} from './art-graph.mjs';
import {guardedArtPlanner} from './state/model-calls.mjs';
import {atlasImageHashes} from './state/atlas.mjs';
import { nodeIssue } from '../shared/node-issue.mjs';
import {renderFrameConstraints} from '../shared/scene-guards.mjs';
import {dualContext} from '../keyframe_node_v1/dual-reference.mjs';
import {routeCCrop, motionContext} from '../keyframe_node_v1/route-c.mjs';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {runSceneAtlas} from '../scene_atlas_node_v2/node.mjs';
import {ADJACENT_DIRECTIONS} from '../scene_atlas_node_v2/library/types.mjs';
import {runCameraSetup,widenCameraCrop} from '../camera_setup_node_v2/node.mjs';
import {recoverInference} from './graph-recovery.mjs';
import {cleanIssueMessage} from '../shared/agent-error-log.mjs';
import { createHash } from 'node:crypto';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { createArtAssets } from '../art_asset_node_v1/node.mjs';
import { createCameraFallback, loadCameraFraming } from '../camera_setup_node_v2/fallback/node.mjs';
import { inferSeatTargets, seatCameraFraming } from '../camera_setup_node_v2/fallback/seat-framing.mjs';
import { deliveredFrame, frameFields, framedFirstFrame } from '../keyframe_node_v1/handoff.mjs';
import { createKeyframe } from '../keyframe_node_v1/node.mjs';
import { resolveSceneAtlas } from '../scene_atlas_node_v2/library/node.mjs';
import { atlasSceneType } from '../scene_atlas_node_v2/library/types.mjs';
import { resolveSceneFrameState } from './scene-frame-state.mjs';
import { imageRequestSize, isGptImage2Model } from '../shared/seedream.mjs';
import { createImageRateGate } from '../shared/image-rate.mjs';
import { recordWorkflowNodeIssues } from '../shared/agent-error-log.mjs';

async function record(dir, name, value) {
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, name + '.json'), JSON.stringify(value, null, 2) + '\n');
}

const DEFAULT_KEYFRAME_CONCURRENCY = (() => {
  const value = Number(process.env.KEYFRAME_CONCURRENCY);
  return Number.isSafeInteger(value) && value > 0 ? value : 3;
})();

/**
 * 场景图集解析并绑定已有四视图。
 */
export async function runSceneAtlasStage(locations, {
  style = 'auto',
  allowAnyStyle = false,
  variant = undefined,
  atlasByLocation = undefined,
  runDir = null,
  onEvent = () => {},
} = {}) {
  const started = Date.now();
  const resolution = await resolveSceneAtlas(locations, { style, allowAnyStyle, variant, atlasByLocation });
  const dir = runDir && join(runDir, '01_scene_atlas');
  await record(dir, 'atlas_resolution', {
    status: resolution.status,
    style_requested: resolution.style_requested,
    styles_used: resolution.styles_used,
    matched: resolution.matched,
    unmatched: resolution.unmatched,
  });
  await onEvent({
    type: 'scene_atlas_done',
    stage: 'scene_atlas',
    status: resolution.status,
    matched_locations: resolution.matched,
    unmatched_locations: resolution.unmatched,
  });
  return { ...resolution, duration_ms: Date.now() - started };
}

export async function matchSceneAtlas({ sceneInput, outline, locations: artLocations, scenes }, {
  style, allowAnyStyle, variant, atlasByLocation, atlasDir, runDir, logContext, onEvent = () => {},
} = {}) {
  if (sceneInput) {
    const input = structuredClone(sceneInput);
    if (style && style !== 'auto') input.visual_style.style_id = style;
    const outputDir = join(runDir || tmpdir(),'01_scene_atlas',randomUUID());
    const result = await runSceneAtlas(input,{overrides:atlasByLocation ?? {},outputDir,atlasDir});
    const matched = [], unmatched = [], bindings = {};
    for (const selection of result.selections) {
      (selection.atlas_id ? matched : unmatched).push({...selection,location_id:selection.id});
    }
    for (const {id,views} of result.scene?.locations ?? []) {
      bindings[id] = Object.entries(views).map(([dir,view])=>({
        id:id+'-'+dir, angle:view.description, image:join(outputDir,view.image),
        adjacent_view_ids:ADJACENT_DIRECTIONS[dir].map(side=>id+'-'+side),
      }));
    }
    const status = unmatched.length ? 'needs_input' : 'ready';
    await onEvent({type:'scene_atlas_done',stage:'scene_atlas',status,matched_locations:matched,unmatched_locations:unmatched});
    const issues = unmatched.map(place => nodeIssue(place.message??'请为「'+place.name+'」补选场景图集',
      {code:'USER_INPUT_REQUIRED', location_id:place.location_id}));
    return {node_id:'scene_atlas_node_v2',input:{...input,style,atlasByLocation},bindings,matched,unmatched,
      all_ready:!unmatched.length,status,styles_used:[input.visual_style.style_id],
      sceneFile:result.scene && join(outputDir,'scene.json'),scene:result.scene,
      issues,errors:issues.map(issue=>issue.message)};
  }
  const outlineLocations = outline?.locations?.items ?? (Array.isArray(outline?.locations) ? outline.locations : []);
  const declared = new Map(outlineLocations.map(place => [place.id, place]));
  for (const place of artLocations ?? []) {
    declared.set(place.id, { ...declared.get(place.id), ...place });
  }
  const active = scenes
    ? [...new Map(scenes.filter(scene => scene.location?.id).map(scene => [scene.location.id, scene.location])).values()]
    : [...declared.values()];
  const issues = (scenes ?? []).filter(scene => !scene.location?.id)
    .map(scene => nodeIssue(`场次 ${scene.id} 缺少地点，无法绑定场景图集。`,
      {code:'UPSTREAM_MISSING', scene_id:scene.id}));
  const locations = active.map(place => {
    const hint = { ...place, ...declared.get(place.id) };
    return { location_id: place.id, name: place.name, type: atlasSceneType(hint) };
  });
  const atlasOptions = { style, allowAnyStyle, variant, atlasByLocation };
  const atlas = await runSceneAtlasStage(locations, { ...atlasOptions, runDir, onEvent });
  if (!locations.length) issues.push(nodeIssue('请先完成剧本，确定实际出镜地点。', {code:'UPSTREAM_MISSING'}));
  for (const place of atlas.unmatched) {
    issues.push(nodeIssue('地点「' + (place.name || place.location_id) + '」缺少可用的场景图集，请选择已入库的四视图。',
      {code:'USER_INPUT_REQUIRED', location_id:place.location_id}));
  }
  const errors = issues.map(issue => issue.message);
  const result = { ...atlas, issues, input: { locations, ...atlasOptions }, errors, all_ready: !errors.length && atlas.status === 'ready' };
  if (errors.length) recordWorkflowNodeIssues('scene_atlas', '匹配出镜地点', { status:'needs_input', errors }, logContext);
  return result;
}

// 固定布景直接来自所选图集的四视角说明，不再推算尺寸、朝向或物件位置。
export function atlasMedia(atlas) {
  return {
    scene_views_by_location: atlas.bindings,
    scene_hashes_by_location: Object.fromEntries(Object.keys(atlas.bindings).map(id=>[id,atlasImageHashes(atlas,id)])),
    scene_layout_by_location: Object.fromEntries(Object.entries(atlas.bindings)
      .map(([id, views]) => [id, views.map(view => view.angle).join('；')])),
  };
}

export async function runArtStage(artInput, models, {
  runDir, checkpoint, scenes, onEvent = () => {}, targetAsset, previousPlan, outputDir,
  plannerCheckpoint=checkpoint, checkBase, restart,
} = {}) {
  const started = Date.now();
  const dir = outputDir ?? (runDir && join(runDir, '05_media', 'art'));
  const active = new Set(scenes?.map(scene => scene.location?.id).filter(Boolean));
  const payload = artInput.visual_style?.style_id && !artInput.locations ? {art_input:artInput} : { art_input: {
    ...artInput,
    ...(scenes && {
      locations: artInput.locations?.filter(place => active.has(place.id)),
      props: artInput.props?.filter(prop => !prop.location_id || active.has(prop.location_id)),
    }),
  } };
  await record(dir, 'input', payload);
  const result = await (models.artAssetsFn || createArtAssets)(payload, {
    ...models.artConfig, artScheduler, outputDir: dir, checkpoint, targetAsset, previousPlan, resumePartial: Boolean(dir), onProgress: onEvent,
    guardPlanner:(planner,version)=>guardedArtPlanner(planner,version,plannerCheckpoint,{checkBase,restart}),
  });
  return { ...result, all_ready: result.status === 'succeeded', duration_ms: Date.now() - started };
}

async function runShotStage(stage, shots, runShot, {
  runDir, onEvent = () => {}, previous, checkpoint, dependencies, rerun, repairRevisions, placementRevisions, onlyShotId, onlyShotIds,
  continuousRefs, concurrency, logContext, routeC = false, keyframeRoutes = {}, managedFrames = false,
} = {}) {
  const started = Date.now();
  const dir = runDir && join(runDir, '05_media', stage);
  const saved = new Map((previous?.results || []).map(result => [result.shot_id, result]));
  const targetIds = onlyShotIds ?? (onlyShotId ? new Set([onlyShotId]) : null);
  const targeted = id => Boolean(targetIds?.has(id));
  // 场次状态按场共享，失败只记一条，避免同场每镜重复写入。
  const loggedSceneStates = new Set();
  const prepareShot = (shot, index, predecessor) => {
    const prior = saved.get(shot.shot_id);
    const checkpointKey = 'shot-' + index;
    const forced = targeted(shot.shot_id) || rerun?.has(shot.shot_id);
    // 用户点名重画时，旧检查点只能用于普通断点续跑。
    const canReuse = async candidate => {
      if (candidate?.status !== 'succeeded' || candidate.shot_id !== shot.shot_id) return false;
      const path = stage === 'keyframe' ? deliveredFrame(candidate, shot.shot_id) : candidate.camera_base_image;
      if (!path) return false;
      if (stage === 'keyframe' && (candidate.requested_route ?? 'auto') !== (keyframeRoutes[shot.shot_id] ?? 'auto')) return false;
      if (managedFrames && !rerun && stage === 'keyframe' && (candidate.placement_revision !== placementRevisions?.[shot.shot_id] ||
          repairRevisions?.[shot.shot_id] && candidate.repair_revision !== repairRevisions[shot.shot_id])) return false;
      if (candidate.quality_review?.previous_shot_id && !continuousRefs?.has(shot.shot_id)) return false;
      if (continuousRefs?.has(shot.shot_id)) {
        const previousImage = deliveredFrame(predecessor, continuousRefs.get(shot.shot_id));
        if (Boolean(candidate.route_c_enabled) !== cropRequested(keyframeRoutes[shot.shot_id], routeC)) return false;
        if (!previousImage || candidate.continuity_reference_image !== previousImage) return false;
      }
      return stat(path).then(file => file.isFile() && file.size > 0, () => false);
    };
    const lookup = async () => {
      if (forced) return;
      const stored = await checkpoint?.read(checkpointKey);
      if (await canReuse(stored)) return stored;
      if (await canReuse(prior)) return prior;
    };
    const generate = async () => {
      let result;
      await onEvent({ type: 'visual_shot_start', stage, shot_id: shot.shot_id });
      try {
        result = await runShot(shot, dir, predecessor, prior);
      } catch (error) {
        result = { status: 'failed', issue: error.message, code: error.code, stage: error.stage,
          error: nodeIssue(error, {shot_id:shot.shot_id,scene_id:shot.scene_id}) };
      }
      if (result.status !== 'succeeded' && !result.agent_logged) {
        if (result.stage === 'scene_state') {
          const sceneKey = result.scene_id || shot.scene_id;
          if (!loggedSceneStates.has(sceneKey)) {
            loggedSceneStates.add(sceneKey);
            recordWorkflowNodeIssues(stage, '工作流逐镜执行', {
              ...result, shot_id: shot.shot_id, scene_id: sceneKey,
            }, logContext);
          }
        } else {
          recordWorkflowNodeIssues(stage, '工作流逐镜执行', {
            ...result, shot_id: shot.shot_id, scene_id: shot.scene_id,
          }, logContext);
        }
      }
      return result;
    };
    const recordShot = async (result,generated,keepPrior) => {
      if (result?.agent_logged) {
        const { agent_logged: _agentLogged, ...rest } = result;
        result = rest;
      }
      result = { ...result, shot_id: shot.shot_id };
      if (generated && result.status === 'succeeded') {
        if (repairRevisions?.[shot.shot_id]) result.repair_revision = repairRevisions[shot.shot_id];
        if (placementRevisions?.[shot.shot_id]) result.placement_revision = placementRevisions[shot.shot_id];
      } else if (forced) {
        const priorImage = deliveredFrame(prior, shot.shot_id) || prior?.previous_frame_image;
        if (priorImage) result.previous_frame_image = priorImage;
      }
      if (result.status === 'succeeded') await checkpoint?.write(checkpointKey, result);
      if (keepPrior) await record(dir, shot.shot_id + '_failed_attempt', result);
      // 工作台由 State Manager 在发布后写 _result。候选和失败尝试不能覆盖已采用的图。
      if (managedFrames) await record(dir, shot.shot_id + '_attempt_result', result);
      else await record(dir, shot.shot_id + '_result', keepPrior ? prior : result);
      await onEvent({ type: 'visual_shot_done', stage, shot_id: shot.shot_id, status: result.status });
      return result;
    };
    return {lookup,generate,record:recordShot};
  };
  const {results,attempts} = await executeFrameBatch({
    shots, dependencies, continuousRefs, targetIds, saved, prepareShot, legacyCamera:stage !== 'keyframe',
    concurrency: Number.isSafeInteger(concurrency) && concurrency > 0 ? concurrency : DEFAULT_KEYFRAME_CONCURRENCY,
  });
  if (targetIds?.size) {
    const shot_attempts = [];
    for (const id of targetIds) {
      const index = shots.findIndex(shot => shot.shot_id === id);
      const attempt = attempts[index];
      const outcome = attempt ?? { shot_id: id, status: 'failed', issue: '本镜不在当前分镜表内' };
      if (!attempt) recordWorkflowNodeIssues(stage, '工作流逐镜执行', outcome, logContext);
      shot_attempts.push(outcome);
    }
    const summary = summarizeShots(results.filter(Boolean), shots.length);
    return {
      ...summary,
      shot_attempts,
      ...(shot_attempts.length === 1 && { shot_attempt: shot_attempts[0] }),
      duration_ms: Date.now() - started,
    };
  }
  return { ...summarizeShots(results), duration_ms: Date.now() - started };
}

function summarizeShots(results, expected = results.length) {
  const present = results.filter(Boolean);
  const failed_shots = present.filter(result => result.status !== 'succeeded')
    .map(result => ({ shot_id: result.shot_id, status: result.status, issue: result.issue || result.status }));
  return { results: present, all_ready: !failed_shots.length && present.length > 0 && present.length === expected, failed_shots };
}

export async function restoreSavedKeyframes(stage, sheet, camera) {
  const legacy=result=>result?.status==='needs_review' && !result.quality_review &&
    result.stage!=='quality_review' && typeof result.candidate_image==='string';
  if (!stage?.results?.some(legacy)) return stage;
  const results = await Promise.all(stage.results.map(async result => {
    // Only migrate the legacy delivery record. A new rejected or unverified candidate stays private.
    if (!legacy(result)) return result;
    const image = await stat(result.candidate_image).catch(() => null);
    if (!image?.isFile() || !image.size) return result;
    const { candidate_image, stage: _stage, issue: _issue, ...saved } = result;
    return { ...saved, status: 'succeeded', ...frameFields(candidate_image) };
  }));
  const restored = { ...stage, ...summarizeShots(results, sheet?.shots?.length ?? results.length) };
  if (sheet?.shots && sheet?.scenes) restored.storyboard_sheet = attachVisualResults(sheet, camera, restored);
  return restored;
}

export function cameraFramingRevision(shots) {
  const storyboard = shots.map(({ shot_id, opening_camera, first_frame, shot_spec,aspect_ratio }) =>
    [shot_id, opening_camera, first_frame, shot_spec,...(aspect_ratio?[aspect_ratio]:[])]);
  return createHash('sha256').update(JSON.stringify(storyboard)).digest('hex');
}

function applyCameraFraming(shot, framing) {
  if (!framing) return shot;
  const { opening_camera, scene_layout, camera_movement = shot.camera_movement } = framing;
  return {
    ...shot,
    opening_camera: { location_id: shot.opening_camera.location_id, ...opening_camera },
    scene_layout,
    camera_movement,
    shot_spec: { ...shot.shot_spec, scene_layout, camera_movement },
    first_frame: framedFirstFrame(shot.first_frame, framing),
  };
}

async function frameFallbackShot(shot, sceneViews, profiles, dir, framing, target) {
  const { shot_id, opening_camera, first_frame } = applyCameraFraming(shot, framing);
  const input = {
    scene_views_by_location: sceneViews,
    storyboard_shot: { shot_id, opening_camera, first_frame: { frame_layout: first_frame?.frame_layout } },
    ...(framing && { lock_reference_view: true }),
    ...(!framing && target && { seat_target: target }),
  };
  await record(dir, shot_id + '_input', input);
  const camera = await createCameraFallback(input, { outputDir: dir, profiles });
  const applied = framing || seatCameraFraming(shot, camera.meta);
  return applied && camera.status === 'succeeded' ? { ...camera, framing: applied } : camera;
}

// 取景只依赖动作空间、表演和说话人。对白原句和时间码只交给视频节点。
export function framingActions(sequence) {
  return sequence?.map(({start_sec,end_sec,dialogues,...part})=>({
    ...part,dialogues:dialogues?.map(({id,speaker})=>({id,speaker}))
  }));
}

// Preserve already adopted framing when rerunning just one shot. Never
// silently override conflicting manual boxes, stale cameras or other views.
function lockedCrop(shots,{onlyShotIds,previous},aspectRatio) {
  if (shots.length<2 || !shots.every(s=>s.fixed_framing)) return {};
  const {location_id,reference_view_id,shot_size}=shots[0].opening_camera;
  let box;
  for (const shot of shots) {
    const camera=shot.opening_camera;
    if (camera.location_id!==location_id || camera.reference_view_id!==reference_view_id || camera.shot_size!==shot_size)
      throw Error('定稿要求全程固定机位，分镜的地点、参考视图和景别必须一致，请核对 '+shot.shot_id);
    const saved=onlyShotIds && !onlyShotIds.has(shot.shot_id) &&
      previous?.results?.find(r=>r.shot_id===shot.shot_id && r.status==='succeeded');
    const adopted=saved && saved.meta?.reference_view_id===reference_view_id &&
      (saved.meta?.target_aspect_ratio??'16:9')===(aspectRatio??'16:9') ? saved.meta.crop_box : null;
    for (const current of [camera.crop_box,adopted]) {
      if (!current)continue;
      if (box && ['x','y','width','height'].some(k=>box[k]!==current[k]))
        throw Error('全程固定机位的裁剪框不一致，请先核对已采用的机位或整组重新取景');
      box=current;
    }
  }
  return {fixedFraming:true,...(box && {boxes:Object.fromEntries(shots.filter(s=>!onlyShotIds||onlyShotIds.has(s.shot_id)).map(s=>[s.shot_id,box]))})};
}

export async function runCameraFallbackStage(shots, atlas, { framingPlan, ...options } = {}) {
  const aspectRatio=shots[0]?.aspect_ratio;
  if(shots.some(s=>s.aspect_ratio!==aspectRatio))throw Error('同一作品的镜头画幅必须一致');
  if (atlas.sceneFile || atlas.scene) {
    const framing=lockedCrop(shots,options,aspectRatio);
    if (options.onlyShotIds) shots=shots.filter(shot=>options.onlyShotIds.has(shot.shot_id));
    const start = Date.now();
    const dir = join(options.runDir || tmpdir(),'05_media','camera_setup',randomUUID());
    const byShot = field => Object.fromEntries(shots.map(s=>[s.shot_id,s[field]]));
    const cameras=byShot('opening_camera'), frames=byShot('first_frame'), specs=byShot('video_spec');
    for(const [id,spec] of Object.entries(specs)) {
      if(spec) specs[id]={...spec,action_sequence:framingActions(spec.action_sequence)};
    }
    if (options.cameraDiagnostics) {
      await record(dir,'opening_camera',cameras);
      await record(dir,'first_frame',frames);
      await record(dir,'shot_spec',specs);
    }
    // 场景包按原契约导出，执行时直接读取该次选中的不可变图片。
    const scene=structuredClone(atlas.scene);
    const sceneRoot=atlas.view_versions ? (options.projectRoot??options.runDir) : atlas.sceneRoot ?? (atlas.sceneFile && dirname(atlas.sceneFile));
    for(const view of atlas.view_versions??[]) {
      const location=scene.locations.find(loc=>loc.id===view.location_id);
      location.views[view.direction].image=relative(sceneRoot,view.image);
    }
    const results = await runCameraSetup({
      scene,sceneRoot,scheduleShots:scheduleCameraShots,aspectRatio,...framing,
      retryCall:(execute,shot_id)=>recoverInference({node:'camera',shot_id,execute,onEvent:options.onEvent}),
      onCorrection:(shot_id,reason)=>options.onEvent?.({type:'graph_correction',node:'camera',stage:'camera_fallback',
        timestamp:new Date().toISOString(),shot_id,reason:cleanIssueMessage(reason)}),
      sceneFile:atlas.sceneFile,cameras,frames,specs,diagnostics:options.cameraDiagnostics ?? true,
      outputDir:join(dir,'result'),vision:options.vision,checkpoint:options.checkpoint,live:true,order:shots.map(s=>s.shot_id),
      forceCuts:shots.filter(s=>s.transition_to_next!=='continuous').map(s=>s.shot_id)});
    return {...summarizeShots(results),
      ...(options.onlyShotIds && {shot_attempts:results,...(results.length===1 && {shot_attempt:results[0]})}),
      node_id:'camera_setup_node_v2',duration_ms:Date.now()-start};
  }
  if(aspectRatio && aspectRatio!=='16:9')throw Error('竖屏或方形画幅需要使用新版场景四视图');
  const profiles = await loadCameraFraming();
  for(const view of atlas.view_versions??[]) if(view.profile) profiles.set(resolve(view.image),view.profile);
  const sceneViews = atlas.bindings ?? atlas.downstream_bindings?.scene_views_by_location;
  const targets = inferSeatTargets(shots, sceneViews, profiles);
  const planMatches = framingPlan?.storyboard_revision === cameraFramingRevision(shots);
  const framings = planMatches ? framingPlan.shots : null;
  const result = await runShotStage('camera_fallback', shots, (shot, dir) =>
    frameFallbackShot(shot, sceneViews, profiles, dir, framings?.[shot.shot_id], targets.get(shot.shot_id)), options);
  return framingPlan && !planMatches ? { ...result, framing_note: '取景方案对应旧分镜，本次按当前分镜自动取景。' } : result;
}

export function keyframePlacementContext(shot, camera, profile, placement = {}, frameState, repair) {
  const scene = placement?.scenes?.[shot.scene_id];
  const sceneSeats = scene?.seat_assignments || {};
  const shotCharacters = placement?.shots?.[shot.shot_id]?.characters || [];
  const assignedSeats = new Set(Object.values(sceneSeats));
  const explicit = new Map((shot.first_frame?.characters || []).map(person => [person.id, person]));
  const sceneActors = new Map((frameState?.characters || []).map(person => [person.id, person]));
  const characters = new Map([...sceneActors.values()].filter(person => !['offscreen', 'absent'].includes(person.scope))
    .map(({ id, state, anchor_id, scope }) => [id, { id, state: explicit.get(id)?.state || state,
      required: scope === 'required', ...(anchor_id && { anchor_id }) }]));
  for (const person of shotCharacters) characters.set(person.id, { ...characters.get(person.id), ...person });
  if (repair?.required_character_ids !== undefined) {
    const ids = repair.required_character_ids;
    if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !id.trim()) || new Set(ids).size !== ids.length) {
      throw new Error('修补的 required_character_ids 需要唯一的角色 ID 列表');
    }
    for (const id of ids) {
      const actor = characters.get(id);
      const tracked = sceneActors.get(id);
      const state = explicit.get(id)?.state || scene?.seated_states?.[id] || tracked?.state;
      characters.set(id, { id, state, ...actor, required: true,
        ...(actor?.anchor_id || tracked?.anchor_id ? { anchor_id: actor?.anchor_id || tracked.anchor_id } : {}) });
    }
  }
  for (const actor of shot.first_frame?.characters || []) {
    const anchor = sceneSeats[actor.id];
    if (anchor) characters.set(actor.id, { id: actor.id, anchor_id: anchor, ...characters.get(actor.id) });
  }
  for (const [id, person] of characters) {
    if (sceneSeats[id] && !Object.hasOwn(person, 'anchor_id')) {
      characters.set(id, { ...person, anchor_id: sceneSeats[id] });
    }
  }

  const boxes = profile?.anchors || {};
  const seats = profile?.seats || {};
  const ids = new Set([...Object.keys(boxes), ...Object.keys(seats), ...assignedSeats,
    ...[...characters.values()].map(person => person.anchor_id).filter(Boolean)]);
  const { crop_box: crop, source_size: size } = camera.meta || {};
  const anchors = [...ids].map(id => {
    const seat = seats[id];
    const box = boxes[seat?.upper_anchor] || boxes[id];
    const anchor = { id, label: seat?.label || profile?.aliases?.[id]?.[0] || id,
      ...((seat || assignedSeats.has(id)) && { exclusive: true }) };
    if (!box || !crop || !size) return anchor;
    const [left, top, right, bottom] = box;
    const x = (left + right) * size.width / 2 - crop.x;
    const y = (top + bottom) * size.height / 2 - crop.y;
    const visible = x >= 0 && x < crop.width && y >= 0 && y < crop.height;
    return { ...anchor, visible, ...(visible && { center: [x / crop.width, y / crop.height] }) };
  });
  const seatAnchors = new Map(anchors.filter(anchor => anchor.exclusive).map(anchor => [anchor.id, anchor]));
  for (const [id, person] of characters) {
    if (seatAnchors.get(person.anchor_id)?.visible === true && !person.required) {
      characters.set(id, { ...person, required: true });
    }
  }
  for (const id of new Set([...sceneActors.keys(), ...Object.keys(scene?.seated_states || {})])) {
    const tracked = sceneActors.get(id);
    if (characters.has(id) || tracked?.scope === 'absent') continue;
    const anchor_id = tracked?.anchor_id || sceneSeats[id];
    const seat = seatAnchors.get(anchor_id);
    if (!seat || seat.visible === false) continue;
    const state = scene?.seated_states?.[id] || tracked?.state;
    if (state) characters.set(id, { id, state, anchor_id, required: seat.visible === true });
  }
  const props = frameState?.props.filter(prop => prop.scope === 'if_visible');
  const reserved_space=shot.opening_camera?.composition?.reserved_space;
  return { characters: [...characters.values()], anchors, ...(props?.length && { props }),
    ...(reserved_space && {reserved_space}) };
}

function cameraRelationship(previous, current) {
  if (!previous?.camera_base_image || !current?.camera_base_image) return null;
  if (previous.camera_base_image === current.camera_base_image) return 'edit';
  const a = previous.meta;
  const b = current.meta;
  if (!a?.reference_view_id || a.reference_view_id !== b?.reference_view_id) return null;
  if (a.source_image && a.source_image === b.source_image && a.crop_box && isDeepStrictEqual(a.crop_box, b.crop_box)) {
    return 'edit';
  }
  return 'reference';
}

function visualTransition(transition, camera, next) {
  if (camera?.transition && transition !== "scene_end") return camera.transition;
  const changedView = (camera?.meta?.seat_framing || next?.meta?.seat_framing)
    && camera?.meta?.reference_view_id && next?.meta?.reference_view_id
    && camera.meta.reference_view_id !== next.meta.reference_view_id;
  return transition === 'continuous' && changedView ? 'cut' : transition;
}

// 普通摆位同样会改变首帧，即使没有单独的修补指令。只取本镜及所在场实际读取的字段。
export function keyframePlacementRevisions(placement, shots) {
  if (!placement || (placement.storyboard_revision && placement.storyboard_revision !== cameraFramingRevision(shots))) return {};
  const revisions = {};
  for (const {shot_id, scene_id} of shots) {
    const shot = placement.shots?.[shot_id], scene = placement.scenes?.[scene_id];
    const fields = [shot?.characters, shot?.props, scene?.seat_assignments, scene?.seated_states,
      placement.image_size, placement.existing_frame_size];
    if (fields.some(value => value != null)) {
      revisions[shot_id] = createHash('sha256').update(JSON.stringify(fields)).digest('hex');
    }
  }
  return revisions;
}

export function keyframeRepairRevisions(placement, shots) {
  if (!placement || (placement.storyboard_revision && placement.storyboard_revision !== cameraFramingRevision(shots))) return {};
  const byId = new Map(shots.map(shot => [shot.shot_id, shot]));
  return Object.fromEntries(Object.entries(placement.shot_repairs || {}).filter(([id]) => byId.has(id))
    .map(([id, repair]) => {
      const state = [repair, placement.shots?.[id], placement.scenes?.[byId.get(id).scene_id],
        placement.image_size, placement.existing_frame_size];
      return [id, createHash('sha256').update(JSON.stringify(state)).digest('hex')];
    }));
}

function cropRequested(route = 'auto', legacyEnabled = false) {
  return route === 'C' || (route === 'auto' && legacyEnabled);
}

export function validateKeyframeRoute(shots, id, route) {
  const index = shots.findIndex(shot => shot.shot_id === id);
  if (index < 0) return '找不到所选镜头';
  if (!['auto', 'A', 'B', 'C', 'D', 'D1', 'D2'].includes(route)) return '首帧路由只支持自动、A、B、C、D、D1、D2';
  if (route === 'auto' || route === 'A') return;
  const previous = shots[index - 1];
  if (!previous || !previous.scene_id || previous.scene_id !== shots[index].scene_id)
    return '本场第一镜只能自动或独立生成';
}

export async function runKeyframeStage(shots, art, camera, models, options = {}) {
  const onlyShotIds = options.onlyShotIds ?? (options.onlyShotId ? new Set([options.onlyShotId]) : null);
  const unknown = onlyShotIds && [...onlyShotIds].find(id => !shots.some(shot => shot.shot_id === id));
  if (unknown) throw new Error('找不到指定镜头：' + unknown);
  const cameras = new Map(camera.results.map(result => [result.shot_id, result]));
  if (cameras.size !== camera.results.length) throw new Error('机位交付包存在重复 shot_id');
  if (new Set(shots.map(shot => shot.shot_id)).size !== shots.length) throw new Error('分镜交付包存在重复 shot_id');
  const revision = cameraFramingRevision(shots);
  const wantsFraming = options.framingPlan?.storyboard_revision === revision;
  const frames = wantsFraming ? options.framingPlan?.shots : null;
  const profiles = !shots[0]?.video_spec && camera.results.some(result => result.meta?.source_image && result.meta?.crop_box)
    || frames
    ? await loadCameraFraming() : new Map();
  for(const view of options.atlasViews??[]) if(view.profile) profiles.set(resolve(view.image),view.profile);
  const placement = options.placement;
  const stalePlacement = placement?.storyboard_revision && placement.storyboard_revision !== revision;
  const currentPlacement = stalePlacement ? undefined : placement;
  const keyframeModel = models.keyframeConfig?.model;
  const qualityPolicy = frameQualityPolicy(models,{...options,concurrency:options.concurrency??DEFAULT_KEYFRAME_CONCURRENCY});
  const imageRateGate = models.keyframeConfig?.imageRateGate ?? createImageRateGate();
  const aspectRatio=shots[0]?.aspect_ratio;
  if(shots.some(s=>s.aspect_ratio!==aspectRatio))throw Error('同一作品的镜头画幅必须一致');
  const fixedWideFrame = isGptImage2Model(keyframeModel) || !!aspectRatio;
  const configuredSize = imageRequestSize(keyframeModel, currentPlacement?.image_size ?? models.keyframeConfig?.size,aspectRatio);
  const byId = new Map(shots.map(shot => [shot.shot_id, shot]));
  const repairs = options.repairRevisions ? currentPlacement?.shot_repairs : null;
  const scenes = new Map((options.scenes || []).map(scene => [scene.scene_id, scene]));
  const states = new Map();
  const profileFor = camera => camera?.meta?.source_image && profiles.get(resolve(camera.meta.source_image));
  const stateFor = shot => {
    const scene = scenes.get(shot.scene_id);
    if (shot.video_spec || !scene || !models.keyframeSceneModel) return null;
    if (!states.has(shot.scene_id)) {
      const sceneShots = shots.filter(item => item.scene_id === shot.scene_id);
      states.set(shot.scene_id, resolveSceneFrameState(scene, sceneShots, id => {
        const profile = profileFor(cameras.get(id));
        return [...Object.keys(profile?.seats || {}), ...Object.keys(profile?.anchors || {})].map(id => ({
          id, ...(profile?.seats?.[id]?.label || profile?.aliases?.[id]?.[0]
            ? { label: profile.seats?.[id]?.label || profile.aliases[id][0] } : {}),
        }));
      }, models.keyframeSceneModel, options.checkpoint, options.logContext).catch(error => {
        recordWorkflowNodeIssues('keyframe', '场次状态生成失败', {
          status: 'failed', stage: 'scene_state', scene_id: shot.scene_id,
          issue: error.message, message: `本场 ${sceneShots.length} 镜共享这份场次状态。`,
        }, options.logContext);
        // 标记已写入 agent.md，逐镜结果不再重复记录同一场次状态失败。
        try { error.agent_logged = true; } catch { /* 冻结的错误对象忽略标记即可 */ }
        throw error;
      }));
    }
    return states.get(shot.scene_id);
  };
  const routes = options.keyframeRoutes ?? {};
  for (const [id, route] of Object.entries(routes)) {
    const issue = validateKeyframeRoute(shots, id, route);
    if (issue) throw Error(id + ' · ' + issue);
  }
  const dependencies = new Map();
  const continuousRefs = new Map();
  const seen = new Set();
  for (const [index, shot] of shots.entries()) {
    const previous = shots[index - 1];
    const explicit = repairs?.[shot.shot_id]?.reference_shot_id;
    const transition = previous && (options.videoModes?.[previous.shot_id] ?? visualTransition(
      previous.transition_to_next, cameras.get(previous.shot_id), cameras.get(shot.shot_id)));
    // Manual routes govern the incoming frame only. Never change the outgoing video transition.
    const route = routes[shot.shot_id] ?? 'auto';
    const continuous = route === 'auto'
      ? transition === 'continuous' && previous.scene_id && previous.scene_id === shot.scene_id
      : route !== 'A';
    const reference = explicit ? byId.get(explicit) : continuous ? previous : null;
    if (continuous && reference?.shot_id === previous.shot_id) continuousRefs.set(shot.shot_id, previous.shot_id);
    if (reference?.scene_id && reference.scene_id === shot.scene_id && seen.has(reference.shot_id)
        && (continuousRefs.has(shot.shot_id) || frames?.[shot.shot_id] || frames?.[reference.shot_id]
          || cameraRelationship(cameras.get(reference.shot_id), cameras.get(shot.shot_id)))) {
      dependencies.set(shot.shot_id, reference.shot_id);
    }
    seen.add(shot.shot_id);
  }
  const result = await runShotStage('keyframe', shots, async (shot, dir, predecessor, prior) => {
    const id = shot.shot_id;
    const requested = routes[id] ?? 'auto';
    const repair = repairs?.[id];
    const continuityId = continuousRefs.get(id);
    const cropEnabled = cropRequested(requested, options.routeC);
    const original = repair?.edit_existing && (deliveredFrame(prior, id) || prior?.previous_frame_image);
    const previousShot = byId.get(predecessor?.shot_id);
    const previousCamera = predecessor?.camera_override || cameras.get(predecessor?.shot_id);
    const previousImage = predecessor?.status === 'succeeded' && deliveredFrame(predecessor, predecessor.shot_id);
    const previousSize = predecessor?.image_size || currentPlacement?.existing_frame_size;
    const quality=qualityPolicy && frameQualityLoop({
      policy:qualityPolicy,shot,repair:repair?.instructions,onEvent:options.onEvent,
      previous:continuityId && previousImage ? {shot:previousShot,image:previousImage} : null,
    });
    const candidateInputs=new Map();
    const savedImage = async path => typeof path === 'string' && await stat(path).then(file => file.isFile() && file.size > 0, () => false);
    let cameraResult = cameras.get(id), cameraOverride, frameState, hasPreviousImage, targetSize, routeResult;

    const prepare = async () => {
      if (cameraResult?.status !== 'succeeded' || !cameraResult.camera_base_image) {
        return { status: 'blocked', issue: '本镜的无人机位底图尚未生成' };
      }
      const framing = frames?.[id];
      if (framing && !isDeepStrictEqual(cameraResult.framing, framing)) {
        cameraOverride = await frameFallbackShot(shot, art.downstream_bindings.scene_views_by_location, profiles,
          dir && join(dir, 'reframed'), framing);
        if (cameraOverride.status !== 'succeeded') {
          return { status: 'needs_reframe', issue: cameraOverride.issue };
        }
        cameraResult = cameraOverride;
      }
      hasPreviousImage = await savedImage(previousImage);
      if (continuityId && !hasPreviousImage) {
        return { status: 'blocked', stage: 'continuity_reference', issue: `连续镜头需要 ${continuityId} 的可用首帧，请先生成该镜头` };
      }
      try {
        frameState = (await stateFor(shot))?.get(id);
      } catch (error) {
        return {
          status: 'failed', stage: 'scene_state', scene_id: shot.scene_id,
          issue: `场次状态校验失败：${error.message}`,
          ...(error.agent_logged && { agent_logged: true }),
        };
      }
    };
    const inspect = async () => {
      routeResult = undefined;
      const mode = hasPreviousImage && (cameraRelationship(previousCamera, cameraResult) ?? (continuityId ? 'reference' : null));
      const keepReferenceSize = !fixedWideFrame && mode === 'edit' && repair?.reference_shot_id && previousSize;
      targetSize = keepReferenceSize || configuredSize;
      const compatibleSize = !targetSize || !previousSize || targetSize === previousSize
        || (fixedWideFrame && imageRequestSize(keyframeModel, previousSize,aspectRatio) === previousSize);
      return {
        original:await savedImage(original), reference:Boolean(mode), editable:mode === 'edit' && compatibleSize,
        repair:Boolean(repair), crop:Boolean(cropEnabled && continuityId),
      };
    };
    const crop = async () => {
      routeResult = await routeCCrop(previousCamera, cameraResult, previousImage, dir);
      return Boolean(routeResult.path);
    };
    const render = async (used,adjustment) => {
      const framedShot = applyCameraFraming(shot, cameraResult.framing);
      const { shot_id, first_frame, shot_spec } = framedShot;
      const profile = profileFor(cameraResult);
      const shotPlacement = currentPlacement?.shots?.[shot_id];
      const trackedProps = frameState?.props || [];
      const declarations = new Map(trackedProps.filter(prop => prop.scope === 'required').map(prop => [prop.item, prop]));
      for (const prop of first_frame?.props || []) declarations.set(prop.item, {
        ...prop, appearance: prop.appearance || declarations.get(prop.item)?.appearance || '',
      });
      for (const prop of shotPlacement?.props || []) {
        if (!declarations.has(prop.item)) declarations.set(prop.item, prop);
      }
      const props = [...declarations.values()].map(({ item, appearance, state }) => ({ item, appearance, state }));
      const context = keyframePlacementContext(framedShot, cameraResult, profile, currentPlacement, frameState, repair);
      if (context.props) context.props = context.props.filter(prop => !declarations.has(prop.item));
      let editReference;
      let continuityReference;
      if (used === 'repair') {
        editReference = { shot_id, image: adjustment?.original || original, mode: 'repair', instructions: repair?.instructions };
        if (continuityId) continuityReference = { shot_id: continuityId, image: previousImage };
      } else if (used !== 'A') {
        editReference = {
          shot_id: previousShot.shot_id, image: previousImage, mode: used === 'B' ? 'edit' : 'reference',
          characters: predecessor.prompt_fields?.characters || [],
          props: predecessor.prompt_fields?.props || [],
          instructions: repair?.instructions,
          ...((used === 'D1' || used === 'D2') && { dual: dualContext(used, previousShot, previousCamera, cameraResult) }),
          ...(continuityId && {
            continuous: true,
            offscreen_props: trackedProps.filter(prop => prop.scope === 'offscreen').map(prop => prop.item),
          }),
          ...(used === 'C' && {
            mode: 'edit', image: routeResult.path, route_c: true, instructions: motionContext(previousShot),
          }),
        };
      }
      let fallback;
      if (adjustment?.feedback && adjustment.route) fallback='按成图审核意见修正';
      else if (requested !== 'auto' && used !== requested) {
        if (repair) fallback = '优先执行本镜修图要求';
        else if (routeResult?.reason) fallback = routeResult.reason;
        else if (used === 'B') fallback = '机位相同，无需裁切';
        else fallback = '机位或画幅不同，无法沿用前镜原图';
      }
      const guard=renderFrameConstraints(shot);
      const input = {
        ...(shot.video_spec ? {
          camera_setup:cameraResult, art_assets:art,
          storyboard_shot:{shot_id,first_frame,shot_spec:shot.video_spec},
        } : {
        camera_base_image: cameraResult.camera_base_image,
        visual_style: art.visual_style,
        character_images: art.downstream_bindings.character_images,
        prop_images: art.downstream_bindings.prop_images,
        storyboard_shot: { shot_id, first_frame: first_frame && { ...first_frame, props }, shot_spec },
        }),
        placement_context: context,
        ...(adjustment?.feedback && {quality_feedback:adjustment.feedback}),
        ...(guard && {frame_constraints:guard}),
        ...(editReference && { edit_reference: editReference }),
        ...(continuityReference && { continuity_reference: continuityReference }),
        ...(repair?.instructions && !editReference && { edit_instructions: repair.instructions }),
        ...(repair?.placement_on_timeout && { placement_on_timeout: repair.placement_on_timeout }),
      };
      const preserveInput = onlyShotIds?.has(shot_id) && prior?.status === 'succeeded';
      await record(dir, shot_id + (preserveInput || quality ? '_attempt_input' : '_input'), input);
      const size = !fixedWideFrame && editReference?.mode === 'repair'
        ? prior?.image_size || currentPlacement?.existing_frame_size || targetSize
        : targetSize;
      let references, artFields;
      const slot=quality?.slot??1;
      const generate=async()=>{
        const guard=models.keyframeConfig?.imageGuard;
        const frame=await (models.keyframeFn || createKeyframe)(input, {
          ...models.keyframeConfig, shotId:shot_id, imageRateGate,
          // Keep one unresolved payment lock per shot, including across job restarts.
          // A second sample with the same prompt still needs a distinct request fingerprint.
          ...(guard && slot>1 && {imageGuard:(target,payload)=>guard(target,[slot,payload])}),
          ...(aspectRatio && {aspectRatio}),
          onFrameReferences: (roles,fields) => { references = roles; artFields=fields; },
          ...(size && { size }),
          outputDir: dir || models.keyframeConfig?.outputDir,
        });
        return {...frame,...(artFields?.length && { art_fields:artFields }),
          ...(references && { frame_references:references.filter(r=>r.role==='character' || r.role==='prop') })};
      };
      const frame=quality ? await renderCandidate({checkpoint:options.checkpoint,slot,generate,
        identity:{id,used,shot,model:keyframeModel,size,repair,previousImage,adjustment,crop:cameraResult.meta?.crop_box},
      }) : await generate();
      if (quality && frame.status==='succeeded')candidateInputs.set(slot,input);
      if (!quality && preserveInput && frame.status === 'succeeded') await record(dir, shot_id + '_input', input);
      return {
        ...frame,
        ...(options.cameraSource && { camera_source: options.cameraSource }),
        ...(requested !== 'auto' && { requested_route: requested }),
        ...((quality || requested !== 'auto') && { used_route:used }),
        ...(adjustment?.original && { repair_source:'candidate' }),
        ...(fallback && { route_fallback: fallback }),
        ...(cropEnabled && continuityId && { route_c_enabled: true }),
        ...(routeResult && { route_c: routeResult }),
        ...(frameState && { scene_frame_state: frameState }),
        ...(cameraOverride && { camera_override: cameraOverride }),
        ...(editReference && { edit_reference: { mode: editReference.mode, shot_id: editReference.shot_id } }),
        ...(editReference && !repair?.edit_existing && previousImage && { reference_source_image: previousImage }),
        ...(continuityId && { continuity_reference_shot_id: continuityId, continuity_reference_image: previousImage }),
      };
    };
    const canWiden = (result,reviewed=false) => {
      if(original || options.autoRepair===false)return false;
      const profile = profileFor(cameraResult);
      const modern=shot.video_spec && dir && cameraResult.meta?.source_image && cameraResult.meta?.crop_box;
      const missing = [...(result.placement_plan?.missing || []), ...(result.placement_plan?.missing_props || [])];
      return cameraResult.meta?.method === 'crop' && (modern || profile) && (reviewed || missing.some(person =>
        person.reason_code === 'out_of_frame' ||
        (person.anchor_id && profile?.anchors?.[profile.seats?.[person.anchor_id]?.upper_anchor || person.anchor_id])));
    };
    const widen = async () => {
      if(shot.video_spec){
        const widened=await widenCameraCrop(cameraResult,join(dir,'reframed',randomUUID()+'.png'));
        if(!widened)return false;
        cameraResult=cameraOverride=widened;
        return true;
      }
      const { reference_view_id, required_anchors } = cameraResult.meta;
      const effective = applyCameraFraming(shot, cameraResult.framing);
      const widened = await frameFallbackShot(shot, art.downstream_bindings.scene_views_by_location, profiles,
        dir && join(dir, 'reframed'), {
          opening_camera: { ...effective.opening_camera, reference_view_id, required_anchors, crop_scale: 1,
            shot_size: '全景', fov_deg: 62, empty_composition: '沿用当前视角并保留完整场景取景，以容纳必入画主体。' },
          frame_layout: effective.first_frame.frame_layout,
          scene_layout: effective.scene_layout,
        });
      if (widened.status !== 'succeeded') return false;
      cameraResult = cameraOverride = widened;
      return true;
    };
    const frame=await executeFrameRoute({requested,prepare,inspect,crop,render,canWiden,widen,
      review:quality && ((result,route)=>quality.assess(result,route,cameraResult.camera_base_image,
        candidateInputs.get(quality.slot)?.storyboard_shot.first_frame)),
    });
    if(!quality)return frame;
    const selected=quality.finish(frame);
    if(selected.status==='succeeded'){
      await record(dir,id+'_input',candidateInputs.get(selected.quality_review.selected));
    }
    return selected;
  }, { ...options, dependencies, continuousRefs, placementRevisions:keyframePlacementRevisions(currentPlacement,shots) });
  return stalePlacement ? { ...result, placement_note: '项目座位和逐镜摆位要求对应旧分镜，本次按当前分镜安排。' } : result;
}

export function attachVisualResults(sheet, camera, keyframe, transitions = {}) {
  const bind = stage => new Map((stage?.results || []).map(result => [result.shot_id, result]));
  const cameras = bind(camera);
  const keyframes = bind(keyframe);
  const cameraFor = id => keyframes.get(id)?.camera_override || cameras.get(id);
  const attach = (shot, index, shots) => {
    const camera = cameraFor(shot.shot_id);
    const next = cameraFor(shots[index + 1]?.shot_id);
    const following = shots[index + 1];
    const sameScene = following && following.scene_id === shot.scene_id;
    let transition = visualTransition(shot.transition_to_next, camera, next);
    if (Object.hasOwn(transitions, shot.shot_id)) {
      transition = sameScene ? transitions[shot.shot_id] : 'scene_end';
    }
    return {
      ...applyCameraFraming(shot, camera?.framing),
      ...(transition !== shot.transition_to_next && { transition_to_next: transition }),
      media: { camera_setup: camera || null, keyframe: keyframes.get(shot.shot_id) || null },
    };
  };
  return {
    ...sheet,
    shots: sheet.shots.map(attach),
    scenes: sheet.scenes.map(scene => ({
      ...scene,
      shots: scene.shots.map(attach),
    })),
  };
}

export function artFailure(art) {
  const failed = [...(art.characters || []), ...(art.props || [])]
    .filter(asset => !['succeeded', 'skipped'].includes(asset.status))
    .map(asset => `${asset.id}：${asset.issue || asset.status}`);
  return [art.issue, ...failed].filter(Boolean).join('；') || `美术资产未就绪：${art.status}`;
}
