import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { setTimeout } from 'node:timers/promises';
import { resolveSceneAtlas } from '../scene_atlas_node_v2/library/node.mjs';
import { previewKeyframe } from '../keyframe_node_v1/node.mjs';
import { buildArtAssetInput } from '../storyboard_workflow_v1/compat/script/node.mjs';
import { checkSceneViews } from '../shared/storyboard/opening-camera.mjs';
import {
  collectArtInput,
  collectAssets,
  collectScriptAssets,
  createArtAssets,
  planArtAssets,
  previewArtAssets,
} from './node.mjs';

const exec = promisify(execFile);

const exampleInput = JSON.parse(
  await readFile(new URL('./input.example.json', import.meta.url), 'utf8'),
);

const sampleAssetPlan = {
  characters: [
    {
      id: '诺亚',
      fixed_appearance: '8岁亚裔男孩，蓬松棕色短发，圆脸大眼睛，自然微笑；身穿浅蓝白细条纹短袖T恤、深蓝色背带短裤、白色短袜与白色帆布鞋。',
      side_and_back_details: '侧面见微翘前额刘海与背带金属扣；背面见后脑勺蓬松短发、深蓝背带在后背交叉固定，以及白色帆布鞋后跟。',
    },
    {
      id: 'Amy',
      fixed_appearance: '8岁女孩，齐肩黑色直发，左侧刘海别一枚红色小发卡，温和微笑；身穿米白针织开衫内搭白衬衫、浅灰格纹百褶裙、白色中筒袜与棕色圆头小皮鞋。',
      side_and_back_details: '右侧无发卡仅左侧有红色发卡；背面见齐肩黑直发顺垂至肩头、米白针织开衫平整后背、灰格纹百褶裙均匀褶皱与棕色小皮鞋后跟。',
    },
  ],
  props: [
    {
      id: 'cat_drawing',
      name: '猫画',
      fixed_appearance: '一张标准A4尺寸的白色素描画纸，纸面略带手绘纸纹理，边缘平整。',
      view_details: {
        front: '正面中央用彩色蜡笔画着一只圆脸、长胡须、大眼睛的可爱橘色小猫，线条童趣自然。',
        side: '90度侧面仅见极薄的白色画纸侧边轮廓，纸面平直无折痕。',
        back: '背面为完全干净的纯白素描纸背面纹理，无任何画作图案或透印。',
      },
    },
    {
      id: 'tape',
      name: '胶带',
      fixed_appearance: '一卷标准文具透明胶带，卷径约5厘米、宽约1.8厘米，半透明淡黄色胶带缠绕在米色纸质圆形卷芯上。',
      view_details: {
        front: '正面可见完整圆环形胶带外圈与中空米色纸芯，外圈有柔和塑料反光。',
        side: '90度侧面展示胶带约1.8厘米的宽度、多层半透明缠绕质感与整齐切口边缘。',
        back: '背面同样为对称圆环形淡黄半透明胶带与米色纸芯，保持一致的光泽与厚度。',
      },
    },
  ],
  locations: [],
};

function mockPlanner(...replies) {
  const calls = [];
  return {
    calls,
    async complete(req) {
      calls.push(req);
      assert.ok(replies.length, '意外的额外规划模型调用');
      const next = replies.shift();
      return typeof next === 'string' ? next : JSON.stringify(next);
    },
  };
}

test('art_input 收集：签发 ID、placement 与 visual_style', () => {
  const collected = collectArtInput(exampleInput);
  assert.equal(collected.source, 'art_input');
  assert.equal(collected.visual_style.label, '温暖绘本水彩电影感');
  assert.equal(collected.characters.length, 2);
  assert.equal(collected.locations[0].id, 'classroom');
  assert.equal(collected.props.length, 2);
  assert.ok(collected.props.every(p => p.placement === 'held_by_character'));
  assert.equal(collectAssets(exampleInput).source, 'art_input');
});

