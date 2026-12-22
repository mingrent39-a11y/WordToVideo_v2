import {readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {createWorkflowModels} from './gateway.mjs';
import {planBatch,runProjectBatch,reuseModels} from './batch-job.mjs';
import {resolveScriptStageInput} from './pipeline.mjs';
import {creativeBundle,isCreative} from './creative-outline.mjs';
import {isCreativeInput,validateScriptInput} from '../script_node_v2/input.mjs';
import {pipelineFingerprint} from './pipeline-checkpoints.mjs';
import {startRun,failRun} from './state/runs.mjs';
import {recoverScopes,publishedOverrides,restoreFrames} from './state/keyframes.mjs';
import {recoverOutline} from './state/outlines.mjs';
import {loadVideoOptions} from './seedance-plan.mjs';
import {bindVideoSettings} from './state/videos.mjs';
import {saveJson,exportScript,exportActions,exportBoard,exportArt,exportAtlas,exportCameras,exportFrames} from './state/exports.mjs';

async function optional(path) {
  try {return JSON.parse(await readFile(path,'utf8'));}
  catch(error) {if(error.code!=='ENOENT')throw error;}
}

function projectId(root) {
  const path=join(root,'state.sqlite');
  if(!existsSync(path))return;
  const db=new DatabaseSync(path,{readOnly:true});
  try {return db.prepare('SELECT id FROM project').get().id;}
  finally {db.close();}
}

// CLI 直接读取项目版本库。运行中的工作台任务和审批凭证不由 CLI 改写。
export async function cliProject(input,{runDir,media={},session,preview,plan_id,restart=false,models,onEvent,autoRepair=true}) {
  const read=file=>optional(join(runDir,file));
  const web=await read('session.json');
  // 交互 CLI 在开始下游生成前就会保存定稿。中断时也可通过 --project 校验和预览。
  const interactive=web?undefined:await read('outline-session.json');
  const session_id=projectId(runDir)??web?.session_id??session?.session_id??interactive?.session_id??'cli';
  const ws={run_dir:runDir,session_id};
  const confirmed=recoverOutline(ws)??web??(isCreative(interactive)?interactive:undefined);
  if(confirmed && input && (!isDeepStrictEqual(confirmed.last_result?.script_input,input.script_input) ||
      input.direction_spec && !isDeepStrictEqual(confirmed.last_result?.direction_spec,input.direction_spec)))
    throw Error('大纲与项目不一致，请使用 --project 读取项目定稿，或另选运行目录');
  if(!input && !confirmed) input=await read('cli-input.json');
  if(!confirmed && isCreativeInput(input?.script_input))validateScriptInput(input.script_input);
  if(!confirmed && input?.script_input && !input.direction_spec)
    input={...input,direction_spec:resolveScriptStageInput(input).directionSpec};
  ws.session=confirmed??session??{session_id,stage:'confirmed',node_state:{},turn_count:1,last_result:input};
  if(ws.session.stage!=='confirmed' || !ws.session.last_result?.script_input?.logline)
    throw Error('请指定已定稿的项目或使用 --from-outline 提供已确认的 V2 / V3 剧本输入');
  if(isCreative(ws.session)) {
    const bundle=creativeBundle(ws.session);
    if(input && (!isDeepStrictEqual(bundle.script_input,input.script_input) ||
      input.direction_spec && !isDeepStrictEqual(bundle.direction_spec,input.direction_spec)))
      throw Error('剧本输入与当前项目确认包不一致');
  }
  if(confirmed || !input) input={outline:ws.session.draft_outline,script_input:ws.session.last_result.script_input,
    direction_spec:ws.session.last_result.direction_spec,scene_atlas:input?.scene_atlas};
  const saved=await read('workspace_state.json');
  if(!preview && [saved?.workflow_job,saved?.latest_job,saved?.art_job].some(j=>j?.status==='running'))
    throw Error('工作台有未结束的任务，请先核对项目状态');
  const overrides=publishedOverrides(ws);
  const video=await loadVideoOptions(runDir,overrides);
  const transitions=overrides?.transitions??(await read('08_transition_overrides.json'))?.overrides??{};
  const placement=media.enable_keyframe ? media.keyframe_placement??await read('keyframe_placement.json')??null : null;
  if(placement)media={...media,keyframe_placement:placement};
  recoverScopes(ws);
  bindVideoSettings(ws,video);
  restoreFrames(ws,transitions);
  if(saved?.storyboard_stage?.board_scope===ws.storyboard_stage?.board_scope && ws.storyboard_stage)
    ws.storyboard_stage.keyframe_routes=saved?.storyboard_stage?.keyframe_routes??{};
  const visual=!!media.enable_keyframe;
  const settings={video,transitions,placement,visual,art:visual || !!media.enable_art_assets,
    camera:visual || !!media.enable_camera_setup,restart,
    options:{...(autoRepair===false && {auto_repair:false}),scene_atlas:input.scene_atlas,atlas_media:{scene_atlas_style:media.scene_atlas_style,
      scene_atlas_by_location:media.scene_atlas_by_location},models:{}}};
  const plan=planBatch(ws,settings,{plan_id});
  if(preview)return plan;
  const job={job_id:'cli-'+randomUUID(),plan};
  models??=plan.counts.run ? createWorkflowModels() : reuseModels(ws);
  const options={shotConstraints:{max_duration_seconds:15},media,onEvent,autoRepair};
  const fingerprint=pipelineFingerprint(input,models,options);
  Object.assign(job,startRun(ws,job,fingerprint,{request_id:job.job_id,restart}));
  try {
    const result=await runProjectBatch(input,models,{...options,runDir:join(runDir,'staging','pipeline',job.thread_id)},
      {workspace:ws,job,settings});
    if(!result.visual_all_ready) {
      failRun(ws,job);
      return result;
    }
    if(!confirmed)await saveJson(join(runDir,'cli-input.json'),input);
    if(input.outline)await saveJson(join(runDir,'01_outline.json'),input.outline);
    await exportScript(runDir,ws.script_stage);
    await exportActions(runDir,ws.action_stage);
    await exportBoard(runDir,ws.storyboard_stage);
    await exportAtlas(runDir,ws.atlas_stage);
    await exportArt(runDir,ws.art_stage);
    await exportCameras(runDir,ws.camera_fallback_stage);
    if(ws.keyframe_stage)await exportFrames(runDir,ws.keyframe_stage);
    if(result.media_results.length) {
      await saveJson(join(runDir,'05_media_results.json'),result.media_results);
      await exportBoard(runDir,{...ws.storyboard_stage,storyboard_sheet:result.storyboard_sheet,
        storyboard_markdown:result.storyboard_markdown});
    }
    return {...result,plan,remaining_plan:job.remaining_plan};
  } catch(error) {failRun(ws,job);throw error;}
}
