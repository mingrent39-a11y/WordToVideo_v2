import { deliveredFrame } from '../keyframe_node_v1/handoff.mjs';
import { finalVideo } from './final-video.mjs';
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { buildActionInputs } from '../script_node_v1/node.mjs';
import {
  buildFinalBundle,
  createOutlineSession,
  renderStoryboardMarkdown,
  runActionStage,
  runDownstreamPipeline,
  runScriptStage,
  runStoryboardStage,
  stepOutlineTurn,
} from './pipeline.mjs';
import { createWorkflowModels, inspectWorkflowConfig } from './gateway.mjs';
import { recordWorkflowNodeIssues } from '../shared/agent-error-log.mjs';
import { artFailure, attachVisualResults, keyframeRepairRevisions, restoreSavedKeyframes, runArtStage, atlasMedia, matchSceneAtlas, runCameraFallbackStage, runKeyframeStage } from './visual-stages.mjs';
import { ATLAS_STYLES } from '../scene_atlas_v1/styles.mjs';
import { loadAtlasIndex, resolveAtlasPath } from '../scene_atlas_v1/node.mjs';
import { SCENE_TYPES, VIEW_DIRECTIONS } from '../scene_atlas_v1/types.mjs';
import { buildRequest as buildSeedanceRequest, configFromEnv, createClient, filterPlan, SeedanceNode } from '../seedance生成节点/seedance-node-v1/core.mjs';
import { LocalRuntime as SeedanceRuntime, httpTransport as seedanceTransport } from '../seedance生成节点/seedance-node-v1/runtime-node.mjs';
import { planFromSheet, normalizePlanDurations, readModeOverrides, readPromptOverrides, readDurationOverrides, validateVideoDuration, VIDEO_DURATIONS_FILE, VIDEO_MODES_FILE, runSequence, runSequenceParallel } from '../seedance生成节点/seedance-node-v1/sequence.mjs';

const port = Number(process.env.WORKFLOW_PORT || 3790);
const host = '127.0.0.1';
const workflowNodes = ['outline_node_v2','script_node_v2','scene_atlas_node_v2','action_sequence_node_v3','art_asset_node_v1','storyboard_node_v2','camera_setup_node_v2','keyframe_node_v1'];
const defaultRunRoot = fileURLToPath(new URL('./workflow-data', import.meta.url));
const runRoot = resolve(process.env.WORKFLOW_RUN_DIR || defaultRunRoot);
const sessionPattern = /^outline-[0-9a-f]{8}$/;

const exampleInput = JSON.parse(await readFile(new URL('../outline_node_v1/input.example.json', import.meta.url), 'utf8'));

const workspaces = new Map();
const jobs = new Map();
const outlineRequests = new Map();
const nodeRequests = new WeakMap();
let runtimeConfig = {};

const persistedStages = ['script_stage', 'action_stage', 'atlas_stage', 'art_stage', 'storyboard_stage', 'camera_fallback_stage', 'keyframe_stage', 'seedance_stage'];
const visualStages = {
  art: { label: '美术资产', nodeId: 'art_asset_node_v1', config: 'artConfig' },
  camera_fallback: { label: '架设机位', nodeId: 'camera_setup_fallback_node_v1', model: '本地选图与裁剪' },
  keyframe: { label: '首帧', nodeId: 'keyframe_node_v1', config: 'keyframeConfig' },
};
const shotStages = ['storyboard_stage', 'camera_fallback_stage', 'keyframe_stage'];
const invalidatedStages = {
  script: ['script_stage', 'action_stage', 'atlas_stage', 'art_stage', ...shotStages],
  action_sequence: ['action_stage', ...shotStages],
  storyboard: shotStages,
  art: ['art_stage', 'keyframe_stage'],
  camera_fallback: ['camera_fallback_stage', 'keyframe_stage'],
  keyframe: ['keyframe_stage'],
};

// 美术与主线可以同时完成。按提交顺序原子保存整个会话，防止慢写覆盖新结果。
const workspaceWrites = new WeakMap();
function saveWorkspace(ws) {
  const snapshot = {
    turn_count: ws.session.turn_count,
    updated_at: new Date().toISOString(),
    latest_job: ws.latest_job,
    art_job: ws.art_job,
    ...Object.fromEntries(persistedStages.map(key => [key, ws[key]])),
  };
  const save = async () => {
    await mkdir(ws.run_dir, { recursive: true });
    await saveJson(join(ws.run_dir, 'workspace_state.json'), snapshot);
  };
  const write = (workspaceWrites.get(ws) || Promise.resolve()).then(save, save);
  workspaceWrites.set(ws, write);
  return write;
}

const parallelWithArt = new Set(['action_sequence', 'atlas', 'storyboard', 'camera_fallback']);
const canOverlap = (a, b) => (a === 'art' && parallelWithArt.has(b)) || (b === 'art' && parallelWithArt.has(a));
const jobSlot = node => node === 'art' ? 'art_job' : 'latest_job';

function rejectRunningJob(res, sid, node) {
  if (!sid) return false;
  const ws = workspaces.get(sid);
  const blocks = job => job?.status === 'running' && !canOverlap(node, job.node);
  if (!outlineRequests.has(sid) && !blocks(ws?.latest_job) && !blocks(ws?.art_job)
      && !Array.from(jobs.values()).some(job => job.session_id === sid && blocks(job))) return false;
  sendJson(res, 409, { error: '这个会话已有相关任务运行，请等待当前节点结束' });
  return true;
}

/** 首帧并发数：请求里显式给就用它（1~8），否则交给 visual-stages 的默认值/环境变量。 */
function keyframeConcurrency(value) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return undefined;
  return Math.min(parsed, 8);
}


function getEffectiveConfig(bodyConfig) {
  const merged = { ...runtimeConfig };
  if (bodyConfig && typeof bodyConfig === 'object') {
    for (const [k, v] of Object.entries(bodyConfig)) {
      if (typeof v === 'string' && v.trim()) merged[k] = v.trim();
    }
  }
  return merged;
}

function getOrCreateWorkspace(session) {
  const sid = session.session_id;
  if (!workspaces.has(sid)) {
    workspaces.set(sid, {
      session_id: sid,
      session,
      outline_turns: [],
      script_stage: null,
      action_stage: null,
      storyboard_stage: null,
      art_stage: null,
      art_job: null,
      atlas_stage: null,
      camera_fallback_stage: null,
      keyframe_stage: null,
      seedance_stage: null,
      latest_job: null,
      pending_outline: null,
      run_dir: join(runRoot, sid),
    });
  }
  const ws = workspaces.get(sid);
  ws.session = session;
  return ws;
}

