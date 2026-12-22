import { NodeFailure } from '../shared/node-issue.mjs';
import {createVision} from '../camera_setup_node_v2/vision.mjs';
import '../shared/project-env.mjs';
import { unwrapJsonFence } from '../shared/unwrap-json-fence.mjs';
import { actionModelSettings } from '../action_sequence_node_v3/model-settings.mjs';
import {checkEndpoint, defaultImageKey, imageUrl, publicUrl, resolveHttpsUrl, sharedTextKey, textUrl, validateModelChange} from './model-endpoints.mjs';
export { unwrapJsonFence };

const DEFAULT_TEXT_TIMEOUT_MS = 180_000;
const DEFAULT_STORYBOARD_TIMEOUT_MS = 360_000;
const FABLE_STORYBOARD_MAX_TOKENS = 24_576;

function storyboardTimeout(value) {
  const timeout = Number(value);
  return Number.isSafeInteger(timeout) && timeout > 0 && timeout <= 2_147_483_647
    ? timeout : DEFAULT_STORYBOARD_TIMEOUT_MS;
}

function gatewayConnectionError(endpoint, error, timeoutMs, signal, phase = '响应头', elapsedMs = timeoutMs) {
  const hostname = new URL(endpoint).hostname;
  if (error.name === 'TimeoutError' || signal.reason?.name === 'TimeoutError') {
    return new Error(`等待模型网关 ${hostname} 返回超时（${timeoutMs / 1000} 秒，阶段：${phase}）`, { cause: error });
  }
  const code = error.cause?.code || error.cause?.errors?.[0]?.code || error.code || error.name;
  const detail = {
    ENOTFOUND: 'DNS 解析失败',
    EAI_AGAIN: 'DNS 暂时不可用',
    ECONNREFUSED: '连接被拒绝，请检查网络或代理',
    ECONNRESET: '连接被重置',
    UND_ERR_CONNECT_TIMEOUT: '连接超时',
    UND_ERR_HEADERS_TIMEOUT: `等待响应头 ${Math.round(elapsedMs / 1000)} 秒，网关仍未返回 HTTP 状态`,
    UND_ERR_BODY_TIMEOUT: '读取响应超时',
  }[code];
  const failure=new Error(`连接模型网关 ${hostname} 失败（${code}${detail ? '：' + detail : ''}）`, { cause: error });
  // fetch 在 TypeError 的 cause 中提供连接错误码。响应开始后的错误不能当作未送达。
  if(phase==='响应头' && !signal.aborted && error.name!=='AbortError')failure.code=code;
  return failure;
}

async function readChatStream(response, key, onContent) {
  if (!response.body) throw new Error('模型网关返回了空的流式响应');
  const stream = response.body.pipeThrough(new TextDecoderStream());
  let buffer = '';
  let dataLines = [];
  let content = '';
  let finishReason = null;
  let completionTokens = null;

  async function readEvent() {
    if (!dataLines.length) return false;
    const data = dataLines.join('\n');
    dataLines = [];
    if (data.trim() === '[DONE]') return true;
    let event;
    try { event = JSON.parse(data); }
    catch { throw new Error('模型网关返回了无效的流式事件'); }
    if (event?.error) {
      const message = event.error.message;
      throw new Error(typeof message === 'string'
        ? '网关流式响应报错：' + message.replaceAll(key, '[已隐藏]').slice(0, 500)
        : '网关流式响应报错');
    }
    const choice = event?.choices?.find(item => item.index === 0) || event?.choices?.[0];
    if (Number.isInteger(event?.usage?.completion_tokens)) completionTokens = event.usage.completion_tokens;
    const delta = choice?.delta?.content;
    if (typeof delta === 'string' && delta.length) {
      if (!content) await onContent?.();
      content += delta;
    }
    if (choice?.finish_reason) finishReason = choice.finish_reason;
    return false;
  }

  function readLine(line) {
    if (line.endsWith('\r')) line = line.slice(0, -1);
    if (!line) return readEvent();
    if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
    return false;
  }

  for await (const chunk of stream) {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (await readLine(line)) return { content, finishReason, completionTokens };
    }
  }
  if ((buffer && await readLine(buffer)) || await readEvent() || finishReason) {
    return { content, finishReason, completionTokens };
  }
  throw new Error('模型网关流式响应提前中断，未收到结束标记');
}

function formatFeedback(feedback) {
  if (!feedback) return '';
  if (Array.isArray(feedback)) {
    return feedback.map((item, idx) => `${idx + 1}. ${item}`).join('\n');
  }
  return String(feedback);
}

