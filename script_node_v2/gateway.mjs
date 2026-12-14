// 使用与大纲相同的单次 Chat Completions 传输，独立读取剧本节点配置。
import {createModel as createTransport} from '../outline_node_v2/gateway.mjs';

export function createModel(env=process.env,request=fetch) {
  const {SCRIPT_API_URL:url,SCRIPT_API_KEY:key,SCRIPT_MODEL:model,SCRIPT_MAX_TOKENS:limit} = env;
  if (!key || !model || !url || !URL.canParse(url) || new URL(url).protocol!=='https:') {
    throw new Error('请配置 SCRIPT_API_KEY、SCRIPT_MODEL 及 HTTPS SCRIPT_API_URL');
  }
  return createTransport({OUTLINE_API_KEY:key,OUTLINE_MODEL:model,OUTLINE_API_URL:url,
    OUTLINE_FIRST_MAX_TOKENS:limit,OUTLINE_UPDATE_MAX_TOKENS:limit},request);
}