async function readSavedJson(directory, file) {
  try {
    return JSON.parse(await readFile(join(directory, file), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

// 视频 Prompt 覆盖：文件由工作台写、seedance-node-v1 读，两边格式必须一致。
const VIDEO_PROMPTS_FILE = '07_video_prompts.json';
const VIDEO_PROMPT_LIMIT = 20000;

async function readVideoPrompts(runDir) {
  const { prompts } = await readPromptOverrides(runDir);
  return prompts;
}

async function setVideoPrompt(runDir, shotId, prompt) {
  const prompts = await readVideoPrompts(runDir);
  if (typeof prompt === 'string' && prompt.trim()) prompts[shotId] = prompt;
  else delete prompts[shotId];
  await mkdir(runDir, { recursive: true });
  await saveJson(join(runDir, VIDEO_PROMPTS_FILE), { updated_at: new Date().toISOString(), prompts });
  return prompts;
}

// 衔接方式覆盖：工作台在「架设机位」面板逐镜改 transition_to_next，分镜原输出保持不动。
// 只有连续/切镜/场结束三个合法值；null 表示恢复跟随分镜。
const TRANSITION_OVERRIDES_FILE = '08_transition_overrides.json';
const STORYBOARD_TRANSITIONS = new Set(['continuous', 'cut', 'scene_end']);

async function readTransitionOverrides(runDir) {
  const saved = await readSavedJson(runDir, TRANSITION_OVERRIDES_FILE);
  const overrides = saved?.overrides;
  if (!overrides || typeof overrides !== 'object') return {};
  return Object.fromEntries(Object.entries(overrides).filter(([, value]) => STORYBOARD_TRANSITIONS.has(value)));
}

async function setTransitionOverride(runDir, shotId, transition) {
  const overrides = await readTransitionOverrides(runDir);
  if (transition) overrides[shotId] = transition;
  else delete overrides[shotId];
  await mkdir(runDir, { recursive: true });
  await saveJson(join(runDir, TRANSITION_OVERRIDES_FILE), { updated_at: new Date().toISOString(), overrides });
  return overrides;
}

/** 返回覆盖后的分镜表副本；原对象不动，避免把用户覆盖写回分镜节点输出。 */
function applyTransitionOverrides(sheet, overrides) {
  const entries = Object.entries(overrides || {}).filter(([, value]) => STORYBOARD_TRANSITIONS.has(value));
  if (!sheet?.shots?.length || !entries.length) return sheet;
  const byShot = new Map(entries);
  return {
    ...sheet,
    shots: sheet.shots.map(shot => byShot.has(shot.shot_id) ? { ...shot, transition_to_next: byShot.get(shot.shot_id) } : shot),
  };
}

// 视频节点配置：.env 的 SEEDANCE_* 覆盖模板里的规格限制，与命令行完全同一套映射。
const seedanceLimits = JSON.parse(await readFile(
  new URL('../seedance生成节点/seedance-node-v1/config.newapi.example.json', import.meta.url), 'utf8'));
function seedanceConfig() {
  return configFromEnv(process.env, seedanceLimits);
}

async function restoreUpstreamStages(directory, session) {
  const stages = { script_stage: null, action_stage: null };
  if (session.stage !== 'confirmed' || !session.last_result?.script_input) return stages;
  const [outline, scriptInput, script, plan] = await Promise.all([
    readSavedJson(directory, '01_outline.json'),
    readSavedJson(directory, '01_script_input.json'),
    readSavedJson(directory, '02_script/script.json'),
    readSavedJson(directory, '02_script/scene_plan.json'),
  ]);
  if (!scriptInput || !isDeepStrictEqual(outline, session.draft_outline)
      || !isDeepStrictEqual(scriptInput, session.last_result.script_input)
      || script?.script_outline !== scriptInput.script_outline) return stages;

  let actionInputs;
  try { actionInputs = buildActionInputs(script); }
  catch { return stages; }
  stages.script_stage = {
    node_id: 'script_node_v1', script_input: scriptInput,
    direction_spec: session.last_result.direction_spec,
    scene_plan: plan?.scene_plan, script, action_inputs: actionInputs,
  };
  const savedActions = await Promise.all(actionInputs.map(async (input, index) => {
    const prefix = '03_actions/' + String(index + 1).padStart(3, '0');
    const [savedInput, result] = await Promise.all([
      readSavedJson(directory, prefix + '_input.json'),
      readSavedJson(directory, prefix + '_result.json'),
    ]);
    if (!isDeepStrictEqual(savedInput, input) || result?.scene_id !== input.scene.id
        || result.status !== 'ready' || result.issues?.length !== 0
        || !Array.isArray(result.action_sequence) || !result.action_sequence.length) return null;
    return result;
  }));
  if (savedActions.every(Boolean)) {
    stages.action_stage = {
      node_id: 'action_sequence_node_v2', action_inputs: actionInputs,
      action_results: savedActions, all_ready: true, failed_scenes: [],
    };
  }
  return stages;
}

async function directories(path) {
  try { return (await readdir(path, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => entry.name); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}

async function savedAt(directory, file) {
  try { return (await stat(join(directory, file))).mtime.toISOString(); }
  catch (error) { if (error.code === 'ENOENT') return ''; throw error; }
}

/** 文件创建时间（用于固定项目排序）；部分文件系统不支持 birthtime 时返回空串。 */
async function bornAt(directory, file) {
  try {
    const { birthtimeMs } = await stat(join(directory, file));
    return birthtimeMs > 0 ? new Date(birthtimeMs).toISOString() : '';
  } catch (error) { if (error.code === 'ENOENT') return ''; throw error; }
}

async function savedSessions(sid) {
  const roots = new Set([runRoot]);
  for (const parent of new Set([dirname(runRoot), dirname(defaultRunRoot), process.cwd()])) {
    for (const name of await directories(parent)) {
      if (name.startsWith('workflow-run-')) roots.add(join(parent, name));
    }
  }
  const found = new Map();
  for (const root of roots) {
    for (const id of sid ? [sid] : (await directories(root)).filter(name => sessionPattern.test(name))) {
      const directory = join(root, id);
      const [session, project, sessionTime, snapshotTime, pendingTime, sessionBirth] = await Promise.all([
        readSavedJson(directory, 'session.json'), readSavedJson(directory, 'project.json'),
        savedAt(directory, 'session.json'),
        savedAt(directory, 'workspace_state.json'), savedAt(directory, 'pending_outline.json'),
        bornAt(directory, 'session.json'),
      ]);
      if (session?.session_id !== id || (!project?.name && !session.last_result && !pendingTime)) continue;
      const updated = [sessionTime, snapshotTime, pendingTime, project?.updated_at || ''].sort().at(-1);
      // 项目位置只由创建时间决定：老项目懒迁移出 created_at 后落盘，之后打开/编辑都不再改顺序。
      if (project && !project.created_at && sessionBirth) {
        project.created_at = sessionBirth;
        await saveJson(join(directory, 'project.json'), project);
      }
      const created = project?.created_at || sessionBirth || project?.updated_at || '';
      const previous = found.get(id);
      if (!previous || session.turn_count > previous.session.turn_count ||
        (session.turn_count === previous.session.turn_count && updated > previous.updated)) {
        found.set(id, { directory, session, project, created, updated });
      }
    }
  }
  return [...found.values()].sort((a, b) =>
    b.created.localeCompare(a.created) || b.updated.localeCompare(a.updated) ||
    a.session.session_id.localeCompare(b.session.session_id));
}

function describeProject(session, project, updated) {
  return {
    session_id: session.session_id,
    name: project?.name || session.draft_outline?.meta?.title_zh || session.draft_outline?.meta?.title_en ||
      session.source_text?.slice(0, 60) || session.session_id,
    stage: session.stage,
    created_at: project?.created_at || null,
    updated_at: updated || project?.updated_at || null,
  };
}

function normalizeProjectName(value) {
  if (typeof value !== 'string') return null;
  const name = value.trim();
  return name && name.length <= 80 && !/[\x00-\x1f\x7f]/.test(name) ? name : null;
}

async function restoreWorkspace(sid) {
  if (workspaces.has(sid)) return workspaces.get(sid);
  if (!sessionPattern.test(sid)) return null;
  const [saved] = await savedSessions(sid);
  if (!saved) return null;
  const { directory, session } = saved;
  const [snapshot, pending, latestTurn] = await Promise.all([
    readSavedJson(directory, 'workspace_state.json'), readSavedJson(directory, 'pending_outline.json'),
    session.last_result && readSavedJson(directory, `01_outline_turns/${String(session.turn_count).padStart(3, '0')}.json`),
  ]);
  let stages = {};
  if (snapshot) {
    if (snapshot.turn_count === session.turn_count) stages = snapshot;
  } else {
    const [upstream, visual] = await Promise.all([
      restoreUpstreamStages(directory, session), readSavedJson(directory, 'visual_state.json'),
    ]);
    stages = upstream;
    if (visual?.turn_count === session.turn_count) {
      stages.art_stage = visual.art_stage;
      if (upstream.action_stage) {
        stages.storyboard_stage = visual.storyboard_stage;
        if (stages.storyboard_stage?.all_ready && stages.art_stage?.all_ready) {
          stages.camera_fallback_stage = visual.camera_fallback_stage;
          stages.keyframe_stage = visual.keyframe_stage;
        }
      }
    }
  }
  // 旧项目曾把图集和任务记录嵌在美术节点内。只迁移已有四视图，不复用旧模板布局。
  if (!Object.hasOwn(stages, 'atlas_stage')) {
    const atlas = stages.art_stage?.scene_atlas_stage;
    if (atlas?.status === 'ready' && atlas.bindings &&
        isDeepStrictEqual(atlas.bindings, stages.art_stage.downstream_bindings?.scene_views_by_location)) {
      stages.atlas_stage = { ...atlas, all_ready: true };
    }
  }
  if (stages.storyboard_stage) {
    stages.storyboard_stage.uses_atlas ??= Boolean(stages.storyboard_stage.uses_art_assets && stages.atlas_stage?.all_ready);
  }
  if (stages.latest_job?.node === 'art') {
    stages.art_job = stages.latest_job;
    stages.latest_job = null;
  }
  if (stages.keyframe_stage) {
    const frames = stages.keyframe_stage;
    stages.keyframe_stage = await restoreSavedKeyframes(frames,
      stages.storyboard_stage?.storyboard_sheet, stages.camera_fallback_stage);
    if (stages.keyframe_stage !== frames && stages.latest_job?.node === 'keyframe'
        && !stages.latest_job.shot_id && stages.latest_job.status === 'failed') {
      const failures = stages.keyframe_stage.failed_shots;
      stages.latest_job = {
        ...stages.latest_job,
        status: failures.length ? 'failed' : 'completed',
        error: failures.length ? failures.map(shot => shot.shot_id + '：' + shot.issue).join('；') : null,
      };
    }
  }
  if (workspaces.has(sid)) return workspaces.get(sid);
  const ws = getOrCreateWorkspace(session);
  ws.run_dir = directory;
  if (['outline_node_v1','outline_node_v2'].includes(latestTurn?.node_id)) {
    const { session: _session, ...turn } = latestTurn;
    ws.outline_turns.push(turn);
  }
  for (const key of persistedStages) ws[key] = stages[key] ?? null;
  if (pending?.turn === session.turn_count + 1) ws.pending_outline = pending;
  ws.latest_job = stages.latest_job?.node === 'camera' ? null : stages.latest_job || null;
  ws.art_job = stages.art_job || null;
  for (const record of [ws.latest_job, ws.art_job]) {
    if (record?.status !== 'running') continue;
    record.status = 'interrupted';
    record.error = '服务已重启，可以继续运行此节点';
    recordWorkflowNodeIssues(logNodeFor(record), '恢复节点任务', record, ws);
  }
  return ws;
}

async function saveJson(filePath, value) {
  const tmpPath = `${filePath}.${randomUUID()}.tmp`;
  await writeFile(tmpPath, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
  await rename(tmpPath, filePath);
}

async function readBodyJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 4 * 1024 * 1024) throw new Error('请求体过大（超过 4MB）');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  const body = raw ? JSON.parse(raw) : {};
  const context = nodeRequests.get(req);
  if (context) {
    context.session_id = body?.session_id ?? body?.session?.session_id;
    context.shot_id = body?.shot_id ?? (Array.isArray(body?.shot_ids)
      ? body.shot_ids.filter(id => typeof id === 'string').join('、') : undefined);
  }
  return body;
}

function sendJson(res, status, data) {
  const context = nodeRequests.get(res.req);
  if (context && status >= 400) {
    recordWorkflowNodeIssues(context.node, '工作台节点请求', {
      status: status >= 500 ? 'failed' : 'invalid_input',
      stage: 'request', code: `HTTP ${status}`, issue: data?.error,
    }, context);
  }
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(data));
}

async function beginJob(ws, job, requestId, input, includeVisual, invalidates = invalidatedStages[job.node]) {
  jobs.set(job.job_id, job);
  if (!ws) return;
  const fingerprint = createHash('sha256').update(JSON.stringify([job.node, job.model, input])).digest('hex');
  const slot = jobSlot(job.node);
  const previous = ws[slot];
  const canResume = previous?.fingerprint === fingerprint && ['failed', 'interrupted'].includes(previous.status);
  const record = {
    job_id: job.job_id, node: job.node, status: 'running', request_id: requestId || null,
    fingerprint, checkpoint_id: canResume ? previous.checkpoint_id : job.job_id,
    started_at: job.started_at,
    ...(job.shot_id && { shot_id: job.shot_id, camera_source: job.camera_source }),
    ...(job.shot_ids?.length > 1 && { shot_ids: job.shot_ids }),
    ...(typeof includeVisual === 'boolean' && { include_visual: includeVisual }),
  };
  const oldArtJob = ws.art_job;
  if (invalidates.includes('art_stage')) ws.art_job = null;
  const invalidated = invalidates.map(key => [key, ws[key]]);
  for (const [key] of invalidated) ws[key] = null;
  ws[slot] = record;
  try { await saveWorkspace(ws); }
  catch (error) {
    for (const [key, value] of invalidated) ws[key] = value;
    ws[slot] = previous;
    if (invalidates.includes('art_stage')) ws.art_job = oldArtJob;
    jobs.delete(job.job_id);
    throw error;
  }
  const dir = join(job.run_dir, 'checkpoints', record.checkpoint_id);
  return {
    read: file => canResume ? readSavedJson(dir, file + '.json') : null,
    async write(file, value) {
      await mkdir(dir, { recursive: true });
      await saveJson(join(dir, file + '.json'), value);
    },
  };
}

const loggableStages = new Set(['outline', 'script', 'action', 'action_sequence', 'storyboard',
  'art', 'scene_atlas', 'camera_fallback', 'keyframe', 'seedance']);

// pipeline / media 这类聚合任务没有自己的 agent.md，按当前或最近的真实节点事件归因，避免失败被静默丢弃。
function logNodeFor(job) {
  const failedStage = Object.entries(job?.stages || {})
    .find(([, stage]) => stage?.status === 'failed')?.[0];
  const eventStage = [...(job?.events || [])].reverse()
    .map(event => event?.stage).find(stage => loggableStages.has(stage));
  const declared = job?.node === 'pipeline' ? job?.current_stage : job?.node;
  return [declared, failedStage, eventStage, job?.node].find(stage => loggableStages.has(stage)) ?? 'outline';
}

async function finishJob(ws, job, error = job.error) {
  const status = error ? 'failed' : 'completed';
  const finishedAt = new Date().toISOString();
  const node = logNodeFor(job);
  if (error && (!job.result || error !== job.error)) {
    recordWorkflowNodeIssues(node, '工作流任务失败', { status, issue: error }, job);
  }
  if (ws) {
    const slot = jobSlot(job.node);
    const record = { ...ws[slot], status, error, finished_at: finishedAt, events: job.events };
    ws[slot] = record;
    try {
      await saveWorkspace(ws);
    } catch (saveError) {
      error = '保存节点结果失败：' + saveError.message;
      ws[slot] = { ...record, status: 'failed', error };
      recordWorkflowNodeIssues(node, '保存节点结果', ws[slot], job);
    }
  }
  job.status = error ? 'failed' : 'completed';
  job.error = error;
  job.finished_at = finishedAt;
}

async function findJob(jobId, sid) {
  if (jobs.has(jobId)) return jobs.get(jobId);
  const ws = await restoreWorkspace(sid || '');
  const record = ws?.art_job?.job_id === jobId ? ws.art_job : ws?.latest_job;
  if (record?.job_id !== jobId) return null;
  const node = record.node === 'action_sequence' ? 'action' : record.node;
  const stage = ws[node + '_stage'];
  const result = node === 'storyboard' && record.status === 'failed' && stage?.all_ready ? null : stage || null;
  return { ...record, events: record.events || [], result };
}

function respondExistingJob(res, ws, requestId) {
  const job = requestId && ws?.art_job?.request_id === requestId ? ws.art_job : ws?.latest_job;
  if (!requestId || job?.request_id !== requestId || job.status === 'interrupted') return false;
  sendJson(res, 200, { job_id: job.job_id, node: job.node, status: job.status });
  return true;
}

async function persistOutlineTurn(directory, session, turnResult, details) {
  const dir = join(directory, '01_outline_turns');
  await mkdir(dir, { recursive: true });
  await saveJson(join(dir, String(turnResult.turn_number).padStart(3, '0') + '.json'), { ...turnResult, ...details });
  if (turnResult.stage === 'confirmed') {
    const bundle = buildFinalBundle(session);
    await saveJson(join(directory, '01_outline_bundle.json'), bundle);
  }
  await saveJson(join(directory, 'session.json'), session);
  return directory;
}

function formatEventMessage(ev) {
  switch (ev.type) {
    case 'stage_start':
      return `开始阶段：${ev.label}`;
    case 'script_planned':
      return `全剧拆场完成，共 ${ev.total_scenes} 场（${(ev.scene_ids || []).join('、')}）`;
    case 'script_scene_done':
      return `场戏剧本扩写完成：第 ${ev.scene_index}/${ev.total_scenes} 场 ${ev.scene_id}（${ev.location || ''}）`;
    case 'action_scene_start':
      return `正在拆解第 ${ev.scene_index}/${ev.total_scenes} 场（${ev.scene_id}）动作单元...`;
    case 'action_scene_done':
      return `动作单元拆解完成：${ev.scene_id} 共 ${ev.action_count} 个动作单元`;
    case 'storyboard_scene_start':
      return `正在规划第 ${ev.scene_index}/${ev.total_scenes} 场（${ev.scene_id}）镜头与运镜...`;
    case 'storyboard_model_progress': {
      const detail = ev.phase === 'headers' ? '网关已开始流式响应' : '已收到模型生成的第一段正文';
      return `${ev.scene_id} 第 ${ev.attempt} 次请求：${detail}（${Math.round(ev.elapsed_ms / 1000)} 秒）`;
    }
    case 'storyboard_attempt':
      return `${ev.scene_id} 第 ${ev.attempt} 次：${ev.status === 'ready' ? '分镜校验通过' : ev.issues.join('；')}`;
    case 'storyboard_scene_done':
      return `分镜规划完成：${ev.scene_id} 共 ${ev.shot_count} 个镜头`;
    case 'visual_shot_start':
      return `正在生成 ${ev.shot_id} 的${visualStages[ev.stage]?.label || ev.stage}`;
    case 'visual_shot_done':
      return `${ev.shot_id}：${ev.status === 'succeeded' ? '已生成' : ev.status}`;
    case 'seedance_shot_start':
      return `正在生成 ${ev.shot_id} 的视频（${ev.mode === 'continuous' ? '首帧 + 尾帧' : '首帧'}模式）`;
    case 'seedance_shot_done':
      return `${ev.shot_id}：${ev.status === 'succeeded' ? '视频已生成' : ev.status}${ev.task_id ? `（任务 ${ev.task_id}）` : ''}${ev.error?.message ? `。${ev.error.message}` : ''}`;
    case 'scene_atlas_done': {
      const matched = (ev.matched_locations || []).map(item => item.location_id);
      const missed = (ev.unmatched_locations || []).map(item => item.location_id);
      return `场景图集 ${ev.status}：命中 ${matched.length} 个地点${matched.length ? `（${matched.join('、')}）` : ''}${missed.length ? `，待选图集 ${missed.join('、')}` : ''}`;
    }
    case 'art_plan_batch':
      return `正在${ev.compact ? '精简' : ''}规划美术设定：${ev.ids.join('、')}`;
    case 'art_plan_retry':
      return `正在调整美术规划请求（${ev.ids.join('、')}）：${ev.issue}`;
    case 'art_plan_reused':
      return '沿用已校验的资产计划，继续生成缺失图片';
    case 'asset_start':
      return `正在生图：${ev.name || ev.id || ev.location_id}`;
    case 'asset_done':
      return `${ev.kind} · ${ev.id || ev.location_id || ''}：${ev.status}`;
    case 'media_shot_done':
      return `画面处理完成：${ev.shot_id}（机位：${ev.camera_status}，首帧：${ev.keyframe_status}）`;
    case 'stage_done':
      return ev.all_ready === false ? `阶段未通过：${ev.stage}` : `阶段完成：${ev.stage}`;
    case 'stage_error':
      return `阶段${ev.all_ready === false ? '未通过' : '异常'}（${ev.stage}）：${ev.error}`;
    case 'workflow_complete':
      return `全链路生成完毕！共 ${ev.total_scenes} 场、${ev.total_shots} 个镜头，估算总时长 ${ev.estimated_total_duration_seconds} 秒。`;
    default:
      return ev.type;
  }
}

function buildOutlineTurnDetails(result, stateUpdaterOutput, step1Ms, step2Ms, totalMs, models, turnInputPayload) {
  let downstreamPreview = null;
  try {
    downstreamPreview = buildFinalBundle(result.session);
  } catch {
    downstreamPreview = null;
  }
  return {
    node_id: result.session.node_state ? 'outline_node_v2' : 'outline_node_v1',
    turn_number: result.turn_number,
    input_payload: turnInputPayload,
    state_updater_output: stateUpdaterOutput || {
      stage: result.stage,
      next_focus: result.next_focus,
      changed_fields: result.changed_fields,
      change_summary: result.change_summary,
      guardrail_notes: result.guardrail_notes,
      missing_items: result.missing_items,
      draft_outline: result.draft_outline,
    },
    director_guide_output: {
      assistant_reply: result.assistant_reply,
      option_groups: result.option_groups,
      ui_hints: result.ui_hints,
    },
    downstream_preview: downstreamPreview
      ? {
          script_input: downstreamPreview.script_input,
          direction_spec: downstreamPreview.direction_spec,
          art_input: downstreamPreview.art_input,
        }
      : null,
    durations: {
      step1_ms: step1Ms,
      step2_ms: step2Ms,
      total_ms: totalMs,
    },
    models: {
      outline_updater: models.outlineUpdaterModel.model,
      outline_guide: models.outlineGuideModel.model,
    },
  };
}

const MIME_MAP = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
};
const uiAssets = {
  '/': ['projects.html', 'text/html'],
  '/projects.css': ['projects.css', 'text/css'],
  '/projects.js': ['projects.js', 'text/javascript'],
  '/art-library': ['art-library.html', 'text/html'],
  '/art-library.js': ['art-library.js', 'text/javascript'],
  '/art-library.css': ['art-library.css', 'text/css'],
  '/workflow': ['index.html', 'text/html'],
  '/workbench.css': ['workbench.css', 'text/css'],
  '/workbench.js': ['workbench.js', 'text/javascript'],
};
const atlasImageRoot = new URL('../scene_atlas_v1/images/', import.meta.url);

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${host}:${port}`);
    const sessionId = url.searchParams.get('session');
    if (req.method === 'POST') {
      const node = url.pathname.match(/^\/api\/node\/([^/]+)/)?.[1];
      if (loggableStages.has(node)) {
        nodeRequests.set(req, { node });
      } else if (['/api/session/start', '/api/session/turn', '/api/pipeline/start'].includes(url.pathname)) {
        nodeRequests.set(req, { node: 'outline' });
      } else if (['/api/scene-preview','/api/node/atlas'].includes(url.pathname)) {
        nodeRequests.set(req, { node: 'scene_atlas' });
      }
    }

    if (req.method === 'GET' && url.pathname === '/' && sessionPattern.test(sessionId || '')) {
      res.writeHead(302, { location: '/workflow?session=' + sessionId, 'cache-control': 'no-store' });
      res.end();
      return;
    }
    if (req.method === 'GET' && url.pathname === '/workflow' && !sessionPattern.test(sessionId || '')) {
      res.writeHead(302, { location: '/', 'cache-control': 'no-store' });
      res.end();
      return;
    }

    if (req.method === 'GET' && Object.hasOwn(uiAssets, url.pathname)) {
      const [file, type] = uiAssets[url.pathname];
      const content = await readFile(new URL('./ui/' + file, import.meta.url));
      res.writeHead(200, { 'content-type': type + '; charset=utf-8', 'cache-control': 'no-store' });
      res.end(content);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/example') {
      sendJson(res, 200, exampleInput);
      return;
    }

    // 与流水线共用磁盘索引；浏览图集不依赖项目或大纲状态。
    if (req.method === 'GET' && url.pathname === '/api/scene-atlases') {
      const index = await loadAtlasIndex();
      sendJson(res, 200, {
        entries: index.entries.filter(entry => entry.status === 'ready').map(entry => ({
          atlas_id: entry.atlas_id,
          name: entry.name || entry.label || entry.variant,
          location: SCENE_TYPES[entry.scene_type].label,
          scene_type: entry.scene_type,
          style: entry.style,
          style_name: entry.style_name || ATLAS_STYLES[entry.style].label,
          views: VIEW_DIRECTIONS.map(direction => ({
            direction,
            angle: entry.views[direction].angle,
            url: '/api/scene-atlas-image?' + new URLSearchParams({ atlas_id: entry.atlas_id, view: direction }),
          })),
        })),
      });
      return;
    }

    // 只按已登记条目取原图，兼容旧图集在 images/ 之外的存储位置。
    if (req.method === 'GET' && url.pathname === '/api/scene-atlas-image') {
      const index = await loadAtlasIndex();
      const entry = index.entries.find(item => item.atlas_id === url.searchParams.get('atlas_id') && item.status === 'ready');
      const direction = url.searchParams.get('view');
      if (!entry || !VIEW_DIRECTIONS.includes(direction)) {
        sendJson(res, 404, { error: '找不到图集视角' });
        return;
      }
      const path = resolveAtlasPath(entry.views[direction].image);
      const mime = MIME_MAP[extname(path).toLowerCase()];
      if (!mime) {
        sendJson(res, 400, { error: '不支持的图片格式' });
        return;
      }
      const content = await readFile(path).catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (!content) {
        sendJson(res, 404, { error: '找不到图集原图' });
        return;
      }
      res.writeHead(200, { 'content-type': mime, 'cache-control': 'no-cache' });
      res.end(content);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/health') {
      const status = inspectWorkflowConfig(process.env, runtimeConfig);
      sendJson(res, 200, { ok: true, ...status, run_dir: runRoot, workflow_nodes:workflowNodes });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/config') {
      const body = await readBodyJson(req);
      const allowedKeys = [
        'api_key',
        'api_url',
        'model',
        'outline_model',
        'outline_updater_model',
        'outline_guide_model',
        'script_model',
        'action_model',
        'storyboard_model',
        'image_api_key',
        'image_api_url',
        'image_model',
      ];
      const next = { ...runtimeConfig };
      for (const key of allowedKeys) {
        if (Object.hasOwn(body, key)) {
          const val = typeof body[key] === 'string' ? body[key].trim() : '';
          if (val) next[key] = val;
          else delete next[key];
        }
      }
      runtimeConfig = next;
      const status = inspectWorkflowConfig(process.env, runtimeConfig);
      sendJson(res, 200, { ok: true, ...status, run_dir: runRoot, workflow_nodes:workflowNodes });
      return;
    }

    if (req.method === 'GET' && ['/api/projects', '/api/sessions'].includes(url.pathname)) {
      const records = await savedSessions();
      const projects = records.map(({ session, project, updated }) => describeProject(session, project, updated));
      sendJson(res, 200, url.pathname === '/api/projects' ? projects : projects.map(({ name, ...rest }) => ({ ...rest, title: name })));
      return;
    }

    const renameMatch = req.method === 'PATCH' && url.pathname.match(/^\/api\/projects\/(outline-[0-9a-f]{8})$/);
    const createProject = req.method === 'POST' && url.pathname === '/api/projects';
    if (createProject || renameMatch) {
      const body = await readBodyJson(req);
      const name = normalizeProjectName(body?.name);
      if (!name) {
        sendJson(res, 400, { error: '请输入 1 至 80 字的项目名称' });
        return;
      }
      let session, directory;
      if (createProject) {
        session = createOutlineSession();
        directory = join(runRoot, session.session_id);
        await mkdir(runRoot, { recursive: true });
        await mkdir(directory);
        await saveJson(join(directory, 'session.json'), session);
      } else {
        const [saved] = await savedSessions(renameMatch[1]);
        if (!saved) {
          sendJson(res, 404, { error: '找不到该项目' });
          return;
        }
        ({ session, directory } = saved);
      }
      const now = new Date().toISOString();
      const previousProject = createProject ? null : await readSavedJson(directory, 'project.json');
      const project = {
        ...previousProject,
        name,
        created_at: previousProject?.created_at || now,
        updated_at: now,
      };
      await saveJson(join(directory, 'project.json'), project);
      sendJson(res, createProject ? 201 : 200, describeProject(session, project));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/session/state') {
      const sid = url.searchParams.get('session_id') || '';
      const ws = await restoreWorkspace(sid);
      if (!ws) {
        sendJson(res, 404, { error: '找不到对应会话状态' });
        return;
      }
      const pending = ws.pending_outline;
      const project = await readSavedJson(ws.run_dir, 'project.json');
      const transitionOverrides = await readTransitionOverrides(ws.run_dir);
      sendJson(res, 200, {
        ...ws,
        ...(ws.storyboard_stage?.storyboard_sheet && {
          storyboard_stage: { ...ws.storyboard_stage,
            storyboard_sheet: applyTransitionOverrides(ws.storyboard_stage.storyboard_sheet, transitionOverrides) },
        }),
        project: describeProject(ws.session, project),
        video_prompts: await readVideoPrompts(ws.run_dir),
        pending_outline: pending && { turn: pending.turn, input: pending.input,
          status: outlineRequests.has(sid) ? 'running' : 'interrupted' },
      });
      return;
    }

    // 逐镜衔接方式覆盖：读当前覆盖与分镜默认值，「架设机位」面板用。
    if (req.method === 'GET' && url.pathname === '/api/node/storyboard/transitions') {
      const sid = url.searchParams.get('session_id') || '';
      const ws = await restoreWorkspace(sid);
      if (!ws) {
        sendJson(res, 404, { error: '找不到对应会话状态' });
        return;
      }
      const rawShots = ws.storyboard_stage?.storyboard_sheet?.shots || [];
      sendJson(res, 200, {
        overrides: await readTransitionOverrides(ws.run_dir),
        defaults: Object.fromEntries(rawShots.map(shot => [shot.shot_id, shot.transition_to_next ?? null])),
      });
      return;
    }

    // 保存或恢复单镜衔接方式；transition 为 null 时删除覆盖，回到分镜输出。
    if (req.method === 'POST' && url.pathname === '/api/node/storyboard/transition') {
      const body = await readBodyJson(req);
      const ws = await restoreWorkspace(body.session_id || '');
      if (!ws) {
        sendJson(res, 404, { error: '找不到对应会话状态' });
        return;
      }
      const shotId = typeof body.shot_id === 'string' ? body.shot_id : '';
      const transition = body.transition ?? null;
      if (!ws.storyboard_stage?.storyboard_sheet?.shots?.some(shot => shot.shot_id === shotId)) {
        sendJson(res, 400, { error: '找不到这个镜头：' + shotId });
        return;
      }
      if (transition !== null && !STORYBOARD_TRANSITIONS.has(transition)) {
        sendJson(res, 400, { error: '衔接方式只能是 continuous、cut、scene_end，或 null（恢复默认）' });
        return;
      }
      const overrides = await setTransitionOverride(ws.run_dir, shotId, transition);
      sendJson(res, 200, { ok: true, overrides });
      return;
    }

    // 预览只读。应用图集时仅重置依赖已更换四视图的镜头。
    if (req.method === 'POST' && ['/api/scene-preview', '/api/node/atlas'].includes(url.pathname)) {
      const body = await readBodyJson(req);
      const ws = await restoreWorkspace(body.session_id || '');
      if (ws?.session.stage !== 'confirmed') {
        sendJson(res, 400, { error: '请先确认大纲定稿' });
        return;
      }
      const style = body.scene_atlas_style || 'auto';
      if (style !== 'auto' && !Object.hasOwn(ATLAS_STYLES, style)) {
        sendJson(res, 400, { error: '未知图集风格' });
        return;
      }
      const outline = ws.session.draft_outline;
      const apply = url.pathname === '/api/node/atlas';
      const scenes = ws.script_stage?.script?.scenes;
      if (!scenes?.length) return sendJson(res, 400, { error: '请先完成剧本节点，确定实际出镜地点' });
      if (apply && rejectRunningJob(res, ws.session_id, 'atlas')) return;
      const atlas = await matchSceneAtlas({ outline, scenes, sceneInput:ws.script_stage?.script?.packages?.scene_input }, {
        style, allowAnyStyle: Boolean(body.scene_atlas_allow_any_style),
        variant: body.scene_atlas_variant, atlasByLocation: body.scene_atlas_by_location,
        runDir: apply ? ws.run_dir : null,
      });
      let invalidated = false;
      if (apply) {
        if (rejectRunningJob(res, ws.session_id, 'atlas')) return;
        if (ws.script_stage?.script?.scenes !== scenes) return sendJson(res, 409, { error: '剧本已更新，请重新选择图集' });
        const sameAtlas = atlas.sceneFile && ws.atlas_stage?.sceneFile
          ? isDeepStrictEqual(ws.atlas_stage.scene,atlas.scene) &&
            isDeepStrictEqual(ws.atlas_stage.matched.map(m=>m.atlas_id),atlas.matched.map(m=>m.atlas_id))
          : isDeepStrictEqual(ws.atlas_stage?.bindings, atlas.bindings);
        invalidated = !sameAtlas && Boolean(ws.storyboard_stage?.uses_atlas);
        if (invalidated) {
          for (const key of shotStages) ws[key] = null;
          if (['storyboard', 'camera_fallback', 'keyframe'].includes(ws.latest_job?.node)) ws.latest_job = null;
        }
        ws.atlas_stage = atlas;
        await saveWorkspace(ws);
      }
      sendJson(res, 200, {
        atlas_input: atlas.input, atlas_stage: atlas, invalidated,
        styles: Object.values(ATLAS_STYLES).map(({ id, label }) => ({ id, label })),
      });
      return;
    }

    // 只提供运行目录、已恢复会话和预置场景图集中的图片。
    if (req.method === 'GET' && url.pathname === '/api/media') {
      const path = url.searchParams.get('path') || '';
      const within = (root, file) => {
        const rel = relative(root, file);
        return rel && rel !== '..' && !rel.startsWith('../') && !isAbsolute(rel);
      };
      const roots = [runRoot, resolve(fileURLToPath(atlasImageRoot)), ...Array.from(workspaces.values(), ws => ws.run_dir)];
      const requested = resolve(path);
      if (!path || !roots.some(root => within(root, requested))) {
        sendJson(res, 403, { error: '不允许访问运行目录之外的文件' });
        return;
      }
      const [file, ...canonicalRoots] = await Promise.all(
        [requested, ...roots].map(item => realpath(item).catch(() => null)),
      );
      if (!file) {
        sendJson(res, 404, { error: '找不到生成图片' });
        return;
      }
      if (!canonicalRoots.some(root => root && within(root, file))) {
        sendJson(res, 403, { error: '不允许访问运行目录之外的文件' });
        return;
      }
      const mime = MIME_MAP[extname(file).toLowerCase()];
      if (!mime) {
        sendJson(res, 400, { error: '不支持的文件格式' });
        return;
      }
      // 视频走浏览器的 <video>：必须支持 Range（Safari 没有 206 直接不播，Chrome 拖动进度条也依赖它）。
      const info = await stat(file);
      const total = info.size;
      const headers = { 'content-type': mime, 'accept-ranges': 'bytes' };
      const match = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || '').trim());
      if (match && (match[1] !== '' || match[2] !== '') && total > 0) {
        let start = match[1] === '' ? total - Number(match[2]) : Number(match[1]);
        let end = match[2] === '' ? total - 1 : Number(match[2]);
        start = Math.max(0, Math.min(start, total - 1));
        end = Math.max(start, Math.min(end, total - 1));
        res.writeHead(206, {
          ...headers,
          'content-range': `bytes ${start}-${end}/${total}`,
          'content-length': end - start + 1,
        });
        const stream = createReadStream(file, { start, end });
        stream.on('error', () => res.destroy());
        res.on('close', () => stream.destroy());
        stream.pipe(res);
        return;
      }
      res.writeHead(200, { ...headers, 'content-length': total });
      res.end(await readFile(file));
      return;
    }

    const outlineStart = url.pathname === '/api/session/start';
    if (req.method === 'POST' && (outlineStart || url.pathname === '/api/session/turn')) {
      const body = await readBodyJson(req);
      if (body.session_id && !sessionPattern.test(body.session_id)) {
        sendJson(res, 400, { error: '无效的会话 ID' });
        return;
      }
      const existing = await restoreWorkspace(body.session_id || '');
      const current = outlineStart && !existing?.session.turn_count
        ? createOutlineSession({ source_text: body.source_text, session_id: body.session_id })
        : existing?.session || body.session;
      if (!sessionPattern.test(current?.session_id || '')) {
        sendJson(res, 404, { error: '找不到对应会话，请重新开始' });
        return;
      }
      const sid = current.session_id;
      const active = outlineRequests.get(sid);
      const expectedTurn = outlineStart ? 1 : body.turn_number ?? current.turn_count + 1;
      if (active?.turn === expectedTurn) {
        sendJson(res, 200, await active.promise);
        return;
      }
      if (expectedTurn === current.turn_count && current.last_result) {
        sendJson(res, 200, { ...current.last_result, session: current, saved_dir: existing?.run_dir });
        return;
      }
      if (rejectRunningJob(res, sid)) return;
      if (expectedTurn !== current.turn_count + 1) {
        sendJson(res, 409, { error: '会话已更新，请重新打开当前会话' });
        return;
      }
      const models = createWorkflowModels(process.env, getEffectiveConfig(body.model_config));
      const input = outlineStart ? { source_text: body.source_text || '', user_text: body.initial_user_text || '' } : body.turn_input;
      const ws = existing || getOrCreateWorkspace(current);
      const saved = ws.pending_outline;
      const pending = {
        turn: expectedTurn, input, started_at: new Date().toISOString(),
        ...(saved?.turn === expectedTurn && isDeepStrictEqual(saved.input, input) && { state_updater: saved.state_updater }),
      };
      ws.pending_outline = pending;
      const promise = (async () => {
        const startedAt = Date.now();
        let step1EndAt = startedAt;
        await mkdir(ws.run_dir, { recursive: true });
        if (!current.last_result) await saveJson(join(ws.run_dir, 'session.json'), current);
        await saveJson(join(ws.run_dir, 'pending_outline.json'), pending);
        const result = await stepOutlineTurn(current, input, models, {
          savedState: pending.state_updater,
          async onStateUpdated(state) {
            step1EndAt = Date.now();
            pending.state_updater = state;
            await saveJson(join(ws.run_dir, 'pending_outline.json'), pending);
          },
        });
        const totalMs = Date.now() - startedAt;
        const step1Ms = step1EndAt - startedAt;
        const details = buildOutlineTurnDetails(result, pending.state_updater, step1Ms, totalMs - step1Ms, totalMs, models, input);
        const savedDir = await persistOutlineTurn(ws.run_dir, result.session, result, details);
        ws.session = result.session;
        ws.outline_turns.push(details);
        ws.pending_outline = null;
        for (const key of persistedStages) ws[key] = null;
        ws.latest_job = null;
        ws.art_job = null;
        await saveWorkspace(ws);
        return { ...result, ...details, saved_dir: savedDir };
      })().finally(() => outlineRequests.delete(sid));
      outlineRequests.set(sid, { turn: expectedTurn, promise });
      sendJson(res, 200, await promise);
      return;
    }

    // ==================== 节点 2：单独调用剧本 Node（script_node_v1） ====================
    if (req.method === 'POST' && url.pathname === '/api/node/script') {
      const body = await readBodyJson(req);
      const restored = await restoreWorkspace(body.session_id || '');
      const current = restored?.session || body.session;
      if (respondExistingJob(res, restored, body.request_id) || rejectRunningJob(res, current?.session_id || body.session_id)) return;
      const outline = body.outline || current?.draft_outline || null;
      const scriptInputOverride = body.script_input || current?.last_result?.script_input || null;
      if (!outline && !scriptInputOverride && !body.script_outline) {
        sendJson(res, 400, { error: '缺少可用的大纲或 script_input，请先完成大纲交互' });
        return;
      }
      const models = createWorkflowModels(process.env, getEffectiveConfig(body.model_config));
      const jobId = 'job-script-' + randomUUID().slice(0, 8);
      const sessionDirName = current?.session_id || body.session_id || jobId;
      const workspace = restored || (sessionPattern.test(current?.session_id || '') ? getOrCreateWorkspace(current) : null);
      const jobRunDir = workspace?.run_dir || join(runRoot, jobId);

      const job = {
        job_id: jobId,
        node: 'script',
        node_label: scriptInputOverride?.logline ? '剧本 V2' : '剧本 V1',
        model: models.scriptModel.model,
        session_id: current?.session_id || body.session_id || null,
        status: 'running',
        events: [],
        run_dir: jobRunDir,
        error: null,
        result: null,
        started_at: new Date().toISOString(),
        finished_at: null,
      };
      const stageInput = scriptInputOverride
        ? { script_input: scriptInputOverride, outline, direction_spec: body.direction_spec ?? current?.last_result?.direction_spec }
        : outline
          ? { outline }
          : { script_outline: body.script_outline };

      const checkpoint = await beginJob(workspace, job, body.request_id, stageInput, body.include_visual);
      runScriptStage(stageInput, models.scriptModel, {
        checkpoint,
        runDir: jobRunDir,
        onEvent(ev) {
          job.events.push({ ...ev, message: formatEventMessage(ev) });
        },
      })
        .then(async resData => {
          job.result = {
            node_id: resData.script.packages ? 'script_node_v2' : 'script_node_v1',
            model: models.scriptModel.model,
            run_dir: jobRunDir,
            ...resData,
          };
          if (workspace) workspace.script_stage = job.result;
          await finishJob(workspace, job);
          console.log(`[${new Date().toLocaleTimeString()}] ${sessionDirName} 剧本 Node 完成（${resData.script.scenes.length} 场，耗时 ${(resData.duration_ms / 1000).toFixed(1)}s）`);
        })
        .catch(err => finishJob(workspace, job, err.message || '剧本 Node 执行失败'));

      sendJson(res, 200, { job_id: jobId, node: 'script', model: models.scriptModel.model, run_dir: jobRunDir, status: 'running' });
      return;
    }

    // ==================== 节点 3：单独调用 Action Node（action_sequence_node_v2） ====================
    if (req.method === 'POST' && url.pathname === '/api/node/action') {
      const body = await readBodyJson(req);
      const ws = await restoreWorkspace(body.session_id || '');
      if (respondExistingJob(res, ws, body.request_id) || rejectRunningJob(res, body.session_id, 'action_sequence')) return;
      const actionInputs = body.action_inputs || ws?.script_stage?.action_inputs;
      if (!Array.isArray(actionInputs) || !actionInputs.length) {
        sendJson(res, 400, { error: '缺少上游剧本 Node 产出的 action_inputs，请先运行剧本 Node' });
        return;
      }
      const models = createWorkflowModels(process.env, getEffectiveConfig(body.model_config));
      const jobId = 'job-action-' + randomUUID().slice(0, 8);
      const sessionDirName = ws?.session_id || body.session_id || jobId;
      const jobRunDir = ws?.run_dir || join(runRoot, jobId);

      const job = {
        job_id: jobId,
        node: 'action_sequence',
        node_label: actionInputs[0]?.sceneKey ? '动作 V3' : '动作 V2',
        model: models.actionModel.model,
        session_id: ws?.session_id || body.session_id || null,
        status: 'running',
        events: [],
        run_dir: jobRunDir,
        error: null,
        result: null,
        started_at: new Date().toISOString(),
        finished_at: null,
      };
      const checkpoint = await beginJob(ws, job, body.request_id, actionInputs, body.include_visual);
      runActionStage(actionInputs, models.actionModel, {
        checkpoint,
        runDir: jobRunDir,
        maxAttempts: body.max_attempts ?? 2,
        onEvent(ev) {
          job.events.push({ ...ev, message: formatEventMessage(ev) });
        },
      })
        .then(async resData => {
          if (!resData.all_ready) {
            job.error = resData.failed_scenes.map(f => f.reason).join('；');
          }
          job.result = {
            node_id: actionInputs[0]?.sceneKey ? 'action_sequence_node_v3' : 'action_sequence_node_v2',
            model: models.actionModel.model,
            run_dir: jobRunDir,
            ...resData,
          };
          if (ws) ws.action_stage = job.result;
          await finishJob(ws, job);
          console.log(`[${new Date().toLocaleTimeString()}] ${sessionDirName} Action Node 结束（ready=${resData.all_ready}，耗时 ${(resData.duration_ms / 1000).toFixed(1)}s）`);
        })
        .catch(err => finishJob(ws, job, err.message || 'Action Node 执行失败'));

      sendJson(res, 200, { job_id: jobId, node: 'action_sequence', model: models.actionModel.model, run_dir: jobRunDir, status: 'running' });
      return;
    }

    // ==================== 节点 4：单独调用分镜 Node（storyboard_node_v1） ====================
    if (req.method === 'POST' && url.pathname === '/api/node/storyboard') {
      const body = await readBodyJson(req);
      const ws = await restoreWorkspace(body.session_id || '');
      if (respondExistingJob(res, ws, body.request_id) || rejectRunningJob(res, body.session_id, 'storyboard')) return;
      const scriptStage = ws?.script_stage;
      const actionStage = ws?.action_stage;

      const script = body.script || scriptStage?.script;
      const actionInputs = body.action_inputs || actionStage?.action_inputs || scriptStage?.action_inputs;
      const actionResults = body.action_results || actionStage?.action_results;
      if (!script || !Array.isArray(actionInputs) || !Array.isArray(actionResults)) {
        sendJson(res, 400, { error: '缺少上游 Action Node 产出，请先运行 Action Node' });
        return;
      }
      if (actionResults.some(r => r?.status !== 'ready')) {
        sendJson(res, 400, { error: '上游 Action Node 存在未就绪（非 ready）场次，请先重跑 Action Node' });
        return;
      }

      const useAtlas = script.packages ? true : body.use_atlas ?? body.use_art_assets ?? body.include_visual;
      if (useAtlas && !ws?.atlas_stage?.all_ready) {
        sendJson(res, 400, { error: '请先为剧本出镜地点选择可用的场景图集' });
        return;
      }
      const models = createWorkflowModels(process.env, getEffectiveConfig(body.model_config));
      const jobId = 'job-storyboard-' + randomUUID().slice(0, 8);
      const sessionDirName = ws?.session_id || body.session_id || jobId;
      const jobRunDir = ws?.run_dir || join(runRoot, jobId);

      const job = {
        job_id: jobId,
        node: 'storyboard',
        node_label: script.packages ? '分镜 V2' : '分镜 V1',
        model: models.storyboardModel.model,
        session_id: ws?.session_id || body.session_id || null,
        status: 'running',
        events: [],
        run_dir: jobRunDir,
        error: null,
        result: null,
        started_at: new Date().toISOString(),
        finished_at: null,
      };
      const stageInput = {
        outline: body.outline || ws?.session?.draft_outline || null,
        scriptInput: body.script_input || scriptStage?.script_input || null,
        script,
        actionInputs,
        actionResults,
        directionSpec: body.direction_spec || scriptStage?.direction_spec || undefined,
        shotConstraints: body.shot_constraints || undefined,
        media: useAtlas ? atlasMedia(ws.atlas_stage) : body.media || {},
      };
      const checkpoint = await beginJob(ws, job, body.request_id, stageInput, body.include_visual ?? useAtlas, []);
      runStoryboardStage(
        stageInput,
        models.storyboardModel,
        {
          runDir: jobRunDir,
          checkpoint,
          maxAttempts: body.max_attempts ?? 2,
          onEvent(ev) {
            job.events.push({ ...ev, message: formatEventMessage(ev) });
          },
        },
      )
        .then(async resData => {
          if (!resData.all_ready) {
            job.error = resData.failed_scenes.map(f => f.reason).join('；');
          }
          job.result = {
            node_id: script.packages ? 'storyboard_node_v2' : 'storyboard_node_v1',
            uses_atlas: Boolean(useAtlas),
            model: models.storyboardModel.model,
            run_dir: jobRunDir,
            ...resData,
          };
          if (ws && resData.all_ready) {
            for (const key of shotStages) ws[key] = null;
            ws.storyboard_stage = job.result;
          } else if (ws && !ws.storyboard_stage?.all_ready) {
            ws.storyboard_stage = job.result;
          }
          await finishJob(ws, job);
          console.log(`[${new Date().toLocaleTimeString()}] ${sessionDirName} 分镜 Node 结束（ready=${resData.all_ready}，耗时 ${(resData.duration_ms / 1000).toFixed(1)}s）`);
        })
        .catch(err => finishJob(ws, job, err.message || '分镜 Node 执行失败'));

      sendJson(res, 200, { job_id: jobId, node: 'storyboard', model: models.storyboardModel.model, run_dir: jobRunDir, status: 'running' });
      return;
    }

    const singleKeyframe = url.pathname === '/api/node/keyframe/shot';
    const stage = singleKeyframe ? 'keyframe'
      : url.pathname.match(/^\/api\/node\/(art|camera_fallback|keyframe)$/)?.[1];
    if (req.method === 'POST' && stage) {
      const body = await readBodyJson(req);
      const ws = await restoreWorkspace(body.session_id || '');
      if (!ws || ws.session.stage !== 'confirmed') {
        sendJson(res, 400, { error: '请先确认大纲定稿' });
        return;
      }
      const placement = stage === 'keyframe'
        ? await readSavedJson(ws.run_dir, 'keyframe_placement.json') : null;
      if (respondExistingJob(res, ws, body.request_id) || rejectRunningJob(res, ws.session_id, stage)) return;
      const artInput = ws.script_stage?.script?.packages?.art_input ?? ws.session.last_result.art_input;
      const artScenes = ws.script_stage?.script?.scenes;
      if (stage === 'art' && !artScenes?.length) {
        sendJson(res, 400, { error: '请先完成剧本节点，确定实际出镜地点' });
        return;
      }
      const atlas = ws.atlas_stage;
      const art = ws.art_stage;
      // 用户在工作台覆盖过的衔接方式在这里合并，首帧链帧和保存的分镜表都用合并后的镜头。
      const sheet = applyTransitionOverrides(ws.storyboard_stage?.storyboard_sheet, await readTransitionOverrides(ws.run_dir));
      const shotIds = singleKeyframe
        ? (Array.isArray(body.shot_ids) ? [...new Set(body.shot_ids.filter(id => typeof id === 'string' && id))]
          : (typeof body.shot_id === 'string' && body.shot_id ? [body.shot_id] : []))
        : [];
      if (singleKeyframe && (!shotIds.length || shotIds.some(id => !sheet?.shots?.some(shot => shot.shot_id === id)))) {
        sendJson(res, 400, { error: '找不到要生成首帧的镜头' });
        return;
      }
      const cameraSource = 'camera_fallback';
      if (stage === 'keyframe' && body.camera_source != null && body.camera_source !== cameraSource) {
        sendJson(res, 400, { error: '首帧仅支持架设机位的图集底图' });
        return;
      }
      const framingPlan = stage !== 'art'
        ? await readSavedJson(ws.run_dir, '05_media/camera_fallback/framing_plan.json') : null;
      const camera = stage === 'keyframe' ? ws.camera_fallback_stage : null;
      const shotCameraReady = id => camera?.results?.some(frame => frame.shot_id === id
        && frame.status === 'succeeded' && frame.camera_base_image);
      if (stage === 'art' ? !artInput : !atlas?.all_ready || !ws.storyboard_stage?.uses_atlas ||
          !ws.storyboard_stage.all_ready || !sheet?.shots?.length ||
          (stage === 'keyframe' && (!art?.all_ready || !(shotIds.length ? shotIds.every(shotCameraReady) : camera?.all_ready)))) {
        sendJson(res, 400, { error: '缺少当前版本的上游输出，请先完成对应节点' });
        return;
      }
      const { label, nodeId, config, model: localModel } = visualStages[stage];
      const models = (config || atlas?.sceneFile) && createWorkflowModels(process.env, getEffectiveConfig(body.model_config));
      if (config && !models[config].apiKey) {
        sendJson(res, 400, { error: `缺少${label}的生图 Key，请在右上角「模型配置」填写生图 API Key，并选择对应的网关和模型` });
        return;
      }

      const key = stage + '_stage';
      let previous = !ws.latest_job && ws[key]?.all_ready === false ? ws[key] : null;
      const repairRevisions = stage === 'keyframe' ? keyframeRepairRevisions(placement, sheet.shots) : {};
      const repairIds = Object.keys(repairRevisions);
      const currentFrames = ws.keyframe_stage;
      const sameCamera = stage === 'keyframe' && currentFrames?.camera_source === cameraSource;
      const completedRepairs = new Map((sameCamera ? currentFrames.results : [])
        .filter(frame => frame.status === 'succeeded').map(frame => [frame.shot_id, frame.repair_revision]));
      const pendingRepairs = repairIds.filter(id => completedRepairs.get(id) !== repairRevisions[id]);
      const repairOnly = sameCamera && pendingRepairs.length > 0;
      if (stage === 'keyframe' && previous && !sameCamera) previous = null;
      if (stage === 'keyframe' && previous) {
        previous = { ...previous, results: previous.results.filter(result => result.placement_plan) };
      }
      if (shotIds.length || repairOnly) previous = sameCamera ? currentFrames : null;
      const model = stage === 'camera_fallback' && atlas?.sceneFile ? models.cameraModel : localModel || models[config].model || 'doubao-seedream-5-0-lite-260128';
      const jobId = 'job-' + stage + '-' + randomUUID().slice(0, 8);
      const job = {
        job_id: jobId, node: stage, node_label: label, model, session_id: ws.session_id,
        status: 'running', events: [], run_dir: ws.run_dir, error: null, result: null,
        started_at: new Date().toISOString(), finished_at: null,
        ...(shotIds.length && { shot_ids: shotIds, shot_id: shotIds[0], camera_source: cameraSource }),
      };
      const frameAssets = stage === 'keyframe' ? {
        ...art,
        visual_style: art.visual_style,
        downstream_bindings: { ...art.downstream_bindings, scene_views_by_location: atlas.bindings },
      } : null;
      const scenes = stage === 'keyframe' ? (sheet.scenes || []).map(({ shots, ...scene }) => scene) : undefined;
      const videoModes = stage === 'keyframe' ? (await readModeOverrides(ws.run_dir)).modes : undefined;
      const stageInput = stage === 'art' ? [artInput, artScenes]
        : [sheet.shots, frameAssets?.downstream_bindings ?? atlas.bindings, ...(camera ? [cameraSource, camera.results, 'visual-placement-v7', frameAssets.visual_style, models.keyframeConfig.size, placement, scenes, videoModes, Boolean(repairOnly), shotIds.length ? shotIds : undefined,
          models.keyframeSceneModel?.model,
          models.keyframeConfig.visionModel ?? models.keyframeConfig.textModel,
          models.keyframeConfig.visionApiUrl ?? models.keyframeConfig.textApiUrl] : []),
          ...(stage === 'camera_fallback' ? [atlas.sceneFile ? 'camera_setup_node_v2' : 'frontal-seat-framing'] : []),
          ...(framingPlan ? [framingPlan] : [])];
      const invalidates = shotIds.length || repairOnly ? [] : [...invalidatedStages[stage]];
      if (respondExistingJob(res, ws, body.request_id) || rejectRunningJob(res, ws.session_id, stage)) return;
      const checkpoint = await beginJob(ws, job, body.request_id, stageInput, true, invalidates);
      const concurrency = stage === 'keyframe' ? keyframeConcurrency(body.concurrency) : undefined;
      const options = {
        runDir: ws.run_dir, vision:models?.cameraVision, checkpoint, previous, scenes, placement: placement ?? undefined, framingPlan,
        logContext: job,
        ...(stage === 'keyframe' && { cameraSource, videoModes, ...(shotIds.length && { onlyShotIds: new Set(shotIds) }),
          ...(concurrency && { concurrency }) }),
        ...(repairIds.length && { repairRevisions, rerun: new Set(repairOnly ? pendingRepairs : repairIds) }),
        onEvent(ev) {
          const event = { timestamp: new Date().toISOString(), ...ev };
          job.events.push({ ...event, message: formatEventMessage(event) });
        },
      };
      const run = async () => {
        options.onEvent({ type: 'stage_start', stage,
          label: shotIds.length ? label + ' · ' + shotIds.join('、') : label });
        const result = stage === 'art' ? await runArtStage(artInput, models, {
          ...options,
          scenes: artScenes,
        })
          : stage === 'camera_fallback' ? await runCameraFallbackStage(sheet.shots, atlas, options)
            : await runKeyframeStage(sheet.shots, frameAssets, camera, models, options);
        job.result = { node_id: nodeId, model, run_dir: ws.run_dir, ...result };
        if (stage === 'keyframe') {
          job.result.camera_source = cameraSource;
          job.result.storyboard_sheet = attachVisualResults(sheet, camera, result);
          await mkdir(join(ws.run_dir, '05_media'), { recursive: true });
          await saveJson(join(ws.run_dir, '05_media', 'storyboard_with_frames.json'), job.result.storyboard_sheet);
        }
        ws[key] = job.result;
        const attempts = shotIds.length ? (result.shot_attempts || []) : null;
        const shotsOk = attempts ? attempts.length > 0 && attempts.every(attempt => attempt?.status === 'succeeded') : result.all_ready;
        if (shotsOk) options.onEvent({ type: 'stage_done', stage });
        else {
          const failedAttempts = (attempts || []).filter(attempt => attempt?.status !== 'succeeded');
          job.error = stage === 'art' ? artFailure(result) :
            attempts?.length ? failedAttempts.map(attempt => attempt.shot_id + '：' + (attempt.issue || '首帧生成失败')).join('；')
              : result.failed_shots.map(shot => shot.shot_id + '：' + shot.issue).join('；');
          options.onEvent({ type: 'stage_error', stage, error: job.error });
        }
        await finishJob(ws, job);
      };
      run().catch(error => finishJob(ws, job, error.message));
      sendJson(res, 200, { job_id: jobId, node: stage, model, run_dir: ws.run_dir, status: 'running' });
      return;
    }

    // ==================== Seedance 视频 Prompt：用户可直接编辑 ====================
    // 改过的 Prompt 按镜存进 run 目录，seedance-node-v1 生成时优先使用；空串等于恢复自动生成。
    if (req.method === 'GET' && url.pathname === '/api/node/seedance/prompts') {
      const ws = await restoreWorkspace(url.searchParams.get('session_id') || '');
      if (!ws) {
        sendJson(res, 404, { error: '找不到对应会话状态' });
        return;
      }
      const { modes } = await readModeOverrides(ws.run_dir);
      const config = seedanceConfig();
      const { durations } = await readDurationOverrides(ws.run_dir, config);
      sendJson(res, 200, { prompts: await readVideoPrompts(ws.run_dir), modes, durations,
        duration_limits: { min: config.min_duration_seconds ?? 4, max: config.max_duration_seconds ?? 15 } });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/node/seedance/prompt') {
      const body = await readBodyJson(req);
      const ws = await restoreWorkspace(body.session_id || '');
      const sheet = ws?.storyboard_stage?.storyboard_sheet;
      if (!sheet?.shots?.length) {
        sendJson(res, 400, { error: '请先完成分镜，再编辑视频 Prompt' });
        return;
      }
      const shotId = typeof body.shot_id === 'string' ? body.shot_id : '';
      if (!sheet.shots.some(shot => shot.shot_id === shotId)) {
        sendJson(res, 400, { error: '找不到这个镜头' });
        return;
      }
      const prompt = body.prompt ?? '';
      if (typeof prompt !== 'string') {
        sendJson(res, 400, { error: 'Prompt 必须是字符串' });
        return;
      }
      if (prompt.length > VIDEO_PROMPT_LIMIT) {
        sendJson(res, 400, { error: `Prompt 过长，上限 ${VIDEO_PROMPT_LIMIT} 字符` });
        return;
      }
      sendJson(res, 200, { ok: true, prompts: await setVideoPrompt(ws.run_dir, shotId, prompt) });
      return;
    }

    // 时长只控制视频执行参数，不修改原分镜或用户 Prompt 正文。
    if (req.method === 'POST' && url.pathname === '/api/node/seedance/duration') {
      const body = await readBodyJson(req);
      const ws = await restoreWorkspace(body.session_id || '');
      const sheet = ws?.storyboard_stage?.storyboard_sheet;
      if (!sheet?.shots?.some(shot => shot.shot_id === body.shot_id)) {
        sendJson(res, 400, { error: '找不到这个镜头，请先完成分镜' });
        return;
      }
      if (rejectRunningJob(res, ws.session_id)) return;
      const config = seedanceConfig();
      if (body.duration_seconds !== null) {
        try { validateVideoDuration(body.duration_seconds, config); }
        catch (error) { sendJson(res, 400, { error: error.message }); return; }
      }
      const { durations } = await readDurationOverrides(ws.run_dir, config);
      if (body.duration_seconds === null) delete durations[body.shot_id];
      else durations[body.shot_id] = body.duration_seconds;
      await saveJson(join(ws.run_dir, VIDEO_DURATIONS_FILE), { updated_at: new Date().toISOString(), durations });
      sendJson(res, 200, { ok: true, durations });
      return;
    }

    // 逐镜模式自动保存；null 恢复跟随分镜。与 Prompt 分开存，互不覆盖。
    if (req.method === 'POST' && url.pathname === '/api/node/seedance/mode') {
      const body = await readBodyJson(req);
      const ws = await restoreWorkspace(body.session_id || '');
      const sheet = ws?.storyboard_stage?.storyboard_sheet;
      if (!sheet?.shots?.some(shot => shot.shot_id === body.shot_id)) {
        sendJson(res, 400, { error: '找不到这个镜头，请先完成分镜' });
        return;
      }
      if (rejectRunningJob(res, ws.session_id)) return;
      if (body.mode !== null && body.mode !== 'continuous' && body.mode !== 'cut') {
        sendJson(res, 400, { error: '视频模式只能是 continuous、cut，或 null（跟随分镜）' });
        return;
      }
      const { modes } = await readModeOverrides(ws.run_dir);
      if (body.mode === null) delete modes[body.shot_id];
      else modes[body.shot_id] = body.mode;
      await saveJson(join(ws.run_dir, VIDEO_MODES_FILE), { updated_at: new Date().toISOString(), modes });
      sendJson(res, 200, { ok: true, modes });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/node/cut') {
      const body = await readBodyJson(req);
      const ws = await restoreWorkspace(body.session_id || '');
      if (!ws) return sendJson(res, 404, { error: '找不到对应会话状态' });
      if (rejectRunningJob(res, body.session_id)) return;
      sendJson(res, 200, await finalVideo(ws));
      return;
    }

    // ==================== Seedance 视频生成：手动选择优先于分镜的连续关系 ====================
    if (req.method === 'POST' && url.pathname === '/api/node/seedance') {
      const body = await readBodyJson(req);
      const ws = await restoreWorkspace(body.session_id || '');
      if (!ws) {
        sendJson(res, 404, { error: '找不到对应会话状态' });
        return;
      }
      if (ws.session.stage !== 'confirmed') {
        sendJson(res, 400, { error: '请先确认大纲定稿' });
        return;
      }
      const sheet = applyTransitionOverrides(ws.storyboard_stage?.storyboard_sheet, await readTransitionOverrides(ws.run_dir));
      if (!sheet?.shots?.length) {
        sendJson(res, 400, { error: '请先完成分镜节点' });
        return;
      }
      const ready = new Set((ws.keyframe_stage?.results || [])
        .filter(frame => frame?.status === 'succeeded' && deliveredFrame(frame, frame.shot_id))
        .map(frame => frame.shot_id));
      const requested = Array.isArray(body.shot_ids)
        ? [...new Set(body.shot_ids.filter(id => typeof id === 'string' && id))]
        : (typeof body.shot_id === 'string' && body.shot_id ? [body.shot_id] : []);
      if (requested.some(id => !sheet.shots.some(shot => shot.shot_id === id))) {
        sendJson(res, 400, { error: '找不到要生成视频的镜头' });
        return;
      }
      if (requested.some(id => !ready.has(id))) {
        sendJson(res, 400, { error: '所选镜头还缺首帧，请先生成首帧' });
        return;
      }
      if (respondExistingJob(res, ws, body.request_id) || rejectRunningJob(res, ws.session_id)) return;
      const config = seedanceConfig();
      if (!config.api_key) {
        sendJson(res, 400, { error: '缺少 SEEDANCE_API_KEY，请在 .env 配置视频网关密钥后重启工作台' });
        return;
      }
      let plan;
      try {
        const { prompts } = await readPromptOverrides(ws.run_dir);
        const { modes } = await readModeOverrides(ws.run_dir);
        const { durations } = await readDurationOverrides(ws.run_dir, config);
        plan = await planFromSheet(attachVisualResults(sheet, ws.camera_fallback_stage, ws.keyframe_stage), prompts, ws.run_dir, modes, durations);
        // 分镜时长可能是小数或超出网关区间；组包前统一四舍五入并夹到 4～15 秒整数。
        plan = normalizePlanDurations(plan, config);
      } catch (error) {
        sendJson(res, 400, { error: error.message });
        return;
      }
      if (requested.length) {
        const selected = filterPlan(plan, requested);
        if (selected.unknown.length) {
          sendJson(res, 400, { error: '找不到镜头：' + selected.unknown.join('、') });
          return;
        }
        plan = selected;
      }
      if (!plan.shots.length) {
        sendJson(res, 400, { error: '没有可生成的镜头' });
        return;
      }
      const missingTail = plan.shots.find(entry => entry.blocked && entry.mode_source === 'override'
        && entry.transition_to_next === 'continuous' && entry.reason !== 'first_frame_missing');
      if (missingTail) {
        sendJson(res, 400, { error: missingTail.shot_id + ' 已选择 continuous，但'
          + (missingTail.reason === 'no_next_shot' ? '没有下一镜' : '下一镜缺少首帧') + '；请补齐尾帧或改选 cut' });
        return;
      }
      // 整批在建任务前校验执行参数；预览也复用实际组包器，避免展示值与发送值分叉。
      const preparedParameters = new Map();
      try {
        for (const entry of plan.shots) {
          if (!entry.input || entry.blocked) continue;
          const payload = buildSeedanceRequest(entry.input, config, entry.reference_frames);
          preparedParameters.set(entry.shot_id, { duration: payload.duration, seconds: payload.seconds,
            ...(payload.metadata && { metadata: { duration: payload.metadata.duration } }) });
        }
      } catch (error) {
        sendJson(res, 400, { error: error.message });
        return;
      }
      // dry_run：只回编排结果（哪镜首帧、哪镜首尾帧、用哪段 Prompt），不提交、不花钱。
      if (body.dry_run === true) {
        sendJson(res, 200, { status: 'preview_only', model: config.model, run_dir: ws.run_dir, summary: plan.summary,
          shots: plan.shots.map(entry => ({ shot_id: entry.shot_id, mode: entry.mode, reason: entry.reason,
            first_frame: entry.first_frame, last_frame: entry.last_frame, prompt_source: entry.prompt_source,
            duration_seconds: entry.duration_seconds, duration_source: entry.duration_source,
            request_parameters: preparedParameters.get(entry.shot_id) ?? null })) });
        return;
      }
      const jobId = 'job-seedance-' + randomUUID().slice(0, 8);
      const job = {
        job_id: jobId, node: 'seedance', node_label: 'Seedance 视频', model: config.model, session_id: ws.session_id,
        status: 'running', events: [], run_dir: ws.run_dir, error: null, result: null,
        started_at: new Date().toISOString(), finished_at: null,
        ...(requested.length && { shot_ids: requested, shot_id: requested[0] }),
      };
      // 已生成的旧视频保留：新任务只覆盖本次提交的镜头，其余沿用上次结果。
      const previousResults = new Map((ws.seedance_stage?.results || [])
        .filter(item => item?.shot_id && item.shot_id !== undefined)
        .map(item => [item.shot_id, item]));
      const jobInput = { shots: plan.shots.map(entry => ({
        shot_id: entry.shot_id, mode: entry.mode, first_frame: entry.first_frame,
        last_frame: entry.last_frame, prompt_source: entry.prompt_source,
        duration_seconds: entry.duration_seconds, duration_source: entry.duration_source,
      })) };
      await beginJob(ws, job, body.request_id, jobInput, true, ['seedance_stage']);
      const pushEvent = ev => job.events.push({ timestamp: new Date().toISOString(), ...ev, message: formatEventMessage(ev) });
      // 每镜一出来就写进 job.stream_results 和 workspace_state：前端轮询立刻能看，刷新也不丢。
      const publish = async shotResult => {
        previousResults.set(shotResult.shot_id, shotResult);
        job.stream_results = [...previousResults.values()];
        ws.seedance_stage = { all_ready: false, results: job.stream_results, updated_at: new Date().toISOString() };
        try { await saveWorkspace(ws); }
        catch (error) {
          recordWorkflowNodeIssues('seedance', '保存逐镜进度', {
            status: 'failed', stage: 'save', shot_id: shotResult.shot_id, issue: error.message,
          }, job);
        }
      };
      const onShot = async ({ phase, entry, result: shotResult }) => {
        if (phase === 'start') pushEvent({ type: 'seedance_shot_start', shot_id: entry.shot_id, mode: entry.mode });
        else {
          pushEvent({ type: 'seedance_shot_done', shot_id: entry.shot_id, mode: entry.mode,
            status: shotResult.status, task_id: shotResult.task_id ?? null,
            file_path: shotResult.video?.file_path ?? null, error: shotResult.error ?? null });
          await publish(shotResult);
        }
      };
      const run = async () => {
        pushEvent({ type: 'stage_start', label: 'Seedance 视频 · ' + plan.shots.map(entry => entry.shot_id + '（' + entry.mode + '）').join('、')
          + '，并行提交' });
        // 首尾帧连续性校验（reviewContinuousFrames）已按用户要求移除：continuous 镜头直接带首尾帧提交。
        const result = await runSequenceParallel({
          plan,
          onShot,
          logContext: job,
          makeNode: async entry => {
            const outputDir = join(ws.run_dir, '06_video', entry.shot_id.replace(/[^a-zA-Z0-9_-]/g, '_'));
            const runtime = new SeedanceRuntime({ outputDir, inputDir: ws.run_dir, config });
            await runtime.init();
            return { node: new SeedanceNode(config, createClient(config, seedanceTransport), runtime) };
          },
        });
        const allReady = result.summary.succeeded === result.summary.total;
        const merged = [...previousResults.values()];
        job.result = {
          node_id: 'seedance_node_v1', model: config.model, run_dir: ws.run_dir,
          status: result.status, summary: result.summary, results: merged,
        };
        ws.seedance_stage = {
          all_ready: merged.length > 0 && merged.every(item => item.status === 'succeeded'),
          summary: result.summary, results: merged, updated_at: new Date().toISOString(),
        };
        await mkdir(join(ws.run_dir, '06_video'), { recursive: true });
        await saveJson(join(ws.run_dir, '06_video', 'results.json'), job.result);
        if (allReady) pushEvent({ type: 'stage_done', stage: 'seedance' });
        else {
          const failed = result.shots.filter(shot => shot.status !== 'succeeded');
          job.error = failed.map(shot => shot.shot_id + '：' + (shot.error?.message || shot.status)).join('；');
          pushEvent({ type: 'stage_error', stage: 'seedance', error: job.error });
        }
        await finishJob(ws, job);
      };
      run().catch(error => finishJob(ws, job, error.message));
      sendJson(res, 200, { job_id: jobId, node: 'seedance', model: config.model, run_dir: ws.run_dir, status: 'running' });
      return;
    }

    // ==================== 统一轮询单节点任务状态 ====================
    if (req.method === 'GET' && url.pathname === '/api/node/status') {
      const jobId = url.searchParams.get('job_id');
      const job = await findJob(jobId, url.searchParams.get('session_id'));
      if (!job) {
        sendJson(res, 404, { error: '找不到对应的节点任务' });
        return;
      }
      sendJson(res, 200, job);
      return;
    }

    // ==================== 一键运行全下游流水线（兼容旧接口并附带完整中间字段） ====================
    if (req.method === 'POST' && url.pathname === '/api/pipeline/start') {
      const body = await readBodyJson(req);
      const restored = await restoreWorkspace(body.session_id || '');
      const current = restored?.session || body.session;
      if (rejectRunningJob(res, current?.session_id || body.session_id)) return;
      const outline = current?.draft_outline || body.outline || null;
      const scriptOutline = body.script_outline || null;
      if (!outline && !scriptOutline) {
        sendJson(res, 400, { error: '缺少可用的剧本大纲，请先完成大纲对话' });
        return;
      }

      const models = createWorkflowModels(process.env, getEffectiveConfig(body.model_config));
      const jobId = 'job-' + randomUUID().slice(0, 8);
      const workspace = restored || (sessionPattern.test(current?.session_id || '') ? getOrCreateWorkspace(current) : null);
      const jobRunDir = workspace?.run_dir || join(runRoot, jobId);

      const job = {
        job_id: jobId,
        session_id: current?.session_id || null,
        status: 'running',
        current_stage: 'script',
        stages: {
          script: { status: 'pending', detail: '等待拆场与扩写' },
          action_sequence: { status: 'pending', detail: '等待动作单元拆解' },
          scene_atlas: { status: (body.media?.enable_scene_atlas || body.media?.enable_art_assets || body.media?.enable_camera_setup || body.media?.enable_keyframe) ? 'pending' : 'skipped', detail: '场景图集匹配' },
          storyboard: { status: 'pending', detail: '等待分镜规划' },
          art: { status: body.media?.enable_art_assets ? 'pending' : 'skipped', detail: '美术资产' },
          media: {
            status: (body.media?.enable_camera_setup || body.media?.enable_keyframe) ? 'pending' : 'skipped',
            detail: (body.media?.enable_camera_setup || body.media?.enable_keyframe) ? '等待画面生成' : '未开启生图（纯文本分镜表）',
          },
        },
        events: [],
        run_dir: jobRunDir,
        error: null,
        result: null,
        started_at: new Date().toISOString(),
        finished_at: null,
      };
      job.node = 'pipeline';
      const shotConstraints = body.shot_constraints || undefined;
      const mediaOptions = { ...body.media };
      if (workspace && mediaOptions.enable_keyframe && mediaOptions.keyframe_placement === undefined) {
        mediaOptions.keyframe_placement = await readSavedJson(workspace.run_dir, 'keyframe_placement.json') ?? undefined;
      }
      const savedAtlas = workspace?.atlas_stage?.input;
      const atlasOptions = body.scene_atlas ?? (savedAtlas && {
        style: savedAtlas.style, allow_any_style: savedAtlas.allowAnyStyle,
        variant: savedAtlas.variant, atlas_by_location: savedAtlas.atlasByLocation,
      });
      if (rejectRunningJob(res, current?.session_id || body.session_id)) return;
      const invalidates = mediaOptions.enable_art_assets ? persistedStages : invalidatedStages.script;
      await beginJob(workspace, job, body.request_id, { outline, scriptOutline, shotConstraints, mediaOptions }, undefined, invalidates);
      runDownstreamPipeline(
        { outline, ...(current?.node_state && {script_input:current.last_result.script_input,direction_spec:current.last_result.direction_spec}), ...(!outline ? { script_outline: scriptOutline } : {}),
          art_input: body.art_input || current?.last_result?.art_input,
          scene_atlas: atlasOptions },
        models,
        {
          runDir: jobRunDir,
          logContext: job,
          shotConstraints,
          media: mediaOptions,
          onEvent(ev) {
            const msg = formatEventMessage(ev);
            job.events.push({ ...ev, message: msg });
            if (ev.stage && job.stages[ev.stage]) {
              job.current_stage = ev.stage;
              if (ev.type === 'stage_start') {
                job.stages[ev.stage] = { status: 'running', detail: msg };
              } else if (['stage_done', 'scene_atlas_done'].includes(ev.type)) {
                const failed = ev.all_ready === false || (ev.status && ev.status !== 'ready');
                job.stages[ev.stage] = { status: failed ? 'failed' : 'done', detail: msg };
              } else if (ev.type === 'stage_error') {
                job.stages[ev.stage] = { status: 'failed', detail: ev.error || msg };
              } else {
                job.stages[ev.stage] = { status: 'running', detail: msg };
              }
            }
          },
        },
      )
        .then(async pipelineResult => {
          job.current_stage = pipelineResult.visual_all_ready ? 'done' : 'media';
          if (!pipelineResult.visual_all_ready) job.error = pipelineResult.art_error || job.stages.media.detail;
          job.result = {
            script_input: pipelineResult.script_input,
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
          if (workspace) {
            const ws = workspace;
            ws.script_stage = {
              node_id: pipelineResult.script.packages ? 'script_node_v2' : 'script_node_v1',
              model: models.scriptModel.model,
              script_input: pipelineResult.script_input,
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
            ws.atlas_stage = pipelineResult.atlas_stage;
            ws.art_stage = pipelineResult.art_result;
            const results = pipelineResult.media_results;
            if (results.length) {
              ws.camera_fallback_stage = { results: results.map(item => item.camera_setup), all_ready: results.every(item => item.camera_setup?.status === 'succeeded') };
              if (mediaOptions.enable_keyframe && !pipelineResult.art_error) {
                ws.keyframe_stage = { camera_source: 'camera_fallback', results: results.map(item => item.keyframe), all_ready: pipelineResult.visual_all_ready,
                  storyboard_sheet: pipelineResult.storyboard_sheet };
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
          return finishJob(workspace, job, error);
        });

      sendJson(res, 200, { job_id: jobId, run_dir: jobRunDir, status: job.status });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/pipeline/status') {
      const jobId = url.searchParams.get('job_id');
      const job = await findJob(jobId, url.searchParams.get('session_id'));
      if (!job) {
        sendJson(res, 404, { error: '找不到对应的流水线任务' });
        return;
      }
      sendJson(res, 200, job);
      return;
    }

    sendJson(res, 404, { error: 'Not Found' });
  } catch (error) {
    console.error(`[${new Date().toLocaleTimeString()}] 请求处理失败 (${req.method} ${req.url}):`, error.message);
    sendJson(res, 500, { error: error.message || '服务器内部错误' });
  }
});

const bootStatus = inspectWorkflowConfig(process.env, runtimeConfig);
if (bootStatus.configured && bootStatus.models) {
  console.log('全链路文本模型配置就绪：');
  console.log(`  - 大纲节点 (state_updater): ${bootStatus.models.outline_updater}`);
  console.log(`  - 交互节点 (director_guide): ${bootStatus.models.outline_guide}`);
  console.log(`  - 剧本节点 (script):         ${bootStatus.models.script}`);
  console.log(`  - Action节点 (action):       ${bootStatus.models.action}`);
  console.log(`  - 分镜节点 (storyboard):     ${bootStatus.models.storyboard}`);
} else {
  console.warn('提示：暂未检测到环境变量中的模型 Key/ID，启动后可直接在页面右上角「模型配置」中填入并开始测试。');
}

server.listen(port, host, () => {
  console.log(`\n主链路对话与节点字段测试台已启动：http://${host}:${port}`);
  console.log(`运行产物将自动保存至：${runRoot}\n`);
});
