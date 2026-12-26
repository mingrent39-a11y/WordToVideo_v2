import '../offline-test.mjs';
import {spawn,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {mkdir,mkdtemp,writeFile,stat} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {demoClient} from './client.mjs';
import {dialogue} from './story.mjs';
import {nextAction,nodeStates} from '../ui/studio-state.mjs';
import {childReady} from '../test-support/child-ready.mjs';

async function wait(read) {
  const end = Date.now()+90000;
  do {
    const state = await read();
    if (!['running','stopping'].includes(state.status)) return state;
    await delay(120);
  } while (Date.now() < end);
  throw Error('离线任务超过 90 秒，请检查本地媒体工具和项目目录');
}

export async function replayProject(root, {log=()=>{},restart=true,verify}={}) {
  let child,client,origin;
  const observed=[];
  async function expectStep(...expected) {
    const [ws,director]=await Promise.all([client.state(),client.director()]);
    const delivery=ws.seedance_stage?.results?.length ? await client.get('session/delivery') : {};
    const view={ws,director,delivery,replay:true};
    const current=nextAction(view);
    assert.ok(expected.includes(current.action),'演示向导预期 '+expected.join('/')+'，实际为 '+current.action+' '+current.heading);
    observed.push(current.action);
    return {...view,current,statuses:nodeStates(view)};
  }
  const stop = async () => {
    if (child && child.exitCode === null && !child.signalCode) {
      const done = once(child,'exit');
      child.kill('SIGTERM');
      await done;
    }
  };
  const start = async () => {
    await stop();
    child = spawn(process.execPath,['server.mjs'],{
      cwd:import.meta.dirname,windowsHide:true,stdio:['ignore','ignore','inherit','ipc'],
      env:{...process.env,WTV_DEMO_DIR:resolve(root),WTV_DEMO_PORT:'0',WTV_DEMO_FAST:'1',WTV_DEMO_FAULTS:'1'},
    });
    const port=await childReady(child);
    origin='http://127.0.0.1:'+port;
    client = await demoClient(origin,client?.sid);
  };
  const conflict = error => error.status === 409;
  try {
    await start();
    const {session_id} = await client.create();
    log('创建离线项目',session_id);
    const draft = await client.outline();
    await expectStep('confirm');
    assert.equal(draft.stage,'ready_to_confirm',JSON.stringify(draft.missing_items));
    assert.equal(draft.outline_graph.status,'waiting');
    await assert.rejects(client.produce(draft.session),conflict);
    const {session} = await client.confirm(draft.session);
    assert.equal(session.stage,'confirmed');
    log('已核对并确认大纲，等待导演提出计划');
    await client.propose();
    const director = await wait(client.director);
    assert.equal(director.waiting?.kind,'plan',director.message);
    await expectStep('direct');
    await client.direct(director);
    const directed = await wait(client.director);
    assert.equal(directed.status,'completed',directed.message);
    const ready = await client.state();
    assert.ok(ready.script_stage?.script?.scene_001?.script?.includes(dialogue),'剧本缺少原句');
    assert.ok((await expectStep('produce')).current.detail.includes(dialogue));
    log('导演执行剧本工具，进入三路并行制作');
    const initial = await client.produce(session);
    const first = await wait(()=>client.workflow(initial.job_id));
    assert.equal(first.status,'failed');
    assert.equal(first.stages.camera?.status,'done',first.error);
    assert.equal(first.stages.art.status,'failed',first.error);
    assert.ok(first.events.some(e=>e.type==='graph_retry' && e.node==='action'),'未观察到动作重试');
    const before = await client.usage();
    log('动作自动重试成功，美术分支按预设暂停。已保存机位与分镜');
    if (restart) await start();
    const ws = await client.state();
    assert.equal(ws.workflow_job.job_id,first.job_id);
    assert.equal((await expectStep('resume')).statuses.art,'failed');
    const next = await client.produce(ws.session,ws.workflow_job);
    const resumed = await wait(()=>client.workflow(next.job_id));
    assert.equal(resumed.status,'completed',resumed.error);
    const after = await client.usage();
    const resumedView=await expectStep('preview');
    for(const node of ['script','action','atlas','storyboard','camera']) assert.equal(resumedView.statuses[node],'reused');
    const count = (usage,node) => usage.groups.filter(x=>x.node===node).reduce((n,x)=>n+x.calls,0);
    for (const node of ['script','action','storyboard','camera']) {
      assert.ok(count(before,node)>0,node+' 未记录');
      assert.equal(count(after,node),count(before,node),node+' 被重复调用');
    }
    log('恢复成功，剧本、动作、分镜、机位新增调用均为 0');
    const discarded = await client.preview();
    await client.revise(discarded.review_id);
    await expectStep('preview');
    await assert.rejects(client.video(discarded.review_id),conflict);
    const approved = await client.preview();
    if (restart) await start();
    assert.equal((await client.state()).pending_review?.review_id,approved.review_id);
    await expectStep('video');
    const submitted = await client.video(approved.review_id);
    const video = await wait(()=>client.job(submitted.job_id));
    assert.equal(video.status,'completed',video.error);
    await expectStep('check','approve');
    log('参考图批准后才取得视频。测试退回、过期审核与导出拦截');
    const check = await client.check();
    assert.equal(check.status,'pending_review',JSON.stringify(check.issues));
    await expectStep('approve');
    await assert.rejects(client.export(check.delivery_id),conflict);
    const back = await client.review(check.review,'复核右手挥动次数及句尾口型');
    assert.equal(back.status,'rejected');
    await assert.rejects(client.review(check.review),conflict);
    await assert.rejects(client.export(back.delivery_id),conflict);
    if (restart) await start();
    assert.equal((await expectStep('approve')).statuses.review,'rejected');
    const reopened = await client.check();
    assert.equal(reopened.review.items[0].reason,'复核右手挥动次数及句尾口型');
    const pass = await client.review(reopened.review);
    assert.equal(pass.exportable,true);
    await expectStep('export');
    const film = await client.export(pass.delivery_id);
    assert.equal(film.status,'delivered');
    assert.ok((await stat(film.file_path)).size>100000);
    assert.equal((await client.export(pass.delivery_id)).file_path,film.file_path);
    assert.equal((await expectStep('download')).delivery.exported_file,film.file_path);
    const probe = JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries',
      'stream=codec_type,codec_name,width,height:format=duration','-of','json',film.file_path],{windowsHide:true}));
    assert.ok(probe.streams.some(s=>s.codec_type==='video' && s.width===1920 && s.height===1080));
    assert.ok(probe.streams.some(s=>s.codec_type==='audio'));
    assert.ok(Math.abs(Number(probe.format.duration)-5)<0.25);
    const usage = await client.usage();
    assert.equal(count(usage,'seedance'),1);
    assert.equal(usage.total.calls,usage.total.replays);
    assert.equal(usage.total.pending,0);
    const report = {session_id,replay:true,restarted:restart,automated_review:true,observed,
      recovery:{previous_job:first.job_id,new_job:resumed.job_id,same_graph_thread:resumed.graph_resumed,
        additional_calls:Object.fromEntries(['script','action','atlas','storyboard','camera','art','keyframe']
          .map(node=>[node,count(after,node)-count(before,node)]))},
      first:first.stages,resumed:resumed.stages,usage,media:probe,file_path:film.file_path};
    await verify?.({origin,client,report});
    await writeFile(join(root,session_id,'replay-report.json'),JSON.stringify(report,null,2)+'\n');
    return report;
  } finally { await stop(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const parent = resolve(import.meta.dirname,'../runs');
  await mkdir(parent,{recursive:true});
  const root = await mkdtemp(join(parent,'acceptance-'));
  console.log('全链路离线自检，仅自动操作本次创建的模拟项目，不连接真实模型。');
  const report = await replayProject(root,{log:console.log});
  console.table(report.usage.groups.map(({node,kind,calls,errors})=>({node,kind,calls,errors})));
  console.log('媒体与审核检查通过，未产生新费用。\n成片',report.file_path);
  if (process.argv.includes('--kit')) {
    const {buildKit}=await import('./kit.mjs');
    console.log('独立离线讲解页',join(await buildKit(report),'index.html'));
  }
}
