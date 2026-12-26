import './offline-test.mjs';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildRequest } from '../seedance生成节点/seedance-node-v2/node.mjs';
import { demoModels, demoOutline } from './demo-fixture.mjs';
import { runDownstreamPipeline } from './pipeline.mjs';
import { planVideos } from './seedance-plan.mjs';

export async function demoRecovery(runDir) {
  const input = await demoOutline();
  const attempts = [];
  for (const fault of ['art', null]) {
    const fixture = demoModels(fault);
    const steps = [];
    const result = await runDownstreamPipeline(input, fixture.models, {
      runDir, resume: true, media: { enable_keyframe: true },
      onEvent(event) {
        if (event.type === 'graph_step') steps.push(event);
      },
    });
    attempts.push({ fault, steps, calls: fixture.calls, ready: result.visual_all_ready });
    assert.equal(result.media_results[0].camera_setup.status, 'succeeded');
    if (fault) {
      assert.equal(result.visual_all_ready, false);
      assert.match(result.art_error, /离线模拟/);
      assert.equal(fixture.calls.keyframe, 0);
      assert.equal(steps.some(event => event.node === 'keyframe'), false);
      continue;
    }
    assert.equal(result.visual_all_ready, true);
    const plan = await planVideos(result.storyboard_sheet, { runDir, config: {} });
    const payload = buildRequest(plan.shots[0].input, { model: 'offline' });
    const prompt = JSON.parse(payload.content[0].text);
    assert.equal(prompt.shot.action_sequence[0].dialogues.length, 3);
    await writeFile(join(runDir, 'video-prompt.preview.json'), JSON.stringify(prompt, null, 2) + '\n');
  }
  assert.deepEqual(attempts[0].calls, { script: 1, action: 1, storyboard: 3, vision: 1, art: 1, keyframe: 0 });
  assert.deepEqual(attempts[1].calls, { script: 0, action: 0, storyboard: 0, vision: 0, art: 1, keyframe: 1 });
  await writeFile(join(runDir, 'recovery.json'), JSON.stringify({ offline: true, attempts }, null, 2) + '\n');
  return attempts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = fileURLToPath(new URL('./runs/', import.meta.url));
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, 'graph-'));
  const attempts = await demoRecovery(dir);
  console.log('离线演示 · 第一次美术失败，第二次复用检查点。模型使用固定应答，首帧由机位图占位，视频仅组包。');
  console.table(attempts.map(({ fault, calls, ready }) => ({ attempt: fault ? '模拟失败' : '恢复', ...calls, ready })));
  console.log('分镜、视频提示词和调用统计已保存到', dir);
}
