import {NodeFailure} from '../shared/node-issue.mjs';

const DEFAULT_API_URL = 'https://newapi.yuaiweiwu.com/v1/chat/completions';
const DEFAULT_IMAGE_URL = 'https://ark.cn-beijing.volces.com/api/v3/images/generations';

export const textUrl = env => env.WORKFLOW_API_URL || env.OUTLINE_API_URL || env.SCRIPT_API_URL ||
  env.ACTION_API_URL || env.STORYBOARD_API_URL || DEFAULT_API_URL;
export function imageUrl(env, prefix) {
  const ownUrl = env[prefix + '_API_URL'];
  return (env[prefix + '_API_KEY'] && ownUrl) || env.WORKFLOW_IMAGE_API_URL || ownUrl;
}

function invalid(message) {
  throw new NodeFailure('CONFIG_INVALID', message, {statusCode:400});
}

export function resolveHttpsUrl(raw, label) {
  let url;
  try { url = new URL(raw); } catch { invalid(label + ' 需要完整的 HTTPS 地址'); }
  if (url.protocol !== 'https:' || url.username || url.password)
    invalid(label + ' 须使用不含凭据的 HTTPS 地址');
  return url;
}

// 含签名或凭据的环境变量地址只留在服务端，不能经健康检查回填至表单。
export function publicUrl(raw) {
  if (!raw) return '';
  try {
    const url = resolveHttpsUrl(raw, '网关');
    return url.search || url.hash ? '' : url.href;
  } catch { return ''; }
}

export function checkEndpoint(url, previous, key, label) {
  const endpoint = resolveHttpsUrl(url, label);
  if (!key?.trim() && endpoint.origin !== resolveHttpsUrl(previous, label).origin)
    invalid('切换' + label + '时请同时填写对应的 API Key');
  return endpoint;
}

// 兼容仅提供节点级密钥的旧配置时，只能借用与目标网关同源的凭据。
export function sharedTextKey(env, url) {
  if (env.WORKFLOW_API_KEY?.trim()) return env.WORKFLOW_API_KEY.trim();
  for (const prefix of ['OUTLINE','SCRIPT','ACTION','STORYBOARD']) {
    const key = env[prefix + '_API_KEY']?.trim();
    const source = env[prefix + '_API_URL'];
    if (key && (!source || resolveHttpsUrl(source, prefix).origin === resolveHttpsUrl(url, '文本网关').origin))
      return key;
  }
  return '';
}

export function defaultImageKey(env, url) {
  if (env.WORKFLOW_IMAGE_API_KEY?.trim()) return env.WORKFLOW_IMAGE_API_KEY.trim();
  if (env.ARK_API_KEY && (!url || resolveHttpsUrl(url, '生图网关').origin === new URL(DEFAULT_IMAGE_URL).origin))
    return env.ARK_API_KEY.trim();
  return '';
}

// 先核对本次提交的 Key，再合并常驻内存的配置，避免把旧 Key 转给另一个服务。
export function validateModelChange(env, current, next, changes) {
  for (const [url, key, label, defaults] of [
    ['api_url','api_key','文本网关',[textUrl(env)]],
    ['image_api_url','image_api_key','生图网关',['ART_ASSET','KEYFRAME',...(env.WORKFLOW_IMAGE_API_KEY?['WORKFLOW_IMAGE']:[])]
      .map(p => imageUrl(env,p) || DEFAULT_IMAGE_URL)],
  ]) {
    const clearedKey = current[key] && !next[key];
    if (next[url] === current[url] && !clearedKey) continue;
    if (!next[url] && !next[key]) continue;
    if (next[url] && !publicUrl(next[url])) invalid(label + '需要不含凭据、查询参数及片段的 HTTPS 地址');
    for (const fallback of defaults) {
      const before = current[url] || fallback;
      const after = next[url] || fallback;
      checkEndpoint(after, next[key] ? before : fallback, typeof changes[key] === 'string' ? changes[key] : '', label);
    }
  }
}

export function validateMediaEndpoints(media) {
  for (const [url, key] of [['image_api_url','keyframe_api_key'], ['text_api_url','text_api_key']]) {
    if (!media?.[url]) continue;
    if (!publicUrl(media[url]) || typeof media[key] !== 'string' || !media[key].trim())
      invalid('批量参数 media.' + url + ' 需要有效的 HTTPS 地址和对应的 media.' + key);
  }
}
