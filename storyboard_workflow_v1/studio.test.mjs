import './offline-test.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,rm,stat,writeFile,readdir} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {catalog,dependencies} from './ui/catalog.mjs';
import {currentMedia,monitorMedia,nextAction,nodeStates,sampleFor} from './ui/studio-state.mjs';
import {replayProject} from './demo/run.mjs';
import {buildKit} from './demo/kit.mjs';
import {demoClient} from './demo/client.mjs';
import {prepareDemoRoot,demoPort} from './demo/paths.mjs';
import {replayFetch} from './demo/transport.mjs';
import {copyProject} from './state/copy-project.mjs';
import {usageReport} from './state/usage.mjs';

test('可视化目录覆盖从创意到交付的可达路径，每个节点有输入、输出与干预条件',()=>{
  assert.equal(new Set(catalog.map(n=>n.id)).size,13);
  const seen=new Set(['outline']);
  const slots=new Set();
  for (const step of catalog) {
    assert.ok([step.name,step.input,step.output,step.guard,step.source].every(s=>s?.trim()));
    assert.ok(seen.has(step.id),step.id+' 没有入口');
    const slot=step.col+'-'+step.row;
    assert.ok(!slots.has(slot));
    slots.add(slot);
    const out=dependencies.filter(([a])=>a===step.id);
    if(step.id!=='delivery')assert.ok(out.length>0,step.id+' 没有出口');
    for(const [,b] of out) {
      assert.ok(catalog.find(n=>n.id===b)?.col>step.col);
      seen.add(b);
    }
  }
  assert.equal(nextAction({}).action,'create');
  assert.equal(monitorMedia({replay:true}).kind,'历史样片封面');
  const stages={atlas_stage:{bindings:{classroom:[{image:'room.png'}]}}};
  assert.equal(monitorMedia({replay:true,ws:stages}).file,'room.png');
  stages.camera_fallback_stage={results:[{camera_image:{file_path:'crop.png'}}]};
  assert.equal(monitorMedia({replay:true,ws:stages}).file,'crop.png');
  stages.keyframe_stage={results:[{first_frame_image:'frame.png'}]};
  assert.equal(monitorMedia({replay:true,ws:stages}).file,'frame.png');
  const ws={session:{stage:'confirmed',turn_count:1},script_stage:{},
    workflow_job:{status:'running',stages:{action:{status:'running'}}}};
  assert.equal(nextAction({ws}).action,null);
  assert.equal(nodeStates({ws}).action,'running');
  ws.workflow_job={status:'failed',waiting:{kind:'needs_input'},stages:{atlas:{status:'failed'}}};
  assert.equal(nextAction({ws}).action,'workbench');
  assert.equal(nextAction({ws,director:{waiting:{kind:'plan'}}}).action,'direct');
  ws.workflow_job={status:'interrupted',errors:[{code:'SUBMISSION_UNKNOWN'}]};
  assert.equal(nextAction({ws}).action,'workbench');
});

test('离线演示拒绝使用正式项目和未知目录，接受已标记的同一目录，校验端口',async t=>{
  const root=await mkdtemp(join(tmpdir(),'wtv-isolated-'));
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:5}));
  const production=join(import.meta.dirname,'workflow-data');
  for (const path of [production,join(production,'nested'),join(root,'workflow-run-existing')])
    await assert.rejects(prepareDemoRoot(path),/正式项目/);
  await writeFile(join(root,'keep.txt'),'keep');
  await assert.rejects(prepareDemoRoot(root),/非空/);
  assert.deepEqual(await readdir(root),['keep.txt']);
  const nested=join(root,'studio');
  assert.equal(await prepareDemoRoot(nested),nested);
  await writeFile(join(nested,'more.txt'),'test');
  assert.equal(await prepareDemoRoot(nested),nested);
  await writeFile(join(nested,'.wordtovideo-replay'),'other');
  await assert.rejects(prepareDemoRoot(nested),/标记/);
  const old=process.env.WTV_DEMO_PORT;
  t.after(()=>{if(old===undefined)delete process.env.WTV_DEMO_PORT;else process.env.WTV_DEMO_PORT=old;});
  for (const value of ['-1','1.1','65536','1234/here','1 & dir']) {
    process.env.WTV_DEMO_PORT=value;
    assert.throws(demoPort,/端口|65535/);
  }
  process.env.WTV_DEMO_PORT='0';
  assert.equal(demoPort(),0);
  delete process.env.WTV_DEMO_PORT;
  assert.equal(demoPort(),3793);
});

