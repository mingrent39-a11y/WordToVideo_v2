// 直接运行测试文件时不把测试夹具的失败写进各节点 agent.md（node --test 也会设置该变量）。
process.env.NODE_TEST_CONTEXT ??= '1';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { loadAtlasIndex, resolveAtlasPath } from '../scene_atlas_node_v2/library/node.mjs';

// 两次启动服务并逐张读取所有 PNG。Windows 冷磁盘与并行媒体测试下可能超过 30 秒。
test('场景图集共用索引、原图完整且服务重启后可读取', { timeout: 120000 }, async () => {
  const indexBefore = await readFile(new URL('../scene_atlas_node_v2/library/index.json', import.meta.url));
  const index = await loadAtlasIndex();
  const ready = index.entries.filter(entry => entry.status === 'ready');
  const imported = ready.filter(entry => entry.style === '3d_animation');
  const defaults=imported.filter(entry=>entry.default).map(entry=>entry.scene_type);
  assert.equal(new Set(defaults).size,defaults.length,'同一类场景只设一套默认图集');
  for (const type of ['library','classroom','playground','soccer_field','basketball_court','park',
    'laboratory','corridor','stage','canteen','living_room','humen_destruction_pool','humen_battery',
    'nanjing_treaty_cabin','humen_estuary','humen_battery_site']) assert.ok(defaults.includes(type),type);
  assert.equal(new Set(imported.map(entry => entry.atlas_id)).size, imported.length);
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const runDir = await mkdtemp(join(tmpdir(), 'atlas-gallery-'));
  const origin = `http://127.0.0.1:${port}`;
  let child;
  async function start() {
    child = spawn(process.execPath, [fileURLToPath(new URL('./server.mjs', import.meta.url))], {
      env: { ...process.env, WORKFLOW_PORT: String(port), WORKFLOW_RUN_DIR: runDir,
        WORKFLOW_API_KEY: 'test', WORKFLOW_MODEL: 'test', WORKFLOW_IMAGE_API_KEY: 'test' },
      stdio: 'ignore',
    });
    let spawnError;
    child.on('error', error => { spawnError = error; });
    for (let attempt = 0; attempt < 120; attempt++) {
      if (spawnError) throw spawnError;
      if (child.exitCode !== null) throw new Error(`图集服务启动失败：${child.exitCode}`);
      try {
        const response = await fetch(origin + '/api/scene-atlases');
        if (response.ok) return await response.json();
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error('图集服务启动超时');
  }
  async function stop() {
    if (child && child.exitCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      await exited;
    }
    child = null;
  }
  try {
    const first = await start();
    assert.equal(first.entries.length, ready.length, '保留原有图集');
    for (const entry of first.entries) {
      const saved = ready.find(item => item.atlas_id === entry.atlas_id);
      assert.ok(saved);
      assert.equal(entry.scene_type, saved.scene_type);
      assert.equal(entry.views.length, 4);
      for (const view of entry.views) {
        const response = await fetch(origin + view.url);
        assert.equal(response.status, 200, `${entry.name}/${view.direction}`);
        assert.equal(response.headers.get('content-type'), 'image/png');
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), await readFile(resolveAtlasPath(saved.views[view.direction].image)));
      }
    }
    for (const path of ['/api/scene-atlas-image?atlas_id=missing&view=front',
      '/api/scene-atlas-image?atlas_id=' + encodeURIComponent(imported[0].atlas_id) + '&view=../../.env']) {
      assert.equal((await fetch(origin + path)).status, 404);
    }
    const image = Object.values(imported[0].views)[0].image;
    const currentPath = resolveAtlasPath(image);
    const previousPath = join(fileURLToPath(new URL('../scene_atlas_v1/', import.meta.url)), image);
    for (const path of [currentPath, previousPath]) {
      const response = await fetch(origin + '/api/media?' + new URLSearchParams({path}));
      assert.equal(response.status, 200);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), await readFile(currentPath));
    }
    assert.equal((await fetch(origin + '/api/media?path=/etc/passwd')).status, 403);
    assert.match(await (await fetch(origin + '/')).text(), /href="\/art-library"/);
    assert.match(await (await fetch(origin + '/art-library')).text(), /场景图集/);
    assert.deepEqual(await readdir(runDir), [], '浏览图集不创建项目或运行数据');
    await stop();
    const restored = await start();
    assert.deepEqual(restored, first, '重启后从相同磁盘索引恢复全部图集');
    for (const entry of restored.entries.filter(entry => entry.style === '3d_animation')) {
      const saved=ready.find(item=>item.atlas_id===entry.atlas_id);
      if (saved.custom_name) {
        assert.match(saved.variant,/^[0-9a-f]{64}$/);
        assert.equal(entry.name,saved.custom_name+'+3d动漫风 · '+saved.variant.slice(0,6));
      } else assert.match(entry.name, /\+3d动漫风$/);
      for (const view of entry.views) {
        const response = await fetch(origin + view.url);
        assert.equal(response.status, 200);
        await response.arrayBuffer();
      }
    }
    assert.deepEqual(await readFile(new URL('../scene_atlas_node_v2/library/index.json', import.meta.url)), indexBefore, '浏览及重启不改变索引');

    const sessionId = 'outline-abacdade';
    const sessionDir = join(runDir, sessionId);
    await mkdir(sessionDir);
    await writeFile(join(sessionDir, 'session.json'), JSON.stringify({
      session_id: sessionId, stage: 'confirmed', turn_count: 1, last_result: { art_input: { characters: [] } },
      draft_outline: { locations: { items: [
        { id: 'first_classroom', name: '一班教室' },
        { id: 'second_classroom', name: '二班教室' },
        { id: 'childrens_centre', name: '儿童活动中心' },
      ] } },
    }));
    await writeFile(join(sessionDir, 'workspace_state.json'), JSON.stringify({
      turn_count: 1,
      script_stage: { script: { scenes: [
        { id: 'scene_001', location: { id: 'first_classroom', name: '一班教室' } },
        { id: 'scene_002', location: { id: 'second_classroom', name: '二班教室' } },
      ] } },
    }));
    async function preview(scene_atlas_by_location) {
      const response = await fetch(origin + '/api/scene-preview', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          session_id: sessionId, scene_atlas_by_location,
        }),
      });
      const result = await response.json();
      assert.equal(response.status, 200, result.error);
      assert.equal(result.layout_stage, undefined);
      assert.equal(result.atlas_stage.all_ready, true);
      assert.deepEqual(result.atlas_input.locations.map(place => place.location_id), ['first_classroom', 'second_classroom']);
      assert.match(result.atlas_stage.bindings.first_classroom.map(view => view.angle).join('；'), /黑板/);
      return result.atlas_stage;
    }
    const warm = imported.find(entry => entry.scene_type === 'classroom' && !entry.default);
    const automatic = await preview({});
    const selected = await preview({ first_classroom: warm.atlas_id });
    assert.equal(selected.matched[0].atlas_id, warm.atlas_id);
    assert.deepEqual(selected.matched[1], automatic.matched[1]);
    assert.deepEqual(selected.bindings.first_classroom.map(view => view.image),
      ['front', 'left', 'right', 'back'].map(direction => resolveAtlasPath(warm.views[direction].image)));
    assert.deepEqual(await preview({}).then(result => result.matched), automatic.matched);

    // 复用上述选择，验证真实工作台接口只允许图集取景，并可跨重启恢复。
    await stop();
    const shot = {
      shot_id: 'S01-01', scene_id: 'scene_001',
      opening_camera: { location_id: 'first_classroom', reference_view_id: 'first_classroom-front',
        shot_size: '近景', required_anchors: ['podium'] },
    };
    await writeFile(join(sessionDir, 'workspace_state.json'), JSON.stringify({
      turn_count: 1,
      script_stage: { script: { scenes: [{ id: 'scene_001', location: { id: 'first_classroom', name: '一班教室' } },
        { id: 'scene_002', location: { id: 'second_classroom', name: '二班教室' } }] } },
      art_stage: { all_ready: true, scene_atlas_stage: selected,
        downstream_bindings: { scene_views_by_location: selected.bindings } },
      storyboard_stage: { all_ready: true, uses_art_assets: true,
        storyboard_sheet: { shots: [shot], scenes: [{ shots: [shot] }] } },
      camera_stage: { all_ready: true, results: [{ ...shot, camera_base_image: 'legacy.png' }] },
      keyframe_stage: { camera_source: 'camera', results: [] },
    }));
    await start();
    const post = (node, body = {}) => fetch(origin + '/api/node/' + node, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ session_id: sessionId, ...body }),
    });
    const page = await (await fetch(origin + '/workflow?session=' + sessionId)).text();
    assert.doesNotMatch(page, /keyframeCameraSource|key:'camera'/);
    assert.match(page, /key:'camera_fallback'/);
    assert.doesNotMatch(await (await fetch(origin + '/workbench.js')).text(), /架设机位节点|生成每镜无人底图/);
    assert.equal((await post('camera')).status, 404);
    assert.equal((await post('keyframe', { camera_source: 'camera' })).status, 400);
    const started = await (await post('camera_fallback')).json();
    assert.equal(started.model, '本地选图与裁剪', started.error);
    let job;
    for (let n = 0; n < 100; n++) {
      job = await (await fetch(origin + '/api/node/status?job_id=' + started.job_id)).json();
      if (job.status !== 'running') break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(job.status, 'completed', job.error);
    const base = job.result.results[0];
    assert.equal(base.meta.method, 'crop');
    assert.ok(base.meta.source_image.includes(sep + 'objects' + sep));
    assert.deepEqual(await readFile(base.meta.source_image),await readFile(selected.bindings.first_classroom[0].image));
    await stop();
    await start();
    const state = await (await fetch(origin + '/api/session/state?session_id=' + sessionId)).json();
    assert.equal(state.camera_stage, undefined);
    assert.equal(state.keyframe_stage, null);
    assert.deepEqual(state.camera_fallback_stage.results[0], base);
    assert.equal(state.atlas_stage.all_ready, true, '从旧美术节点中恢复图集');
    assert.equal(state.storyboard_stage.uses_atlas, true);

    // 空角色列表一定在本地校验失败，不会调用远端模型。
    const art = await (await post('art')).json();
    assert.ok(art.job_id, art.error);
    const status = async id => {
      for (let n = 0; n < 100; n++) {
        const result = await (await fetch(origin + '/api/node/status?job_id=' + id)).json();
        if (result.status !== 'running') return result;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      assert.fail('等待任务超时');
    };
    assert.equal((await status(art.job_id)).status, 'failed');
    const snapshot = async () => (await fetch(origin + '/api/session/state?session_id=' + sessionId)).json();
    const failed = await snapshot();
    assert.deepEqual(failed.camera_fallback_stage.results[0], base);
    assert.equal(failed.storyboard_stage.all_ready, true);
    assert.equal(failed.art_job.status, 'failed');
    assert.equal((await post('keyframe')).status, 400);
    const retry = await (await post('camera_fallback')).json();
    assert.ok(retry.job_id, retry.error);
    assert.equal((await status(retry.job_id)).status, 'completed', '美术失败不影响图集取景');
    const same = await (await post('atlas', { scene_atlas_by_location:{first_classroom:warm.atlas_id} })).json();
    assert.equal(same.invalidated, false, '重新匹配同一图集保留分镜');
    const changed = await (await post('atlas')).json();
    assert.equal(changed.invalidated, true);
    await stop();
    await start();
    const current = await snapshot();
    for(const [id,views] of Object.entries(automatic.bindings)) {
      assert.equal(current.atlas_stage.bindings[id].length,4);
      for(const [i,{image,...binding}] of views.entries()) {
        const {image:stored,...saved}=current.atlas_stage.bindings[id][i];
        assert.deepEqual(saved,binding);
        assert.ok(stored.includes(sep + 'objects' + sep));
        assert.deepEqual(await readFile(stored),await readFile(image));
      }
    }
    assert.equal(current.storyboard_stage, null);
    assert.equal(current.camera_fallback_stage, null);
    assert.equal(current.art_job.status, 'failed');
    assert.equal(current.art_stage.status, 'invalid_input');
    assert.equal((await readdir(sessionDir)).includes('01_scene_layout'), false);
  } finally {
    await stop();
    await rm(runDir, { recursive: true, force: true });
  }
});
