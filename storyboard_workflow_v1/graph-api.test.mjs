import test from 'node:test';
import {childReady} from './test-support/child-ready.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { demoOutline } from './demo-fixture.mjs';
import { DatabaseSync } from 'node:sqlite';

// 两个全新服务进程。子进程在导入网关前截获全部 fetch，第二次禁止再调剧本。
const offlineServer = `
  import { demoModels } from './demo-fixture.mjs';
  import { once } from 'node:events';
  const { models } = demoModels();
  globalThis.fetch = async (_, {body}) => {
    const { model, messages } = JSON.parse(body);
    let content;
    if (model === 'offline-script' && process.env.FIRST === '1') {
      content = JSON.stringify(await models.scriptModel.complete());
    } else if (model === 'offline-action') {
      if (process.env.FIRST === '1') return Response.json({error: {message: 'offline fault'}}, {status: 400});
      content = JSON.stringify(models.actionModel.complete({input: JSON.parse(messages[1].content)}));
    } else if (model === 'offline-storyboard') {
      content = models.storyboardModel.complete({content: messages[1].content});
    } else throw Error('unexpected call');
    return Response.json({choices: [{message: {content}}]});
  };
  const { server } = await import('./server.mjs');
  if (!server.listening) await once(server, 'listening');
  process.send(server.address().port);
`;

async function retryPipeline(t, crashAfterPublish=false) {
  const root = await mkdtemp(join(tmpdir(), 'wtv-graph-api-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sid = 'outline-11223344';
  const input = await demoOutline();
  await mkdir(join(root, sid));
  await writeFile(join(root, sid, 'session.json'), JSON.stringify({
    session_id: sid, turn_count: 5, stage: 'confirmed', node_state: {}, draft_outline: input.outline,
    last_result: { script_input: input.script_input, direction_spec: input.direction_spec },
  }));
  async function run(first) {
    const child = spawn(process.execPath, ['--input-type=module', '--eval', offlineServer], {
      cwd: import.meta.dirname, stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      env: { ...process.env, WORKFLOW_PORT: '0', WORKFLOW_RUN_DIR: root, FIRST: first ? '1' : '0',
        AGENT_NODE_LOG_DISABLE: '1', LANGSMITH_TRACING: 'false', LANGCHAIN_TRACING_V2: 'false' },
    });
    try {
      const port = await childReady(child);
      const base = 'http://127.0.0.1:' + port + '/api/pipeline/';
      const start = async () => {
        const response = await fetch(base + 'start', { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ session_id: sid, request_id: first ? 'first' : 'retry',
            model_config: { api_key: 'mock-key-123', api_url: 'https://example.invalid', model: 'offline',
              script_model: 'offline-script', action_model: 'offline-action', storyboard_model: 'offline-storyboard' } }) });
        const job = await response.json();
        assert.equal(response.status, 200, job.error);
        return job.job_id;
      };
      const id = await start();
      assert.equal(await start(), id);
      for (let attempt = 0; attempt < 100; attempt++) {
        const status = await (await fetch(base + 'status?session_id=' + sid + '&job_id=' + id)).json();
        if (status.status !== 'running') {
          const snapshot=await (await fetch(new URL('/api/session/dashboard?session_id='+sid,base))).json();
          assert.equal(snapshot.nodes.length,9);
          assert.equal(snapshot.tasks.length,first?1:0,status.error);
          if(first) {
            assert.equal(snapshot.tasks[0].thread,status.thread_id);
            assert.equal(snapshot.requests.length,0);
          } else {
            const board=snapshot.nodes.find(n=>n.id==='storyboard');
            assert.ok(board.items.some(i=>i.version && i.dependencies.length));
            assert.equal(snapshot.head,status.result.publication_id);
          }
          return status;
        }
        await delay(30);
      }
      assert.fail('本地测试任务超时');
    } finally {
      if (child.exitCode === null && !child.signalCode) {
        const exited = once(child, 'exit');
        child.kill('SIGTERM');
        await exited;
      }
    }
  }
  const failed = await run(true);
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /offline fault/);
  assert.equal(failed.errors[0].code, 'SERVICE_ERROR');
  assert.equal(failed.errors[0].scene_id, 'scene_001');
  assert.equal(failed.errors[0].retryable, false);
  const retry = await run(false);
  assert.deepEqual(retry.errors, []);
  assert.equal(retry.status, 'completed', retry.error);
  assert.equal(retry.engine, 'langgraph');
  assert.ok(failed.thread_id);
  assert.equal(retry.thread_id,failed.thread_id);
  assert.equal(retry.resumed,true);
  const runtime=new DatabaseSync(join(root,sid,'checkpoints.sqlite'),{readOnly:true});
  try {
    assert.ok(runtime.prepare("SELECT count(*) AS n FROM checkpoints WHERE thread=? AND ns=''").get(retry.thread_id).n>4);
    assert.ok(runtime.prepare("SELECT count(*) AS n FROM checkpoint_writes WHERE thread=?").get(retry.thread_id).n>0);
    assert.equal(runtime.prepare("SELECT 1 FROM sqlite_schema WHERE name='publications'").get(),undefined);
    assert.equal(runtime.prepare("SELECT 1 FROM stage_results WHERE body LIKE '%mock-key-123%'").get(),undefined);
  } finally {runtime.close();}
  assert.ok(retry.events.some(event => event.stage === 'script' && event.reused));
  assert.equal(retry.result.storyboard_sheet.shots.length, 1);
  if(crashAfterPublish) {
    const path=join(root,sid,'workspace_state.json');
    const snapshot=JSON.parse(await readFile(path,'utf8'));
    snapshot.latest_job.status='running';
    delete snapshot.latest_job.publication_id;
    await writeFile(path,JSON.stringify(snapshot));
    const recovered=await run(false);
    assert.equal(recovered.status,'completed');
    assert.equal(recovered.job_id,retry.job_id);
    assert.ok(retry.result.publication_id);
    assert.equal(recovered.result.publication_id,retry.result.publication_id);
    const db=new DatabaseSync(join(root,sid,'state.sqlite'),{readOnly:true});
    try {
      assert.equal(db.prepare('SELECT head_id FROM project').get().head_id,retry.result.publication_id);
      assert.equal(db.prepare("SELECT count(*) AS n FROM receipts WHERE command='publish' AND request_id LIKE 'pipeline/%'").get().n,1);
    } finally {db.close();}
  }
  return join(root, sid);
}

test('批量 API 在动作阶段失败，重启后从同一项目恢复且不重复请求剧本', { timeout: 20000 }, retryPipeline);

test('架构验收：批量成功后 HEAD 包含本次剧本', { timeout: 20000 }, async t => {
  const directory = await retryPipeline(t);
  const db = new DatabaseSync(join(directory, 'state.sqlite'), {readOnly:true});
  try {
    const rows = db.prepare(`SELECT DISTINCT s.node_id FROM project p
      JOIN publication_members m ON m.publication_id=p.head_id
      JOIN artifact_slots s ON s.id=m.slot_id ORDER BY s.node_id`).all();
    const nodes = rows.map(row=>row.node_id);
    assert.ok(nodes.includes('script'), '当前发布仅包含 '+nodes.join(', '));
  } finally { db.close(); }
});

test('断点续跑：业务已发布而工作台仍为运行中，重启返回同一发布回执', { timeout: 25000 },t=>retryPipeline(t,true));
