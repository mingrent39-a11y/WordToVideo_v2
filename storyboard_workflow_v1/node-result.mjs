import { z } from 'zod';
import {withUsageNode} from '../shared/model-usage.mjs';
import { deliveredFrame } from '../keyframe_node_v1/handoff.mjs';
import { nodeIssue, NodeFailure } from '../shared/node-issue.mjs';

export const NodeIssue = z.object({
  code: z.string().min(1), message: z.string().min(1), retryable: z.boolean(),
  scene_id: z.string().optional(), shot_id: z.string().optional(),
  location_id: z.string().optional(), asset_id: z.string().optional(),
});

// Check the fields consumed across graph boundaries. Business nodes still validate their full payloads.
const id = z.string().min(1);
const scene = z.object({ id });
const sheet = z.object({ shots: z.array(z.object({ shot_id: id })).min(1) });
const successfulShot = z.object({ shot_id: id, status: z.literal('succeeded') });
const visual = shot => z.object({ all_ready: z.literal(true), results: z.array(shot).min(1) });
const deliveries = {
  // 业务正文和任务结果保存在项目库，交互图只传递恢复所需的回执。
  outline:z.object({turn:z.number().int().positive(),stage:id}),
  seedance:z.object({scope:z.enum(['node','shot','shots']),job_id:id}),
  script: z.object({
    script: z.object({ scenes: z.array(scene).min(1) }),
    action_inputs: z.array(z.object({ scene })).min(1),
  }),
  atlas: z.object({ all_ready: z.literal(true), bindings: z.object({}), styles_used: z.array(z.string()) }),
  action: z.array(z.object({
    status: z.literal('ready'), scene_id: id, action_sequence: z.array(z.unknown()).min(1),
  })).min(1),
  storyboard: z.object({ all_ready: z.literal(true), storyboard_sheet: sheet }),
  art: z.object({ all_ready: z.literal(true), status: z.literal('succeeded') }),
  camera: visual(successfulShot.extend({ camera_base_image: z.string().trim().min(1) })),
  keyframe: visual(successfulShot.loose().refine(shot => deliveredFrame(shot, shot.shot_id), {
    path: ['first_frame_image'],
  })),
  publish: z.object({ storyboard_sheet: sheet, visual_all_ready: z.boolean(), storyboard_markdown: z.string() }),
};

export const NodeResult = z.object({
  node_id: z.string().min(1),
  status: z.enum(['succeeded', 'partial', 'failed', 'needs_input', 'blocked', 'skipped']),
  data: z.unknown().refine(value => value !== undefined, '缺少交付字段 data'),
  errors: z.array(NodeIssue),
  warnings: z.array(z.string()),
  metadata: z.object({ duration_ms: z.number().int().nonnegative() }),
}).refine(result => ['succeeded', 'skipped'].includes(result.status)
  ? result.errors.length === 0 : result.errors.length > 0, '执行状态与错误列表不一致');

export function failureStatus(errors) {
  if (errors.every(e => ['USER_INPUT_REQUIRED','REFRAME_REQUIRED','SUBMISSION_UNKNOWN'].includes(e.code))) return 'needs_input';
  if (errors.every(e => e.code === 'UPSTREAM_MISSING')) return 'blocked';
  return 'failed';
}

// 局部重画失败时项目可能仍保留旧镜头。统计本次尝试，避免把旧成果算作本轮成功。
export function jobFailureStatus(job,errors) {
  const result=job.result;
  // 视频 results 包括旧版和未选镜头，summary 和 status 才描述本次审核的批次。
  const attempts=result?.shot_attempts??(job.node==='seedance'?undefined:result?.results);
  if(result?.status==='partial' || attempts?.some(row=>row.status==='succeeded'))return 'partial';
  return failureStatus(errors);
}

export const graphStage=node=>({action:'action_sequence',atlas:'scene_atlas',camera:'camera_fallback'}[node]??node);

export function adaptNode(nodeId, channel, execute, { onEvent, onNodeResult, deliverySchema = Object.hasOwn(deliveries,nodeId) ? deliveries[nodeId] : undefined } = {}) {
  return async state => {
    const start = performance.now();
    const build = output => NodeResult.parse({
      status: 'succeeded', errors: [], warnings: [], ...output, node_id: nodeId,
      metadata: { duration_ms: Math.round(performance.now() - start) },
    });
    let result, failure;
    try {
      const output = await withUsageNode(nodeId,()=>execute(state));
      result = build(output);
      if (result.status === 'succeeded' && deliverySchema) {
        const parsed = deliverySchema.safeParse(result.data);
        if (!parsed.success) {
          const path = parsed.error.issues[0].path.join('.');
          throw new NodeFailure('DELIVERY_INVALID', nodeId + ' 交付字段无效 data.' + path);
        }
      }
      if (output.halt) {
        failure = new NodeFailure(result.errors[0].code, result.errors.map(e => e.message).join('；'),
          { errors: result.errors });
      }
    } catch (error) {
      failure = error instanceof Error ? error : new Error(String(error));
      const errors = [nodeIssue(failure)];
      result = build({ status: failureStatus(errors), data: null, errors });
    }
    await onNodeResult?.(result);
    await onEvent?.({ type: 'graph_step', node: nodeId, stage:graphStage(nodeId), timestamp: new Date().toISOString(),
      status: result.status === 'succeeded' ? 'done' : result.status,
      errors: result.errors, duration_ms: result.metadata.duration_ms });
    if (failure) throw failure;
    return { [channel]: result };
  };
}

export function sceneResult(data, failedScenes) {
  if (!failedScenes.length) return { data };
  const errors = failedScenes.map(scene => scene.error ?? nodeIssue(scene));
  return { data, errors, status: failureStatus(errors), halt: true };
}

export function artIssues(data, fallback) {
  const failed = [...(data.characters ?? []), ...(data.props ?? [])]
    .filter(asset => !['succeeded', 'skipped'].includes(asset.status));
  return failed.length ? failed.map(asset => nodeIssue(asset, { asset_id: asset.id }))
    : [data.error ?? nodeIssue(data.issue ? data : fallback)];
}

export function visualResult(data) {
  const errors = data.results.filter(shot => shot.status !== 'succeeded')
    .map(shot => shot.error ?? nodeIssue(shot));
  if (!data.all_ready && !errors.length) errors.push(nodeIssue('镜头交付不完整', { code: 'UPSTREAM_MISSING' }));
  const warnings = data.results.filter(shot => shot.warning).map(shot => shot.shot_id + '：' + shot.warning);
  const delivered = data.results.some(shot => shot.status === 'succeeded');
  return { data, errors, warnings, status: data.all_ready ? 'succeeded' : delivered ? 'partial' : failureStatus(errors) };
}