test('确定性收集：跨场去重人物/道具/场景、校验固定形象并提取 visual_style', () => {
  // 旧 script.scenes 路径：去掉 art_input 后回退
  const scriptOnly = structuredClone(exampleInput);
  delete scriptOnly.art_input;
  const collected = collectScriptAssets(scriptOnly);
  assert.equal(collected.visual_style.label, '温暖绘本水彩电影感');
  assert.equal(collected.characters.length, 2);
  assert.deepEqual(collected.characters[0].scene_ids, ['scene_001', 'scene_002']);
  assert.equal(collected.props.length, 2);
  assert.deepEqual(collected.props.map(p => ({ id: p.id, scenes: p.scene_ids })), [
    { id: 'cat_drawing', scenes: ['scene_001', 'scene_002'] },
    { id: 'tape', scenes: ['scene_002'] },
  ]);
  assert.equal(collected.locations.length, 1);
  assert.deepEqual(collected.locations[0].scene_ids, ['scene_001', 'scene_002']);

  const noStyleField = structuredClone(scriptOnly);
  delete noStyleField.visual_style;
  assert.equal(collectScriptAssets(noStyleField).visual_style.label, '温暖绘本水彩电影感');

  const mutatedChar = structuredClone(scriptOnly);
  mutatedChar.scenes[1].characters[0].appearance = '换了红色羽绒服';
  assert.throws(() => collectScriptAssets(mutatedChar), /外观与前场不一致.*固定唯一/);

  const legacyProps = structuredClone(scriptOnly);
  legacyProps.scenes[0].props = ['一张猫画'];
  legacyProps.scenes[1].props = ['一张猫画', '胶带'];
  const legacyCollected = collectScriptAssets(legacyProps);
  assert.equal(legacyCollected.props.length, 2);
  assert.deepEqual(legacyCollected.props[0].scene_ids, ['scene_001', 'scene_002']);
});

test('LLM 规划校验：遗漏人物自动反馈重试，规划输入不包含场景蓝图', async () => {
  const brokenPlan = structuredClone(sampleAssetPlan);
  brokenPlan.characters.pop();
  const planner = mockPlanner(brokenPlan, '```json\n' + JSON.stringify(sampleAssetPlan) + '\n```');

  const plan = await planArtAssets(exampleInput, planner);
  assert.equal(planner.calls.length, 2);
  assert.match(planner.calls[1].feedback, /遗漏/);
  assert.deepEqual(planner.calls[0].input.locations, []);
  assert.doesNotMatch(planner.calls[0].system, /spatial_blueprint|四宫格/);
  assert.deepEqual(plan.locations, []);
});

test('规划网关返回 length 时自动拆分，回填后的计划涵盖所有原始 ID', async () => {
  const calls = [];
  const events = [];
  const plan = await planArtAssets(exampleInput, {
    textApiKey: 'test-only',
    textModel: 'test-model',
    async fetchImpl(_url, options) {
      const body = JSON.parse(options.body);
      const input = JSON.parse(body.messages[1].content);
      calls.push({ input, messages: body.messages });
      if (calls.length === 1) {
        return Response.json({ choices: [{ finish_reason: 'length', message: { content: '{"characters": [{"id": "诺亚' } }] });
      }
      const reply = Object.fromEntries(['characters', 'props', 'locations'].map(field => [
        field, sampleAssetPlan[field].filter(asset => input[field].some(target => target.id === asset.id)),
      ]));
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(reply) } }] });
    },
    onProgress: event => events.push(event),
  });

  assert.equal(calls.length, 3);
  assert.ok(calls.slice(1).every(call => call.messages.length === 2));
  assert.match(events.find(event => event.type === 'art_plan_retry').issue, /finish_reason=length/);
  assert.deepEqual(plan.characters.map(asset => asset.id), ['诺亚', 'Amy']);
  assert.deepEqual(plan.props.map(asset => asset.id), ['cat_drawing', 'tape']);
  assert.deepEqual(plan.locations, []);
});

test('较大的计划分批生成，保留环境道具归属且不创建场景批次', async () => {
  const input = structuredClone(exampleInput);
  input.art_input.characters.push(
    { ...input.art_input.characters[0], id: 'char-3' },
    { ...input.art_input.characters[1], id: 'char-4' },
  );
  input.art_input.props.push({
    ...input.art_input.props[0], id: 'wall_art', name: '墙上的画', placement: 'in_scene', needs_reference_image: false,
  });
  const answer = structuredClone(sampleAssetPlan);
  answer.characters.push({ ...answer.characters[0], id: 'char-3' }, { ...answer.characters[1], id: 'char-4' });
  answer.props.push({ ...answer.props[0], id: 'wall_art', name: '墙上的画' });
  const calls = [];
  const plan = await planArtAssets(input, {
    textApiKey: 'test-only',
    textModel: 'test-model',
    async fetchImpl(_url, options) {
      const body = JSON.parse(options.body);
      const payload = JSON.parse(body.messages[1].content);
      calls.push(payload);
      assert.deepEqual(payload.locations, []);
      const reply = Object.fromEntries(['characters', 'props', 'locations'].map(field => [
        field, answer[field].filter(asset => payload[field].some(target => target.id === asset.id)),
      ]));
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(reply) } }] });
    },
  });

  assert.equal(calls.length, 3);
  assert.deepEqual(plan.characters.map(asset => asset.id), ['诺亚', 'Amy', 'char-3', 'char-4']);
  assert.equal(plan.props.find(prop => prop.id === 'wall_art').placement, 'in_scene');
  assert.equal(plan.locations.length, 0);
});

