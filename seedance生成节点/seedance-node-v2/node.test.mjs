import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { createNode, buildRequest, SeedanceNode, validateInput } from './node.mjs';
import { planVideos } from '../../storyboard_workflow_v1/seedance-plan.mjs';
import { schemas } from '../../storyboard_node_v2/contracts.mjs';
import schema from './input.schema.json' with { type: 'json' };
import input from './input.example.json' with { type: 'json' };

const config = { model: 'mock', protocol: 'newapi_video', tasks_url: 'https://mock.invalid/video',
  status_url: 'https://mock.invalid/video/{task_id}', api_key: 'mock-secret', poll_interval_ms: 1 };

test('分镜契约保持一致，坏时轴、错序对白、无效帧和额外字段都在读图前返回错误', async () => {
  const { description, ...spec } = schema.properties.shot_spec;
  assert.deepEqual(spec, schemas.shot_spec);
  const node = new SeedanceNode(config, {}, {});
  for (const mutate of [
    x => x.shot_spec.action_sequence[1].start_sec++,
    x => x.shot_spec.action_sequence[0].dialogues.reverse(),
    x => x.shot_spec.action_sequence[0].performance_direction = '[D03]',
    x => x.reference_frames.first_frame = ' ',
    x => x.duration_seconds = 3,
    x => x.extra = true
  ]) {
    const bad = structuredClone(input);
    mutate(bad);
    assert.equal((await node.run(bad)).error.code, 'INVALID_INPUT');
  }
});

test('工作台与请求完全一致，连续镜头取紧邻下一镜首帧，保留机位修正和多句对白', async () => {
  const shots = ['A','B'].map(shot_id => ({
    shot_id, transition_to_next: 'continuous', video_spec: input.shot_spec,
    shot_spec: { scene_layout: '修正构图', camera_movement: '缓推', shot: {} },
    media: { keyframe: { reference_frames: { first_frame: shot_id + '.png' } } }
  }));
  const plan = await planVideos({ shots }, { durations: { A: 9 }, config });
  const a = plan.shots[0].input;
  assert.equal(a.shot_id, 'A');
  assert.equal(a.reference_frames.last_frame, 'B.png');
  assert.equal(plan.shots[1].input.reference_frames.last_frame, undefined);
  const payload = buildRequest(a, config);
  const ui = await readFile(new URL('../../storyboard_workflow_v1/ui/workbench.js', import.meta.url), 'utf8');
  assert.equal(payload.prompt, runInNewContext(ui + '\nseedancePromptPreview(spec,9)', { spec: a.shot_spec }));
  const { shot, scene_layout } = JSON.parse(payload.prompt);
  assert.equal(scene_layout, '修正构图');
  assert.equal(shot.action_sequence[0].dialogues.length, 2);
  assert.equal(shot.action_sequence[1].start_seconds, 6);
  assert.equal(input.shot_spec.action_sequence[1].start_sec, 4);
  assert.equal(payload.seconds, '9');
  assert.deepEqual(payload.metadata.content.map(c => c.role), ['first_frame','last_frame']);
  assert.equal(buildRequest({ ...a, prompt: ' 自定义 ' }, { model: 'mock' }).content[0].text, ' 自定义 ');
});

test('短镜头自动收敛，原时轴不变', () => {
  const x = structuredClone(input);
  x.shot_spec.action_sequence.pop();
  x.shot_spec.duration_sec = x.shot_spec.action_sequence[0].end_sec = 3;
  assert.ok(validateInput(x).valid);
  assert.equal(buildRequest(x, config).duration, 4);
  assert.equal(x.shot_spec.duration_sec, 3);
});

test('真实帧解码、模拟网关轮询重试、MP4 校验与落盘，提交仅一次', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'seedance-v2-'));
  t.after(() => rm(dir, { recursive:true, force:true }));
  const media = (...args) => execFileSync('ffmpeg', ['-v','error','-f','lavfi','-i','color=s=640x360:d=1',...args], { cwd:dir });
  media('-frames:v','1','first.png');
  media('-c:v','mpeg4','sample.mp4');
  const bytes = await readFile(join(dir,'sample.mp4'));
  const methods = [];
  let payload;
  const node = await createNode(config, { inputDir:dir, outputDir:dir, transport: async (url, opts) => {
    methods.push(opts.method);
    if (opts.method === 'POST') {
      payload = JSON.parse(opts.body);
      return { status:200, body:{ task_id:'abc' } };
    }
    if (methods.length === 2) return { status:503, body:{} };
    return { status:200, bytes };
  } });
  const result = await node.run(input);
  assert.equal(result.status, 'succeeded', JSON.stringify(result));
  assert.deepEqual(methods, ['POST','GET','GET']);
  assert.match(payload.content[1].image_url.url, /^data:image\/png;base64,/);
  assert.deepEqual(await readFile(result.video.file_path), bytes);
  const journal = await readFile(join(dir,'events.jsonl'),'utf8');
  assert.doesNotMatch(journal,/mock-secret|base64/);
  assert.match(journal,/scene_001_shot_001/);
});

test('401 鉴权失败只提交一次，工作台也能识别旧记录并隐藏网关原文', async () => {
  const { createClient } = await import('../seedance-node-v1/core.mjs');
  let count = 0;
  const client = createClient(config, async () => {
    count++;
    return { status:401, body:{ error:{ message:'Invalid token ' + config.api_key } } };
  });
  const node = new SeedanceNode(config, client, { prepareFrames: async refs => refs, record: async () => {} });
  const result = await node.run(input);
  assert.equal(count, 1);
  assert.equal(result.task_id, null);
  assert.match(result.error.message, /401/);
  assert.doesNotMatch(JSON.stringify(result), /mock-secret/);
  const ui = await readFile(new URL('../../storyboard_workflow_v1/ui/workbench.js', import.meta.url), 'utf8');
  const message = runInNewContext(ui + '\nseedanceErrorMessage(error)', {
    error: { ...result.error, message:'接口拒绝了生成请求' }
  });
  assert.match(message, /401.*SEEDANCE_API_KEY/);
  assert.doesNotMatch(message, /Invalid token/);
});