/**
 * 创建统一兼容所有文本节点的模型调用器：
 * - 兼容 outline_node_v1 / script_node_v1（feedback 为 string）
 * - 兼容 action_sequence_node_v2 / storyboard_node_v1（feedback 为 string[]）
 * - 自动剥离 Markdown JSON 代码块，减少下游 JSON.parse 误报
 */
export function createChatJsonModel({
  key, model, endpoint, temperature, maxTokens, reasoningEffort,
  timeoutMs = DEFAULT_TEXT_TIMEOUT_MS, stream = false, fetchImpl = fetch,
  responseFormat = process.env.STORYBOARD_V2_RESPONSE_FORMAT,
}) {
  return {
    model,
    timeoutMs,
    stream,
    maxTokens,
    reasoningEffort,
    strict: responseFormat === 'json_schema',
    async complete({ system, content: multimodal, schema, input, previous, feedback, includeResponseMetadata = false, onProgress, jsonMode = false }) {
      const messages = [
        { role: 'system', content: system },
        { role: 'user', content: multimodal ?? (typeof input === 'string' ? input : JSON.stringify(input)) },
      ];
      const feedbackText = formatFeedback(feedback);
      if (feedbackText) {
        if (previous) messages.push({ role: 'assistant', content: previous });
        messages.push({
          role: 'user',
          content: '上次输出未通过程序校验，请严格修正以下问题并重新返回完整合法的纯 JSON 对象（不要加多余解释或代码块标记）：\n' + feedbackText,
        });
      }

      const body = { model, messages };
      if (typeof temperature === 'number') body.temperature = temperature;
      if (maxTokens) body.max_tokens = maxTokens;
      if (reasoningEffort) body.reasoning_effort = reasoningEffort;
      if (schema && responseFormat === 'json_schema') {
        body.response_format = { type: 'json_schema', json_schema: { name: 'storyboard', strict: true, schema } };
      } else if (jsonMode || (schema && responseFormat !== 'text')) {
        body.response_format = { type: 'json_object' };
      }
      if (stream) {
        body.stream = true;
        body.stream_options = { include_usage: true };
      }

      const payload = JSON.stringify(body);
      const startedAt = Date.now();
      const signal = AbortSignal.timeout(timeoutMs);
      const progress = (phase) => onProgress?.({ phase, elapsed_ms: Date.now() - startedAt });
      let response;
      try {
        response = await fetchImpl(endpoint, {
          method: 'POST',
          redirect: 'error',
          signal,
          headers: {
            'content-type': 'application/json',
            authorization: 'Bearer ' + key,
            ...(stream && { accept: 'text/event-stream, application/json' }),
          },
          body: payload,
        });
      } catch (error) {
        throw gatewayConnectionError(endpoint, error, timeoutMs, signal, '响应头', Date.now() - startedAt);
      }

      let content;
      let finishReason;
      let completionTokens;
      let data;
      if (response.ok && stream && response.headers.get('content-type')?.includes('text/event-stream')) {
        await progress('headers');
        let gotContent = false;
        try {
          ({ content, finishReason, completionTokens } = await readChatStream(response, key, () => {
            gotContent = true;
            return progress('content');
          }));
        } catch (error) {
          if (signal.aborted || error.cause?.code) {
            throw gatewayConnectionError(endpoint, error, timeoutMs, signal, gotContent ? '流式响应读取' : '首段模型内容');
          }
          throw error;
        }
      } else {
        try {
          data = await response.json();
        } catch (error) {
          if (error.name === 'TimeoutError' || signal.reason?.name === 'TimeoutError' || error.cause?.code) {
            throw gatewayConnectionError(endpoint, error, timeoutMs, signal, '响应正文');
          }
          if (response.ok) throw new NodeFailure('MODEL_OUTPUT_INVALID','模型网关响应不是合法 JSON', { cause: error });
        }
        const choice = data?.choices?.[0];
        content = choice?.message?.content;
        finishReason = choice?.finish_reason;
        completionTokens = data?.usage?.completion_tokens;
      }

      if (!response.ok) {
        const detail = data?.error?.message;
        const trace = response.headers?.get('x-request-id') || response.headers?.get('x-new-api-request-id');
        const diagnostics = [model, Buffer.byteLength(payload) + ' 字节'];
        for (const [label, value] of [['code', data?.error?.code], ['param', data?.error?.param], ['网关追踪号', trace]]) {
          if (value != null && /^[a-zA-Z0-9_.:[\]-]{1,128}$/.test(String(value))) diagnostics.push(label + '=' + value);
        }
        const message = typeof detail === 'string' ? '：' + detail.replaceAll(key, '[已隐藏]').slice(0, 500) : '';
        const error = new Error(('网关 HTTP ' + response.status + message + '（' + diagnostics.join('，') + '）').replaceAll(key, '[已隐藏]'));
        throw Object.assign(error, {status:response.status});
      }

      if (typeof content !== 'string' || (stream && !content.trim())) {
        const usage = Number.isInteger(completionTokens) ? `，已用 ${completionTokens} 个输出 token` : '';
        if (finishReason === 'length' || finishReason === 'max_tokens') {
          throw new Error(`模型达到输出 token 上限，未生成正文（finish_reason=${finishReason}${usage}）`);
        }
        const reason = ['stop', 'content_filter', 'tool_calls', 'end_turn'].includes(finishReason)
          ? `（finish_reason=${finishReason}）` : '';
        throw new NodeFailure('MODEL_OUTPUT_INVALID','网关响应缺少文本内容' + reason);
      }
      if (includeResponseMetadata) return { content, responseMetadata: {
        finishReason, ...(Number.isInteger(completionTokens) && { completionTokens }),
      } };
      return unwrapJsonFence(content);
    },
  };
}