test('离线预览只计人物道具，忽略旧计划中的场景', () => {
  const stagePlanPreview = previewArtAssets(exampleInput);
  assert.equal(stagePlanPreview.stage, 'plan');
  assert.equal(stagePlanPreview.summary.planned_api_calls, 4);
  assert.equal(stagePlanPreview.summary.planned_output_images, 4);

  const seedreamPreview = previewArtAssets({ ...exampleInput,
    asset_plan: { ...sampleAssetPlan, locations: [{ id: 'classroom' }] } });
  assert.equal(seedreamPreview.stage, 'generate');
  assert.equal(seedreamPreview.characters[0].request.size, '2560x1440');
  assert.deepEqual(seedreamPreview.locations, []);
  assert.deepEqual(seedreamPreview.summary, stagePlanPreview.summary);

  // OpenAI 兼容模型（gpt-image-2）：默认 1536x864 且不带火山方舟私有字段
  const gptPreview = previewArtAssets(
    { ...exampleInput, asset_plan: sampleAssetPlan },
    { model: 'gpt-image-2' },
  );
  assert.equal(gptPreview.props[0].request.size, '1536x864');
  assert.equal(Object.hasOwn(gptPreview.props[0].request, 'watermark'), false);
  assert.equal(Object.hasOwn(gptPreview.props[0].request, 'sequential_image_generation'), false);
});

