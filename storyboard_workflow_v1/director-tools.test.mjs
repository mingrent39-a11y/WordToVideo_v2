import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createOutlineSession} from './pipeline.mjs';
import {directorCatalog,createDirectorTools,parseDirectorCall} from './director-tools.mjs';
import {createDirectorService} from './director-service.mjs';
import {publicResult} from './director-state.mjs';

const session_id='outline-ba12f34f';
const nodeNames=['outline','script','action','atlas','art','storyboard','camera','keyframe','video'];

async function example(t,extra={}) {
  const run_dir=await mkdtemp(join(tmpdir(),'director-tools-'));
  t.after(()=>rm(run_dir,{recursive:true,force:true}));
  const session={...createOutlineSession({session_id}),stage:'confirmed',turn_count:1,
    last_result:{script_input:{logline:'教室'},direction_spec:{}}};
  const ws={session_id,run_dir,session,...extra};
  const calls=[];
  const options={visual:true,transitions:{},video:{
    prompts:{},modes:{},durations:{},config:{model:'offline',api_key:'private-value'},
  }};
  const call=createDirectorService({
    workspace:async sid=>sid===session_id?ws:null,settings:async()=>({options}),liveJob:()=>null,
    local:async (node,body)=>{calls.push({node,body});return {status:'running',job_id:'test-job'};},
    outline:()=>assert.fail('不应调用大纲'),video:()=>assert.fail('不应调用视频'),
  });
  const tools=createDirectorTools({session_id,call});
  return {calls,ws,call,invoke:(name,args={})=>tools.find(tool=>tool.name===name).invoke(args)};
}

test('导演工具使用真实 LangChain ToolCall，项目由宿主绑定，模型不能注入上游包、凭证和执行配置',async()=>{
  const messages=[];
  const tools=createDirectorTools({session_id,call:async input=>{messages.push(input);return {status:'preview'};}});
  const catalog=directorCatalog();
  assert.deepEqual(catalog.map(t=>t.name),['get_project_state','get_job_status',...nodeNames.map(n=>'generate_'+n)]);
  assert.deepEqual(catalog.map(t=>t.name),tools.map(t=>t.name));
  assert.ok(catalog.every(t=>t.input_schema.additionalProperties===false));
  for(const t of tools) {
    for(const field of ['session_id','model_config','run_dir','approved_review_id','confirmation','adoption','script_input']) {
      const bad={...t.name==='generate_video'?{shot_ids:['A']}:{},[field]:'fake'};
      await assert.rejects(t.invoke(bad),/schema/);
      assert.throws(()=>parseDirectorCall(t.name,bad),{statusCode:400});
    }
  }
  assert.deepEqual(messages,[]);
  const message=await tools.at(-1).invoke({type:'tool_call',name:'generate_video',args:{shot_ids:['A']},id:'example'});
  assert.equal(message.tool_call_id,'example');
  assert.equal(JSON.parse(message.content).status,'preview');
  assert.deepEqual(messages,[{session_id,name:'generate_video',args:{shot_ids:['A']}}]);
});

test('导演工具缺少检查点时不生成空库，保持人工核对提示，禁止重发',async t=>{
  const {invoke,calls,ws}=await example(t,{latest_job:{job_id:'job-old',node:'script',
    status:'interrupted',checkpoint_format:'sqlite',checkpoint_id:'id'}});
  const snapshot=await invoke('get_project_state');
  assert.match(snapshot.warning,/检查点/);
  assert.equal((await invoke('generate_script')).decision,'blocked');
  await assert.rejects(invoke('generate_script',{mode:'execute',request_id:'r1',state_id:snapshot.state_id}),{statusCode:409});
  assert.deepEqual(calls,[]);
  assert.deepEqual(await readdir(ws.run_dir),[]);
});

test('导演工具在同一状态下抢占相同请求时只调用一次，不向业务适配器透传模型参数',async t=>{
  const {invoke,calls}=await example(t);
  const {state_id}=await invoke('get_project_state');
  const request={state_id,mode:'execute',request_id:'r1'};
  const results=await Promise.allSettled([invoke('generate_script',request),invoke('generate_script',request)]);
  assert.ok(results.some(r=>r.status==='fulfilled' && r.value.job_id==='test-job'));
  assert.ok(results.every(r=>r.status==='fulfilled'||r.reason.statusCode===409));
  assert.deepEqual(calls,[{node:'script',body:{session_id,request_id:'director/r1'}}]);
});

test('导演工具查询裁剪私有字段和路径，版本与审核结论可用',()=>{
  const result=publicResult({session_id,version:3,review:{status:'rejected',reason:'请重做'},
    file_path:'/Users/demo/secret.png',api_key:'hidden',config:{password:'hidden'},review_id:'hidden',
    message:'error https://offline.invalid/key Bearer hidden /private/tmp/secret.png'});
  assert.doesNotMatch(JSON.stringify(result),/hidden|secret\.png|offline\.invalid|review_id/);
  assert.equal(result.version,3);
  assert.equal(result.review.reason,'请重做');
});
