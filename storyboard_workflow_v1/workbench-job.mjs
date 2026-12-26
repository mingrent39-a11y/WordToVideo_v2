import {projectPlan,verifyPlan} from './incremental-plan.mjs';
import {assertCheckpoint} from './state/runs.mjs';
import {withPublicationBase} from './state/manager.mjs';
import {createHash, randomUUID} from 'node:crypto';
import {runWorkflow} from './workflow-service.mjs';
import {nodeIssue} from '../shared/node-issue.mjs';

const httpError = (statusCode, message) => Object.assign(Error(message), {statusCode});
const response = ({job_id,status,engine}) => ({job_id,status,engine,mode:'continue'});

// HTTP 请求、主图线程和人工等待点分别标识。任务恢复后只在同一计划上续用主图。
export async function startWorkbenchJob(ws, body, {conflict, save, execute, describe, settings}) {
  if (ws?.session.stage !== 'confirmed') throw httpError(409,'请先确认大纲定稿');
  const {request_id, include_visual:visual, turn_number, resume_from} = body;
  if (typeof request_id !== 'string' || !request_id.trim() || typeof visual !== 'boolean')
    throw httpError(400,'连续执行需要请求 ID 和画面开关');
  if (turn_number !== ws.session.turn_count) throw httpError(409,'大纲已变化，请刷新项目');
  const fingerprint = createHash('sha256').update(JSON.stringify([
    turn_number,visual,body.scene_atlas,body.model_config,
    ...(body.auto_repair===false ? ['no-repair'] : []),
    ...(body.interrupt_id===undefined ? [] : [body.interrupt_id]),
    ...(resume_from === undefined ? [] : [resume_from]),
    ...(body.plan_id===undefined && body.base_id===undefined ? [] : [body.plan_id,body.base_id]),
  ])).digest('hex');
  const previous = ws.workflow_job;
  const known = previous?.request_id === request_id ? previous :
    ws.workflow_receipts?.find(row => row.request_id === request_id);
  if (known) {
    if (known.fingerprint !== fingerprint) throw httpError(409,'请求 ID 已用于不同输入');
    return {...response(known),replayed:true};
  }
  // 仅允许恢复最近一次同轮次、同目标的连续任务。两个标签页不能重复补跑。
  if(body.interrupt_id!==undefined && (!resume_from || previous?.waiting?.interrupt_id!==body.interrupt_id))
    throw httpError(409,'人工处理记录已变化，请刷新项目后继续');
  if (resume_from !== undefined) {
    if (!previous || previous.job_id !== resume_from || previous.turn_number !== turn_number ||
        previous.include_visual !== visual || !['failed','interrupted'].includes(previous.status))
      throw httpError(409,'任务或生成目标已变化，请刷新项目后查看最新进度');
    if (previous.errors?.some(issue => issue.code === 'SUBMISSION_UNKNOWN'))
      throw httpError(409,'上次请求回执不明，请先核对付费请求，再进入对应节点处理');
    // 任务记录先于首个图步骤落盘。仅有开始记录时，尚无需要恢复的付费步骤。
    if(previous.graph_thread && (previous.waiting || Object.keys(previous.stages??{}).length ||
        Object.keys(previous.pending_steps??{}).length))
      assertCheckpoint(ws.run_dir,previous.graph_thread);
  }
  const blocked = conflict(ws.session_id,'pipeline');
  if (blocked) throw httpError(409,blocked);
  const plan=projectPlan(ws,settings);
  verifyPlan(plan,body);
  const jobId='workflow-'+randomUUID();
  const resumeGraph=Boolean(resume_from && previous.graph_thread && previous.plan?.plan_id===plan.plan_id &&
    previous.auto_repair===(body.auto_repair!==false));
  const job = {
    plan,
    job_id:jobId, node:'pipeline', engine:'langgraph', mode:'continue',auto_repair:body.auto_repair!==false,
    graph_thread:resumeGraph?previous.graph_thread:'workbench/'+jobId,graph_resumed:resumeGraph,
    continuation_id:resume_from && previous.continuation_id || jobId,
    pending_steps:resume_from ? {...previous.pending_steps} : {},
    session_id:ws.session_id, request_id, fingerprint, turn_number, include_visual:visual,
    status:'running', topology:'parallel', started_at:new Date().toISOString(), events:[], errors:[], stages:{},
    ...(resume_from && {resume_from}),
  };
  // 新任务开始后仍能按原 ID 查收据，迟到的重发不能触发另一轮执行。
  const receipts = ws.workflow_receipts ?? [];
  if (previous) ws.workflow_receipts = [...receipts, {
    ...response(previous), request_id:previous.request_id, fingerprint:previous.fingerprint,
    result:previous.result, error:previous.error, finished_at:previous.finished_at,
    events:[], stages:{},
  }];
  ws.workflow_job = job;
  try { await save(ws); }
  catch (error) {
    ws.workflow_job = previous;
    ws.workflow_receipts = receipts;
    throw error;
  }

  const run = async () => {
    try {
      const result = await runWorkflow(null, null, {
        project:{workspace:ws, visual, settings,job,waiting:resume_from && previous.waiting,
          execute:(name,target) => execute(name,job,target)},
        onNodeResult(result) {
          if (result.node_id !== 'publish' && result.errors.length) {
            job.errors.push(...result.errors);
            job.failed_node ??= result.node_id;
          }
        },
        onEvent(event) {
          const {node, status = 'running', reused = false} = event;
          const message = reused ? '复用已采用的结果' : event.type === 'stage_start' ? '开始运行' : describe(event);
          job.events.push({...event,message});
          job.stages[node] = {status,reused};
          job.current_stage = node;
          // 先记录边界再发起下一项工作，重启时能看见并行分支各自的进度。
          return save(ws);
        },
      });
      if (!result.visual_all_ready) job.error = job.errors.map(e=>e.message).join('；') || '画面尚未全部就绪';
      job.remaining_plan=result.remaining_plan;
      job.result = {review_shot_ids:job.remaining_plan.review_shot_ids,visual_all_ready:result.visual_all_ready, shots:result.storyboard_sheet.shots.length};
    } catch (error) {
      job.error = error.message;
      if (!job.errors.length) job.errors.push(nodeIssue(error));
    }
    // A polling client can restart the process immediately on a terminal
    // response. Commit the waiting point and the terminal status together first.
    const finished={...job,finished_at:new Date().toISOString(),status:job.error?'failed':'completed'};
    await save(ws,false,finished);
    Object.assign(job,finished);
  };
  // HTTP 客户端断开不会取消此任务。状态页只读同一条记录。
  void withPublicationBase(ws.run_dir,plan.base_id,run).catch(error => {
    job.status = 'failed';
    job.error = '保存工作流状态失败：'+error.message;
    console.error(job.error);
  });
  return response(job);
}
