// 直接运行测试文件时不把测试夹具的失败写进各节点 agent.md（node --test 也会设置该变量）。
process.env.NODE_TEST_CONTEXT ??= '1';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { LocalRuntime } from '../seedance生成节点/seedance-node-v1/runtime-node.mjs';
import { buildRequest, validateInput } from '../seedance生成节点/seedance-node-v1/core.mjs';
import { planFromSheet } from '../seedance生成节点/seedance-node-v1/sequence.mjs';
import { mock } from 'node:test';
import { Agent } from 'undici';
import { createKeyframe, previewKeyframe, compileKeyframePrompt } from './node.mjs';
import { prepareKeyframe } from './prompt.mjs';

const input = JSON.parse(await readFile(new URL('./input.example.json', import.meta.url), 'utf8'));
const rules = JSON.parse(await readFile(new URL('./system_prompt.json', import.meta.url), 'utf8'));

// 直连契约字段（可不依赖 storyboard_shot）
const flat = {
  camera_base_image: 'https://assets.example.test/scene.png',
  visual_style: input.art_assets.visual_style,
  character_images: {
    boy_brown: {
      id: 'boy_brown',
      appearance: '棕色短发男孩，深绿色运动衫',
      images: ['https://assets.example.test/front.png', 'https://assets.example.test/side.png'],
    },
  },
  shot_id: 'relay-01',
  first_frame: structuredClone(input.storyboard_shot.first_frame),
};

assert.throws(() => prepareKeyframe({ ...flat, camera_base_image: undefined, scene_image: 'x.png' }), /camera_base_image/);
assert.throws(() => prepareKeyframe({
  ...flat,
  first_frame: { ...flat.first_frame, scene_layout: flat.first_frame.frame_layout },
}), /frame_layout/);

const preview = previewKeyframe(flat);
const expectedKeys = ['purpose', 'reference_roles', 'content', 'characters', 'props'];
const frame = flat.first_frame;
const actorPlacement = {
  character_id: 'boy_brown', anchor_id: null,
  pose: '上身前倾', position: '画面左侧跑道上', occlusion: '',
};
const written = { placements: [actorPlacement], missing: [] };
const reply = value => Response.json({ choices: [{ message: { content: JSON.stringify(value) } }] });
const png = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=blue:s=640x360',
  '-frames:v', '1', '-c:v', 'png', '-f', 'image2pipe', '-']).toString('base64');