test('端到端运行只提交人物和道具三视图，透传图集供首帧使用', async () => {
  const workDir = await mkdtemp(join(tmpdir(), 'art-asset-e2e-'));
  try {
    const atlas = await resolveSceneAtlas([{ id: 'classroom', type: 'classroom' }]);
    const transparent = join(workDir, '_turnaround.png');
    await exec('ffmpeg', [
      '-nostdin', '-v', 'error', '-y', '-f', 'lavfi',
      '-i', 'color=c=black@0.0:s=400x226:d=1,format=rgba,drawbox=x=150:y=70:w=100:h=86:color=red:t=fill:replace=1',
      '-frames:v', '1', transparent,
    ]);
    const transparentB64 = (await readFile(transparent)).toString('base64');
    const requests = [];
    let active = 0;
    let peak = 0;
    const firstBatch = Promise.withResolvers();
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body);
      requests.push({ url, body });
      active++;
      peak = Math.max(peak, active);
      // 先等首批请求到齐，避免把并行测试时的文件系统延迟算进网络耗时。
      if (active === 3) firstBatch.resolve();
      await Promise.race([firstBatch.promise, setTimeout(3000, null, { ref: false })]);
      await setTimeout(30);
      active--;
      return new Response(
        JSON.stringify({ data: [{ b64_json: transparentB64 }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const artInput = buildArtAssetInput(exampleInput);
    const planner = mockPlanner(sampleAssetPlan);
    const result = await createArtAssets(artInput, {
      apiKey: 'test-key',
      model: 'gpt-image-2',
      apiUrl: 'https://newapi.yuaiweiwu.com/v1/images/generations',
      outputDir: workDir,
      fetchImpl,
      plannerModel: planner,
      sceneViewsByLocation: atlas.bindings,
    });

    assert.equal(result.status, 'succeeded');
    assert.equal(result.summary.total_api_calls, 4);
    assert.equal(result.summary.total_planned_images, 4);
    assert.equal(result.summary.succeeded_images, 4);
    assert.equal(requests.length, 4);
    assert.equal(peak, 3);
    assert.equal(requests.filter(request => request.body.prompt.includes('纯白不透明底')).length, 4);
    for (const asset of [...result.characters, ...result.props]) {
      const png = await readFile(asset.image);
      assert.equal(png[25], 2, 'RGB PNG 没有 alpha 通道');
      const { stdout } = await exec('ffmpeg', [
        '-nostdin', '-v', 'error', '-i', asset.image, '-vf', 'crop=1:1:0:0,format=rgb24',
        '-f', 'rawvideo', 'pipe:1',
      ], { encoding: 'buffer' });
      assert.deepEqual([...stdout], [255, 255, 255]);
    }
    assert.ok(requests.every(r => !Object.hasOwn(r.body, 'image') && r.body.size === '1536x864'));

    assert.deepEqual(result.locations, []);
    assert.deepEqual(result.downstream_bindings.scene_views_by_location, atlas.bindings);
    await assert.rejects(stat(join(workDir, 'locations')), { code: 'ENOENT' });

    // 验证所有清单与资产文件真实存在
    const charBindings = result.downstream_bindings.character_images;
    const propBindings = result.downstream_bindings.prop_images;
    assert.ok(Object.values(charBindings).every(v => v.id && Array.isArray(v.images) && v.images[0]));
    assert.ok(Object.values(propBindings).every(v => v.id && v.name && v.image));
    for (const filePath of [
      ...Object.values(charBindings).map(v => v.images[0]),
      ...Object.values(propBindings).map(v => v.image),
      ...result.downstream_bindings.scene_views_by_location.classroom.map(v => v.image),
      join(workDir, 'asset_plan.json'),
      join(workDir, 'art_assets.json'),
    ]) {
      const info = await stat(filePath);
      assert.ok(info.isFile() && info.size > 0, `文件应存在：${filePath}`);
    }

    const sceneViews = result.downstream_bindings.scene_views_by_location.classroom;
    assert.deepEqual(checkSceneViews(sceneViews), []);
    const keyframePreview = previewKeyframe({
      camera_base_image: sceneViews[0].image,
      visual_style: result.visual_style,
      character_images: result.downstream_bindings.character_images,
      prop_images: result.downstream_bindings.prop_images,
      storyboard_shot: {
        shot_id: 'S01-01',
        first_frame: {
          frame_layout: '诺亚站在教室右侧门内。',
          characters: [{ id: '诺亚', state: '手藏背后，朝门外张望。' }],
          props: [{ item: '猫画', appearance: '画着橘猫的白纸', state: '藏在诺亚背后。' }],
        },
        shot_spec: {
          camera_movement: '固定镜头',
          scene_layout: '教室门边',
          shot: {
            action_sequence: [{
              start_seconds: 0, end_seconds: 3, action: '诺亚喊 Amy',
              speaker: '', line: '', props: '猫画',
            }],
            continuity_locks: ['形象固定'],
            duration_seconds: 3,
            characters: [{ id: '诺亚', appearance: sampleAssetPlan.characters[0].fixed_appearance }],
          },
        },
      },
    });
    assert.ok(keyframePreview.image_bindings.length >= 2);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test('独立运行时旧场景计划、场景清单和旧开关均不能触发场景生图', async t => {
  const outputDir = await mkdtemp(join(tmpdir(), 'art-legacy-'));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  const calls = [];
  const result = await createArtAssets({
    ...exampleInput, scene_manifests: { classroom: {} },
    asset_plan: { ...sampleAssetPlan, locations: [{ id: 'classroom', spatial_blueprint: {} }] },
  }, {
    outputDir, skipSceneAssets: false,
    seedreamFn(_plan, settings, meta) {
      calls.push(meta.dirPrefix);
      return { status: 'succeeded', file_path: join(settings.outputDir, meta.basename + '.png') };
    },
  });
  assert.equal(result.status, 'succeeded');
  assert.deepEqual(calls.sort(), ['char-', 'char-', 'prop-', 'prop-']);
  assert.deepEqual(result.asset_plan.locations, []);
  assert.deepEqual(result.downstream_bindings.scene_views_by_location, {});
});

for (const interrupted of [false, true]) {
test(interrupted ? '美术中断时即使整批清单尚未生成，也能从检查点复用参考图' :
  '美术重试复用完成的规划和参考图，只重新提交缺失道具', async () => {
  const outputDir = await mkdtemp(join(tmpdir(), 'art-resume-test-'));
  const attempted = [];
  let failProp = true;
  const checkpoints = new Map();
  try {
    const plannerModel = mockPlanner(sampleAssetPlan);
    const config = {
      outputDir,
      resumePartial: true,
      ...(interrupted && { checkpoint: {
        read: key => checkpoints.get(key),
        write: (key, data) => checkpoints.set(key, structuredClone(data)),
      } }),
      plannerModel,
      async seedreamFn(_plan, settings, meta) {
        attempted.push(meta.basename);
        if (meta.basename === 'tape' && failProp) {
          return { status: 'unknown', stage: 'submit', issue: 'HTTP 504' };
        }
        const file_path = join(settings.outputDir, meta.basename + '.png');
        await writeFile(file_path, 'mock image');
        return { status: 'succeeded', file_path };
      },
    };
    const first = await createArtAssets(exampleInput, config);
    assert.equal(first.status, 'partial');
    assert.equal(first.summary.total_api_calls, 4);
    if (interrupted) await rm(join(outputDir, 'art_assets.json'));
    attempted.length = 0;
    failProp = false;
    const retry = await createArtAssets(exampleInput, config);
    assert.equal(retry.status, 'succeeded');
    assert.equal(plannerModel.calls.length, 1);
    assert.deepEqual(attempted, ['tape']);
    assert.equal(retry.summary.total_api_calls, 1);
    assert.equal(retry.summary.reused_images, 3);
    assert.equal(retry.summary.succeeded_images, 4);
    assert.deepEqual(retry.downstream_bindings.character_images, first.downstream_bindings.character_images);
  } finally {
    await rm(outputDir, { recursive: true, force: true });
  }
});
}

const scriptV2 = JSON.parse(await readFile(new URL('../script_node_v2/examples/result/script.json', import.meta.url)));
const artV2 = JSON.parse(await readFile(new URL('../script_node_v2/examples/result/delivery_packages/art_input.json', import.meta.url)));

test('剧本 V2 母版、交付包、程序返回值预览一致，拒绝重复 ID', () => {
  const preview = previewArtAssets(artV2);
  for (const input of [scriptV2, { art_input: artV2 }, { script: scriptV2, packages: { art_input: artV2 } }]) {
    assert.deepEqual(previewArtAssets(input), preview);
  }
  assert.equal(preview.summary.planned_output_images, 3);
  const input = structuredClone(artV2);
  Object.assign(input.characters[0], { role: '班长', age: 10, gender: '男' });
  const payload = JSON.parse(previewArtAssets(input).planner_messages[1].content);
  assert.deepEqual(payload.characters, input.characters.map((c,i)=>i===0 ? {...c,gender:'male'} : c));
  assert.equal(input.characters[0].gender,'男');
  assert.deepEqual(payload.props, input.props);
  assert.equal(payload.visual_style.style_id, input.visual_style.style_id);
  assert.ok(!('locations' in payload));
  input.props.push(input.props[0]);
  assert.throws(() => previewArtAssets(input), /重复 ID/);
});

test('剧本 V2 到首帧，直接读取落盘清单，只绑定镜内人物和道具', async t => {
  const outputDir = await mkdtemp(join(tmpdir(), 'script-art-'));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  const plannerModel = mockPlanner({
    characters: artV2.characters.map(({ id }) => ({
      id, fixed_appearance: id + ' 穿白衬衫', side_and_back_details: '短发，后领平整',
    })),
    props: artV2.props.map(({ id, name }) => ({
      id, name, fixed_appearance: '蓝色硬壳本', view_details: { front: '蓝色封皮', side: '纸边', back: '纯蓝封底' },
    })),
  });
  const prompts = [];
  const { stdout } = await exec('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=white:s=640x360,drawbox=x=250:y=100:w=100:h=150:color=blue:t=fill',
    '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', '-'], { encoding: 'buffer' });
  const result = await createArtAssets(scriptV2, {
    outputDir, plannerModel, apiKey: 'test-key', model: 'gpt-image-2',
    async fetchImpl(url, init) {
      prompts.push(JSON.parse(init.body).prompt);
      return Response.json({ data: [{ b64_json: stdout.toString('base64') }] });
    },
  });
  assert.equal(result.status, 'succeeded', JSON.stringify(result.characters.map(c => c.issue)));
  assert.equal(prompts.filter(p => p.includes('Character Turnaround')).length, 2);
  assert.equal(prompts.filter(p => p.includes('Prop Turnaround')).length, 1);
  const art_assets = JSON.parse(await readFile(join(outputDir, 'art_assets.json')));
  for (const asset of [...art_assets.characters, ...art_assets.props]) {
    assert.ok((await stat(asset.image)).size > 0);
  }
  const input = {
    art_assets,
    camera_setup: { status: 'succeeded', shot_id: 's01', camera_base_image: 'room.png' },
    storyboard_shot: { shot_id: 's01', first_frame: {
      content: 'Mike 在桌旁看项目记录本。',
      characters: [{ name: 'mike', position: '画面左侧', pose: '低头看桌上' }],
      props: [{ item: '项目记录本', state: '平放在桌面上' }],
    } },
  };
  const frame = previewKeyframe(input);
  assert.deepEqual(frame.image_bindings.map(r => r.id), [undefined, 'mike', 'project_notebook']);
  assert.equal(frame.image_bindings[2].appearance, '蓝色硬壳本');
  assert.throws(() => previewKeyframe({ ...input, art_assets: { ...art_assets, status: 'partial' } }), /成功交付/);
});