test('回放服务的网络替身拒绝外部地址，向导遇到正式服务时只读取健康状态',async t=>{
  await assert.rejects(replayFetch('https://example.invalid/reject'),/阻止/);
  const seen=[];
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    seen.push([url,opts?.method]);
    return Response.json({ok:true,replay:false});
  });
  await assert.rejects(demoClient('http://127.0.0.1'),/独立离线/);
  assert.deepEqual(seen,[['http://127.0.0.1/api/health',undefined]]);
});

test('离线制作全链路，重启三次、重试、局部续跑、双审核、交付、媒体与成本 API', {timeout:240000},async t=>{
  const root=await mkdtemp(join(tmpdir(),'wtv-'));
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:5}));
  const report=await replayProject(root,{restart:true,async verify({client,origin,report}) {
    const {file_path,usage,session_id}=report;
    assert.equal(client.sid,session_id);
    for(const asset of ['/studio','/studio.css','/studio.mjs','/catalog.mjs','/studio-state.mjs','/usage.js','/usage.css',
      '/demo/client.mjs','/demo/story.mjs','/demo/poster.png','/workflow?session='+session_id]) {
      const res=await fetch(origin+asset);
      assert.equal(res.status,200,asset);
      const bytes=await res.arrayBuffer();
      assert.ok(bytes.byteLength>150,asset);
      if (asset.endsWith('.mjs'))assert.match(res.headers.get('content-type'),/javascript/);
      if (asset.startsWith('/workflow'))assert.match(Buffer.from(bytes).toString(),/\/usage\.js/);
    }
    assert.equal((await fetch(origin+'/demo/maya.json')).status,404);
    await assert.rejects(client.post('config',{}),e=>e.status===409);
    await assert.rejects(client.post('scene-atlases/import',{}),e=>e.status===409);
    await assert.rejects(client.post('scene-images/adopt',{}),e=>e.status===409);
    const dashboard=await client.get('session/dashboard');
    assert.deepEqual(dashboard.usage.total,usage.total);
    assert.equal(usage.total.replays,usage.total.calls);
    assert.equal(usage.total.errors,2);
    assert.ok(usage.total.money.CNY.reference>0);
    assert.equal(usage.total.money.CNY.reported,0);
    assert.equal(usage.total.money.CNY.estimated,0);
    const page=await client.get('session/usage',{limit:2,offset:1});
    assert.deepEqual(page.calls,usage.calls.slice(1,3));
    assert.deepEqual(page.total,usage.total);
    const job=usage.calls[0].job;
    const one=await client.get('session/usage',{job_id:job});
    assert.deepEqual(one.calls,usage.calls.filter(row=>row.job===job));
    for(const params of [{limit:501},{limit:0},{offset:-2},{offset:'no'},{limit:1.1},{session_id:'missing'}])
      await assert.rejects(client.get('session/usage',params),e=>e.status===400);
    const ws=await client.state(),delivery=await client.get('session/delivery'),director=await client.director();
    assert.ok(delivery.exportable);
    assert.equal(currentMedia(ws,delivery).delivery,file_path);
    assert.equal(monitorMedia({ws,delivery}).video,true);
    assert.equal(monitorMedia({ws,delivery}).file,file_path);
    for(const id of ['atlas','art','camera','keyframe','seedance','delivery'])
      assert.ok((await stat(currentMedia(ws,delivery)[id])).isFile(),id);
    for(const n of catalog)assert.ok(sampleFor(n.id,{ws,director,delivery}),n.id+' 缺少演示结果');
    const file=await readFile(file_path);
    const url=origin+'/api/media?'+new URLSearchParams({path:file_path});
    for(const [range,start,end] of [['bytes=0-15',0,15],['bytes=-32',file.length-32,file.length-1],
      ['bytes='+(file.length-24)+'-',file.length-24,file.length-1]]) {
      const response=await fetch(url,{headers:{range}});
      assert.equal(response.status,206);
      assert.equal(response.headers.get('content-range'),'bytes '+start+'-'+end+'/'+file.length);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()),file.subarray(start,end+1));
    }
    for(const range of ['bytes=10-3','bytes=-0','bytes='+file.length+'-'])
      assert.equal((await fetch(url,{headers:{range}})).status,416);
    assert.deepEqual(Buffer.from(await (await fetch(url)).arrayBuffer()),file);
    assert.equal((await client.usage()).total.calls,usage.total.calls);
    // 测试撤销不会把待批准的计划带到下一个项目或触发真实执行。
    const second=await demoClient(origin);
    await second.create();
    await second.confirm((await second.outline()).session);
    await second.propose();
    let pending;
    for(let i=0;i<120;i++) {
      pending=await second.director();
      if(pending.waiting || pending.status!=='running')break;
      await delay(100);
    }
    assert.equal(pending.waiting?.kind,'plan');
    await second.cancel(pending);
    const cancelled=await second.director();
    assert.equal(cancelled.status,'cancelled');
    const snapshot=await second.state();
    assert.ok(!snapshot.script_stage);
    assert.equal(nextAction({ws:snapshot,director:cancelled}).action,'propose');
    await assert.rejects(second.direct(pending),e=>e.status===409);
    assert.equal((await client.usage()).total.calls,usage.total.calls);
  }});
  const source=join(root,report.session_id);
  await assert.rejects(buildKit({...report,replay:false},root),/离线/);
  const kit=await buildKit(report,root);
  const html=await readFile(join(kit,'index.html'),'utf8');
  const data=JSON.parse(await readFile(join(kit,'report.json'),'utf8'));
  assert.deepEqual(data.usage,report.usage.total);
  assert.equal(data.stages.find(s=>s.node==='camera').additional_calls,0);
  assert.equal(data.stages.find(s=>s.node==='atlas').additional_calls,0);
  assert.equal(data.stages.filter(s=>s.resumed==='已复用').length,5);
  assert.equal(html.match(/<details>/g)?.length,catalog.length);
  assert.doesNotMatch(html,/<script|(?:href|src|poster)="(?!#|data:)/i);
  for (const privateText of [root,report.session_id,report.recovery.new_job,report.usage.calls[0].id]) {
    assert.ok(!html.includes(privateText));
    assert.ok(!JSON.stringify(data).includes(privateText));
  }
  const movie=await readFile(report.file_path);
  assert.deepEqual(await readFile(join(kit,'Maya.mp4')),movie);
  assert.deepEqual(Buffer.from(html.match(/src="data:video\/mp4;base64,([^"]+)"/)[1],'base64'),movie);
  const dbs=[['usage.sqlite','model_calls'],['checkpoints.sqlite','checkpoints'],['state.sqlite','receipts'],
    ['.director/checkpoints.sqlite','checkpoints']];
  for(const [name,table] of dbs) {
    const db=new DatabaseSync(join(source,name),{readOnly:true});
    try {
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
      assert.ok(db.prepare('SELECT count(*) AS n FROM '+table).get().n>0,name);
    } finally { db.close(); }
  }
  const clone=await copyProject(source,join(root,'clone'));
  const migrated=await copyProject(source,join(root,'move'),{preserveId:true});
  assert.equal(usageReport(clone.run_dir).total.calls,0);
  assert.deepEqual(usageReport(migrated.run_dir).total,report.usage.total);
  assert.equal(report.restarted,true);
  assert.ok(report.observed.includes('resume'));
  assert.equal(report.recovery.additional_calls.storyboard,0);
  assert.equal(report.recovery.additional_calls.action,0);
});
