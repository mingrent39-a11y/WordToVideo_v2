import { readFile } from 'node:fs/promises';
import {configFromEnv} from '../seedance生成节点/seedance-node-v1/core.mjs';
import { readPromptOverrides, readModeOverrides, readDurationOverrides, planInline, planFromSheet, normalizePlanDurations } from '../seedance生成节点/seedance-node-v1/sequence.mjs';

// 保留整张表的顺序，选镜之前先从下一镜取尾帧。
function normalizeShots(sheet) {
  const shots = sheet.shots.map(shot => {
    if (!shot.video_spec) return shot;
    const spec = shot.video_spec;
    return { ...shot, duration_seconds: spec.duration_sec, shot_spec: {
      ...spec, scene_layout: shot.shot_spec?.scene_layout ?? spec.scene_layout,
      ...(shot.video_locks?.length && {continuity_locks:[...new Set([...spec.continuity_locks,...shot.video_locks])]}),
      camera_movement: shot.shot_spec?.camera_movement ?? spec.camera_movement
    } };
  });
  return shots;
}

export async function planVideos(sheet, { prompts, runDir, modes, durations, config }) {
  const shots = normalizeShots(sheet);
  const plan = await planFromSheet({ shots }, prompts, runDir, modes, durations);
  return finishPlan(shots, plan, config);
}

export function currentVideoPlan(sheet, { prompts, modes, durations, config }) {
  const shots = normalizeShots(sheet);
  return finishPlan(shots, planInline({ shots }, prompts, modes, durations), config);
}

function finishPlan(shots, plan, config) {
  const v2 = new Set(shots.filter(s => s.video_spec).map(s => s.shot_id.trim()));
  for (const entry of plan.shots) {
    if (entry.input && v2.has(entry.shot_id)) entry.input.shot_id = entry.shot_id;
  }
  return normalizePlanDurations(plan, config);
}

// 视频节点配置：.env 的 SEEDANCE_* 覆盖模板里的规格限制，与命令行完全同一套映射。
const seedanceLimits = JSON.parse(await readFile(
  new URL('../seedance生成节点/seedance-node-v1/config.newapi.example.json', import.meta.url), 'utf8'));
export function seedanceConfig() {
  return configFromEnv(process.env, seedanceLimits);
}

export async function loadVideoOptions(root,video,config=seedanceConfig()) {
  if(video) return {config,prompts:video.prompts,modes:video.modes,durations:video.durations};
  const [{prompts},{modes},{durations}] = await Promise.all([
    readPromptOverrides(root),readModeOverrides(root),readDurationOverrides(root,config)
  ]);
  return {config,prompts,modes,durations};
}
