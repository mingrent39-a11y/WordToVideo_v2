import { NodeError, SeedanceNode as Executor, videoPayload, newApiPayload, createClient, requestUrl } from '../seedance-node-v1/core.mjs';
import { LocalRuntime, httpTransport } from '../seedance-node-v1/runtime-node.mjs';
import { validateShape } from '../../storyboard_node_v2/validation.mjs';
import schema from './input.schema.json' with { type: 'json' };

export function validateInput(input) {
  try {
    validateShape(schema, input);
    const { characters, action_sequence, duration_sec } = input.shot_spec;
    const unique = (items, key) => {
      if (new Set(items.map(item => item[key].trim())).size !== items.length) throw Error(key + ' 重复');
    };
    unique(characters, 'id');
    unique(action_sequence, 'action_id');
    unique(action_sequence.flatMap(a => a.dialogues), 'id');
    let time = 0;
    for (const a of action_sequence) {
      if (a.start_sec !== time || a.end_sec - time < 2) throw Error(a.action_id + ' 时间轴不连续或不足两秒');
      time = a.end_sec;
      const marks = text => Array.from(text.matchAll(/\[(D\d+)\]/g), m => m[1]);
      const ids = a.dialogues.map(d => d.id);
      const refs = marks(a.action);
      if (refs.length !== ids.length || refs.some((id,i) => id !== ids[i]) ||
          marks(a.performance_direction).some(id => !ids.includes(id))) throw Error(a.action_id + ' 对白标记与台词不匹配');
    }
    if (time !== duration_sec) throw Error('动作结束时间与镜头时长不符');
    return { valid: true, errors: [] };
  } catch (error) {
    return { valid: false, errors: [error.message] };
  }
}

export function buildPrompt(spec, duration) {
  const scale = t => Number((t / spec.duration_sec * duration).toFixed(6));
  return JSON.stringify({
    scene_layout: spec.scene_layout, camera_movement: spec.camera_movement, music: false,
    shot: {
      duration_seconds: duration, characters: spec.characters,
      action_sequence: spec.action_sequence.map(a => ({
        start_seconds: scale(a.start_sec), end_seconds: scale(a.end_sec),
        action: a.action, dialogues: a.dialogues, performance_direction: a.performance_direction
      })),
      continuity_locks: spec.continuity_locks
    }
  }, null, 2);
}

export function buildRequest(input, config = {}, frames = input?.reference_frames) {
  const report = validateInput(input);
  if (!report.valid) throw new NodeError('INVALID_INPUT', report.errors.join('；'), 'validate', report.errors);
  const min = config.min_duration_seconds ?? 4, max = config.max_duration_seconds ?? 15;
  if (!config.model?.trim?.() || ![undefined,'ark','newapi_video'].includes(config.protocol)
      || !Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min < 4 || max > 15 || min > max)
    throw new NodeError('INVALID_CONFIG', '请核对模型、协议和时长范围', 'config');
  const duration = input.duration_seconds ?? Math.max(min, Math.min(max, input.shot_spec.duration_sec));
  if (duration < min || duration > max) throw new NodeError('UNSUPPORTED_DURATION', '执行时长超出模型范围', 'build');
  const ark = videoPayload(input.prompt ?? buildPrompt(input.shot_spec, duration), duration,
    input.reference_frames.last_frame !== undefined, config, frames);
  return config.protocol === 'newapi_video' ? newApiPayload(ark, config) : ark;
}

export class SeedanceNode extends Executor {
  buildRequest(input, frames) { return buildRequest(input, this.config, frames); }
}

export async function createNode(config, { inputDir = process.cwd(), outputDir, transport = httpTransport } = {}) {
  if (!config?.api_key?.trim?.() || !outputDir || ![undefined,'ark','newapi_video'].includes(config.protocol))
    throw new NodeError('INVALID_CONFIG', '请核对 API 密钥、输出目录和协议', 'config');
  try {
    requestUrl(config.tasks_url, config.protocol === 'newapi_video' && config.allow_http === true);
    if (config.protocol === 'newapi_video') requestUrl(config.status_url, config.allow_http === true);
  } catch {
    throw new NodeError('INVALID_CONFIG', '请核对提交和查询地址及 HTTPS 设置', 'config');
  }
  if (config.download_timeout_ms !== undefined && !(Number.isFinite(config.download_timeout_ms) && config.download_timeout_ms > 0))
    throw new NodeError('INVALID_CONFIG', '下载超时必须为正数', 'config');
  const runtime = new LocalRuntime({ inputDir, outputDir, config });
  const node = new SeedanceNode(config, createClient(config, transport), runtime);
  await runtime.init();
  return node;
}
