import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {cases} from '../interaction_agent_node_v1/integration/cases.mjs';
import {snapshot} from '../interaction_agent_node_v1/integration/regression/replay.mjs';
import {cliProject} from './cli-project.mjs';

// 拦截全部网关传输。在第一次剧本请求模拟停机，检查定稿是否能被独立进程使用。
const offline=`
  import {snapshot} from '../interaction_agent_node_v1/integration/regression/replay.mjs';
  const {ad}=(await snapshot()).samples;
  const replies=process.env.WORKFLOW_RESUME==='1'?[]:[...ad.interactions];
  globalThis.fetch=async(_url,{body})=>{
    if(process.env.TEST_UNKNOWN==='1') {
      process.send('lost');
      throw Error('mock lost response');
    }
    if(!replies.length){
      const input=JSON.parse(JSON.parse(body).messages[1].content);
      if(input.task==='review') {
        process.send(input.task);
        const review={summary:'末段广告语已替换。',findings:[]};
        return Response.json({choices:[{message:{content:JSON.stringify(review)}}]});
      }
      process.send(input);
      return Response.json({error:{message:'offline-script-stop'}},{status:400});
    }
    const {reply}=replies.shift();
    return Response.json({choices:[{message:{content:typeof reply==='string'?reply:JSON.stringify(reply)}}]});
  };
  process.argv.splice(1,0,'cli.mjs');
  await import('./cli.mjs');
`;

async function runTerminal(start,root,answers,resume,unknown=false) {
  const child=spawn(process.execPath,['--input-type=module','-e',offline,start,root],{
    cwd:import.meta.dirname,stdio:['pipe','pipe','pipe','ipc'],timeout:12000,
    env:{PATH:process.env.PATH,WORKFLOW_API_URL:'https://offline.invalid/chat',WORKFLOW_API_KEY:'mock',
      TEST_UNKNOWN:unknown?'1':'0',WORKFLOW_MODEL:'mock',WORKFLOW_RESUME:resume?'1':'0',AGENT_NODE_LOG_DISABLE:'1',
      LANGSMITH_TRACING:'false',LANGCHAIN_TRACING_V2:'false'}
  });
  let prompt='',errors='';
  const calls=[];
  child.on('message',value=>calls.push(value));
  child.stderr.on('data',data=>{errors+=data;});
  child.stdout.setEncoding('utf8').on('data',data=>{
    prompt+=data;
    if(prompt.endsWith('> ') && answers.length){
      prompt='';
      child.stdin.write(answers.shift()+'\n');
    }
  });
  const [code,signal]=await once(child,'close');
  assert.equal(signal,null,errors+' '+prompt.slice(-240));
  assert.equal(answers.length,0,errors);
  return {code,errors,calls};
}

test('灵稿 CLI 首轮回执不明时，重启同一目录不会再次提交',{timeout:30000},async t=>{
  const root=await mkdtemp(join(tmpdir(),'wtv-creative-unknown-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const start=join(root,'idea.json');
  await writeFile(start,JSON.stringify({initial_user_text:cases.ad.turns[0]}));
  const first=await runTerminal(start,root,[],false,true);
  assert.equal(first.code,1);
  assert.deepEqual(first.calls,['lost']);
  const retry=await runTerminal(start,root,[],true,true);
  assert.equal(retry.code,1);
  assert.match(retry.errors,/回执|停止自动重发/);
  assert.deepEqual(retry.calls,[]);
});

test('终端灵稿对话退出后从原稿继续，画风选择和确认只生效一次，剧本中断仍可预览',{timeout:30000},async t=>{
  const root=await mkdtemp(join(tmpdir(),'wtv-creative-cli-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const start=join(root,'idea.json'),snapshotPath=join(root,'outline-session.json');
  const [idea,...next]=cases.ad.turns;
  const {ad}=(await snapshot()).samples;
  await writeFile(start,JSON.stringify({initial_user_text:idea}));
  const first=await runTerminal(start,root,[...next,'/quit'],false);
  assert.equal(first.code,0,first.errors);
  assert.equal(JSON.parse(await readFile(snapshotPath)).stage,'ready_to_confirm');
  const plan=()=>cliProject(null,{runDir:root,preview:true});
  await assert.rejects(plan(),/定稿/);
  const second=await runTerminal(start,root,['/sync','/ack','/review','确认定稿','999','确认大纲！',ad.style],true);
  assert.equal(second.code,1,second.errors);
  assert.deepEqual(first.calls,[]);
  assert.deepEqual(second.calls,['review',ad.packet]);
  const confirmed=JSON.parse(await readFile(snapshotPath));
  assert.equal(confirmed.stage,'confirmed');
  assert.equal(confirmed.turn_count,5);
  assert.equal(confirmed.node_state.review.summary,'末段广告语已替换。');
  assert.deepEqual(confirmed.last_result.script_input,ad.packet);
  assert.equal((await plan()).items.find(i=>i.node==='script').decision,'run');
});

test('CLI 对外部 V3 文件在增量预览前即校验完整输入',async t=>{
  const root=await mkdtemp(join(tmpdir(),'wtv-creative-import-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const {packet}=(await snapshot()).samples.ad;
  const plan=script_input=>cliProject({script_input},{runDir:root,preview:true});
  assert.ok((await plan(packet)).plan_id);
  await assert.rejects(plan({...packet,story_beats:[]}),/story_beats|段落|节拍/);
});
