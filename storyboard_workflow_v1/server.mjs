import {checkIncrementalBase} from './incremental-plan.mjs';
import {executeVideoShots,videoConcurrency} from './video-graph.mjs';
import {finishActionScene,finishBoardScene} from './state/keyframes.mjs';
import {localTarget, startLocalWorkflow, runWorkflow, interactionState} from './workflow-service.mjs';
import {startWorkbenchJob} from './workbench-job.mjs';
import {runBatchJob,planBatch,reuseModels} from './batch-job.mjs';
import {dashboard} from './state/dashboard.mjs';
import {usageReport} from './state/usage.mjs';
import {replayMode} from './demo/mode.mjs';
import {createDirectorService} from './director-service.mjs';
import {createDirectorRuntime} from './director-runtime.mjs';
import {createDirectorTools,directorCatalog} from './director-tools.mjs';
import {publicResult} from './director-state.mjs';
import {jobCheckpoint,readStages} from './state/checkpointer.mjs';
import {guardedCameraVision,guardedModel,imageGuard} from './state/model-calls.mjs';
import {pendingTasks,resolveTask,guardedVideoNode} from './state/paid-tasks.mjs';
import {NodeError as VideoError} from '../seedance生成节点/seedance-node-v1/core.mjs';
import {startRun,failRun,recoverRun} from './state/runs.mjs';
import {openOutline,outlineHistory,restoreOutline,commitOutline,recoverOutline,needsScript} from './state/outlines.mjs';
import { bindVideoSettings, changeVideo, stageVideo, publishVideo, videoHistory, videoRequest } from './state/videos.mjs';
import { artGroup } from './state/art.mjs';
import {saveJson,exportScript,exportActions,exportBoard,exportArt,exportAtlas,exportCameras,exportFrames,exportVideos} from './state/exports.mjs';
import { sceneRepairBase, publishSceneRepair, publishOverrides, publishedOverrides, recoverScopes, openScript, scriptHistory, changeScript, finishScript, openActions, actionHistory, changeActions, finishActions, openStoryboard, changeStoryboard, storyboardHistory, finishStoryboard, atlasHistory, changeAtlas, finishAtlas, saveAtlasCandidate, artHistory, changeArt, finishArt, prepareArt, changeCamera, finishCameras, cameraHistory, changeFrames, finishFrames, frameHistory, prepareFrames, restoreFrames } from './state/keyframes.mjs';
import { nodeIssue } from '../shared/node-issue.mjs';
import { artIssues, jobFailureStatus, visualResult } from './node-result.mjs';
import { frameReviewId } from './frame-review.mjs';
import { fileCheckpoint, pipelineFingerprint } from './pipeline-checkpoints.mjs';
import { deliveredFrame } from '../keyframe_node_v1/handoff.mjs';
import { createServer } from 'node:http';
import { createReadStream, existsSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { rm, mkdir, readFile, readdir, realpath, stat } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { buildActionInputs } from './compat/script/node.mjs';
import {
  buildFinalBundle,
  createOutlineSession,
  runActionStage,
  runScriptStage,
  runStoryboardStage,
  stepOutlineTurn,
} from './pipeline.mjs';
import { createWorkflowModels, inspectWorkflowConfig, createDirectorModel, createSceneImageModels } from './gateway.mjs';
import {listSceneImages,startSceneImage,adoptSceneImage} from './scene-images.mjs';
import {creativeNode,isCreative,creativeStart,localOutlineAction} from './creative-outline.mjs';
import {isCreativeInput} from '../script_node_v2/input.mjs';
import {validateModelChange, validateMediaEndpoints} from './model-endpoints.mjs';
import { recordWorkflowNodeIssues } from '../shared/agent-error-log.mjs';
import { validateKeyframeRoute, artFailure, attachVisualResults, keyframeRepairRevisions, restoreSavedKeyframes, runArtStage, atlasMedia, matchSceneAtlas, runCameraFallbackStage, runKeyframeStage } from './visual-stages.mjs';
import { ATLAS_STYLES } from '../scene_atlas_node_v2/library/styles.mjs';
import { ATLAS_DIR,loadAtlasIndex, resolveAtlasPath } from '../scene_atlas_node_v2/library/node.mjs';
import {importLocalAtlas} from '../scene_atlas_node_v2/library/local-atlas.mjs';
import { SCENE_TYPES, VIEW_DIRECTIONS } from '../scene_atlas_node_v2/library/types.mjs';
import { buildRequest as buildSeedanceRequest, createClient, filterPlan, SeedanceNode } from '../seedance生成节点/seedance-node-v1/core.mjs';
import { LocalRuntime as SeedanceRuntime, httpTransport as seedanceTransport } from '../seedance生成节点/seedance-node-v1/runtime-node.mjs';
import { loadVideoOptions,seedanceConfig,planVideos } from './seedance-plan.mjs';
import {productionVideoConfig,productionReview} from './production-review.mjs';
import { buildRequest as buildV2Request, createNode as createVideoNode } from '../seedance生成节点/seedance-node-v2/node.mjs';
import { readModeOverrides, readPromptOverrides, validateVideoDuration, VIDEO_DURATIONS_FILE, VIDEO_MODES_FILE } from '../seedance生成节点/seedance-node-v1/sequence.mjs';

const port = Number(process.env.WORKFLOW_PORT || 3790);
const host = '127.0.0.1';
const workflowNodes = [creativeNode,'script_node_v2','scene_atlas_node_v2','action_sequence_node_v3','art_asset_node_v1','storyboard_node_v2','camera_setup_node_v2','keyframe_node_v1','seedance_node_v2'];
const defaultRunRoot = fileURLToPath(new URL('./workflow-data', import.meta.url));
const runRoot = resolve(process.env.WORKFLOW_RUN_DIR || defaultRunRoot);
const sessionPattern = /^outline-[0-9a-f]{8}$/;

const exampleInput = JSON.parse(await readFile(new URL('./input.example.json', import.meta.url), 'utf8'));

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
const shotStages = ['storyboard_stage', 'camera_fallback_stage', 'keyframe_stage', 'seedance_stage'];
const invalidatedStages = {
  script: ['script_stage', 'action_stage', 'atlas_stage', 'art_stage', ...shotStages],
  action_sequence: ['action_stage', ...shotStages],
  storyboard: shotStages,
  art: [],
  camera_fallback: [],
  keyframe: [], // 重画期间仍可查看上一版。
};

// 美术与主线可以同时完成。按提交顺序原子保存整个会话，防止慢写覆盖新结果。
const workspaceWrites = new WeakMap();
const exportedAtlases = new WeakMap();
// 导出文件只反映已采用的版本。写入顺序与 workspace_state.json 一致，重启时可从 HEAD 重建。
const exportedScripts=new WeakMap();
const exportedActions=new WeakMap();
const exportedBoards=new WeakMap();
function saveWorkspace(ws, publishFrames = false, workflowJob = ws.workflow_job) {
  const snapshot = {
    run_dir: ws.run_dir,
    turn_count: ws.session.turn_count,
    updated_at: new Date().toISOString(),
    workflow_job: workflowJob,
    workflow_receipts: ws.workflow_receipts,
    latest_job: ws.latest_job,
    art_job: ws.art_job,
    ...Object.fromEntries(persistedStages.map(key => [key, ws[key]])),
  };
  const save = async () => {
    await mkdir(ws.run_dir, { recursive: true });
    if (snapshot.script_stage?.revision_id && exportedScripts.get(ws)!==snapshot.script_stage.revision_id) {
      await exportScript(ws.run_dir,snapshot.script_stage);
      exportedScripts.set(ws,snapshot.script_stage.revision_id);
    }
    const actionKey=[snapshot.action_stage?.revision_id,snapshot.script_stage?.revision_id].join('/');
    if (snapshot.action_stage?.revision_id && exportedActions.get(ws)!==actionKey) {
      await exportActions(ws.run_dir,snapshot.action_stage);
      exportedActions.set(ws,actionKey);
    }
    if (snapshot.storyboard_stage?.revision_id && exportedBoards.get(ws)!==snapshot.storyboard_stage.revision_id) {
      await exportBoard(ws.run_dir,snapshot.storyboard_stage);
      exportedBoards.set(ws,snapshot.storyboard_stage.revision_id);
    }
    if (publishFrames && snapshot.atlas_stage?.view_versions) {
      const signature=JSON.stringify([snapshot.atlas_stage.manifest_id,snapshot.atlas_stage.view_versions.map(v=>v.revision_id)]);
      if(exportedAtlases.get(ws)!==signature) {
        await exportAtlas(ws.run_dir,snapshot.atlas_stage);
        exportedAtlases.set(ws,signature);
      }
    }
    if (publishFrames) await exportArt(ws.run_dir,snapshot.art_stage);
    if (publishFrames) await exportCameras(ws.run_dir,snapshot.camera_fallback_stage);
    if (publishFrames && snapshot.keyframe_stage?.publication_id) {
      await exportFrames(ws.run_dir, snapshot.keyframe_stage);
    }
    await exportVideos(ws.run_dir,snapshot.seedance_stage);
    await saveJson(join(ws.run_dir, 'workspace_state.json'), snapshot);
  };
  const write = (workspaceWrites.get(ws) || Promise.resolve()).then(save, save);
  workspaceWrites.set(ws, write);
  return write;
}

const parallelWithArt = new Set(['action_sequence', 'atlas', 'storyboard', 'camera_fallback']);
const canOverlap = (a, b) => (a === 'art' && parallelWithArt.has(b)) || (b === 'art' && parallelWithArt.has(a));
const jobSlot = node => node === 'art' ? 'art_job' : 'latest_job';

function runningConflict(sid, node, owner) {
  if (!sid) return false;
  const ws = workspaces.get(sid);
  if(ws && needsScript(ws) && !['outline','script','pipeline'].includes(node)) {
    return '大纲输入已变更，请先更新剧本';
  }
  if (ws?.workflow_job?.status === 'running' && ws.workflow_job !== owner)
    return '这个会话的连续工作流正在运行';
  const blocks = job => job?.status === 'running' && !canOverlap(node, job.node)
    && !(owner && job.workflow_id===owner.job_id && node==='atlas' && job.node==='action_sequence');
  if (!outlineRequests.has(sid) && !blocks(ws?.latest_job) && !blocks(ws?.art_job)
      && !Array.from(jobs.values()).some(job => job.session_id === sid && blocks(job))) return false;
  return '这个会话已有相关任务运行，请等待当前节点结束';
}

function rejectRunningJob(res, sid, node) {
  const error = runningConflict(sid, node);
  if (error) sendJson(res, 409, {error});
  return Boolean(error);
}

function requestError(statusCode, message) {
  return Object.assign(new Error(message), {statusCode});
}

function validateRepairOption(body) {
  if(!body || typeof body!=='object' || Array.isArray(body))throw requestError(400,'请提供执行参数');
  if(body.auto_repair!==undefined && typeof body.auto_repair!=='boolean')
    throw requestError(400,'auto_repair 必须是布尔值');
}

// 仅由服务端工作流选出的增量场次可以回修。手动单场请求不能扩大执行范围。
function storyboardRepairAllowed(body,owner) {
  return owner ? body.auto_repair!==false : !body[localScope]?.scene_id && body.auto_repair===true;
}

function checkStage(ws, body, owner, sid, node) {
  if (owner && ws?.workflow_job !== owner) throw requestError(409, '工作流已变化');
  if(isCreative(ws?.session) && node!=='script' && (ws.session.stage!=='confirmed' || !ws.script_stage || needsScript(ws)))
    throw requestError(409,'请先确认当前大纲并完成对应剧本');
  if (!owner && node !== 'atlas') {
    const repair=node==='storyboard' ? storyboardRepairAllowed(body,owner) :
      ['script','action_sequence','keyframe'].includes(node) ? body.auto_repair!==false : undefined;
    const replay = existingJob(ws, body.request_id, body[localScope],repair);
    if (replay) return {response:replay};
  }
  const error = runningConflict(sid, node, owner);
  if (error) throw requestError(409, error);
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
    validateModelChange(process.env, runtimeConfig, merged, bodyConfig);
  }
  // 导演模型不参与业务节点的版本或增量计划指纹。
  delete merged.director_model;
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

const overrideCache=new Map();
const overrideWrites=new WeakMap();
async function readVideoPrompts(runDir) {
  return overrideCache.get(runDir)?.prompts ?? (await readPromptOverrides(runDir)).prompts;
}

// 衔接方式覆盖：工作台在「架设机位」面板逐镜改 transition_to_next，分镜原输出保持不动。
// 只有连续/切镜/场结束三个合法值；null 表示恢复跟随分镜。
const TRANSITION_OVERRIDES_FILE = '08_transition_overrides.json';
const STORYBOARD_TRANSITIONS = new Set(['continuous', 'cut', 'scene_end']);

async function readTransitionOverrides(runDir) {
  if(overrideCache.has(runDir)) return overrideCache.get(runDir).transitions;
  const saved = await readSavedJson(runDir, TRANSITION_OVERRIDES_FILE);
  const overrides = saved?.overrides;
  if (!overrides || typeof overrides !== 'object') return {};
  return Object.fromEntries(Object.entries(overrides).filter(([, value]) => STORYBOARD_TRANSITIONS.has(value)));
}

async function exportOverrides(root,video) {
  if(!video) return;
  overrideCache.set(root,video);
  const updated_at=new Date().toISOString();
  for(const [file,key,value] of [[VIDEO_PROMPTS_FILE,'prompts',video.prompts],
      [VIDEO_MODES_FILE,'modes',video.modes],[VIDEO_DURATIONS_FILE,'durations',video.durations],
      [TRANSITION_OVERRIDES_FILE,'overrides',video.transitions]]) {
    const saved=await readSavedJson(root,file);
    if(!isDeepStrictEqual(saved?.[key],value)) await saveJson(join(root,file),{updated_at,[key]:value});
  }
}

// 同一项目多个镜头的自动保存按顺序合并。只把四类覆盖值写入业务库。
function editOverride(ws,field,id,value) {
  const save=async()=>{
    const {config,prompts,modes,durations}=await videoOptions(ws.run_dir);
    const previous={prompts,modes,durations,transitions:await readTransitionOverrides(ws.run_dir)};
    const table={...previous[field]};
    if(value===null) delete table[id];
    else table[id]=value;
    const video={...previous,[field]:table};
    if(rejectOverrideJob(ws)) throw Object.assign(Error('项目正在运行，请稍后重试'),{statusCode:409});
    const publication_id=publishOverrides(ws,previous,video,config);
    await exportOverrides(ws.run_dir,video);
    if(publication_id) await saveWorkspace(ws);
    return {ok:true,[field==='transitions'?'overrides':field]:table,publication_id,seedance_stage:ws.seedance_stage};
  };
  const write=(overrideWrites.get(ws)??Promise.resolve()).then(save,save);
  overrideWrites.set(ws,write);
  return write;
}

function rejectOverrideJob(ws) {
  return ws.workflow_job?.status==='running' || ws.latest_job?.status==='running' || ws.art_job?.status==='running' || outlineRequests.has(ws.session_id);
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

function videoOptions(root,config) {
  return loadVideoOptions(root,overrideCache.get(root),config);
}

function deliverMovie(ws,mode,{delivery_id,readFile,review}={}) {
  return runWorkflow(ws,null,{delivery:{mode,delivery_id,readFile,review,async settings(){
    const saved=publishedOverrides(ws);
    const [video,transitions,placement]=await Promise.all([loadVideoOptions(ws.run_dir,saved),
      saved?.transitions??readTransitionOverrides(ws.run_dir),readSavedJson(ws.run_dir,'keyframe_placement.json')]);
    return {visual:true,video,transitions,placement};
  }}});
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

async function savedSessions(sid,readOnly=false) {
  const roots = new Set([runRoot]);
  // 回放只枚举自身的隔离目录，禁止自动发现或迁移正式项目的旧版目录。
  for (const parent of replayMode ? [] : new Set([dirname(runRoot), dirname(defaultRunRoot), process.cwd()])) {
    for (const name of await directories(parent)) {
      if (name.startsWith('workflow-run-')) roots.add(join(parent, name));
    }
  }
  const found = new Map();
  for (const root of roots) {
    for (const id of sid ? [sid] : (await directories(root)).filter(name => sessionPattern.test(name))) {
      const directory = join(root, id);
      let [session, project, sessionTime, snapshotTime, pendingTime, sessionBirth] = await Promise.all([
        readSavedJson(directory, 'session.json'), readSavedJson(directory, 'project.json'),
        savedAt(directory, 'session.json'),
        savedAt(directory, 'workspace_state.json'), savedAt(directory, 'pending_outline.json'),
        bornAt(directory, 'session.json'),
      ]);
      if (!session?.session_id) {
        try { session=recoverOutline({run_dir:directory,session_id:id}); }
        catch(error) { if(sid) throw error; continue; }
      }
      if (session?.session_id !== id || (!project?.name && !session.last_result && !pendingTime)) continue;
      const updated = [sessionTime, snapshotTime, pendingTime, project?.updated_at || ''].sort().at(-1);
      // 项目位置只由创建时间决定：老项目懒迁移出 created_at 后落盘，之后打开/编辑都不再改顺序。
      if (!readOnly && project && !project.created_at && sessionBirth) {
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

async function restoreWorkspace(sid,{readOnly=false}={}) {
  if (workspaces.has(sid)) return workspaces.get(sid);
  if (!sessionPattern.test(sid)) return null;
  const [saved] = await savedSessions(sid,readOnly);
  if (!saved) return null;
  const { directory } = saved;
  const session=recoverOutline({run_dir:directory,session_id:sid}) ?? saved.session;
  const [snapshot, pending, latestTurn] = await Promise.all([
    readSavedJson(directory, 'workspace_state.json'), readSavedJson(directory, 'pending_outline.json'),
    session.last_result && readSavedJson(directory, `01_outline_turns/${String(session.turn_count).padStart(3, '0')}.json`),
  ]);
  const savedScript=snapshot?.script_stage?.revision_id;
  let stages = {};
  if (snapshot && typeof snapshot==='object' && !Array.isArray(snapshot)) {
    if (snapshot.turn_count === session.turn_count || (snapshot.script_stage?.script_scope && session.node_state)) stages = snapshot;
  }
  recoverScopes(Object.assign(stages,{run_dir:directory,session_id:sid}));
  if (!snapshot && !stages.script_stage?.script_scope) {
    const [upstream, visual] = await Promise.all([
      restoreUpstreamStages(directory, session), readSavedJson(directory, 'visual_state.json'),
    ]);
    Object.assign(stages,upstream);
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
    const board=stages.storyboard_stage;
    board.uses_atlas ??= Boolean(board.uses_art_assets && stages.atlas_stage?.all_ready ||
      board.storyboard_inputs?.length && board.storyboard_inputs.every(input=>input.atlas?.bindings));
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
  // 导演查询冷项目时只构造临时视图。不要补写导出、迁移项目、恢复任务或占用工作台缓存。
  if (readOnly) {
    if (workspaces.has(sid)) return workspaces.get(sid);
    for(const job of [stages.latest_job,stages.art_job,stages.workflow_job])
      if(job?.status==='running') job.status='interrupted';
    return {...stages,session,session_id:sid,run_dir:directory,
      pending_outline:pending?.turn===session.turn_count+1 ? pending : null};
  }
  await exportOverrides(directory,publishedOverrides(stages));
  let videoSettings;
  if (stages.script_stage?.script_scope || stages.script_stage?.action_scope || stages.storyboard_stage?.board_scope || stages.script_stage?.atlas_scope || stages.script_stage?.art_scope || stages.storyboard_stage?.frame_scope || stages.storyboard_stage?.camera_scope) {
    videoSettings=await videoOptions(directory);
    bindVideoSettings(stages,videoSettings);
    const previous = stages.keyframe_stage?.publication_id ?? stages.camera_fallback_stage?.publication_id;
    restoreFrames(stages,await readTransitionOverrides(directory));
    await exportScript(directory,stages.script_stage);
    await exportActions(directory,stages.action_stage);
    await exportBoard(directory,stages.storyboard_stage);
    await exportAtlas(directory,stages.atlas_stage);
    await exportArt(directory,stages.art_stage);
    if (previous !== (stages.keyframe_stage?.publication_id ?? stages.camera_fallback_stage?.publication_id)) {
      await exportCameras(directory,stages.camera_fallback_stage);
      if (stages.keyframe_stage) await exportFrames(directory,stages.keyframe_stage);
      await exportVideos(directory,stages.seedance_stage);
    }
  }
  if (session.node_state && !isDeepStrictEqual(session,await readSavedJson(directory,'session.json')))
    await saveJson(join(directory,'session.json'),session);
  if (workspaces.has(sid)) return workspaces.get(sid);
  const ws = getOrCreateWorkspace(session);
  ws.run_dir = directory;
  if (videoSettings) bindVideoSettings(ws,videoSettings);
  if (['outline_node_v1','outline_node_v2',creativeNode].includes(latestTurn?.node_id)) {
    const { session: _session, ...turn } = latestTurn;
    ws.outline_turns.push(turn);
  }
  for (const key of persistedStages) ws[key] = stages[key] ?? null;
  if (pending?.turn === session.turn_count + 1) ws.pending_outline = pending;
  ws.latest_job = stages.latest_job?.node === 'camera' ? null : stages.latest_job || null;
  ws.art_job = stages.art_job || null;
  ws.workflow_job = stages.workflow_job ?? null;
  ws.workflow_receipts = stages.workflow_receipts ?? [];
  let interrupted=false;
  for (const record of [ws.latest_job, ws.art_job, ws.workflow_job]) {
    if (record?.status !== 'running') continue;
    interrupted=true;
    record.status=record.thread_id ? recoverRun(ws,record) : 'interrupted';
    if(record.status!=='interrupted') continue;
    if (record === ws.workflow_job) {
      record.error = '服务重启，中断前已采用的成果会保留。请先核对付费请求。';
      for (const step of Object.values(record.stages ?? {}))
        if (step.status === 'running') step.status = 'interrupted';
    } else record.error = '服务已重启，可以继续运行此节点';
    recordWorkflowNodeIssues(logNodeFor(record), '恢复节点任务', record, ws);
  }
  if(interrupted || savedScript!==ws.script_stage?.revision_id || (!snapshot && videoSettings))
    await saveWorkspace(ws);
  return ws;
}

async function readBodyJson(req,limitMB=4) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limitMB * 1024 * 1024) throw requestError(413, '请求体过大（超过 '+limitMB+'MB）');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  let body;
  try { body = raw ? JSON.parse(raw) : {}; }
  catch { throw requestError(400, '请求正文需要有效的 JSON 对象'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw requestError(400, '请求正文需要有效的 JSON 对象');
  }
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

const stageFingerprint=(job,input)=>createHash('sha256').update(JSON.stringify([job.node,job.model,input])).digest('hex');

async function beginJob(ws, job, requestId, input, includeVisual, invalidates = invalidatedStages[job.node], restart=false) {
  if (!ws) {jobs.set(job.job_id,job);return;}
  const fingerprint = stageFingerprint(job,input);
  const slot = jobSlot(job.node);
  const previous = ws[slot];
  // 主图重算可能先执行另一个节点，latest_job 不一定仍是本次待恢复的步骤。
  const steps=job.workflow_id && ws.workflow_job?.job_id===job.workflow_id ? ws.workflow_job.pending_steps : null;
  const pendingId=restart!==true && steps?.[fingerprint];
  const canResume = restart!==true && previous?.fingerprint === fingerprint && ['failed', 'interrupted'].includes(previous.status);
  if(canResume && !job.thread_id && job.node!=='seedance' && previous.checkpoint_format==='sqlite'
      && !existsSync(join(job.run_dir,'checkpoints.sqlite'))) {
    throw Object.assign(Error('缺少工作流检查点，已停止自动重发。请核对平台记录后重新运行'),{statusCode:409});
  }
  jobs.set(job.job_id,job);
  const record = {
    job_id: job.job_id, node: job.node, status: 'running', request_id: requestId || null,
    ...(job.workflow_id && {workflow_id:job.workflow_id}),
    ...(job.auto_repair!==undefined && {auto_repair:job.auto_repair}),
    ...(job.target && {engine:job.engine,target:job.target}),
    ...(job.review_id && {review_id:job.review_id,review_thread:job.review_thread}),
    fingerprint, checkpoint_format:'sqlite', checkpoint_id: job.thread_id ?? (pendingId || (canResume ? previous.checkpoint_id : job.job_id)),
    ...(job.thread_id && {thread_id:job.thread_id,base_id:job.base_id,resumed:job.resumed,plan:job.plan}),
    started_at: job.started_at,
    ...(job.shot_id && { shot_id: job.shot_id, camera_source: job.camera_source }),
    ...(job.shot_ids?.length > 1 && { shot_ids: job.shot_ids }),
    ...(typeof includeVisual === 'boolean' && { include_visual: includeVisual }),
  };
  const oldArtJob = ws.art_job;
  if (invalidates.includes('art_stage')) ws.art_job = null;
  const oldStoryboard = ws.storyboard_stage;
  if (invalidates.includes('keyframe_stage') && oldStoryboard?.frame_scope) {
    ws.storyboard_stage = { ...oldStoryboard, frame_scope: null };
    if (!invalidates.includes('seedance_stage')) invalidates = [...invalidates,'seedance_stage'];
  }
  const invalidated = invalidates.map(key => [key, ws[key]]);
  for (const [key] of invalidated) ws[key] = null;
  if(steps)steps[fingerprint]=record.checkpoint_id;
  ws[slot] = record;
  try { await saveWorkspace(ws); }
  catch (error) {
    for (const [key, value] of invalidated) ws[key] = value;
    ws.storyboard_stage = oldStoryboard;
    if(steps && !pendingId)delete steps[fingerprint];
    ws[slot] = previous;
    if (invalidates.includes('art_stage')) ws.art_job = oldArtJob;
    failRun(ws,job);
    jobs.delete(job.job_id);
    throw error;
  }
  if(job.node==='seedance' || job.thread_id) return null;
  const legacy=canResume && previous.checkpoint_format!=='sqlite' ?
    fileCheckpoint(join(job.run_dir,'checkpoints',record.checkpoint_id)) : null;
  return jobCheckpoint(job.run_dir,record.checkpoint_id,legacy);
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

async function finishJob(ws, job, failure = job.error) {
  let error = failure?.message || failure;
  if (error && !job.errors?.length) {
    job.errors = [nodeIssue(failure, job.node === 'seedance' ? {retryable:false} : {})];
  }
  job.errors ??= [];
  const status = error ? 'failed' : 'completed';
  if(error && job.thread_id) failRun(ws,job);
  const finishedAt = new Date().toISOString();
  const node = logNodeFor(job);
  if (error && (!job.result || error !== job.error)) {
    recordWorkflowNodeIssues(node, '工作流任务失败', { status, issue: error }, job);
  }
  if (ws) {
    const slot = jobSlot(job.node);
    const record = { ...ws[slot], status, error, errors: job.errors, finished_at: finishedAt, events: job.events,
      ...(job.waiting && {waiting:job.waiting}),...(job.resumed_interrupt && {resumed_interrupt:job.resumed_interrupt}),
      ...(job.thread_id && job.result?.publication_id && {publication_id:job.result.publication_id,remaining_plan:job.remaining_plan}) };
    ws[slot] = record;
    if(status==='completed' && job.workflow_id && job.workflow_id===ws.workflow_job?.job_id)
      delete ws.workflow_job.pending_steps?.[record.fingerprint];
    try {
      await saveWorkspace(ws, ['script','art','action_sequence','storyboard','camera_fallback','keyframe','pipeline'].includes(job.node));
    } catch (saveError) {
      error = '保存节点结果失败：' + saveError.message;
      job.errors = [...job.errors, nodeIssue(error, {code:'SAVE_FAILED'})];
      ws[slot] = { ...record, status: 'failed', error, errors: job.errors };
      recordWorkflowNodeIssues(node, '保存节点结果', ws[slot], job);
    }
  }
  job.status = error ? 'failed' : 'completed';
  job.error = error;
  job.finished_at = finishedAt;
}

async function findJob(jobId, sid) {
  if (!jobId || (sid != null && !sessionPattern.test(sid))) return null;
  const live = jobs.get(jobId);
  if (live) return sid == null || live.session_id === sid ? live : null;
  if (sid == null && jobId.startsWith('workflow-')) {
    for (const workspace of workspaces.values()) {
      if (workspace.workflow_job?.job_id === jobId) return workspace.workflow_job;
    }
  }
  const ws = await restoreWorkspace(sid || '');
  if (ws?.workflow_job?.job_id === jobId) return ws.workflow_job;
  const receipt = ws?.workflow_receipts?.find(row => row.job_id === jobId);
  if (receipt) return receipt;
  const record = ws?.art_job?.job_id === jobId ? ws.art_job : ws?.latest_job;
  if (record?.job_id !== jobId) return null;
  const node = record.node === 'action_sequence' ? 'action' : record.node;
  const stage = record.thread_id && record.publication_id ? {publication_id:record.publication_id,review_shot_ids:record.remaining_plan?.review_shot_ids} : ws[node + '_stage'];
  const result = node === 'storyboard' && record.status === 'failed' && stage?.all_ready ? null : stage || null;
  return { ...record, events: record.events || [], result,
    ...(node==='script' && Object.fromEntries(persistedStages.slice(1).map(k=>[k,ws[k]]))),
    ...(node==='action' && {storyboard_stage:ws.storyboard_stage}),
    ...(node==='storyboard' && result?.storyboard_results?.some(r=>r.scene_recovery?.status==='ready')
      && {script_stage:ws.script_stage,action_stage:ws.action_stage}),
    ...(['action','storyboard'].includes(node) && {camera_fallback_stage:ws.camera_fallback_stage}),
    ...(['action','storyboard','camera_fallback','art'].includes(node) && {keyframe_stage:ws.keyframe_stage,seedance_stage:ws.seedance_stage}) };
}

function existingJob(ws, requestId, target, autoRepair) {
  const job = requestId && ws?.art_job?.request_id === requestId ? ws.art_job : ws?.latest_job;
  if (!requestId || job?.request_id !== requestId) return false;
  if (target && job.target && !isDeepStrictEqual(job.target,target))
    throw requestError(409,'请求 ID 已用于其他执行范围');
  if(autoRepair!==undefined && job.auto_repair!==undefined && autoRepair!==job.auto_repair)
    throw requestError(409,'请求 ID 已用于不同的自动修复设置');
  if (job.status === 'interrupted') return false;
  return { job_id: job.job_id, node: job.node, status: job.status,
    ...(job.target && {target:job.target,engine:job.engine,replayed:true}),
    ...(job.thread_id && {thread_id:job.thread_id,publication_id:job.publication_id,replayed:true}) };
}

function respondExistingJob(res, ws, requestId, target, autoRepair) {
  const replay = existingJob(ws, requestId, target, autoRepair);
  if (replay) sendJson(res, 200, replay);
  return Boolean(replay);
}

async function persistOutlineTurn(directory, session, turnResult, details) {
  const dir = join(directory, '01_outline_turns');
  await mkdir(dir, { recursive: true });
  await saveJson(join(dir, String(turnResult.turn_number).padStart(3, '0') + '.json'), { ...turnResult, ...details });
  if (turnResult.stage === 'confirmed') {
    const bundle = buildFinalBundle(session);
    await saveJson(join(directory, '01_outline_bundle.json'), bundle);
  }
  if(session.node_state && session.stage!=='confirmed') await rm(join(directory,'01_outline_bundle.json'),{force:true});
  await saveJson(join(directory, 'session.json'), session);
  await rm(join(directory,'pending_outline.json'),{force:true});
  return directory;
}

function recordStageEvent(job,owner,ev) {
  const event={timestamp:new Date().toISOString(),...ev,message:formatEventMessage(ev)};
  job.events.push(event);
  if(owner && ['graph_retry','graph_correction','graph_recovery_done','scene_repair','scene_repair_step','scene_repair_done','art_plan_retry','frame_review_start','frame_review_done'].includes(ev.type)) {
    const node=ev.node ?? (ev.type==='art_plan_retry'?'art':'storyboard');
    owner.events.push({...event,node});
    owner.current_stage=node;
  }
}

function formatEventMessage(ev) {
  switch (ev.type) {
    case 'frame_review_start':
      return ev.shot_id+' · 审核第 '+ev.index+' 张首帧 · '+ev.route;
    case 'frame_review_done':
      return ev.shot_id+' · '+({pass:'审核通过',fail:'画面需修正',uncertain:'待人工复核',error:'审核未完成'}[ev.status])
        +(ev.score==null?'':' · '+ev.score+' 分');
    case 'script_review':
      return ev.task==='repair_script'?'按大纲修订场次 '+ev.scene_ids.join('、'):'逐段核对大纲与剧本';
    case 'delivery_check':
      return ev.message;
    case 'graph_retry':
      return `第 ${ev.attempt} 次重试，等待 ${ev.delay_ms/1000} 秒 · ${ev.reason}`;
    case 'graph_correction':
      return '校验未通过，按反馈修正'+(ev.reason?' · '+ev.reason:'');
    case 'graph_recovery_done':
      return ev.recovered?'本次请求已恢复':'自动处理未成功，已停止';
    case 'graph_step':
      return `LangGraph · ${ev.node} · ${ev.status} · ${ev.duration_ms} ms`;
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
    case 'scene_repair':
      return `${ev.scene_id} 场景约束冲突，第 ${ev.round}/${ev.max_rounds} 轮修订剧本、动作与分镜`;
    case 'scene_repair_step': {
      const next={inspect_space:'分析底图',begin_round:ev.round?'回退并检查修复预算':'检查修复预算',
        regenerate_action:'重新拆解动作',replan_storyboard:'重新分镜',review_candidate:'复核整场',accept:'复核通过',human:'转人工确认'};
      return [next[ev.next],`已用 ${ev.calls}/${ev.max_calls} 次请求`,ev.reason].filter(Boolean).join(' · ');
    }
    case 'scene_repair_done':
      return `${ev.scene_id} ${ev.status==='ready'?'修复复核通过':ev.status==='needs_input'?'需要人工处理':'修复失败'}，共 ${ev.calls} 次请求。${ev.reason}`;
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
    node_id: isCreative(result.session) ? creativeNode : result.session.node_state ? 'outline_node_v2' : 'outline_node_v1',
    turn_number: result.turn_number,
    input_payload: turnInputPayload,
    state_updater_output: isCreative(result.session) ? {
      phase:result.phase,readiness:result.readiness,script_preflight:result.script_preflight,
      script_handoff:result.script_handoff,changed_fields:result.changed_fields,
    } : stateUpdaterOutput || {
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
    models: isCreative(result.session) ? {interaction:models?.interactionModel?.model} : {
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
  '/studio': ['studio.html','text/html'],
  '/studio.css': ['studio.css','text/css'],
  '/studio.mjs': ['studio.mjs','text/javascript'],
  '/studio-state.mjs': ['studio-state.mjs','text/javascript'],
  '/catalog.mjs': ['catalog.mjs','text/javascript'],
  '/usage.js': ['usage.js','text/javascript'],
  '/usage.css': ['usage.css','text/css'],
  '/demo/client.mjs': ['../demo/client.mjs','text/javascript'],
  '/demo/story.mjs': ['../demo/story.mjs','text/javascript'],
  '/workbench.css': ['workbench.css', 'text/css'],
  '/creative.css': ['creative.css', 'text/css'],
  '/creative.js': ['creative.js', 'text/javascript'],
  '/scene-images.js': ['scene-images.js', 'text/javascript'],
  '/frame-review.js': ['frame-review.js', 'text/javascript'],
  '/workbench.js': ['workbench.js', 'text/javascript'],
  '/execution.js': ['execution.js', 'text/javascript'],
  '/execution.css': ['execution.css', 'text/css'],
  '/director.js': ['director.js', 'text/javascript'],
  '/director.css': ['director.css', 'text/css'],
  '/incremental.js': ['incremental.js', 'text/javascript'],
  '/dashboard.js': ['dashboard.js', 'text/javascript'],
};
const atlasImageRoot = fileURLToPath(new URL('../scene_atlas_node_v2/library/images/', import.meta.url));
const oldAtlasRoot = fileURLToPath(new URL('../scene_atlas_v1/images/', import.meta.url));

async function projectSceneImages(operation,body) {
  const ws=await restoreWorkspace(body.session_id || '');
  if(!ws) throw requestError(404,'找不到项目');
  if(needsScript(ws)) throw requestError(409,'大纲已变化，请先更新剧本');
  if(operation==='list')return listSceneImages(ws,body);
  const check=()=>checkStage(ws,body,undefined,ws.session_id,'atlas');
  check();
  if(operation==='generate')
    return startSceneImage(ws,body,()=>createSceneImageModels(process.env,getEffectiveConfig()));
  const [settings,transitions]=await Promise.all([videoOptions(ws.run_dir),readTransitionOverrides(ws.run_dir)]);
  return adoptSceneImage(ws,body,{check,async publish(stage,id){
    bindVideoSettings(ws,settings);
    const invalidated=finishAtlas(ws,stage,transitions,[id]);
    await saveWorkspace(ws,true);
    return {invalidated,atlas_stage:ws.atlas_stage,storyboard_stage:ws.storyboard_stage,
      camera_fallback_stage:ws.camera_fallback_stage,keyframe_stage:ws.keyframe_stage,seedance_stage:ws.seedance_stage};
  }});
}

async function applyProjectAtlas(body, apply, owner) {
  const ws = await restoreWorkspace(body.session_id || '');
  if (ws?.session.stage !== 'confirmed') {
    throw requestError(400, '请先确认大纲定稿');
  }
  const style = body.scene_atlas_style || 'auto';
  if (style !== 'auto' && !Object.hasOwn(ATLAS_STYLES, style)) {
    throw requestError(400, '未知图集风格');
  }
  const outline = ws.session.draft_outline;
  const scenes = ws.script_stage?.script?.scenes;
  if (!scenes?.length) throw requestError(400, '请先完成剧本节点，确定实际出镜地点');
  if (apply) checkStage(ws, body, owner, ws.session_id, 'atlas');
  const previousAtlas=ws.atlas_stage;
  const atlas = await matchSceneAtlas({ outline, scenes, sceneInput:ws.script_stage?.script?.packages?.scene_input }, {
    style, allowAnyStyle: Boolean(body.scene_atlas_allow_any_style),
    variant: body.scene_atlas_variant, atlasByLocation: body.scene_atlas_by_location,
    runDir: apply ? join(ws.run_dir,'staging','atlas') : null,
  });
  let invalidated = false;
  if (apply) {
    const [settings,transitions]=await Promise.all([videoOptions(ws.run_dir),readTransitionOverrides(ws.run_dir)]);
    checkStage(ws, body, owner, ws.session_id, 'atlas');
    if (ws.script_stage?.script?.scenes !== scenes || ws.atlas_stage?.manifest_id!==previousAtlas?.manifest_id ||
        !isDeepStrictEqual(ws.atlas_stage?.view_versions,previousAtlas?.view_versions))
      throw requestError(409, '剧本或图集已更新，请重新选择图集');
    bindVideoSettings(ws,settings);
    invalidated=finishAtlas(ws,atlas,transitions,owner && body[localScope]?.location_ids);
    await saveWorkspace(ws,true);
  }
  return {
    atlas_input: atlas.input, atlas_stage: apply?ws.atlas_stage:atlas, invalidated, errors: atlas.issues,
    ...(apply && {camera_fallback_stage:ws.camera_fallback_stage,keyframe_stage:ws.keyframe_stage,
      seedance_stage:ws.seedance_stage}),
    styles: Object.values(ATLAS_STYLES).map(({ id, label }) => ({ id, label })),
  };
}

async function startScript(body, owner) {
  const restored = await restoreWorkspace(body.session_id || '');
  const current = restored?.session || body.session;
  if(isCreative(current) || isCreativeInput(body.script_input) || isCreativeInput(current?.last_result?.script_input)) {
    if(!isCreative(restored?.session) || current.stage!=='confirmed' || !current.last_result?.script_handoff?.ready)
      throw requestError(409,'请使用当前已定稿的大纲生成剧本');
    buildFinalBundle(current);
    if(body.turn_number!==undefined && body.turn_number!==current.turn_count)
      throw requestError(409,'大纲已变化，请刷新项目');
  }
  const replay = checkStage(restored, body, owner, current?.session_id || body.session_id,'script');
  if (replay) return replay;
  if(current?.node_state && (current.stage!=='confirmed' ||
      (body.script_input && !isDeepStrictEqual(body.script_input,current.last_result.script_input)) ||
      (body.direction_spec && !isDeepStrictEqual(body.direction_spec,current.last_result.direction_spec))))
    throw requestError(409, '请使用当前已定稿的大纲生成剧本');
  const outline = isCreative(current) ? current.draft_outline : body.outline || current?.draft_outline || null;
  const scriptInputOverride = body.script_input || current?.last_result?.script_input || null;
  if (!outline && !scriptInputOverride && !body.script_outline) {
    throw requestError(400, '缺少可用的大纲或 script_input，请先完成大纲交互');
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
    auto_repair:body.auto_repair!==false,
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

  const managed=workspace && scriptInputOverride?.logline && (!workspace.script_stage || workspace.script_stage.script?.packages?.action_input);
  const sceneBindings=managed && workspace.atlas_stage?.all_ready ? workspace.atlas_stage.bindings : undefined;
  if (owner) job.workflow_id = owner.job_id;
  else Object.assign(job,{engine:'langgraph',target:body[localScope]});
  const checkpoint = await beginJob(workspace, job, body.request_id, {...stageInput,sceneBindings}, body.include_visual,managed?[]:undefined,body.restart);
  const run = () => runScriptStage(stageInput, guardedModel(models.scriptModel,checkpoint,'script'), {
    autoRepair:body.auto_repair,
    sceneBindings,profileModel:guardedModel(models.storyboardModel,checkpoint,'script-profile'),
    checkpoint,
    runDir: managed ? null : jobRunDir,
    onEvent:ev=>recordStageEvent(job,owner,ev),
  })
    .then(async resData => {
      job.result = {
        node_id: resData.script.packages ? 'script_node_v2' : 'script_node_v1',
        model: models.scriptModel.model,
        run_dir: jobRunDir,
        ...resData,
      };
      if(managed) {
        const generated=job.result;
        job.result=null;
        const [options,transitions]=await Promise.all([videoOptions(workspace.run_dir),readTransitionOverrides(workspace.run_dir)]);
        bindVideoSettings(workspace,options);
        job.result=finishScript(workspace,generated,jobId,transitions);
        for(const key of persistedStages.slice(1)) job[key]=workspace[key];
      } else if (workspace) workspace.script_stage = job.result;
      console.log(`[${new Date().toLocaleTimeString()}] ${sessionDirName} 剧本 Node 完成（${resData.script.scenes.length} 场，耗时 ${(resData.duration_ms / 1000).toFixed(1)}s）`);
    });

  return {job, run, workspace, response: { job_id: jobId, node: 'script', model: models.scriptModel.model, run_dir: jobRunDir, status: 'running' }};
}

async function startActions(body, owner) {
  const ws = await restoreWorkspace(body.session_id || '');
  const replay = checkStage(ws, body, owner, body.session_id, 'action_sequence');
  if (replay) return replay;
  const actionInputs = body.action_inputs || ws?.script_stage?.action_inputs;
  if((ws?.script_stage?.script_scope || ws?.script_stage?.action_scope) && !isDeepStrictEqual(actionInputs,ws.script_stage.action_inputs))
    throw requestError(409, '动作输入已与当前剧本不一致，请刷新项目');
  if (!Array.isArray(actionInputs) || !actionInputs.length) {
    throw requestError(400, '缺少上游剧本 Node 产出的 action_inputs，请先运行剧本 Node');
  }
  const sceneId=body[localScope]?.scene_id;
  const inputs=sceneId ? ws?.script_stage?.action_inputs?.filter(row=>row.sceneKey===sceneId) : actionInputs;
  if (sceneId && (inputs?.length!==1 || !ws.script_stage.script?.packages))
    throw requestError(400,'请选择当前剧本 V2 中的有效场次');
  if (sceneId && 'action_inputs' in body)
    throw requestError(400,'单场动作只接受当前项目的剧本版本');
  const models = createWorkflowModels(process.env, getEffectiveConfig(body.model_config));
  const jobId = 'job-action-' + randomUUID().slice(0, 8);
  const sessionDirName = ws?.session_id || body.session_id || jobId;
  const jobRunDir = ws?.run_dir || join(runRoot, jobId);

  const job = {
    job_id: jobId,
    node: 'action_sequence',
    node_label: actionInputs[0]?.sceneKey ? '动作 V3' : '动作 V2',
    auto_repair:body.auto_repair!==false,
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
  const managed=Boolean(ws?.script_stage && actionInputs[0]?.sceneKey);
  if (owner) job.workflow_id = owner.job_id;
  else Object.assign(job,{engine:'langgraph',target:body[localScope]});
  const checkpoint = await beginJob(ws, job, body.request_id, sceneId ? {sceneId,inputs} : actionInputs, body.include_visual,managed?[]:undefined,body.restart);
  const partial=managed && ws.action_stage && !ws.action_stage.all_ready;
  const run = () => runActionStage(inputs, guardedModel(models.actionModel,checkpoint,'action'), {
    autoRepair:body.auto_repair,
    reuseScenes:!sceneId && (partial || owner && ws.action_stage) ? ws.action_stage.action_results.filter(s=>
      s.status==='ready' && !body[localScope]?.scene_ids?.includes(s.scene_id)) : undefined,
    checkpoint,
    runDir: managed ? join(jobRunDir,'staging','actions',jobId) : jobRunDir,
    maxAttempts: body.max_attempts ?? 2,
    onEvent:ev=>recordStageEvent(job,owner,ev),
  })
    .then(async resData => {
      if (!resData.all_ready) {
        job.errors = resData.failed_scenes.map(scene => scene.error);
        job.error = resData.failed_scenes.map(f => f.reason).join('；');
      }
      job.result = {
        node_id: actionInputs[0]?.sceneKey ? 'action_sequence_node_v3' : 'action_sequence_node_v2',
        model: models.actionModel.model,
        run_dir: jobRunDir,
        ...resData,
      };
      if (managed && resData.all_ready) {
        const [options,transitions]=await Promise.all([videoOptions(ws.run_dir),readTransitionOverrides(ws.run_dir)]);
        bindVideoSettings(ws,options);
        const generated=job.result;
        job.result=null;
        job.result=sceneId ? finishActionScene(ws,generated,sceneId,jobId,transitions)
          : finishActions(ws,generated,jobId,transitions);
        if (ws.storyboard_stage?.scene_draft) {
          const draft=ws.storyboard_stage;
          const ready=draft.storyboard_results.map((row,i)=>{
            const original=draft.storyboard_inputs[i]?.action_output?.[row.scene_id]?.action_sequence;
            const current=job.result.action_results[i]?.action_sequence;
            return row.status!=='ready' || isDeepStrictEqual(original,current) ? row :
              {scene_id:row.scene_id,status:'stale',shots:[],issues:['本场动作已更新']};
          });
          ws.storyboard_stage={...draft,storyboard_results:ready,failed_scenes:ready.filter(row=>row.status!=='ready')};
        }
        job.storyboard_stage=ws.storyboard_stage;
        job.camera_fallback_stage=ws.camera_fallback_stage;
        job.keyframe_stage=ws.keyframe_stage;
        job.seedance_stage=ws.seedance_stage;
      } else if (sceneId || partial) job.result=ws.action_stage;
      else if (ws && !ws.action_stage?.all_ready) ws.action_stage = job.result;
      console.log(`[${new Date().toLocaleTimeString()}] ${sessionDirName} Action Node 结束（ready=${resData.all_ready}，耗时 ${(resData.duration_ms / 1000).toFixed(1)}s）`);
    });

  return {job, run, workspace:ws, response: { job_id: jobId, node: 'action_sequence', model: models.actionModel.model, run_dir: jobRunDir, status: 'running' }};
}

async function startStoryboard(body, owner) {
  const ws = await restoreWorkspace(body.session_id || '');
  const replay = checkStage(ws, body, owner, body.session_id, 'storyboard');
  if (replay) return replay;
  const scriptStage = ws?.script_stage;
  const actionStage = ws?.action_stage;

  const sceneId=body[localScope]?.scene_id;
  const index=scriptStage?.script?.scenes?.findIndex(row=>row.id===sceneId);
  if (sceneId && (!(index>=0) || !scriptStage.script.packages))
    throw requestError(400,'请选择当前剧本 V2 中的有效场次');
  if (sceneId && ['script','action_inputs','action_results','direction_spec','script_input','outline'].some(key=>key in body))
    throw requestError(400,'单场分镜只接受当前项目的上游版本');
  const script = body.script || scriptStage?.script;
  const actionInputs = body.action_inputs || actionStage?.action_inputs || scriptStage?.action_inputs;
  const actionResults = body.action_results || actionStage?.action_results;
  if (!script || !Array.isArray(actionInputs) || !Array.isArray(actionResults)) {
    throw requestError(400, '缺少上游 Action Node 产出，请先运行 Action Node');
  }
  if(scriptStage?.action_scope && (!isDeepStrictEqual(actionResults,actionStage.action_results) ||
      !isDeepStrictEqual(actionInputs,actionStage.action_inputs) || !isDeepStrictEqual(script,scriptStage.script)))
    throw requestError(409, '动作序列已更新，请使用已发布的动作版本');
  if ((sceneId ? [actionResults[index]] : actionResults).some(r => r?.status !== 'ready')) {
    throw requestError(400, '上游 Action Node 存在未就绪（非 ready）场次，请先重跑 Action Node');
  }

  const useAtlas = script.packages ? true : body.use_atlas ?? body.use_art_assets ?? body.include_visual;
  if (useAtlas && !ws?.atlas_stage?.all_ready) {
    throw requestError(400, '请先为剧本出镜地点选择可用的场景图集');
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
  if (sceneId) {
    stageInput.script={...script,scenes:[script.scenes[index]]};
    stageInput.actionInputs=[actionInputs[index]];
    stageInput.actionResults=[actionResults[index]];
  }
  job.auto_repair=storyboardRepairAllowed(body,owner);
  const repairBase=script.packages && job.auto_repair ? sceneRepairBase(ws) : null;
  if (owner) job.workflow_id = owner.job_id;
  else Object.assign(job,{engine:'langgraph',target:body[localScope]});
  // A transport error after completing a scene can leave the initial draft
  // behind its checkpoints. On an explicit retry of the unfinished draft,
  // carry over only complete scenes. Never transfer pending model calls.
  const previous=ws?.latest_job;
  const retryDraft=body.restart===true && !sceneId && ws?.storyboard_stage?.scene_draft &&
    !ws.storyboard_stage.all_ready && script.packages && previous?.node==='storyboard' &&
    ['failed','interrupted'].includes(previous.status) && previous.checkpoint_format==='sqlite' &&
    previous.checkpoint_id && previous.fingerprint===stageFingerprint(job,stageInput);
  const completedDraft=retryDraft ? readStages(jobRunDir,'job/'+previous.checkpoint_id,
    script.scenes.map((_,i)=>'scene-'+String(i+1).padStart(3,'0'))) : undefined;
  const checkpoint = await beginJob(ws, job, body.request_id, sceneId ? {sceneId,stageInput} : stageInput, body.include_visual ?? useAtlas, [],body.restart);
  const run = () => runStoryboardStage(
    stageInput,
    guardedModel(models.storyboardModel,checkpoint,'storyboard'),
    {
      ...(repairBase && {scriptStage,...(sceneId && {repairIndex:index}),repairModels:{
        scriptModel:guardedModel(models.scriptModel,checkpoint,'repair-script'),
        actionModel:guardedModel(models.actionModel,checkpoint,'repair-action')
      }}),
      reuseScenes:!sceneId && (owner && ws.storyboard_stage ||
        (ws?.storyboard_stage?.pending_script || ws?.storyboard_stage?.scene_draft) && !ws.storyboard_stage.all_ready)
        ? ws.storyboard_stage.storyboard_results.filter(s=>s.status==='ready' && !body[localScope]?.scene_ids?.includes(s.scene_id)) : undefined,
      runDir: sceneId || repairBase || ws?.storyboard_stage?.board_scope || ws?.storyboard_stage?.all_ready ? join(jobRunDir,'staging','storyboard',jobId) : jobRunDir,
      checkpoint,completedDraft,
      maxAttempts: body.max_attempts ?? 2,
      onEvent:ev=>recordStageEvent(job,owner,ev),
    },
  )
    .then(async resData => {
      if (!resData.all_ready) {
        job.errors = resData.failed_scenes.map(scene => scene.error);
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
        const [options,transitions]=await Promise.all([videoOptions(ws.run_dir),readTransitionOverrides(ws.run_dir)]);
        bindVideoSettings(ws,options);
        job.result=resData.repaired ? publishSceneRepair(ws,job.result,repairBase,jobId,transitions,sceneId)
          : sceneId ? finishBoardScene(ws,job.result,sceneId,jobId,transitions)
          : finishStoryboard(ws,job.result,jobId,transitions);
        if(resData.repaired){
          job.script_stage=ws.script_stage;
          job.action_stage=ws.action_stage;
        }
        job.camera_fallback_stage=ws.camera_fallback_stage;
        job.keyframe_stage=ws.keyframe_stage;
        job.seedance_stage=ws.seedance_stage;
      } else if (sceneId || ws?.storyboard_stage?.board_scope) {
        job.result=ws.storyboard_stage;
      } else if (ws && !ws.storyboard_stage?.all_ready) {
        ws.storyboard_stage = job.result;
      }
      console.log(`[${new Date().toLocaleTimeString()}] ${sessionDirName} 分镜 Node 结束（ready=${resData.all_ready}，耗时 ${(resData.duration_ms / 1000).toFixed(1)}s）`);
    });

  return {job, run, workspace:ws, response: { job_id: jobId, node: 'storyboard', model: models.storyboardModel.model, run_dir: jobRunDir, status: 'running' }};
}

async function startVisual(body, stage, owner) {
  const ws = await restoreWorkspace(body.session_id || '');
  if (!ws || ws.session.stage !== 'confirmed') {
    throw requestError(400, '请先确认大纲定稿');
  }
  const placement = stage === 'keyframe'
    ? await readSavedJson(ws.run_dir, 'keyframe_placement.json') : null;
  const check = () => checkStage(ws, body, owner, ws.session_id, stage);
  let replay = check();
  if (replay) return replay;
  let artInput = ws.script_stage?.script?.packages?.art_input ?? ws.session.last_result.art_input;
  const artScenes = ws.script_stage?.script?.scenes;
  if (stage === 'art' && !artScenes?.length) {
    throw requestError(400, '请先完成剧本节点，确定实际出镜地点');
  }
  let atlas = ws.atlas_stage;
  let art = ws.art_stage;
  const selection=body[localScope];
  const target=selection?.scope==='asset' ? {kind:selection.asset_kind,id:selection.asset_id} : null;
  if(stage==='art' && !target && art?.pending_assets?.length && ws.script_stage?.script_scope) {
    const missing=new Set(art.pending_assets);
    artInput={...artInput,characters:artInput.characters.filter(a=>missing.has(a.id)),
      props:artInput.props.filter(a=>missing.has(a.id))};
  }
  if(target) {
    const group=artGroup(target.kind);
    const design=group && art?.asset_plan?.[group]?.find(a=>a.id===target.id);
    if(!design || design.needs_reference_image===false)
      throw requestError(400, '美术设计中没有该项参考图，请检查资产类型和 ID');
  }
  // 用户在工作台覆盖过的衔接方式在这里合并，首帧链帧和保存的分镜表都用合并后的镜头。
  const transitions = await readTransitionOverrides(ws.run_dir);
  const sheet = applyTransitionOverrides(ws.storyboard_stage?.storyboard_sheet, transitions);
  const shotIds = selection?.shot_ids ?? [];
  if (shotIds.some(id => !sheet?.shots?.some(shot => shot.shot_id === id))) {
    throw requestError(400, '找不到要生成的镜头');
  }
  const cameraSource = 'camera_fallback';
  if (stage === 'keyframe' && body.camera_source != null && body.camera_source !== cameraSource) {
    throw requestError(400, '首帧仅支持架设机位的图集底图');
  }
  const framingPlan = stage !== 'art'
    ? await readSavedJson(ws.run_dir, '05_media/camera_fallback/framing_plan.json') : null;
  let camera = stage === 'keyframe' ? ws.camera_fallback_stage : null;
  const shotCameraReady = id => camera?.results?.some(frame => frame.shot_id === id
    && frame.status === 'succeeded' && frame.camera_base_image);
  if (stage === 'art' ? !artInput : !atlas?.all_ready || !ws.storyboard_stage?.uses_atlas ||
      !ws.storyboard_stage.all_ready || !sheet?.shots?.length ||
      (stage === 'keyframe' && (!art?.all_ready || !(shotIds.length ? shotIds.every(shotCameraReady) : camera?.all_ready)))) {
    throw requestError(400, '缺少当前版本的上游输出，请先完成对应节点');
  }
  const { label, nodeId, config, model: localModel } = visualStages[stage];
  const models = (config || atlas?.sceneFile || atlas?.scene) && createWorkflowModels(process.env, getEffectiveConfig(body.model_config));
  if (config && !models[config].apiKey) {
    throw requestError(400, `缺少${label}的生图 Key，请在右上角「模型配置」填写生图 API Key，并选择对应的网关和模型`);
  }

  replay = check();
  if (replay) return replay;
  if ((stage==='camera_fallback' || stage==='art') && ws.seedance_stage) {
    const settings=await videoOptions(ws.run_dir);
    replay = check();
    if (replay) return replay;
    bindVideoSettings(ws,settings);
  }
  const frameBase = stage !== 'art' ? prepareFrames(ws,transitions,stage==='camera_fallback') : prepareArt(ws,transitions);
  art=ws.art_stage;
  atlas=ws.atlas_stage;
  if (stage==='keyframe') camera=ws.camera_fallback_stage;
  const key = stage + '_stage';
  let previous = (!ws.latest_job || ws.script_stage?.script_scope) && ws[key]?.all_ready === false ? ws[key] : null;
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
  if (shotIds.length || repairOnly) previous = stage==='camera_fallback' ? ws.camera_fallback_stage : sameCamera ? currentFrames : null;
  const currentCameras=ws.camera_fallback_stage;
  const model = stage === 'camera_fallback' && (atlas?.sceneFile || atlas?.scene) ? models.cameraModel : localModel || models[config].model || 'doubao-seedream-5-0-lite-260128';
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
  if(stage==='keyframe')job.auto_repair=owner?.auto_repair ?? (body.auto_repair!==false);
  const scenes = stage === 'keyframe' ? (sheet.scenes || []).map(({ shots, ...scene }) => scene) : undefined;
  const keyframeRoutes = stage === 'keyframe' ? ws.storyboard_stage.keyframe_routes ?? {} : {};
  const routeC = stage === 'keyframe' && body.route_c === true;
  const videoModes = stage === 'keyframe' ? { ...transitions, ...(await readModeOverrides(ws.run_dir)).modes } : undefined;
  const stageInput = stage === 'art' ? [artInput, artScenes, target, target && art.asset_plan]
    : [sheet.shots, frameAssets?.downstream_bindings ?? atlas.bindings, ...(camera ? [cameraSource, camera.results, 'visual-placement-v7', frameAssets.visual_style, models.keyframeConfig.size, placement, scenes, videoModes, ...(routeC ? ['route-c-v1'] : []), ...(Object.keys(keyframeRoutes).length ? [keyframeRoutes] : []), Boolean(repairOnly), shotIds.length ? shotIds : undefined,
      models.keyframeSceneModel?.model,
      models.keyframeConfig.visionModel ?? models.keyframeConfig.textModel,
      models.keyframeConfig.visionApiUrl ?? models.keyframeConfig.textApiUrl,
      models.keyframeConfig.frameQuality,owner?.auto_repair ?? body.auto_repair ?? true,
      ...(!owner && shotIds.length && body.new_candidates===true ? ['redraw',body.request_id??jobId] : [])] : []),
      ...(stage === 'camera_fallback' ? [atlas.sceneFile || atlas.scene ? 'camera_setup_node_v2' : 'frontal-seat-framing',shotIds] : []),
      ...(framingPlan ? [framingPlan] : [])];
  const invalidates = shotIds.length || repairOnly ? [] : [...invalidatedStages[stage]];
  replay = check();
  if (replay) return replay;
  if (owner) job.workflow_id = owner.job_id;
  else Object.assign(job,{engine:'langgraph',target:body[localScope]});
  const checkpoint = await beginJob(ws, job, body.request_id, stageInput, true, invalidates,body.restart);
  if(stage==='art' || stage==='keyframe') models[config].imageGuard=imageGuard(checkpoint,stage,undefined,{restart:body.restart});
  if(stage==='keyframe') models.keyframeSceneModel=guardedModel(models.keyframeSceneModel,checkpoint,'scene');
  const concurrency = stage === 'keyframe' ? keyframeConcurrency(body.concurrency) : undefined;
  const options = {
    runDir: ws.run_dir, checkpoint, previous, scenes, placement: placement ?? undefined, framingPlan,
    logContext: job,
    ...(stage==='camera_fallback' && {managedFrames:true,vision:models && guardedCameraVision(models,checkpoint,{restart:body.restart}),
      ...(shotIds.length && {onlyShotIds:new Set(shotIds)})}),
    ...(stage === 'keyframe' && { managedFrames:true, atlasViews:atlas.view_versions, cameraSource, videoModes, routeC, keyframeRoutes,
      autoRepair:owner?.auto_repair ?? body.auto_repair, restart:body.restart, ...(shotIds.length && { onlyShotIds: new Set(shotIds) }),
      ...(concurrency && { concurrency }) }),
    ...(repairIds.length && { repairRevisions, rerun: new Set(repairOnly ? pendingRepairs : repairIds) }),
    onEvent:ev=>recordStageEvent(job,owner,ev),
  };
  const run = async () => {
    options.onEvent({ type: 'stage_start', stage,
      label: shotIds.length ? label + ' · ' + shotIds.join('、') : label });
    const result = stage === 'art' ? await runArtStage(artInput, models, {
      ...options,
      scenes: artScenes, targetAsset:target, previousPlan:art?.asset_plan, restart:body.restart,
      outputDir:join(ws.run_dir,'staging','art',ws.art_job.checkpoint_id),
    })
      : stage === 'camera_fallback' ? await runCameraFallbackStage(sheet.shots, atlas, options)
        : await runKeyframeStage(sheet.shots, frameAssets, camera, models, options);
    job.result = { node_id: nodeId, model, run_dir: ws.run_dir, ...result };
    if (stage==='art') {
      job.result=finishArt(ws,frameBase,job.result,{
        requestId:jobId,transitions,target,manual:target && body.adoption==='manual' &&
          Boolean(art[artGroup(target.kind)]?.some(a=>a.id===target.id && a.revision_id)),
      });
      job.keyframe_stage=ws.keyframe_stage;
      job.seedance_stage=ws.seedance_stage;
    }
    if (stage==='camera_fallback') {
      job.result=finishCameras(ws,frameBase,job.result,{
        requestId:jobId,transitions,manual:body.adoption==='manual' && shotIds.length===1 &&
          Boolean(currentCameras?.results?.some(c=>c.shot_id===shotIds[0] && c.revision_id)),
      });
      job.keyframe_stage=ws.keyframe_stage;
      job.seedance_stage=ws.seedance_stage;
    }
    if (stage === 'keyframe') {
      job.result.camera_source = cameraSource;
      job.result = finishFrames(ws, frameBase, job.result, {
        requestId:jobId, transitions, manual:body.adoption==='manual' && shotIds.length===1 &&
          Boolean(currentFrames?.results?.some(item=>item.shot_id===shotIds[0] && item.revision_id)),
      });
      job.seedance_stage = ws.seedance_stage;
    }
    if(stage!=='art' && ws.atlas_stage?.manifest_id) job.atlas_stage=ws.atlas_stage;
    ws[key] = job.result;
    const attempts = shotIds.length ? (result.shot_attempts || []) : null;
    const shotsOk = attempts ? shotIds.every(id=>attempts.some(a=>a?.shot_id===id && a.status==='succeeded')) : result.all_ready;
    if (shotsOk) options.onEvent({ type: 'stage_done', stage });
    else {
      const failedAttempts = (attempts || []).filter(attempt => attempt?.status !== 'succeeded');
      job.error = stage === 'art' ? artFailure(result) :
        attempts?.length ? failedAttempts.map(attempt => attempt.shot_id + '：' + (attempt.issue || label+'生成失败')).join('；')
          : result.failed_shots.map(shot => shot.shot_id + '：' + shot.issue).join('；');
      job.error ||= '所选镜头未全部交付';
      job.errors = stage === 'art' ? artIssues(result, job.error)
        : visualResult(attempts ? {results:failedAttempts, all_ready:false} : result).errors;
      options.onEvent({ type: 'stage_error', stage, error: job.error });
    }
  };
  return {job, run, workspace:ws, response: { job_id: jobId, node: stage, model, run_dir: ws.run_dir, status: 'running' }};
}

// HTTP 请求不能自行构造内部的执行范围或绕过视频审核。
const localScope = Symbol('localScope');
function projectAdapters(body,owner) {
  const input=scope=>({...body,[localScope]:scope});
  return {
    script:scope=>startScript(input(scope),owner),
    atlas:async scope=>({response:await applyProjectAtlas(input(scope),true,owner)}),
    action:scope=>startActions(input(scope),owner),
    storyboard:scope=>startStoryboard(input(scope),owner),
    art:scope=>startVisual(input(scope),'art',owner),
    camera:scope=>startVisual(input(scope),'camera_fallback',owner),
    keyframe:scope=>startVisual(input(scope),'keyframe',owner),
  };
}

function runLocalNode(node,body,required,onFinish) {
  validateRepairOption(body);
  const target=localTarget(node,body,required);
  const finish=onFinish ? async (ws,job,error)=>{
    await finishJob(ws,job,error);
    onFinish(job);
  } : finishJob;
  return startLocalWorkflow(target,projectAdapters(body),finish);
}

// 同一套项目节点适配器供独立按钮及图节点使用。内部调用直接等待完成，不回环 HTTP。
async function planSettings(ws,body) {
  if(!ws) throw requestError(409,'请先确认大纲定稿');
  const [video,transitions]=await Promise.all([videoOptions(ws.run_dir),readTransitionOverrides(ws.run_dir)]);
  const batch=body.mode==='batch';
  const media=batch ? batchMedia(body) : {};
  const visual=batch?Boolean(media.enable_keyframe):body.include_visual;
  const placement=visual?media.keyframe_placement??await readSavedJson(ws.run_dir,'keyframe_placement.json'):null;
  return {video,transitions,placement,visual,
    ...(batch && {art:visual || !!media.enable_art_assets,camera:visual || !!media.enable_camera_setup,
      restart:body.restart===true}),
    options:{...(body.auto_repair===false && {auto_repair:false}),scene_atlas:body.scene_atlas,atlas_media:{scene_atlas_style:media.scene_atlas_style,
      scene_atlas_by_location:media.scene_atlas_by_location},shot_constraints:body.shot_constraints,
      models:Object.fromEntries(Object.entries(getEffectiveConfig(body.model_config)).filter(([k])=>k.includes('model')))}};
}

function batchMedia(body) {
  validateMediaEndpoints(body.media);
  return {...body.media,...(body.include_visual===true && {enable_keyframe:true})};
}

function workbenchExecution(ws, body) {
  const model_config = getEffectiveConfig(body.model_config);
  return async (name, owner, target) => {
    const args = {session_id:ws.session_id, include_visual:owner.include_visual,auto_repair:body.auto_repair,
      request_id:owner.job_id+'/'+name, model_config};
    if (name === 'atlas') {
      const saved = ws.atlas_stage?.input;
      const atlas = body.scene_atlas;
      const {response:{atlas_stage,errors}} = await projectAdapters({...args,
        scene_atlas_style:target.atlas.style,
        scene_atlas_variant:atlas?.scene_atlas_variant ?? saved?.variant,
        scene_atlas_allow_any_style:atlas?.scene_atlas_allow_any_style ?? saved?.allowAnyStyle,
        scene_atlas_by_location:target.atlas.atlasByLocation,
      },owner).atlas(target);
      return atlas_stage.all_ready ? null : {error:atlas_stage.errors?.join('；'), errors};
    }
    if (name === 'storyboard') args.shot_constraints = {max_duration_seconds:15};
    if(target?.scene_id || target?.shot_ids) args.request_id+='/'+JSON.stringify(target.scene_id??target.shot_ids);
    const {job,run,workspace} = await projectAdapters(args,owner)[name](target);
    let failure;
    try { checkIncrementalBase(ws); await run(); } catch (error) { failure=error; }
    await finishJob(workspace,job,failure ?? job.error);
    return job.status === 'completed' ? null : {error:job.error,errors:job.errors,status:jobFailureStatus(job,job.errors)};
  };
}

// 工作台与导演工具共用同一轮次校验、持久化和 LangGraph 交互。
async function runOutlineRequest(body,outlineStart) {
  if (body.session_id && !sessionPattern.test(body.session_id)) {
    throw requestError(400,'无效的会话 ID');
  }
  const existing = await restoreWorkspace(body.session_id || '');
  if (!existing && !outlineStart && isCreative(body.session))
    throw requestError(404,'找不到交互会话，请重新打开项目');
  if (existing?.session.turn_count && body.outline_engine && body.outline_engine!==(existing.session.outline_engine??'outline_node_v2'))
    throw requestError(409,'会话已经开始，不能切换大纲节点');
  const current = outlineStart && !existing?.session.turn_count
    ? createOutlineSession({ source_text: body.source_text, session_id: body.session_id,
        outline_engine:body.outline_engine??existing?.session.outline_engine })
    : existing?.session || body.session;
  if (!sessionPattern.test(current?.session_id || '')) {
    throw requestError(404,'找不到对应会话，请重新开始');
  }
  const sid = current.session_id;
  const input = outlineStart ? body.turn_input ?? {
    source_text: body.source_text || '', user_text: body.initial_user_text ?? body.user_text ?? '',
    ...(body.sources && {sources:body.sources}),...(body.discuss_only!==undefined && {discuss_only:body.discuss_only})
  } : body.turn_input;
  if (!input || typeof input!=='object' || Array.isArray(input) ||
      input.user_text!==undefined && typeof input.user_text!=='string')
    throw requestError(400,'请提供本轮对话或操作');
  const creative=creativeStart(current,input);
  if(creative && !existing && !outlineStart) throw requestError(404,'找不到交互会话，请重新打开项目');
  const active = outlineRequests.get(sid);
  const expectedTurn = outlineStart ? 1 : body.turn_number ?? current.turn_count + 1;
  if (active?.turn === expectedTurn) {
    if(!isDeepStrictEqual(input,active.input)) throw requestError(409,'本轮已有不同的修改，请刷新');
    return active.promise;
  }
  const reconfirm=!creative && current.stage==='confirmed' && expectedTurn===current.turn_count+1 &&
    (input?.confirm===true && Object.keys(input).length===1 ||
     /^确认(最终)?定稿$/.test(input?.user_text?.trim()) && Object.keys(input).length===1);
  if ((expectedTurn === current.turn_count || reconfirm) && current.last_result) {
    if(!reconfirm && current.node_state && existing && !isDeepStrictEqual(input,existing.outline_turns.at(-1)?.input_payload))
      throw requestError(409,'大纲已更新，请刷新后重新提交');
    return { ...current.last_result, session: current, saved_dir: existing?.run_dir,
      outline_graph:existing && interactionState(existing).outline_graph };
  }
  const blocked=runningConflict(sid,'outline');
  if(blocked) throw requestError(409,blocked);
  if (expectedTurn !== current.turn_count + 1) {
    throw requestError(409,'会话已更新，请重新打开当前会话');
  }
  const models = creative && localOutlineAction(input) ? {} : createWorkflowModels(process.env, getEffectiveConfig(body.model_config));
  const ws = existing || getOrCreateWorkspace(current);
  // A turn may invoke tools or request a correction. Resume individual
  // receipts without paying again for successful calls in the same turn.
  if(creative && models.interactionModel) {
    const ledger=jobCheckpoint(ws.run_dir,'outline/'+expectedTurn);
    models.interactionModel=guardedModel(models.interactionModel,ledger,'interaction');
  }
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
    const transitions=await readTransitionOverrides(ws.run_dir);
    const base=current.node_state?openOutline(ws,transitions).base_id:undefined;
    return runWorkflow(null,null,{outline:{root:ws.run_dir,session:current,input,execute:async()=>{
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
      const impact=result.session.node_state?commitOutline(ws,result.session,{base_id:base},false,transitions):null;
      const savedDir = await persistOutlineTurn(ws.run_dir, result.session, result, details);
      ws.session = result.session;
      ws.outline_turns.push(details);
      ws.pending_outline = null;
      if(!impact) for (const key of persistedStages) ws[key] = null;
      ws.latest_job = null;
      ws.art_job = null;
      await saveWorkspace(ws,!!impact);
      return { ...result, ...details, impact, saved_dir: savedDir };
    }}});
  })().catch(async error=>{
    // A validation rejection or explicit credential/quota denial is not
    // an interrupted model invocation. Keep the editor available to retry.
    if(creative && [401,402,403].includes(error.status)) error.statusCode=400;
    if(creative && error.statusCode===400 && ws.pending_outline===pending && !pending.state_updater) {
      ws.pending_outline=null;
      await rm(join(ws.run_dir,'pending_outline.json'),{force:true});
    }
    throw error;
  }).finally(() => outlineRequests.delete(sid));
  outlineRequests.set(sid, { turn: expectedTurn, input, promise });
  return promise;
}

// 视频预审与付费提交使用相同的组包和校验。只有原有人工确认入口持有提交逻辑。
async function prepareVideoRequest(body) {
  const ws = await restoreWorkspace(body.session_id || '');
  if (!ws) {
    throw requestError(404,'找不到对应会话状态');
  }
  if (ws.session.stage !== 'confirmed') {
    throw requestError(400,'请先确认大纲定稿');
  }
  const transitions = await readTransitionOverrides(ws.run_dir);
  const sheet = applyTransitionOverrides(ws.storyboard_stage?.storyboard_sheet, transitions);
  if (!sheet?.shots?.length) {
    throw requestError(400,'请先完成分镜节点');
  }
  restoreFrames(ws,transitions);
  const framePublication = ws.keyframe_stage?.publication_id;
  const ready = new Set((ws.keyframe_stage?.results || [])
    .filter(frame => frame?.status === 'succeeded' && deliveredFrame(frame, frame.shot_id))
    .map(frame => frame.shot_id));
  const target = localTarget('seedance',body);
  const requested = target.shot_ids ?? [];
  if (requested.some(id => !sheet.shots.some(shot => shot.shot_id === id))) {
    throw requestError(400,'找不到要生成视频的镜头');
  }
  if (requested.some(id => !ready.has(id))) {
    throw requestError(400,'所选镜头还缺首帧，请先生成首帧');
  }
  const replay=existingJob(ws,body.request_id,target);
  if(replay) return {response:replay};
  const blocked=runningConflict(ws.session_id);
  if(blocked) throw requestError(409,blocked);
  const config = productionVideoConfig(seedanceConfig(),ws.script_stage?.script_input);
  let plan;
  try {
    const options = await videoOptions(ws.run_dir,config);
    bindVideoSettings(ws,options);
    const {prompts,modes,durations}=options;
    plan = await planVideos(attachVisualResults(sheet, ws.camera_fallback_stage, ws.keyframe_stage, transitions),
      { prompts, runDir: framePublication ? null : ws.run_dir, modes, durations, config });
  } catch (error) {
    throw requestError(400,error.message);
  }
  const production_review=productionReview(ws.script_stage,sheet,plan,config);
  if (requested.length) {
    const selected = filterPlan(plan, requested);
    if (selected.unknown.length) {
      throw requestError(400,'找不到镜头：' + selected.unknown.join('、'));
    }
    plan = selected;
  }
  if (!plan.shots.length) {
    throw requestError(400,'没有可生成的镜头');
  }
  const missingTail = plan.shots.find(entry => entry.blocked && entry.mode_source === 'override'
    && entry.transition_to_next === 'continuous' && entry.reason !== 'first_frame_missing');
  if (missingTail) {
    throw requestError(400,missingTail.shot_id + ' 已选择 continuous，但'
      + (missingTail.reason === 'no_next_shot' ? '没有下一镜' : '下一镜缺少首帧') + '；请补齐尾帧或改选 cut');
  }
  // 整批在建任务前校验执行参数；预览也复用实际组包器，避免展示值与发送值分叉。
  const preparedParameters = new Map();
  try {
    for (const entry of plan.shots) {
      if (!entry.input || entry.blocked) continue;
      const build = entry.input.shot_id ? buildV2Request : buildSeedanceRequest;
      const payload = build(entry.input, config, entry.reference_frames);
      preparedParameters.set(entry.shot_id, { duration: payload.duration, seconds: payload.seconds,
        ...(payload.metadata && { metadata: { duration: payload.metadata.duration } }) });
    }
  } catch (error) {
    throw requestError(400,error.message);
  }
  let frameDigest;
  try {
    frameDigest = await frameReviewId(ws.session_id, config.model, plan.shots);
  } catch {
    throw requestError(400,'无法读取待审核的参考图，请检查首帧文件。');
  }
  // 只持久化输入摘要。相同素材换发布、切换网关或更改交付参数都要求重新审核。
  const binding={target,base_id:framePublication??null,turn:ws.session.turn_count,
    ...(production_review && {production_review}),
    shot_ids:plan.shots.map(e=>e.shot_id),frameDigest,
    provider:[config.protocol,config.tasks_url,config.status_url],
    requests:plan.shots.map(e=>framePublication ? videoRequest(e,ws.keyframe_stage,config)?.input_fingerprint :
      preparedParameters.get(e.shot_id))};
  // dry_run：只回编排结果（哪镜首帧、哪镜首尾帧、用哪段 Prompt），不提交、不花钱。
  if (body.dry_run === true) {
    const outstanding=framePublication?pendingTasks(ws):[];
    const recovery=async entry=>{
      if(!outstanding.length || entry.blocked || !entry.input) return;
      const fp=videoRequest(entry,ws.keyframe_stage,config)?.input_fingerprint;
      const task=outstanding.find(t=>t.shot_id===entry.shot_id && t.input_fingerprint===fp);
      if(!task || task.remote_id)return task;
      const {interrupt_id}=await runWorkflow(null,null,{receipt:{ws,task}});
      return {...task,interrupt_id};
    };
    const review=await runWorkflow(null,null,{review:{ws,binding,decision:'preview',review_id:body.resume_review_id}});
    return {response:{ status: 'preview_only', review_id:review.review_id,review,model: config.model, run_dir: ws.run_dir, summary: plan.summary,
      ...(production_review && {production_review}),
      shots: await Promise.all(plan.shots.map(async entry => ({ shot_id: entry.shot_id, mode: entry.mode, reason: entry.reason,recovery:await recovery(entry),
        first_frame: entry.first_frame, last_frame: entry.last_frame, prompt_source: entry.prompt_source,
        duration_seconds: entry.duration_seconds, duration_source: entry.duration_source,
        request_parameters: preparedParameters.get(entry.shot_id) ?? null }))) }};
  }
  return {ws,transitions,framePublication,target,requested,config,plan,binding};
}

export const callDirectorTool=createDirectorService({
  workspace:restoreWorkspace,
  async settings(ws) {
    const [options,project]=await Promise.all([
      planSettings(ws,{include_visual:true}),readSavedJson(ws.run_dir,'project.json'),
    ]);
    const saved=publishedOverrides(ws);
    if(saved) {
      options.video=await loadVideoOptions(ws.run_dir,saved);
      options.transitions=saved.transitions;
    }
    return {options,name:describeProject(ws.session,project).name,outlineRunning:outlineRequests.has(ws.session_id)};
  },
  liveJob:id=>jobs.get(id),
  local:(node,body,onFinish)=>runLocalNode(node,body,undefined,onFinish),
  outline:runOutlineRequest,
  video:async body=>(await prepareVideoRequest(body)).response,
});
export const directorToolsFor=session_id=>createDirectorTools({session_id,call:callDirectorTool});
export const directorAgent=createDirectorRuntime({
  workspace:restoreWorkspace,tools:directorToolsFor,model:()=>createDirectorModel(process.env,runtimeConfig),
});

export const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${host}:${port}`);
    const localHost = req.headers.host;
    if (![host, 'localhost'].some(name => localHost === name + ':' + req.socket.localPort) ||
        (url.pathname.startsWith('/api/') && (
          (req.headers.origin && req.headers.origin !== 'http://' + localHost) ||
          req.headers['sec-fetch-site'] === 'cross-site'
        ))) {
      return sendJson(res, 403, {error:'请从本地工作台访问'});
    }
    if(!replayMode && req.headers['x-wtv-replay']==='1')
      return sendJson(res,409,{error:'演示向导不能在正式服务上执行操作，请打开离线服务。'});
    const sessionId = url.searchParams.get('session');
    if(url.pathname.startsWith('/api/director/')) {
      try {
        if(req.method==='GET' && url.pathname==='/api/director/status')
          return sendJson(res,200,await directorAgent('status',Object.fromEntries(url.searchParams)));
        const operation=url.pathname.match(/^\/api\/director\/(start|message|resume|cancel)$/)?.[1];
        if(req.method==='POST' && operation)
          return sendJson(res,200,await directorAgent(operation,await readBodyJson(req)));
        if(req.method==='GET' && url.pathname==='/api/director/tools')
          return sendJson(res,200,{tools:directorCatalog()});
        if(req.method==='GET' && url.pathname==='/api/director/state') {
          const {session_id,...args}=Object.fromEntries(url.searchParams);
          for(const key of ['limit','offset']) if(key in args) args[key]=Number(args[key]);
          return sendJson(res,200,await callDirectorTool({session_id,name:'get_project_state',args}));
        }
        if(req.method==='POST' && url.pathname==='/api/director/tools/call')
          return sendJson(res,200,await callDirectorTool(await readBodyJson(req)));
        return sendJson(res,404,{error:'未知导演接口'});
      } catch(error) {
        const status=[400,404,409,413].includes(error.statusCode)?error.statusCode:error instanceof SyntaxError?400:500;
        return sendJson(res,status,{error:status===500?'导演工具调用失败，请检查项目和任务状态':publicResult(error.message)});
      }
    }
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

    if (replayMode && req.method === 'GET' && url.pathname === '/demo/poster.png') {
      const {still} = await import('./demo/transport.mjs');
      res.writeHead(200, {'content-type':'image/png','cache-control':'private, max-age=3600'});
      res.end(await readFile(still));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/' && replayMode && !sessionId && !url.searchParams.has('projects')) {
      res.writeHead(302,{location:'/studio','cache-control':'no-store'}).end();
      return;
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

    if(req.method==='GET' && url.pathname==='/api/scene-images') {
      return sendJson(res,200,await projectSceneImages('list',Object.fromEntries(url.searchParams)));
    }
    if(req.method==='POST' && ['/api/scene-images/generate','/api/scene-images/adopt'].includes(url.pathname)) {
      if(replayMode) throw requestError(409,'离线演示只使用固定图集，不生成或写入共用图集。');
      if(!/^application\/json\b/i.test(req.headers['content-type']??'')) throw requestError(415,'请使用 JSON 提交场景图请求');
      const operation=url.pathname.split('/').at(-1);
      return sendJson(res,operation==='generate'?202:200,await projectSceneImages(operation,await readBodyJson(req,0.05)));
    }
    if(req.method==='POST' && url.pathname==='/api/scene-atlases/import') {
      if(replayMode) throw requestError(409,'离线演示不会改动正式图集库。');
      if(!/^application\/json\b/i.test(req.headers['content-type']??''))throw requestError(415,'请使用 JSON 提交四视图');
      const input=await readBodyJson(req,55);
      const entry=await importLocalAtlas(input,{atlasDir:ATLAS_DIR});
      return sendJson(res,201,{atlas_id:entry.atlas_id,name:entry.name});
    }
    // 与流水线共用磁盘索引；浏览图集不依赖项目或大纲状态。
    if (req.method === 'GET' && url.pathname === '/api/scene-atlases') {
      const index = await loadAtlasIndex();
      sendJson(res, 200, {
        entries: index.entries.filter(entry => entry.status === 'ready').map(entry => ({
          atlas_id: entry.atlas_id,
          name: entry.name || entry.label || entry.variant,
          location: entry.custom_name??SCENE_TYPES[entry.scene_type].label,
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
      sendJson(res, 200, { ok: true, replay:replayMode, ...(replayMode && {demo_faults:process.env.WTV_DEMO_FAULTS!=='0'}),
        ...status, run_dir: runRoot, workflow_nodes:workflowNodes,manual_nodes:['scene_image_node_v1'] });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/config') {
      if (replayMode) throw requestError(409,'离线演示不接受真实网关配置。');
      const body = await readBodyJson(req);
      const allowedKeys = [
        'api_key',
        'api_url',
        'model',
        'outline_model',
        'outline_updater_model',
        'outline_guide_model',
        'director_model',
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
      validateModelChange(process.env, runtimeConfig, next, body);
      runtimeConfig = next;
      const status = inspectWorkflowConfig(process.env, runtimeConfig);
      sendJson(res, 200, { ok: true, ...status, run_dir: runRoot, workflow_nodes:workflowNodes,manual_nodes:['scene_image_node_v1'] });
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
        session = createOutlineSession({outline_engine:body.outline_engine??creativeNode});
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

    if (req.method === 'GET' && url.pathname === '/api/session/delivery') {
      const sid = url.searchParams.get('session_id');
      if(!sessionPattern.test(sid)) throw requestError(400,'请检查项目编号');
      const ws = await restoreWorkspace(sid,{readOnly:true});
      if (!ws) throw requestError(404,'找不到对应会话状态');
      return sendJson(res,200,await deliverMovie(ws,'status'));
    }

    if (req.method === 'GET' && url.pathname === '/api/session/usage') {
      const sid = url.searchParams.get('session_id');
      const limit = Number(url.searchParams.get('limit') ?? 50);
      const offset = Number(url.searchParams.get('offset') ?? 0);
      if (!sessionPattern.test(sid) || !Number.isSafeInteger(limit) || limit<1 || limit>500 ||
          !Number.isSafeInteger(offset) || offset<0) throw requestError(400,'请检查项目编号或分页参数');
      const ws = await restoreWorkspace(sid,{readOnly:true});
      if (!ws) throw requestError(404,'找不到对应会话状态');
      return sendJson(res,200,usageReport(ws.run_dir,{job:url.searchParams.get('job_id'),limit,offset}));
    }

    if (req.method === 'GET' && ['/api/session/state','/api/session/dashboard'].includes(url.pathname)) {
      const sid = url.searchParams.get('session_id') || '';
      const ws = await restoreWorkspace(sid);
      if (!ws) {
        sendJson(res, 404, { error: '找不到对应会话状态' });
        return;
      }
      if (url.pathname === '/api/session/dashboard')
        return sendJson(res,200,{...dashboard(ws,outlineRequests.has(sid)),usage:usageReport(ws.run_dir)});
      const pending = ws.pending_outline;
      const project = await readSavedJson(ws.run_dir, 'project.json');
      const transitionOverrides = await readTransitionOverrides(ws.run_dir);
      sendJson(res, 200, {
        ...ws, ...interactionState(ws), workflow_receipts:undefined,
        ...(ws.storyboard_stage?.storyboard_sheet && {
          storyboard_stage: { ...ws.storyboard_stage,
            storyboard_sheet: applyTransitionOverrides(ws.storyboard_stage.storyboard_sheet, transitionOverrides) },
        }),
        ...(needsScript(ws) && {script_pending:true,...Object.fromEntries(persistedStages.map(k=>[k,null]))}),
        project: describeProject(ws.session, project),
        video_prompts: await readVideoPrompts(ws.run_dir),
        pending_outline: pending && { turn: pending.turn, input: pending.input,
          status: outlineRequests.has(sid) ? 'running' : 'interrupted' },
      });
      return;
    }

    if(/^\/api\/outlines\/(history|open|impact|publish)$/.test(url.pathname)) {
      const action=url.pathname.split('/').at(-1);
      if(req.method!==(action==='history'?'GET':'POST')) return sendJson(res,405,{error:'请求方式错误'});
      const body=action==='history'?Object.fromEntries(url.searchParams):await readBodyJson(req);
      const ws=await restoreWorkspace(body.session_id || '');
      if(!ws) return sendJson(res,404,{error:'找不到项目'});
      if(action==='history') return sendJson(res,200,outlineHistory(ws));
      const transitions=await readTransitionOverrides(ws.run_dir);
      if(rejectRunningJob(res,ws.session_id,'outline')) return;
      const result=action==='open'?openOutline(ws,transitions):restoreOutline(ws,body,action==='impact',transitions);
      if(action==='impact' || result.replayed) return sendJson(res,200,result);
      if(action==='publish') {
        const turn={...ws.session.last_result,session:ws.session};
        const details={node_id:isCreative(ws.session)?creativeNode:'outline_node_v2',...ws.session.last_result};
        ws.outline_turns=[details];
        await persistOutlineTurn(ws.run_dir,ws.session,turn,details);
        if(isCreative(ws.session) || ws.session.stage!=='confirmed')
          await runWorkflow(null,null,{outline:{root:ws.run_dir,session:ws.session}});
      }
      await saveWorkspace(ws,true);
      return sendJson(res,200,result);
    }

    const scriptsApi=url.pathname.startsWith('/api/scripts/');
    const actionsApi=url.pathname.startsWith('/api/actions/');
    if(req.method==='GET' && ['/api/scripts/history','/api/actions/history','/api/storyboards/history'].includes(url.pathname)) {
      const ws=await restoreWorkspace(url.searchParams.get('session_id') || '');
      if(!ws) return sendJson(res,404,{error:'找不到项目'});
      if(scriptsApi) return sendJson(res,200,scriptHistory(ws));
      if(actionsApi) return sendJson(res,200,actionHistory(ws,url.searchParams.get('scene_id'),url.searchParams.get('action_id')));
      return sendJson(res,200,storyboardHistory(ws,url.searchParams.get('shot_id')));
    }
    if(req.method==='POST' && /^\/api\/(scripts|actions|storyboards)\/(open|impact|publish)$/.test(url.pathname)) {
      const body=await readBodyJson(req);
      const ws=await restoreWorkspace(body.session_id || '');
      if(!ws) return sendJson(res,404,{error:'找不到项目'});
      const open=url.pathname.endsWith('/open'),preview=url.pathname.endsWith('/impact');
      if(!open && (!body.base_id || !body.operation || (!preview && !body.request_id)))
        return sendJson(res,400,{error:'缺少基准版本、操作或请求 ID'});
      const [options,transitions]=await Promise.all([videoOptions(ws.run_dir),readTransitionOverrides(ws.run_dir)]);
      if(rejectRunningJob(res,ws.session_id)) return;
      bindVideoSettings(ws,options);
      const outcome=scriptsApi
        ? (open?openScript(ws,transitions):changeScript(ws,body,preview,transitions))
        : actionsApi
        ? (open?openActions(ws,transitions,body.scene_id,body.action_id):changeActions(ws,body,preview,transitions))
        : open?openStoryboard(ws,transitions,body.shot_id):changeStoryboard(ws,body,preview,transitions);
      if(preview) return sendJson(res,200,outcome);
      if(scriptsApi && !open) {
        ws.latest_job=null;
        ws.art_job=null;
      }
      if(actionsApi && !open && ws.latest_job?.node==='action_sequence' && ws.latest_job.status!=='completed')
        ws.latest_job=null;
      await saveWorkspace(ws,true);
      return sendJson(res,200,{...outcome,script_stage:ws.script_stage,action_stage:ws.action_stage,storyboard_stage:ws.storyboard_stage,
        camera_fallback_stage:ws.camera_fallback_stage,keyframe_stage:ws.keyframe_stage,
        seedance_stage:ws.seedance_stage,atlas_stage:ws.atlas_stage,art_stage:ws.art_stage});
    }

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
      if (rejectRunningJob(res,ws.session_id)) return;
      sendJson(res,200,await editOverride(ws,'transitions',shotId,transition));
      return;
    }

    // 预览只读。应用图集时仅重置依赖已更换四视图的镜头。
    if (req.method === 'POST' && url.pathname === '/api/scene-preview')
      return sendJson(res,200,await applyProjectAtlas(await readBodyJson(req),false));

    const localRoute = url.pathname.match(/^\/api\/node\/(script|atlas|action|storyboard|art|camera_fallback|keyframe)(?:\/(scene|shot))?$/);
    if (req.method === 'POST' && localRoute) {
      const [,alias,required] = localRoute;
      const node = alias === 'camera_fallback' ? 'camera' : alias;
      return sendJson(res,200,await runLocalNode(node,await readBodyJson(req),required));
    }

    // 只提供运行目录、已恢复会话和预置场景图集中的图片。
    if (req.method === 'GET' && url.pathname === '/api/media') {
      const path = url.searchParams.get('path') || '';
      const within = (root, file) => {
        const rel = relative(root, file);
        return rel && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
      };
      const roots = [runRoot, atlasImageRoot, ...Array.from(workspaces.values(), ws => ws.run_dir)];
      // 历史项目可能保存了迁移前的绝对路径。只映射到现有图库，仍执行下方的真实路径检查。
      const absolute = resolve(path);
      const requested = within(oldAtlasRoot, absolute)
        ? resolve(atlasImageRoot, relative(oldAtlasRoot, absolute)) : absolute;
      const canonicalRoots=(await Promise.all(roots.map(root=>realpath(root).catch(()=>null)))).filter(Boolean);
      if (!path || ![...roots,...canonicalRoots].some(root => within(root, requested))) {
        sendJson(res, 403, { error: '不允许访问运行目录之外的文件' });
        return;
      }
      const file=await realpath(requested).catch(()=>null);
      if (!file) {
        sendJson(res, 404, { error: '找不到生成图片' });
        return;
      }
      if (!canonicalRoots.some(root => within(root, file))) {
        sendJson(res, 403, { error: '不允许访问运行目录之外的文件' });
        return;
      }
      // 已打开的预览或下载链接也要核对当前采用版本，历史文件仅在恢复原选择后重新生效。
      const movie=basename(dirname(file))==='07_final';
      if(movie) {
        const match=/^(preview|final)-([a-f0-9]{64})\.mp4$/.exec(basename(file));
        const root=dirname(dirname(file));
        const ws=match && (workspaces.get(basename(root)) ?? await restoreWorkspace(basename(root)));
        if(!ws || await realpath(ws.run_dir)!==root) throw requestError(409,'请重新生成成片预览');
        await deliverMovie(ws,match[1]==='final'?'export':'preview',{delivery_id:match[2],readFile:file});
      }
      const mime = MIME_MAP[extname(file).toLowerCase()];
      if (!mime) {
        sendJson(res, 400, { error: '不支持的文件格式' });
        return;
      }
      // 视频走浏览器的 <video>：必须支持 Range（Safari 没有 206 直接不播，Chrome 拖动进度条也依赖它）。
      const info = await stat(file);
      const total = info.size;
      const headers = { 'content-type': mime, 'accept-ranges': 'bytes', ...(movie && {'cache-control':'no-store'}) };
      const match = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || '').trim());
      if (match && (match[1] !== '' || match[2] !== '')) {
        const suffix = match[1] === '';
        const start = suffix ? Math.max(0,total-Number(match[2])) : Number(match[1]);
        const end = suffix || match[2] === '' ? total-1 : Math.min(total-1,Number(match[2]));
        if (start>end || start>=total) {
          res.writeHead(416,{...headers,'content-range':'bytes */'+total}).end();
          return;
        }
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
      const stream = createReadStream(file);
      stream.on('error', () => res.destroy());
      res.on('close', () => stream.destroy());
      stream.pipe(res);
      return;
    }

    const outlineStart = url.pathname === '/api/session/start';
    if (req.method === 'POST' && (outlineStart || url.pathname === '/api/session/turn')) {
      return sendJson(res,200,await runOutlineRequest(await readBodyJson(req),outlineStart));
    }

    if (req.method === 'POST' && url.pathname === '/api/node/keyframe/route') {
      const { session_id, shot_id, route } = await readBodyJson(req);
      const ws = await restoreWorkspace(session_id || '');
      const stage = ws?.storyboard_stage;
      const issue = validateKeyframeRoute(stage?.storyboard_sheet?.shots ?? [], shot_id, route);
      if (issue) return sendJson(res, 400, { error: issue });
      if (rejectRunningJob(res, session_id, 'keyframe')) return;
      const routes = { ...stage.keyframe_routes, [shot_id]: route };
      if (route === 'auto') delete routes[shot_id];
      const updated = { ...stage, keyframe_routes: routes };
      ws.storyboard_stage = updated;
      try {
        await saveWorkspace(ws);
      } catch (error) {
        if (ws.storyboard_stage === updated) ws.storyboard_stage = stage;
        throw error;
      }
      return sendJson(res, 200, { keyframe_routes: routes });
    }

    if (req.method === 'GET' && url.pathname === '/api/videos/history') {
      const ws = await restoreWorkspace(url.searchParams.get('session_id') || '');
      if (!ws) return sendJson(res,404,{error:'找不到项目'});
      return sendJson(res,200,videoHistory(ws,url.searchParams.get('shot_id')));
    }
    if (req.method === 'POST' && url.pathname === '/api/videos/publish') {
      const body=await readBodyJson(req);
      const ws=await restoreWorkspace(body.session_id || '');
      if (!ws) return sendJson(res,404,{error:'找不到项目'});
      if (!body.shot_id || !body.base_id || !body.revision_id || !body.request_id)
        return sendJson(res,400,{error:'缺少镜头、版本或请求标识'});
      if (rejectRunningJob(res,ws.session_id)) return;
      const [options,transitions]=await Promise.all([videoOptions(ws.run_dir),readTransitionOverrides(ws.run_dir)]);
      if (rejectRunningJob(res,ws.session_id)) return;
      bindVideoSettings(ws,options);
      restoreFrames(ws,transitions);
      const outcome=changeVideo(ws,body);
      await saveWorkspace(ws);
      return sendJson(res,200,{...outcome,seedance_stage:ws.seedance_stage});
    }

    if(req.method==='GET' && url.pathname==='/api/atlas-views/history') {
      const ws=await restoreWorkspace(url.searchParams.get('session_id') || '');
      if(!ws) return sendJson(res,404,{error:'找不到项目'});
      return sendJson(res,200,atlasHistory(ws,url.searchParams.get('location_id'),url.searchParams.get('direction')));
    }
    if(req.method==='POST' && ['/api/atlas-views/candidates','/api/atlas-views/impact','/api/atlas-views/publish'].includes(url.pathname)) {
      const body=await readBodyJson(req);
      const ws=await restoreWorkspace(body.session_id || '');
      if(!ws) return sendJson(res,404,{error:'找不到项目'});
      const preview=url.pathname.endsWith('/impact'),candidate=url.pathname.endsWith('/candidates');
      if(typeof body.location_id!=='string' || !body.location_id || !VIEW_DIRECTIONS.includes(body.direction) ||
          !body.base_id || !(candidate?body.atlas_id:body.revision_id) || (!preview && !body.request_id))
        return sendJson(res,400,{error:'缺少地点、视角、图集、版本或请求标识'});
      const [options,transitions]=await Promise.all([videoOptions(ws.run_dir),readTransitionOverrides(ws.run_dir)]);
      if(rejectRunningJob(res,ws.session_id)) return;
      if(candidate) return sendJson(res,200,saveAtlasCandidate(ws,body));
      bindVideoSettings(ws,options);
      const outcome=changeAtlas(ws,body,preview,transitions);
      if(preview) return sendJson(res,200,outcome);
      await saveWorkspace(ws,true);
      return sendJson(res,200,{...outcome,atlas_stage:ws.atlas_stage,camera_fallback_stage:ws.camera_fallback_stage,
        keyframe_stage:ws.keyframe_stage,seedance_stage:ws.seedance_stage});
    }

    if (req.method==='GET' && url.pathname==='/api/art-assets/history') {
      const ws=await restoreWorkspace(url.searchParams.get('session_id') || '');
      if(!ws) return sendJson(res,404,{error:'找不到项目'});
      return sendJson(res,200,artHistory(ws,url.searchParams.get('asset_kind'),url.searchParams.get('asset_id')));
    }
    if(req.method==='POST' && ['/api/art-assets/impact','/api/art-assets/publish'].includes(url.pathname)) {
      const body=await readBodyJson(req);
      const ws=await restoreWorkspace(body.session_id || '');
      if(!ws) return sendJson(res,404,{error:'找不到项目'});
      const preview=url.pathname.endsWith('/impact');
      if(!artGroup(body.asset_kind) || !body.asset_id || !body.base_id || !body.revision_id || (!preview && !body.request_id))
        return sendJson(res,400,{error:'缺少美术类型、资产 ID、版本或请求标识'});
      const [options,transitions]=await Promise.all([videoOptions(ws.run_dir),readTransitionOverrides(ws.run_dir)]);
      if(rejectRunningJob(res,ws.session_id)) return;
      bindVideoSettings(ws,options);
      const outcome=changeArt(ws,body,preview,transitions);
      if(preview) return sendJson(res,200,outcome);
      await saveWorkspace(ws,true);
      return sendJson(res,200,{...outcome,art_stage:ws.art_stage,camera_fallback_stage:ws.camera_fallback_stage,
        keyframe_stage:ws.keyframe_stage,seedance_stage:ws.seedance_stage});
    }

    if (req.method === 'GET' && url.pathname === '/api/cameras/history') {
      const ws=await restoreWorkspace(url.searchParams.get('session_id') || '');
      if (!ws) return sendJson(res,404,{error:'找不到项目'});
      return sendJson(res,200,cameraHistory(ws,url.searchParams.get('shot_id')));
    }
    if (req.method === 'POST' && ['/api/cameras/impact','/api/cameras/publish'].includes(url.pathname)) {
      const body=await readBodyJson(req);
      const ws=await restoreWorkspace(body.session_id || '');
      if (!ws) return sendJson(res,404,{error:'找不到项目'});
      const preview=url.pathname.endsWith('/impact');
      if (!body.shot_id || !body.base_id || !body.revision_id || (!preview && !body.request_id))
        return sendJson(res,400,{error:'缺少机位镜号、版本或请求标识'});
      const [options,transitions]=await Promise.all([videoOptions(ws.run_dir),readTransitionOverrides(ws.run_dir)]);
      if (rejectRunningJob(res,ws.session_id)) return;
      bindVideoSettings(ws,options);
      const outcome=changeCamera(ws,body,preview,transitions);
      if (preview) return sendJson(res,200,outcome);
      await saveWorkspace(ws,true);
      return sendJson(res,200,{...outcome,camera_fallback_stage:ws.camera_fallback_stage,
        keyframe_stage:ws.keyframe_stage,seedance_stage:ws.seedance_stage});
    }

    if (req.method === 'GET' && url.pathname === '/api/keyframes/history') {
      const ws = await restoreWorkspace(url.searchParams.get('session_id') || '');
      if (!ws) return sendJson(res,404,{error:'找不到项目'});
      const history = frameHistory(ws,url.searchParams.get('shot_id'));
      return sendJson(res,200,history ?? {revisions:[]});
    }
    if (req.method === 'POST' && ['/api/keyframes/impact','/api/keyframes/publish'].includes(url.pathname)) {
      const body = await readBodyJson(req);
      const ws = await restoreWorkspace(body.session_id || '');
      if (!ws) return sendJson(res,404,{error:'找不到项目'});
      if (!body.base_id || !!body.revision_id === !!body.restore_id) return sendJson(res,400,{error:'需要基准版本和一项版本选择'});
      const [options,transitions]=await Promise.all([videoOptions(ws.run_dir),readTransitionOverrides(ws.run_dir)]);
      if (rejectRunningJob(res,ws.session_id)) return;
      const preview = url.pathname.endsWith('/impact');
      const target=body.restore_id && publishedOverrides(ws,body.restore_id);
      const view=target && preview ? {...ws} : ws;
      bindVideoSettings(view,target?{...options,...target}:options);
      let outcome;
      try {outcome=changeFrames(view,body,preview,target?.transitions??transitions);}
      catch(error) {bindVideoSettings(ws,options);throw error;}
      if (preview) return sendJson(res,200,outcome);
      if(target) {
        const actual=publishedOverrides(ws);
        await exportOverrides(ws.run_dir,actual);
        bindVideoSettings(ws,{...options,...actual});
        restoreFrames(ws,actual.transitions);
      }
      await saveWorkspace(ws, true);
      return sendJson(res,200,{...outcome,action_stage:ws.action_stage,storyboard_stage:ws.storyboard_stage,atlas_stage:ws.atlas_stage,art_stage:ws.art_stage,camera_fallback_stage:ws.camera_fallback_stage,keyframe_stage:ws.keyframe_stage,seedance_stage:ws.seedance_stage});
    }

    if (req.method === 'GET' && url.pathname === '/api/node/seedance/prompts') {
      const ws = await restoreWorkspace(url.searchParams.get('session_id') || '');
      if (!ws) {
        sendJson(res, 404, { error: '找不到对应会话状态' });
        return;
      }
      const {config,prompts,modes,durations}=await videoOptions(ws.run_dir);
      sendJson(res, 200, { prompts, modes, durations,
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
      if (rejectRunningJob(res,ws.session_id)) return;
      sendJson(res,200,await editOverride(ws,'prompts',shotId,prompt.trim()?prompt:null));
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
      sendJson(res,200,await editOverride(ws,'durations',body.shot_id,body.duration_seconds));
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
      sendJson(res,200,await editOverride(ws,'modes',body.shot_id,body.mode));
      return;
    }

    if (req.method === 'POST' && ['/api/node/cut','/api/node/cut/review'].includes(url.pathname)) {
      const body = await readBodyJson(req);
      const ws = await restoreWorkspace(body.session_id || '');
      if (!ws) return sendJson(res, 404, { error: '找不到对应会话状态' });
      if (rejectRunningJob(res, body.session_id)) return;
      const delivery=url.pathname.endsWith('/review')
        ? await deliverMovie(ws,'review',{review:body})
        : await deliverMovie(ws,body.mode,{delivery_id:body.delivery_id});
      sendJson(res,200,delivery);
      return;
    }

    if(req.method==='GET' && url.pathname==='/api/seedance/tasks') {
      const ws=await restoreWorkspace(url.searchParams.get('session_id')||'');
      if(!ws) return sendJson(res,404,{error:'找不到项目'});
      return sendJson(res,200,{tasks:pendingTasks(ws)});
    }
    if(req.method==='POST' && url.pathname==='/api/seedance/resolve') {
      const body=await readBodyJson(req);
      const ws=await restoreWorkspace(body.session_id||'');
      if(!ws) return sendJson(res,404,{error:'找不到项目'});
      if(rejectRunningJob(res,ws.session_id)) return;
      const config=productionVideoConfig(seedanceConfig(),ws.script_stage?.script_input);
      return sendJson(res,200,await runWorkflow(null,null,{receipt:{ws,body,resolve:()=>resolveTask(ws,body,config)}}));
    }

    // ==================== Seedance 视频生成：手动选择优先于分镜的连续关系 ====================
    if (req.method === 'POST' && url.pathname === '/api/seedance/review') {
      const {session_id,review_id,decision}=await readBodyJson(req);
      if(!['cancel','revise'].includes(decision)) throw requestError(400,'通过审核须核验最终视频输入');
      const ws=await restoreWorkspace(session_id || '');
      if(!ws) throw requestError(404,'找不到对应会话状态');
      return sendJson(res,200,await runWorkflow(null,null,{review:{ws,review_id,decision}}));
    }

    if (req.method === 'POST' && url.pathname === '/api/node/seedance') {
      const body=await readBodyJson(req);
      const {response,ws,transitions,framePublication,target,requested,config,plan,binding}=await prepareVideoRequest(body);
      if(response) return sendJson(res,200,response);
      const reviewId=body.approved_review_id;
      const activeReview=interactionState(ws).pending_review;
      if (!reviewId || activeReview?.review_id!==reviewId || framePublication !== ws.keyframe_stage?.publication_id) {
        sendJson(res, 409, { error: body.approved_review_id
          ? '参考图或视频参数已变化，请重新审核。' : '请先预览并人工确认本次视频任务的参考图。' });
        return;
      }
      if (!config.api_key) {
        sendJson(res, 400, { error: '缺少 SEEDANCE_API_KEY，请在 .env 配置视频网关密钥后重启工作台' });
        return;
      }
      if (respondExistingJob(res, ws, body.request_id, target) || rejectRunningJob(res, ws.session_id)) return;
      const prepareVideo=async()=>{
        const replay=checkStage(ws,body,null,ws.session_id,'seedance');
        if(replay) return replay;
        if(framePublication!==ws.keyframe_stage?.publication_id || binding.turn!==ws.session.turn_count)
          throw requestError(409,'项目已更新，请重新审核');
        // 旧项目在通过审核后才导入，预览不改动业务库。提交始终使用不可变的参考图。
        if (!framePublication) prepareFrames(ws,transitions);
        const baseId=ws.keyframe_stage.publication_id;
        const inputs=new Map();
        for (const entry of plan.shots) {
          if (!entry.input || entry.blocked) continue;
          if (!framePublication) {
            const frame=id=>ws.keyframe_stage.results.find(f=>f.shot_id===id)?.first_frame_image;
            entry.first_frame=frame(entry.shot_id);
            if (entry.last_frame) entry.last_frame=frame(entry.last_frame_from_shot_id);
            entry.reference_frames={first_frame:entry.first_frame,...(entry.last_frame && {last_frame:entry.last_frame})};
            entry.input.reference_frames=entry.reference_frames;
          }
          inputs.set(entry.shot_id,videoRequest(entry,ws.keyframe_stage,config));
        }
        const jobId = 'job-seedance-' + randomUUID().slice(0, 8);
        const job = {
          job_id: jobId, engine:'langgraph', review_id:reviewId, review_thread:activeReview.thread_id, target, node: 'seedance', node_label: 'Seedance 视频', model: config.model, session_id: ws.session_id,
          concurrency:videoConcurrency(body.concurrency),
          status: 'running', events: [], run_dir: ws.run_dir, error: null, result: null,
          started_at: new Date().toISOString(), finished_at: null,
          ...(requested.length && { shot_ids: requested, shot_id: requested[0] }),
        };
        // 已生成的旧视频保留：新任务只覆盖本次提交的镜头，其余沿用上次结果。
        const previousResults = new Map((ws.seedance_stage?.results || [])
          .filter(item => item?.shot_id && item.shot_id !== undefined)
          .map(item => [item.shot_id, item]));
        const jobInput=plan.shots.map(entry=>[entry.shot_id,inputs.get(entry.shot_id)?.input_fingerprint]);
        await beginJob(ws, job, body.request_id, jobInput, true, []);
        const tasks=new Map();
        const group=ws.latest_job.checkpoint_id;
        const pushEvent = ev => job.events.push({ timestamp: new Date().toISOString(), ...ev, message: formatEventMessage(ev) });
        // 每镜一出来就写进 job.stream_results 和 workspace_state：前端轮询立刻能看，刷新也不丢。
        pushEvent({ type: 'frame_review_approved', review_id: reviewId,
          shot_ids: plan.shots.map(s => s.shot_id), message: '已确认本次视频参考图' });
        const publish = async shotResult => {
          const id=shotResult.shot_id;
          if (shotResult.status==='succeeded') {
            try {
              const task=tasks.get(id)?.task;
              if(!task) throw Error('缺少已登记的视频任务');
              const stage=task.status==='published' ? ws.seedance_stage : publishVideo(ws,shotResult,inputs.get(id),
                {baseId,requestId:'video/'+task.id,taskId:task.id});
              previousResults.set(id,stage.results.find(r=>r.shot_id===id));
            } catch(error) {
              shotResult.status='failed';
              shotResult.error=nodeIssue(error,{shot_id:id,retryable:false});
            }
          }
          if (shotResult.status!=='succeeded' && !previousResults.get(id)?.revision_id) previousResults.set(id,shotResult);
          job.stream_results = [...previousResults.values()];
          ws.seedance_stage = { ...ws.seedance_stage,all_ready: false, results: job.stream_results, updated_at: new Date().toISOString() };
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
            await publish(shotResult);
            pushEvent({ type: 'seedance_shot_done', shot_id: entry.shot_id, mode: entry.mode,
              status: shotResult.status, task_id: shotResult.task_id ?? null,
              file_path: shotResult.video?.file_path ?? null, error: shotResult.error ?? null });
          }
        };
        const run = async () => {
          pushEvent({ type: 'stage_start', label: 'Seedance 视频 · ' + plan.shots.map(entry => entry.shot_id + '（' + entry.mode + '）').join('、')
            + '，提交并发上限 '+job.concurrency });
          // 首尾帧连续性校验（reviewContinuousFrames）已按用户要求移除：continuous 镜头直接带首尾帧提交。
          const result = await executeVideoShots({
            concurrency:job.concurrency,
            checkDelivery:()=>deliverMovie(ws,'check'),
            onPhase:(shot_id,phase,status)=>pushEvent({type:'video_step',shot_id,phase,status,
              message:shot_id+' · '+phase+' · '+status}),
            validate:row=>{
              const task=tasks.get(row.shot_id).task;
              stageVideo(ws,row,inputs.get(row.shot_id),{baseId,requestId:'video/'+task.id,taskId:task.id});
            },
            plan,
            onShot,
            logContext: job,
            makeNode: async entry => {
              const outputDir = join(ws.run_dir, '06_video', entry.shot_id.replace(/[^a-zA-Z0-9_-]/g, '_'));
              let node;
              if(entry.input.shot_id) node=await createVideoNode(config,{outputDir,inputDir:ws.run_dir});
              else {
                const runtime=new SeedanceRuntime({outputDir,inputDir:ws.run_dir,config});
                await runtime.init();
                node=new SeedanceNode(config,createClient(config,seedanceTransport),runtime);
              }
              const context={shot:entry.shot_id,seconds:entry.duration_seconds,request:inputs.get(entry.shot_id),reviewId,baseId,config,group,
                requestId:body.request_id||jobId};
              tasks.set(entry.shot_id,context);
              try {
                const guarded=guardedVideoNode(ws,node,context);
                if(context.task.remote_id) pushEvent({type:'seedance_resume',shot_id:entry.shot_id,
                  message:entry.shot_id+' 沿用已受理的任务 '+context.task.remote_id+'，不重复提交'});
                return {node:guarded,remoteId:context.task.remote_id};
              } catch(error) {
                if(error.code==='SUBMISSION_UNKNOWN')throw new VideoError(error.code,error.message,'submit',null,'unknown');
                if(error.statusCode===409) throw new VideoError('SUBMISSION_BLOCKED',error.message,'submit');
                throw error;
              }
            },
          });
          const allReady = result.summary.succeeded === result.summary.total;
          const merged = [...previousResults.values()];
          job.result = {
            node_id: plan.shots.some(s => s.input?.shot_id) ? 'seedance_node_v2' : 'seedance_node_v1', model: config.model, run_dir: ws.run_dir,
            status: result.status, summary: result.summary, results: merged, publication_id:ws.keyframe_stage.publication_id,
          };
          ws.seedance_stage = {
            ...job.result, all_ready: result.delivery.complete,
            updated_at: new Date().toISOString(),
          };
          job.delivery=result.delivery;
          pushEvent({type:'delivery_check',stage:'seedance',status:job.delivery.status,
            message:job.delivery.error ?? '交付检查 · '+job.delivery.shot_ids?.length+'/'+job.delivery.expected_shot_ids?.length+' 镜'});
          job.result=ws.seedance_stage;
          if (allReady) pushEvent({ type: 'stage_done', stage: 'seedance' });
          else {
            const failed = result.shots.filter(shot => shot.status !== 'succeeded');
            job.errors = failed.map(shot => nodeIssue(shot.error ?? shot, {
              shot_id:shot.shot_id, code:shot.error?.code, retryable:false,
            }));
            job.error = failed.map(shot => shot.shot_id + '：' + (shot.error?.message || shot.status)).join('；');
            pushEvent({ type: 'stage_error', stage: 'seedance', error: job.error });
          }
        };
        const response = {job_id:jobId,node:'seedance',model:config.model,run_dir:ws.run_dir,status:'running'};
        const receipts=()=>pendingTasks(ws).filter(row=>!row.remote_id &&
          row.input_fingerprint===inputs.get(row.shot_id)?.input_fingerprint);
        return {job,run,workspace:ws,response,receipts};
      };
      return sendJson(res,200,await startLocalWorkflow(target,{seedance:prepareVideo},finishJob,
        {ws,binding,decision:'approve',review_id:reviewId}));
    }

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
    if(req.method==='POST' && url.pathname==='/api/pipeline/plan') {
      const body=await readBodyJson(req);
      validateRepairOption(body);
      const ws=await restoreWorkspace(body.session_id||'');
      if(!ws) throw requestError(404,'找不到项目');
      if(body.turn_number!==undefined && body.turn_number!==ws.session.turn_count)
        throw requestError(409,'大纲已变化，请刷新项目');
      if(body.mode!==undefined && !['batch','continue'].includes(body.mode))throw requestError(400,'未知的工作流模式');
      if(body.mode==='batch' && !ws.session.node_state)throw requestError(409,'增量批量预览需要已保存的大纲会话');
      body.include_visual??=body.mode==='batch'?Boolean(body.media?.enable_keyframe):true;
      if(typeof body.include_visual!=='boolean') throw requestError(400,'画面开关无效');
      const preview=await planSettings(ws,body);
      return sendJson(res,200,await runWorkflow(ws,null,{preview}));
    }

    if (req.method === 'POST' && url.pathname === '/api/pipeline/start') {
      const body = await readBodyJson(req);
      validateRepairOption(body);
      const restored = await restoreWorkspace(body.session_id || '');
      if(isCreative(restored?.session) || isCreative(body.session) || isCreativeInput(body.session?.last_result?.script_input)) {
        if(!isCreative(restored?.session) || restored.session.stage!=='confirmed' || !restored.session.last_result?.script_handoff?.ready)
          throw requestError(409,'请先确认大纲定稿');
        buildFinalBundle(restored.session);
      }
      if (body.mode === 'continue') {
        const run = await startWorkbenchJob(restored,body,{
          conflict:runningConflict, save:saveWorkspace, describe:formatEventMessage,
          execute:workbenchExecution(restored,body),settings:await planSettings(restored,body),
        });
        return sendJson(res,200,run);
      }
      if (body.mode != null && body.mode !== 'batch') throw requestError(400,'未知的工作流模式');
      if(body.include_visual!==undefined && typeof body.include_visual!=='boolean') throw requestError(400,'画面开关无效');
      const current = restored?.session || body.session;
      if (restored && respondExistingJob(res, restored, body.request_id,undefined,body.auto_repair!==false)) return;
      if (rejectRunningJob(res, current?.session_id || body.session_id,'pipeline')) return;
      if(current?.node_state && (current.stage!=='confirmed' || !current.last_result?.script_input))
        return sendJson(res,409,{error:'请先确认大纲定稿'});
      const outline = current?.draft_outline || body.outline || null;
      const scriptOutline = body.script_outline || null;
      if (!outline && !scriptOutline && !current?.last_result?.script_input) {
        sendJson(res, 400, { error: '缺少可用的剧本大纲，请先完成大纲对话' });
        return;
      }

      if(body.turn_number!==undefined && body.turn_number!==current?.turn_count)throw requestError(409,'大纲已变化，请刷新项目');
      const jobId = 'job-' + randomUUID().slice(0, 8);
      const workspace = restored || (sessionPattern.test(current?.session_id || '') ? getOrCreateWorkspace(current) : null);
      const jobRunDir = workspace?.run_dir || join(runRoot, jobId);

      const mediaOptions = batchMedia(body);
      const job = {
        job_id: jobId,
        session_id: current?.session_id || null,
        status: 'running',
        current_stage: 'script',
        stages: {
          script: { status: 'pending', detail: '等待拆场与扩写' },
          action_sequence: { status: 'pending', detail: '等待动作单元拆解' },
          scene_atlas: { status: (current?.node_state || mediaOptions.enable_scene_atlas || mediaOptions.enable_art_assets || mediaOptions.enable_camera_setup || mediaOptions.enable_keyframe) ? 'pending' : 'skipped', detail: '场景图集匹配' },
          storyboard: { status: 'pending', detail: '等待分镜规划' },
          art: { status: (mediaOptions.enable_art_assets || (current?.node_state && mediaOptions.enable_keyframe)) ? 'pending' : 'skipped', detail: '美术资产' },
          media: {
            status: (mediaOptions.enable_camera_setup || mediaOptions.enable_keyframe) ? 'pending' : 'skipped',
            detail: (mediaOptions.enable_camera_setup || mediaOptions.enable_keyframe) ? '等待画面生成' : '未开启生图（纯文本分镜表）',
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
      job.auto_repair=body.auto_repair!==false;
      job.engine = 'langgraph';
      const shotConstraints = body.shot_constraints || undefined;
      if (workspace && mediaOptions.enable_keyframe && mediaOptions.keyframe_placement === undefined) {
        mediaOptions.keyframe_placement = await readSavedJson(workspace.run_dir, 'keyframe_placement.json') ?? undefined;
      }
      const savedAtlas = workspace?.atlas_stage?.input;
      const atlasOptions = body.scene_atlas ?? (savedAtlas && {
        style: savedAtlas.style, allow_any_style: savedAtlas.allowAnyStyle,
        variant: savedAtlas.variant, atlas_by_location: savedAtlas.atlasByLocation,
      });
      if (rejectRunningJob(res, current?.session_id || body.session_id,'pipeline')) return;
      const pipelineInput = {
        outline,
        ...(current?.node_state && { script_input: current.last_result.script_input, direction_spec: current.last_result.direction_spec }),
        ...(!outline && { script_outline: scriptOutline }),
        art_input: body.art_input || current?.last_result?.art_input,
        scene_atlas: {
          style: atlasOptions?.style ?? 'auto',
          allow_any_style: Boolean(atlasOptions?.allow_any_style),
          variant: atlasOptions?.variant,
          atlas_by_location: atlasOptions?.atlas_by_location,
        },
      };
      const managed=Boolean(workspace && current?.node_state && pipelineInput.script_input);
      let settings;
      if(managed) {
        settings=await planSettings(workspace,{...body,mode:'batch'});
        job.plan=planBatch(workspace,settings,body);
      } else if(body.plan_id!==undefined || body.base_id!==undefined) {
        throw requestError(409,'增量计划需要当前项目的 V2 或 V3 定稿');
      }
      const models=job.plan?.counts.run===0 ? reuseModels(workspace) : createWorkflowModels(process.env,getEffectiveConfig(body.model_config));
      const fingerprint=pipelineFingerprint(pipelineInput,models,{shotConstraints,media:mediaOptions,autoRepair:body.auto_repair});
      if(managed) {
        const run=startRun(workspace,job,fingerprint,body);
        if(run.completed) return sendJson(res,200,{...run,status:'completed',replayed:true});
        Object.assign(job,run);
      }
      const invalidates = managed ? [] : mediaOptions.enable_art_assets ? persistedStages : invalidatedStages.script;
      const checkpoint = await beginJob(workspace, job, body.request_id, fingerprint, undefined, invalidates);
      runBatchJob({pipelineInput, models, job, workspace, jobRunDir, checkpoint, managed,
        shotConstraints, mediaOptions, autoRepair:body.auto_repair, settings, formatEventMessage, finishJob});

      sendJson(res, 200, { job_id: jobId, run_dir: jobRunDir, status: job.status,thread_id:job.thread_id,resumed:job.resumed });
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
    sendJson(res, [400,404,409,413,415].includes(error.statusCode) ? error.statusCode : 500, { error: error.message || '服务器内部错误', errors: [nodeIssue(error)], ...(error.delivery && {delivery:error.delivery}) });
  }
});

const bootStatus = inspectWorkflowConfig(process.env, runtimeConfig);
if (bootStatus.configured && bootStatus.models) {
  console.log('全链路文本模型配置就绪：');
  console.log(`  - 交互大纲 (interaction_agent_node_v1): ${bootStatus.models.interaction}`);
  console.log(`  - 旧版大纲 (outline_node_v2): ${bootStatus.models.outline_updater}`);
  console.log(`  - 剧本节点 (script):         ${bootStatus.models.script}`);
  console.log(`  - Action节点 (action):       ${bootStatus.models.action}`);
  console.log(`  - 分镜节点 (storyboard):     ${bootStatus.models.storyboard}`);
} else {
  console.warn('提示：暂未检测到环境变量中的模型 Key/ID，启动后可直接在页面右上角「模型配置」中填入并开始测试。');
}

server.listen(port, host, () => {
  console.log(`\n主链路对话与节点字段测试台已启动：http://${host}:${server.address().port}`);
  console.log(`运行产物将自动保存至：${runRoot}\n`);
});
