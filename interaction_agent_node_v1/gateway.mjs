import {readFileSync} from 'node:fs';
import {parseEnv} from 'node:util';
import {ensure} from './contracts.mjs';

export function readConfig() {
  let file = {};
  try {
    file = parseEnv(readFileSync(new URL('../.env',import.meta.url),'utf8'));
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
  return {...file,...process.env};
}

export function createModel(env = readConfig(), request = fetch) {
  const url = env.INTERACTION_API_URL || env.WORKFLOW_API_URL;
  const key = env.INTERACTION_API_KEY || (url === env.WORKFLOW_API_URL && env.WORKFLOW_API_KEY);
  const model = env.INTERACTION_MODEL || env.WORKFLOW_MODEL;
  ensure(url && key && model,'请配置 INTERACTION_API_URL、INTERACTION_API_KEY、INTERACTION_MODEL 或项目 WORKFLOW_*');
  const endpoint = new URL(url);
  ensure(endpoint.protocol === 'https:' && !endpoint.username && !endpoint.password,'请配置 HTTPS Chat Completions 地址');
  return {
    correctInvalidOutput:true,
    reviewEdits:true,
    async complete({system,input}) {
      const response = await request(endpoint,{
        method:'POST',redirect:'error',signal:AbortSignal.timeout(180000),
        headers:{'content-type':'application/json',authorization:'Bearer '+key},
        body:JSON.stringify({model,...(env.INTERACTION_JSON_MODE==='off'?{}:{response_format:{type:'json_object'}}),messages:[{role:'system',content:system},{role:'user',content:JSON.stringify(input)}]})
      });
      ensure(response.ok,'模型网关 HTTP '+response.status);
      const data = await response.json();
      const choice = data.choices?.[0];
      ensure(choice?.finish_reason !== 'length','模型输出被截断');
      ensure(typeof choice?.message?.content === 'string','网关没有返回模型文本');
      return choice.message.content;
    }
  };
}