const tooSmall = 'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAACXBIWXMAAAABAAAAAQBPJcTWAAAAGUlEQVR4nGNkYPjPQApgIUn1qIZRDUNKAwBsIAE94xryDgAAAABJRU5ErkJggg==';
const outputDir = await mkdtemp(join(tmpdir(), 'keyframe-v2-'));
try {
  let calls = [];
  let placementDispatcher;
  const config = {
    outputDir,
    textApiUrl: 'https://writer.example.test/v1/chat/completions',
    apiUrl: 'https://image.example.test/v1/images/generations',
    textModel: 'offline-writer',
    textApiKey: 'writer-test',
    apiKey: 'image-test',
    fetchImpl: async (url, options) => {
      const body = JSON.parse(options.body);
      calls.push(url);
      if (url.includes('writer.example.test')) {
        assert.ok(options.dispatcher instanceof Agent);
        placementDispatcher = options.dispatcher;
        assert.equal(options.headers.Authorization, 'Bearer writer-test');
        const expectedMessages = structuredClone(preview.writer_messages);
        expectedMessages[1].content[0].image_url.url = flat.camera_base_image;
        assert.deepEqual(body.messages, expectedMessages);
        assert.equal(body.messages[0].role, 'system');
        for (const instruction of [rules.role, rules.image_rules, ...rules.writing_rules]) {
          assert.ok(body.messages[0].content.includes(instruction));
        }
        const ctx = JSON.parse(body.messages[1].content[1].text);
        assert.equal(ctx.frame_layout, frame.frame_layout);
        assert.equal(ctx.characters[0].required, true);
        assert.equal(calls.length, 1);
        return reply(written);
      }
      assert.equal(options.dispatcher, placementDispatcher);
      assert.equal(options.headers.Authorization, 'Bearer image-test');
      const fields = JSON.parse(body.prompt);
      assert.deepEqual(Object.keys(fields), expectedKeys);
      assert.equal(fields.purpose, '视频静帧画面');
      assert.match(fields.reference_roles[0].use, /画风锁定/);
      assert.doesNotMatch(fields.reference_roles[0].use, /camera_base_image|visual_style|frame_layout/);
      assert.deepEqual(fields.reference_roles.map(r => r.image_number), [1, 2, 3]);
      assert.deepEqual(fields.reference_roles.map(r => r.subject), ['已架好机位的无人空场地底图', 'boy_brown', 'boy_brown']);
      assert.deepEqual(fields.characters, [{ name: 'boy_brown', pose: actorPlacement.pose, position: actorPlacement.position }]);
      assert.doesNotMatch(fields.content, /跨栏在同一道/);
      assert.deepEqual(fields.props, frame.props);
      assert.deepEqual(body.image, [flat.camera_base_image, ...flat.character_images.boy_brown.images]);
      assert.equal(calls.length, 2);
      return Response.json({ data: [{ b64_json: png }] });
    },
  };

  // 分镜 V2 六镜回放，模拟视觉摆位，核对最终生图协议。
  const replay = JSON.parse(await readFile(new URL('../storyboard_node_v2/examples/replay/storyboard.json', import.meta.url)));
  for (const shot of replay.shots) {
    const source = shot.first_frame;
    const fields = await compileKeyframePrompt({
      storyboard_shot: shot,
      camera_setup: { status: 'succeeded', shot_id: shot.shot_id, camera_base_image: flat.camera_base_image },
      art_assets: { status: 'succeeded', visual_style: flat.visual_style,
        props: [{ id: 'project_plan', name: '项目计划表', fixed_appearance: '白纸，蓝色表格线' }],
        downstream_bindings: {
        character_images: Object.fromEntries(shot.shot_spec.characters.map(({ id }) =>
          [id, { images: ['https://assets.example.test/' + id + '.png'] }])),
        prop_images: {},
      } },
    }, { ...config, fetchImpl: async (_, options) => {
      const ctx = JSON.parse(JSON.parse(options.body).messages[1].content[1].text);
      assert.equal(ctx.frame_layout, source.content);
      return reply({ placements: source.characters.map(c => ({
        ...actorPlacement, character_id: c.name, position: c.position,
      })), missing: [] });
    } });
    assert.deepEqual(Object.keys(fields), expectedKeys);
    assert.ok(fields.content.includes(source.content));
    assert.deepEqual(fields.characters, source.characters);
    assert.deepEqual(fields.props, source.props.map(({ item, state }) => ({
      item, appearance: item === '项目计划表' ? '白纸，蓝色表格线' : '', state,
    })));
    assert.ok(source.props.every(p => !Object.hasOwn(p, 'appearance')));
    assert.deepEqual(fields.reference_roles.slice(1).map(r => [r.image_number, r.subject]),
      source.characters.map((c, i) => [i + 2, c.name]));
  }

  // GPT Image 2 请求 16:9
  const openaiPreview = previewKeyframe(flat, { model: 'gpt-image-2' });
  assert.equal(openaiPreview.request.size, '1536x864');

  const sunburst = await createKeyframe(flat, {
    ...config,
    model: 'gpt-image-2.6-sunburst',
    apiUrl: 'https://api.openai.com/v1/images/generations',
    fetchImpl: async (url, options) => {
      if (url === config.textApiUrl) return reply(written);
      if (url.startsWith('https://assets.example.test/')) return new Response(Buffer.from(png, 'base64'));
      assert.equal(url, 'https://api.openai.com/v1/images/edits');
      assert.equal(options.body.get('model'), 'gpt-image-2.6-sunburst');
      assert.equal(options.body.get('size'), '1536x864');
      assert.equal(options.body.getAll('image[]').length, 3);
      return Response.json({ data: [{ b64_json: png }] });
    },
  });
  assert.equal(sunburst.status, 'succeeded', sunburst.issue);

  const timeout = mock.method(AbortSignal, 'timeout');
  let result;
  try {
    result = await createKeyframe(flat, config);
    assert.deepEqual(timeout.mock.calls.map(call => call.arguments), [[600_000], [600_000]]);
  } finally {
    timeout.mock.restore();
  }
  assert.equal(result.status, 'succeeded', result.issue);
  assert.equal(calls.length, 2);
  assert.equal(result.first_frame_image, result.first_frame.file_path);
  assert.equal((await readFile(result.first_frame_image)).toString('base64'), png);
  assert.match(result.prompt_fields.content, /1 人.*boy_brown/);
  assert.deepEqual(result.placement_plan, { status: 'ready', ...written });

  // 直接接三个上游包。真实文件解码、Seedance 校验、组包，离线模拟两次模型返回。
  const bundle = structuredClone(input);
  bundle.camera_setup.camera_base_image = flat.camera_base_image;
  bundle.art_assets.downstream_bindings.character_images = flat.character_images;
  assert.deepEqual(previewKeyframe(bundle), preview);
  const reframed = previewKeyframe({ ...bundle, camera_setup: { ...bundle.camera_setup,
    framing: { frame_layout: '近景', character_states: { boy_brown: '双脚着地' } } } });
  const context = JSON.parse(reframed.writer_messages[1].content[1].text);
  assert.equal(context.frame_layout, '近景');
  assert.equal(context.characters[0].state, '双脚着地');
  assert.doesNotMatch(JSON.stringify(reframed), /棕发男孩跨过跨栏/);
  calls = [];
  const delivered = await createKeyframe(bundle, config);
  assert.equal(delivered.status, 'succeeded', delivered.issue);
  assert.deepEqual(delivered.reference_frames, { first_frame: delivered.first_frame_image });
  assert.notEqual(delivered.first_frame_image, result.first_frame_image);
  const { shot_id, shot_spec } = bundle.storyboard_shot;
  const handoff = { shot_spec, reference_frames: delivered.reference_frames };
  assert.equal(validateInput(handoff).valid, true);
  const runtime = new LocalRuntime({ outputDir, inputDir: outputDir, config: JSON.parse(await readFile(
    new URL('../seedance生成节点/seedance-node-v1/config.newapi.example.json', import.meta.url), 'utf8')) });
  const prepared = await runtime.prepareFrames(handoff.reference_frames);
  const request = buildRequest(handoff, { model: 'offline' }, prepared);
  assert.equal(request.content[1].role, 'first_frame');
  assert.equal(request.content[1].image_url.url, 'data:image/png;base64,' + png);
  const planFor = async keyframe => (await planFromSheet({ shots: [{ shot_id, shot_spec, media: { keyframe } }] }, {}, outputDir)).shots[0];
  const current = { ...delivered, first_frame_image: 'stale.png', first_frame: { file_path: 'stale.png' } };
  assert.deepEqual((await planFor(current)).input, handoff);
  assert.equal((await planFor({ ...current, status: 'failed' })).blocked, true);
  assert.equal((await planFor({ ...current, shot_id: 'other' })).blocked, true);
  assert.equal((await planFor({ ...current, reference_frames: null })).blocked, true);
  for (const invalid of [
    { ...bundle, camera_setup: { ...bundle.camera_setup, shot_id: 'other' } },
    { ...bundle, art_assets: { ...bundle.art_assets, status: 'failed' } },
    { ...bundle, camera_base_image: 'wrong.png' },
    { ...bundle, storyboard_shot: { ...bundle.storyboard_shot, shot_spec: { shot: { characters: [] } } } },
    { ...flat, character_images: { boy_brown: { id: 'wrong', image: 'wrong.png' } } },
  ]) {
    const bad = await createKeyframe(invalid, config);
    assert.equal(bad.status, 'invalid_input');
    assert.equal(bad.reference_frames, null);
  }
  assert.equal(calls.length, 2);
  const small = await createKeyframe(bundle, { ...config, fetchImpl: async url =>
    url === config.textApiUrl ? reply(written) : Response.json({ data: [{ b64_json: tooSmall }] }) });
  assert.equal(small.status, 'failed');
  assert.equal(small.stage, 'delivery');
  assert.equal(small.reference_frames, null);
  assert.equal(small.first_frame_image, null);
  assert.equal((await readFile(small.candidate_image)).toString('base64'), tooSmall);
  const sideways=await createKeyframe(bundle,{...config,aspectRatio:'9:16',fetchImpl:async url=>
    url===config.textApiUrl?reply(written):Response.json({data:[{b64_json:png}]})});
  assert.equal(sideways.stage,'delivery');
  assert.equal(sideways.status,'failed');
  assert.match(sideways.issue,/640x360.*9:16/);
  assert.equal(sideways.reference_frames,null);
  assert.equal((await readFile(sideways.candidate_image)).toString('base64'),png);

  // 支持 markdown 代码块包裹，以及校验失败后自动带反馈重试修复
  let retryStep = 0;
  const retried = await compileKeyframePrompt(flat, {
    ...config,
    fetchImpl: async () => {
      retryStep++;
      if (retryStep === 1) return reply({ ...written, placements: [] });
      return Response.json({
        choices: [{ message: { content: '```json\n' + JSON.stringify(written) + '\n```' } }],
      });
    },
  });
  assert.equal(retryStep, 2);
  assert.equal(retried.characters[0].name, 'boy_brown');

  for (const invalid of [
    { ...written, placements: [] },
    { placements: null, missing: [] },
    { ...written, placements: [{ ...actorPlacement, character_id: 'unknown' }] },
    { ...written, placements: [{ ...actorPlacement, anchor_id: 'nonexistent' }] },
  ]) {
    calls = [];
    const bad = await createKeyframe(flat, {
      ...config,
      maxTextAttempts: 1,
      fetchImpl: async url => {
        calls.push(url);
        return reply(invalid);
      },
    });
    assert.equal(bad.stage, 'placement');
    assert.deepEqual(calls, [config.textApiUrl]);
  }

  const offscreen = {
    ...flat,
    placement_context: {
      characters: [{ id: 'boy_brown', anchor_id: 'bench' }],
      anchors: [{ id: 'bench', label: '长椅', visible: false }],
    },
  };
  calls = [];
  const cropped = await createKeyframe(offscreen, {
    ...config,
    fetchImpl: async url => { calls.push(url); throw new Error('不应请求网关'); },
  });
  assert.equal(cropped.status, 'needs_reframe');
  assert.deepEqual(cropped.placement_plan.missing, [{
    character_id: 'boy_brown', reason: '长椅在当前裁图外', anchor_id: 'bench', reason_code: 'out_of_frame',
  }]);
  assert.deepEqual(calls, []);

  const noRoom = await createKeyframe(flat, {
    ...config,
    fetchImpl: async url => {
      calls.push(url);
      return reply({ placements: [], missing: [{ character_id: 'boy_brown', reason: '跑道被裁掉' }] });
    },
  });
  assert.equal(noRoom.status, 'needs_reframe');
  assert.deepEqual(calls, [config.textApiUrl]);

  calls = [];
  const wrongSize = await createKeyframe(flat, {
    ...config,
    aspectRatio:'16:9',
    size: '1536x864',
    verifySize: true,
    fetchImpl: async (url, options) => {
      calls.push(url);
      if (url === config.textApiUrl) {
        if (calls.length === 1) throw new DOMException('request timeout', 'TimeoutError');
        return reply(written);
      }
      assert.equal(JSON.parse(options.body).size, '1536x864');
      return Response.json({ data: [{ b64_json: png }] });
    },
  });
  assert.equal(wrongSize.status, 'succeeded');
  assert.equal(wrongSize.image_size, '640x360');
  assert.equal((await readFile(wrongSize.first_frame_image)).toString('base64'), png);
  assert.deepEqual(calls, [config.textApiUrl, config.textApiUrl, config.apiUrl]);

  let visionCalls = 0;
  const reference = 'https://assets.example.test/previous.png';
  const continuation = await createKeyframe({
    ...flat,
    edit_reference: {
      mode: 'edit', image: reference, continuous: true,
      characters: [{ name: 'boy_brown' }, { name: 'other' }], props: [{ item: '你好贴纸' }],
    },
    placement_on_timeout: written,
  }, {
    ...config,
    fetchImpl: async (url, options) => {
      const request = JSON.parse(options.body);
      if (url === config.textApiUrl) {
        visionCalls++;
        assert.equal(request.messages[1].content[0].image_url.url, flat.camera_base_image);
        throw new DOMException('request timeout', 'TimeoutError');
      }
      assert.equal(request.image[0], reference);
      assert.equal(request.image[1], flat.camera_base_image);
      const fields = JSON.parse(request.prompt);
      assert.match(fields.content, /移除已经出画的主体：other。/);
      assert.match(fields.reference_roles[0].use, /小字贴必须沿用其有无/);
      return Response.json({ data: [{ b64_json: png }] });
    },
  });
  assert.equal(visionCalls, 2);
  assert.equal(continuation.status, 'succeeded', continuation.issue);
  assert.equal(continuation.placement_plan.source, 'reviewed_timeout_fallback');

  for (const variant of ['D1','D2']) {
    let requests=0;
    const dualResult=await createKeyframe({
      ...flat,
      edit_reference:{mode:'reference',image:reference,continuous:true,
        dual:{variant,previous_actions:[{action:'原地转身'}]}},
    },{
      ...config,fetchImpl:async (url,options)=>{
        const body=JSON.parse(options.body);
        if(url===config.textApiUrl){
          requests++;
          const [base,prior,story]=body.messages[1].content;
          assert.equal(base.image_url.url,flat.camera_base_image);
          assert.equal(prior.image_url.url,reference);
          assert.match(story.text,/原地转身/);
          return reply({placements:[{...actorPlacement,previous_position:'跑道边',movement:'站定',relative_position:'栏杆左侧',
            ...(variant==='D2' && {bbox:[100,150,300,950],head_center:requests===1?[610,880]:[200,220]})}],
            missing:[],conflicts:[],continuity_locks:['跑道边缘不变']});
        }
        const prompt=JSON.parse(body.prompt);
        assert.match(prompt.content,/跑道边缘不变/);
        assert.match(prompt.content,/栏杆左侧/);
        assert.deepEqual(body.image.slice(0,2),[flat.camera_base_image,reference]);
        assert.equal(body.image.length,variant==='D2'?5:4);
        if(variant==='D2'){
          assert.match(body.image.at(-1),/^data:image\/png/);
          assert.equal(prompt.reference_roles.at(-1).role,'layout');
          assert.match(prompt.content,/100,150,300,950/);
        }
        return Response.json({data:[{b64_json:png}]});
      },
    });
    assert.equal(dualResult.status,'succeeded',dualResult.issue);
    assert.equal(requests,variant==='D2'?2:1);
    assert.equal(Boolean(dualResult.placement_plan.layout_image),variant==='D2');
  }

  const cropEdit = await createKeyframe({
    ...flat,
    edit_reference: {mode:'edit', image:reference, continuous:true, route_c:true, instructions:'老师走到蓝门右侧'},
  }, {
    ...config,
    fetchImpl: async (url, options) => {
      const request = JSON.parse(options.body);
      if (url === config.textApiUrl) {
        assert.equal(request.messages[1].content[0].image_url.url, reference);
        assert.match(request.messages[0].content, /已有人物/);
        assert.match(request.messages[1].content[1].text, /蓝门右侧/);
        return Response.json({choices:[{message:{content: JSON.stringify(written)}}]});
      }
      assert.equal(request.image[0], reference);
      assert.equal(request.image[1], flat.camera_base_image);
      assert.match(JSON.parse(request.prompt).content, /老师走到蓝门右侧/);
      return Response.json({data:[{b64_json:png}]});
    },
  });
  assert.equal(cropEdit.status,'succeeded',cropEdit.issue);

  const anchored = await compileKeyframePrompt({
    ...flat,
    placement_context: {
      characters: [{ id: 'boy_brown', anchor_id: 'bench' }],
      anchors: [{ id: 'bench', label: '长椅', visible: true, center: [0.3, 0.6] }],
    },
  }, {
    ...config,
    fetchImpl: async () => { throw new DOMException('request timeout', 'TimeoutError'); },
  });
  assert.match(anchored.characters[0].position, /距画面左侧约 30%/);

  const editInstructions = '加入一个 z_extra，并把两位乘客换成相同外貌';
  const priorShot = 'https://assets.example.test/previous-shot.png';
  const repairedIdentity = await createKeyframe({
    ...flat,
    edit_reference: { mode: 'repair', image: reference, instructions: editInstructions },
    continuity_reference: { shot_id: 'previous-shot', image: priorShot },
    character_images: { ...flat.character_images, traveler: 'https://assets.example.test/traveler.png' },
    placement_context: {
      characters: [{ id: 'traveler', state: '坐在右边原位', anchor_id: 'right_chair', required: true }],
      anchors: [{ id: 'right_chair', label: '右侧座椅', center: [0.71, 0.68], visible: true, exclusive: true }],
    },
  }, {
    ...config,
    fetchImpl: async (url, options) => {
      const body = JSON.parse(options.body);
      if (url === config.textApiUrl) {
        const context = JSON.parse(body.messages[1].content[1].text);
        assert.equal(context.edit_instructions, editInstructions);
        return reply({ missing: [], placements: [...written.placements, {
          character_id: 'traveler', anchor_id: 'right_chair', pose: '坐着', position: '原有座位', occlusion: '',
        }] });
      }
      assert.equal(body.image[4], 'https://assets.example.test/traveler.png');
      assert.equal(body.image.at(-1), priorShot);
      const fields = JSON.parse(body.prompt);
      assert.match(fields.content, /traveler 对应 图5/);
      assert.match(fields.reference_roles.at(-1).use, /连续场景的状态基准/);
      assert.doesNotMatch(fields.content, /z_extra|相同外貌/);
      assert.match(fields.characters.find(person => person.name === 'traveler').position, /71%/);
      return Response.json({ data: [{ b64_json: png }] });
    },
  });
  assert.equal(repairedIdentity.status, 'succeeded', repairedIdentity.issue);

  let reviewCalls = 0;
  const checked = await createKeyframe({
    ...flat,
    placement_context: { props: [
      { item: '借阅卡', appearance: '橙色纸卡', state: '平放在长椅旁的桌上' },
      { item: '帆布袋', appearance: '浅色帆布袋', state: '挂在画幅外的门边' },
    ] },
  }, {
    ...config, reviewImage: true,
    fetchImpl: async (url, options) => {
      const body = JSON.parse(options.body);
      if (url === config.apiUrl) {
        const props = JSON.parse(body.prompt).props;
        assert.ok(props.some(prop => prop.item === '借阅卡'));
        assert.ok(!props.some(prop => prop.item === '帆布袋'));
        return Response.json({ data: [{ b64_json: png }] });
      }
      reviewCalls++;
      assert.equal(reviewCalls, 1);
      return reply({ ...written, prop_visibility: [
        { item: '借阅卡', visible: true }, { item: '帆布袋', visible: false },
      ] });
    },
  });
  assert.equal(checked.status, 'succeeded');
  assert.equal(reviewCalls, 1);
  assert.equal((await readFile(checked.first_frame_image)).toString('base64'), png);

  const empty = {
    camera_base_image: flat.camera_base_image,
    visual_style: flat.visual_style,
    character_images: {},
    first_frame: { frame_layout: '', characters: [], props: [] },
  };
  const emptyFields = await compileKeyframePrompt(empty, {
    ...config,
    fetchImpl: async () => assert.fail('空镜无需视觉摆位'),
  });
  assert.equal(emptyFields.reference_roles.length, 1);
  assert.deepEqual(emptyFields.characters, []);
  assert.deepEqual(emptyFields.props, []);

  // storyboard_shot 包装仍可用
  const wrapped = await compileKeyframePrompt({
    camera_base_image: flat.camera_base_image,
    visual_style: flat.visual_style,
    character_images: { boy_brown: flat.character_images.boy_brown.images },
    storyboard_shot: input.storyboard_shot,
  }, {
    ...config,
    fetchImpl: async () => reply(written),
  });
  assert.equal(wrapped.characters[0].name, 'boy_brown');
} finally {
  await rm(outputDir, { recursive: true, force: true });
}

console.log('通过：底图发给视觉模型、摆位校验、五字段生图、空镜与包装输入。');
