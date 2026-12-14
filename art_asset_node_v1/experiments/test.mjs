import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { computeGridCropBoxes, cropFourGridImage, probeImageDimensions } from './crop_grid.mjs';
import { buildGridVariant, VARIANT_IDS, VARIANT_META } from './grid_prompt_variants.mjs';
import { buildExperimentCases, runGridAbExperiment } from './run_grid_ab.mjs';
import { getSceneFixture, sceneFixtures } from './scene_fixtures.mjs';

const exec = promisify(execFile);

test('四套四宫格变体均覆盖 3 个测试场景，且格位映射完整覆盖 front/back/left/right', () => {
  for (const scene of sceneFixtures) {
    for (const vid of VARIANT_IDS) {
      const built = buildGridVariant(scene, vid);
      assert.ok(built.prompt.length > 150, `${scene.slug}/${vid} prompt 过短`);
      const dirs = built.slot_layout.map(s => s.direction).sort();
      assert.deepEqual(dirs, ['back', 'front', 'left', 'right']);
      if (vid === 'D_structured_json') {
        const parsed = JSON.parse(built.prompt);
        assert.ok(parsed.constant_world_lock && parsed.panels);
      } else {
        assert.match(built.prompt, /2×2/);
        assert.match(built.prompt, /无人/);
      }
    }
  }
  assert.equal(buildExperimentCases(sceneFixtures, ['A_wall_contact', 'B_center_pivot', 'C_compact_lock'], 2).length, 18);
});

test('cropFourGridImage 基于 ffmpeg 精确裁切 2×2 四宫格并应用安全内边距', async () => {
  const workDir = await mkdtemp(join(tmpdir(), 'grid-crop-test-'));
  try {
    // 用 ffmpeg 合成一张 800x450（16:9）四色块 2x2 测试图
    const gridPath = join(workDir, 'test_grid.png');
    await exec('ffmpeg', [
      '-nostdin', '-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'color=c=red:s=400x225:d=1',
      '-f', 'lavfi', '-i', 'color=c=blue:s=400x225:d=1',
      '-f', 'lavfi', '-i', 'color=c=green:s=400x225:d=1',
      '-f', 'lavfi', '-i', 'color=c=yellow:s=400x225:d=1',
      '-filter_complex', '[0:v][1:v]hstack=inputs=2[top];[2:v][3:v]hstack=inputs=2[bot];[top][bot]vstack=inputs=2',
      '-frames:v', '1',
      gridPath,
    ]);

    const geom = computeGridCropBoxes(800, 450, 0.01);
    assert.equal(geom.boxes.top_left.x, 4);
    assert.equal(geom.boxes.top_left.y, 2);
    assert.equal(geom.boxes.top_left.w, 392);
    assert.equal(geom.boxes.top_left.h, 221);

    const res = await cropFourGridImage(gridPath, join(workDir, 'crops'), VARIANT_META.A_wall_contact.slot_layout, {
      trimRatio: 0.01,
    });
    assert.equal(res.crops.length, 4);
    for (const crop of res.crops) {
      const dims = await probeImageDimensions(crop.file_path);
      assert.equal(dims.width, 392);
      assert.equal(dims.height, 221);
    }
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test('runGridAbExperiment 端到端离线验证：生成 → 自动裁切 → manifest.json → review.html + 断点续跑', async () => {
  const workDir = await mkdtemp(join(tmpdir(), 'grid-ab-e2e-'));
  try {
    // 准备一张真实可解码的 400x226 2x2 PNG 作为 mock Seedream 返回内容
    const mockGridPath = join(workDir, '_mock_grid.png');
    await exec('ffmpeg', [
      '-nostdin', '-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'color=c=navy:s=400x226:d=1',
      '-frames:v', '1',
      mockGridPath,
    ]);
    const mockB64 = (await readFile(mockGridPath)).toString('base64');

    let fetchCount = 0;
    const fetchImpl = async () => {
      fetchCount++;
      return new Response(
        JSON.stringify({ data: [{ b64_json: mockB64 }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const scenes = [getSceneFixture('01')];
    const variants = ['A_wall_contact', 'B_center_pivot', 'C_compact_lock'];
    const outDir = join(workDir, 'run-1');

    const first = await runGridAbExperiment({
      scenes,
      variants,
      repeats: 1,
      outDir,
      size: '3840x2160',
      delayMs: 0,
      seedreamConfig: { apiKey: 'mock-key', fetchImpl },
      logger: null,
    });
    assert.equal(fetchCount, 3);
    assert.equal(first.manifest.results.length, 3);
    assert.ok(first.manifest.results.every(r => r.status === 'succeeded' && r.crops.length === 4));

    const html = await readFile(first.review_path, 'utf8');
    assert.match(html, /四宫格场景 Prompt A\/B 对比评审/);
    assert.match(html, /A_wall_contact/);
    assert.match(html, /B_center_pivot/);
    assert.match(html, /C_compact_lock/);
    await stat(first.manifest_path);

    // 验证 --resume 跳过已完成项，不重复发请求
    const resumed = await runGridAbExperiment({
      scenes,
      variants,
      repeats: 1,
      resumeDir: outDir,
      size: '3840x2160',
      delayMs: 0,
      seedreamConfig: { apiKey: 'mock-key', fetchImpl },
      logger: null,
    });
    assert.equal(fetchCount, 3);
    assert.equal(resumed.manifest.results.length, 3);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});