function pickNonEmpty(...values) {
  for (const v of values) {
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}

function workflowModelSettings(env, ov) {
  validateModelChange(env, {}, ov, ov);
  const sharedUrl = pickNonEmpty(ov.api_url, textUrl(env));
  const sharedKey = pickNonEmpty(ov.api_key) || sharedTextKey(env, sharedUrl);
  const sharedModel = pickNonEmpty(
    ov.model,
    env.WORKFLOW_MODEL,
    env.OUTLINE_MODEL,
    env.SCRIPT_MODEL,
    env.ACTION_MODEL,
    env.STORYBOARD_MODEL,
  );
  return { sharedKey, sharedModel, sharedUrl };
}

// 节点独立 Key 只跟随其环境变量中的网关。跨域的独立地址也不能借用共享 Key。
function nodeTextSettings(env, prefix, shared) {
  const ownKey = pickNonEmpty(env[prefix + '_API_KEY']);
  const url = pickNonEmpty(env[prefix + '_API_URL'], ownKey ? textUrl(env) : shared.sharedUrl);
  checkEndpoint(url, shared.sharedUrl, ownKey, prefix + '_API_URL');
  return {key:ownKey || shared.sharedKey, url};
}

// 导演只依赖文本推理，独立配置可用于仅分析和规划的工作台。
export function createDirectorModel(env=process.env,overrides={},fetchImpl=fetch) {
  const shared=workflowModelSettings(env,overrides);
  const {key,url}=nodeTextSettings(env,'DIRECTOR',shared);
  const model=pickNonEmpty(overrides.director_model,env.DIRECTOR_MODEL,shared.sharedModel);
  if(!key || !model) throw new NodeFailure('CONFIG_INVALID','请配置导演或工作台文本模型和 API Key');
  const endpoint=resolveHttpsUrl(url,'DIRECTOR_API_URL');
  const responseFormat=env.DIRECTOR_RESPONSE_FORMAT || 'json_object';
  if(!['json_object','text'].includes(responseFormat)) throw new NodeFailure('CONFIG_INVALID','导演响应格式无效');
  const client=createChatJsonModel({key,model,endpoint,responseFormat,fetchImpl,maxTokens:4096});
  return {model,complete:args=>client.complete({...args,jsonMode:responseFormat==='json_object'})};
}

function imageSettings(env, ov, prefix) {
  const apiUrl = pickNonEmpty(ov.image_api_url, imageUrl(env, prefix));
  return {
    apiUrl: apiUrl ? resolveHttpsUrl(apiUrl, prefix + '_API_URL') : undefined,
    apiKey: pickNonEmpty(ov.image_api_key, env[prefix + '_API_KEY']) || defaultImageKey(env, apiUrl),
    model: pickNonEmpty(ov.image_model, env[prefix + '_MODEL'], env.WORKFLOW_IMAGE_MODEL, env.SEEDREAM_MODEL) || undefined,
    size: env[prefix + '_SIZE'] || undefined,
  };
}

export function createKeyframeConfig(env = process.env, ov = {}) {
  const shared = workflowModelSettings(env, ov);
  const text = nodeTextSettings(env, 'KEYFRAME_TEXT', shared);
  return {
    ...imageSettings(env, ov, 'KEYFRAME'),
    textApiKey: text.key,
    textApiUrl: text.url,
    textModel: pickNonEmpty(env.KEYFRAME_TEXT_MODEL, ov.storyboard_model, env.STORYBOARD_MODEL, shared.sharedModel),
    visionModel: pickNonEmpty(env.KEYFRAME_VISION_MODEL) || undefined,
    visionApiUrl: pickNonEmpty(env.KEYFRAME_VISION_API_URL) || undefined,
    visionApiKey: pickNonEmpty(env.KEYFRAME_VISION_API_KEY) || undefined,
  };
}

/**
 * 从环境变量与可选运行时覆盖项构建全链路模型集合：
 * - 只需配置 WORKFLOW_API_KEY + WORKFLOW_MODEL（也兼容 OUTLINE_* / SCRIPT_*）即可驱动整条文本链路
 * - 支持前端通过 overrides 为当前测试会话传入网关 Key / URL / 各节点模型 ID（不落盘）
 */
export function createWorkflowModels(env = process.env, overrides = {}) {
  const ov = overrides && typeof overrides === 'object' ? overrides : {};
  const shared = workflowModelSettings(env, ov);
  const { sharedKey, sharedModel, sharedUrl } = shared;
  const pick = (prefix, modelName, overrideModel, fallbackModel, temperature, options) => {
    const {key,url} = ov.api_key || ov.api_url ? {key:sharedKey,url:sharedUrl} :
      nodeTextSettings(env, prefix, shared);
    const model = pickNonEmpty(overrideModel, env[modelName], fallbackModel, sharedModel);
    const endpoint = resolveHttpsUrl(url, prefix + '_API_URL');
    if (!key || !model) {
      throw new NodeFailure('CONFIG_INVALID','请设置 API Key 和模型 ID（可通过环境变量 WORKFLOW_API_KEY / WORKFLOW_MODEL，或在页面右上角「模型配置」填写）');
    }
    return createChatJsonModel({ key, model, endpoint, temperature, ...options });
  };

  const actionTextModel = pickNonEmpty(ov.action_model, env.ACTION_MODEL, sharedModel);
  const storyboardTextModel = pickNonEmpty(ov.storyboard_model, env.STORYBOARD_MODEL, sharedModel);
  const artText = nodeTextSettings(env, 'ART_ASSET_TEXT', shared);
  const artConfig = {
    ...imageSettings(env, ov, 'ART_ASSET'),
    textApiKey: artText.key,
    textApiUrl: artText.url,
    textModel: pickNonEmpty(env.ART_ASSET_TEXT_MODEL, ov.script_model, env.SCRIPT_MODEL, sharedModel),
    textMaxTokens: Number(env.ART_ASSET_TEXT_MAX_TOKENS) || undefined,
    characterSize: env.ART_ASSET_CHARACTER_SIZE || undefined,
    propSize: env.ART_ASSET_PROP_SIZE || undefined,
    imageConcurrency: Number(env.ART_ASSET_IMAGE_CONCURRENCY) || undefined,
  };
  const keyframeConfig = createKeyframeConfig(env, ov);
  const outlineDefault = pickNonEmpty(ov.outline_model, env.OUTLINE_MODEL, sharedModel);
  const storyboardMaxTokens = Number(env.STORYBOARD_MAX_TOKENS);
  const storyboardReasoningEffort = env.STORYBOARD_REASONING_EFFORT;
  // The gateway's default Fable budget can be exhausted on reasoning before any storyboard JSON is emitted.
  const fableStoryboard = storyboardTextModel === 'claude-fable-5-2';
  const storyboardFormat = env.STORYBOARD_V2_RESPONSE_FORMAT ||
    (storyboardTextModel === 'gpt-6-3-astra' ? 'json_schema' : 'json_object');
  if (!['json_schema', 'json_object', 'text'].includes(storyboardFormat)) {
    throw new Error('无效 STORYBOARD_V2_RESPONSE_FORMAT');
  }
  const storyboardModel = pick(
    'STORYBOARD', 'STORYBOARD_MODEL', ov.storyboard_model, sharedModel, 0.25,
    {
      timeoutMs: storyboardTimeout(env.STORYBOARD_TIMEOUT_MS), stream: true,
      responseFormat: storyboardFormat,
      maxTokens: Number.isSafeInteger(storyboardMaxTokens) && storyboardMaxTokens > 0
        ? storyboardMaxTokens : fableStoryboard ? FABLE_STORYBOARD_MAX_TOKENS : undefined,
      reasoningEffort: ['low', 'medium', 'high'].includes(storyboardReasoningEffort)
        ? storyboardReasoningEffort : fableStoryboard ? 'low' : undefined,
    },
  );
  storyboardModel.storyboardJsonMode = env.STORYBOARD_V1_RESPONSE_FORMAT !== 'text';
  return {
    cameraModel: sharedModel,
    cameraVision: request => createVision({WORKFLOW_MODEL:sharedModel,WORKFLOW_API_URL:sharedUrl,WORKFLOW_API_KEY:sharedKey})(request),
    interactionModel:{
      ...pick(env.INTERACTION_API_KEY || env.INTERACTION_API_URL?'INTERACTION':'OUTLINE',
        'INTERACTION_MODEL',ov.outline_updater_model,env.OUTLINE_UPDATER_MODEL || outlineDefault,0.55),
      jsonMode:env.INTERACTION_JSON_MODE!=='off',
    },
    outlineUpdaterModel: pick('OUTLINE', 'OUTLINE_UPDATER_MODEL', ov.outline_updater_model, outlineDefault, 0.25),
    outlineGuideModel: pick('OUTLINE', 'OUTLINE_GUIDE_MODEL', ov.outline_guide_model, outlineDefault, 0.65),
    scriptModel: {...pick('SCRIPT', 'SCRIPT_MODEL', ov.script_model, sharedModel, 0.4),jsonMode:env.SCRIPT_JSON_MODE!=='off'},
    actionModel: pick('ACTION', 'ACTION_MODEL', actionTextModel, sharedModel, 0.2,
      actionModelSettings(actionTextModel, env)),
    storyboardModel,
    keyframeSceneModel: storyboardModel,
    artConfig,
    keyframeConfig,
    imageConfig: {
      keyframeApiKey: keyframeConfig.apiKey,
      imageApiUrl: keyframeConfig.apiUrl?.href,
      imageModel: keyframeConfig.model,
      textApiKey: keyframeConfig.textApiKey,
      textApiUrl: keyframeConfig.textApiUrl,
      textModel: keyframeConfig.textModel,
      visionModel: keyframeConfig.visionModel,
      visionApiUrl: keyframeConfig.visionApiUrl,
      visionApiKey: keyframeConfig.visionApiKey,
    },
  };
}

export function inspectWorkflowConfig(env = process.env, overrides = {}) {
  const ov = overrides && typeof overrides === 'object' ? overrides : {};
  const apiUrl = pickNonEmpty(ov.api_url, textUrl(env));
  const sharedModel = pickNonEmpty(
    ov.model,
    env.WORKFLOW_MODEL,
    env.OUTLINE_MODEL,
    env.SCRIPT_MODEL,
    env.ACTION_MODEL,
    env.STORYBOARD_MODEL,
  );
  const hasEnvKey = Boolean(pickNonEmpty(
    env.WORKFLOW_API_KEY,
    env.OUTLINE_API_KEY,
    env.SCRIPT_API_KEY,
    env.ACTION_API_KEY,
    env.STORYBOARD_API_KEY,
  ));
  let configured = false;
  let models = null;
  let error = null;
  let director;
  try {
    const client=createDirectorModel(env,ov);
    director={configured:true,model:client.model,override:ov.director_model};
  } catch {
    director={configured:false};
  }
  try {
    const m = createWorkflowModels(env, ov);
    configured = true;
    models = {
      interaction: m.interactionModel.model,
      outline_updater: m.outlineUpdaterModel.model,
      outline_guide: m.outlineGuideModel.model,
      script: m.scriptModel.model,
      action: m.actionModel.model,
      storyboard: m.storyboardModel.model,
      storyboard_timeout_seconds: m.storyboardModel.timeoutMs / 1000,
      storyboard_stream: m.storyboardModel.stream,
      storyboard_max_tokens: m.storyboardModel.maxTokens,
      storyboard_reasoning_effort: m.storyboardModel.reasoningEffort,
      art: m.artConfig.model || 'doubao-seedream-5-0-lite-260128',
      keyframe: m.keyframeConfig.model || 'doubao-seedream-5-0-lite-260128',
      image_configured: [m.artConfig, m.keyframeConfig].every(config => Boolean(config.apiKey)),
    };
  } catch (err) {
    error = err.message;
  }
  return {
    configured,
    has_env_key: hasEnvKey,
    api_url: publicUrl(apiUrl),
    image_api_url: publicUrl(ov.image_api_url || env.WORKFLOW_IMAGE_API_URL),
    image_model: ov.image_model || env.WORKFLOW_IMAGE_MODEL,
    default_model: sharedModel,
    director,
    models,
    error,
  };
}
