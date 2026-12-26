// Isolated test process. Simulate the remote chat endpoint only. The HTTP API,
// both agents, validation, graph, version store and disk exports run normally.
import {once} from 'node:events';
import {isDeepStrictEqual} from 'node:util';
import {appendFile,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {snapshot,expectedDelivery} from '../interaction_agent_node_v1/integration/regression/replay.mjs';

const root=process.env.WORKFLOW_RUN_DIR;
if (!root || !process.env.WTV_TEST_SAMPLE) throw Error('测试工作台需要独立目录和录制样本');
const {samples}=await snapshot();
const row=samples[process.env.WTV_TEST_SAMPLE];
if(!row)throw Error('未知样本');
const {packet}=expectedDelivery(process.env.WTV_TEST_SAMPLE,row);
const log=join(root,'model-calls.txt');
const api='https://workflow-offline.invalid/v1/chat/completions';
for(const k of ['WORKFLOW','INTERACTION','OUTLINE','SCRIPT','ACTION','STORYBOARD','DIRECTOR']) {
  process.env[k+'_API_URL']=api;
  process.env[k+'_API_KEY']='test-only';
  process.env[k+'_MODEL']='offline-'+k;
}
Object.assign(process.env,{WORKFLOW_PORT:'0',LANGCHAIN_TRACING_V2:'false',LANGSMITH_TRACING:'false',
  AGENT_NODE_LOG_DISABLE:'1',INTERACTION_JSON_MODE:'on',SCRIPT_JSON_MODE:'on'});
const calls=[...row.interactions,...row.replies];
let i=(await readFile(log,'utf8').catch(()=>'' )).split('\n').filter(Boolean).length;
globalThis.fetch=async(url,init)=>{
  if(String(url)!==api)throw Error('不允许外部调用');
  const body=JSON.parse(init.body);
  const input=JSON.parse(body.messages[1].content);
  const task=input.task??(input.story_beats?'write':input.correction?'correction':input.tool_results?.length?'tool':'chat');
  if(process.env.WTV_TEST_REJECT===task) {
    return Response.json({error:{message:'离线模拟服务拒绝'}} ,{status:503});
  }
  const expected=calls[i++];
  const script=['write','review_script','repair_script'].includes(task);
  if(task!==expected?.kind || body.response_format?.type!=='json_object' ||
     body.model!==(script?'offline-SCRIPT':'offline-INTERACTION') ||
     (script && !isDeepStrictEqual(input.outline??input,packet))) {
    return Response.json({error:{message:'录制数据与请求不符 '+task+' / '+expected?.kind}},{status:400});
  }
  await appendFile(log,task+'\n');
  const content=typeof expected.reply==='string'?expected.reply:JSON.stringify(expected.reply);
  return Response.json({choices:[{message:{content},finish_reason:'stop'}]});
};
const {server}=await import('./server.mjs');
if(!server.listening)await once(server,'listening');
process.send?.(server.address().port);
