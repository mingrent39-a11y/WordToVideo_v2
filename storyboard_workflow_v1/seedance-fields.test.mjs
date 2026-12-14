// 直接运行测试文件时不把测试夹具的失败写进各节点 agent.md（node --test 也会设置该变量）。
process.env.NODE_TEST_CONTEXT ??= '1';
import { orderedClips } from './final-video.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { buildRequest } from '../seedance生成节点/seedance-node-v1/core.mjs';
import { planFromSheet } from '../seedance生成节点/seedance-node-v1/sequence.mjs';

// 纯内存 UI 与请求组装测试，不启动 HTTP 服务、不调用模型。
const source = await readFile(new URL('./ui/workbench.js', import.meta.url), 'utf8');
const escapeHtml = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const clone = value => JSON.parse(JSON.stringify(value));
const shotSpec = {
  scene_layout: '教室', camera_movement: '固定机位',
  shot: { duration_seconds: 8, characters: [{ id: 'a', appearance: '红衣男孩' }],
    action_sequence: [{ start_seconds: 0, end_seconds: 8, action: '举手', speaker: '', line: '', props: '' }],
    continuity_locks: ['人物不变'] },
};

async function harness(prompts = {}, stages = []) {
  const nodes = new Map(), handlers = {}, calls = [], rawEditors = [];
  const node = id => {
    if (!nodes.has(id)) nodes.set(id, {
      id, dataset: {}, style: {}, innerHTML: '', disabled: false, hidden: false, children: [],
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
      querySelector: selector => node(id + ':' + selector), querySelectorAll: () => [],
      append(...children) { this.children.push(...children); }, before() {},
      setAttribute() {}, getAttribute() { return null; }, focus() {},
      addEventListener(type,callback) { this['on' + type] = callback; },
      click() { if (!this.disabled) this.onclick?.({ detail:0 }); },
      contains: element => element.owner === id,
    });
    return nodes.get(id);
  };
  const document = {
    getElementById: node, createElement: tag => node('created-' + tag + '-' + nodes.size),
    querySelector: node, querySelectorAll: selector => selector === '[data-seedance-prompt]' ? rawEditors : [],
    addEventListener(type, callback) { (handlers[type] ||= []).push(callback); }, activeElement: null,
  };
  const storage = { getItem() { return null; }, setItem() {} };
  const context = { document, localStorage: storage, sessionStorage: storage, window: {}, console };
  const createWorkbench = runInNewContext(source + '\ncreateWorkbench;', context);
  const state = {
    activeView: 'seedance', session: { session_id: 'outline-fields01' },
    latestTurn: { stage: 'confirmed', turn_number: 1, draft_outline: {} }, nodeErrors: {},
    storyboardResult: { storyboard_sheet: { scenes: [], shots: ['S01-01', 'S01-02'].map(shot_id => ({
      shot_id, shot_spec: clone(shotSpec), duration_seconds: 8, transition_to_next: 'cut',
    })) } },
    keyframeResult: { results: ['S01-01', 'S01-02'].map(shot_id => ({
      shot_id, status: 'succeeded', first_frame: { file_path: shot_id + '.png' },
    })) },
  };
  const saved = { ...prompts }, durations = {};
  let failSave = false;
  const batches = [];
  const wb = createWorkbench({ state, stages, selectView() {}, stageInput() {}, runKeyframeShot() {}, runKeyframeShots() {},
    runSeedanceShot() {}, runSeedanceShots(ids, options) { batches.push({ ids:[...ids], stay:options?.stay }); }, mediaUrl: path => path, escapeHtml,
    async requestJson(path, options = {}) {
      const body = options.body ? JSON.parse(options.body) : null;
      calls.push({ path, body });
      if (path === '/api/node/cut') return { file_path: 'final.mp4' };
      if (path === '/api/node/seedance/prompt') {
        if (failSave) throw new Error('模拟磁盘写入失败');
        if (body.prompt === null) delete saved[body.shot_id];
        else saved[body.shot_id] = body.prompt;
      }
      if (path === '/api/node/seedance/duration') durations[body.shot_id] = body.duration_seconds;
      return { prompts: { ...saved }, durations: { ...durations }, duration_limits: { min: 4, max: 15 } };
    },
  });
  wb.open('seedance');
  await new Promise(resolve => setTimeout(resolve, 0));
  const tick = () => new Promise(resolve => setTimeout(resolve, 0));
  const click = async (attribute, id, extra = {}) => {
    document.activeElement = null;
    const target = { disabled: false, dataset: { [attribute]: id, ...extra } };
    const selector = '[data-' + attribute.replace(/[A-Z]/g, char => '-' + char.toLowerCase()) + ']';
    for (const callback of handlers.click) callback({ target: { closest: candidate => candidate === selector ? target : null } });
    await tick();
  };
  const input = (shotId, path, value, kind = 'string') => {
    const editor = { value, tagName: kind === 'boolean' ? 'SELECT' : 'INPUT', owner: 'seedancePromptFields',
      dataset: { videoField: shotId, videoFieldPath: JSON.stringify(path), videoFieldType: kind } };
    document.activeElement = editor;
    for (const callback of handlers[kind === 'boolean' ? 'change' : 'input']) {
      callback({ target: { closest: selector => selector === '[data-video-field]' ? editor : null } });
    }
    return editor;
  };
  const changeDuration = async value => {
    document.activeElement = null;
    const target = { dataset: { seedanceDuration: 'S01-01' }, value };
    for (const callback of handlers.change) callback({ target: { closest: selector =>
      selector === '[data-seedance-duration]' ? target : null } });
    await tick();
  };
  return { state, wb, calls, batches, saved, durations, document, rawEditors, node, click, input,
    changeDuration,
    html: () => node('seedancePromptFields').innerHTML,
    failSave(value) { failSave = value; } };
}

test('右侧任务栏与总览同步四色，只运行所点节点，关闭画面后隐藏视觉分支', async () => {
  const { wb, state, node, batches } = await harness({}, [{key:'script'}, {key:'action'}]);
  const runs = [];
  state.activeView = 'overview';
  node('includeVisual').checked = true;
  node('btnRunAction').disabled = true;
  wb.mountTasks(key => runs.push(key));
  node('taskHandle').click();
  const task = key => node('taskGraph').children.find(button => button.dataset.task === key);
  const checkStatus = status => {
    wb.render();
    assert.equal(task('script').dataset.status,status);
    assert.equal(node('.flow-card[data-view="script"]').dataset.status || 'idle',status);
  };
  checkStatus('idle');
  task('action').click();
  task('script').click();
  assert.deepEqual(runs,['script']);
  state.scriptJob = 'running';
  node('btnRunScript').disabled = true;
  checkStatus('running');
  assert.equal(task('script').disabled,true);
  state.scriptJob = null;
  node('btnRunScript').disabled = false;
  state.nodeErrors.script = '模拟失败';
  checkStatus('failed');
  delete state.nodeErrors.script;
  state.scriptResult = {all_ready:true};
  checkStatus('completed');
  state.keyframeResult.results.pop();
  wb.render();
  task('seedance').click();
  assert.deepEqual(batches,[{ids:['S01-01'], stay:true}]);
  assert.equal(state.activeView,'overview');
  node('includeVisual').checked = false;
  wb.render();
  assert.equal(task('seedance').hidden,true);
  assert.equal(task('action').hidden,false);
  node('taskClose').click();
  assert.equal(node('taskPanel').inert,true);
});

test('右侧交付包下列出全部镜号，并展示所有 Prompt 字段，包括空台词和道具', async () => {
  const ui = await harness();
  const pane = ui.node('viewSeedance:.pane-right').innerHTML;
  assert.ok(pane.indexOf('id="seedancePackets"') < pane.indexOf('id="seedancePromptFields"'));
  assert.match(ui.html(), /data-video-prompt-shot="S01-01"/);
  assert.match(ui.html(), /data-video-prompt-shot="S01-02"/);
  for (const path of ['scene_layout', 'camera_movement', 'music', 'shot.duration_seconds',
    'shot.characters[0].id', 'shot.characters[0].appearance', 'shot.action_sequence[0].start_seconds',
    'shot.action_sequence[0].end_seconds', 'shot.action_sequence[0].action', 'shot.action_sequence[0].speaker',
    'shot.action_sequence[0].line', 'shot.action_sequence[0].props', 'shot.continuity_locks[0]']) {
    assert.ok(ui.html().includes('aria-label="' + path + '"'), path);
  }
  assert.match(ui.node('seedanceWorkspace').innerHTML, /data-seedance-prompt="S01-01"/, '保留整段编辑功能');
});

test('逐镜 Prompt 字段编辑展示所选镜头的首帧图，切换镜号同步切换', async () => {
  const ui = await harness();
  assert.match(ui.html(), /class="video-field-frame"/);
  assert.ok(ui.html().includes('src="S01-01.png"'), '默认展示第一镜首帧');
  assert.match(ui.html(), /S01-01 · 首帧/);
  await ui.click('videoPromptShot', 'S01-02');
  assert.ok(ui.html().includes('src="S01-02.png"'), '切换镜号后展示对应首帧');
  assert.ok(!ui.html().includes('src="S01-01.png"'));
  assert.match(ui.html(), /S01-02 · 首帧/);
});

test('所选镜头尚未生成首帧时给出提示而不是空图', async () => {
  const ui = await harness();
  ui.state.keyframeResult = { results: [] };
  await ui.click('videoPromptShot', 'S01-01');
  assert.ok(ui.html().includes('S01-01 首帧尚未生成'));
  assert.ok(!ui.html().includes('<img'), '没有首帧时不渲染图片');
});

test('逐字段编辑保留每镜草稿、输入光标和其他字段，保存后进入真实请求组装', async () => {
  const ui = await harness();
  const original = clone(ui.state.storyboardResult);
  const raw = { dataset: { seedancePrompt: 'S01-01' }, value: '' };
  ui.rawEditors.push(raw);
  const before = ui.html();
  ui.input('S01-01', ['scene_layout'], '门口 <&> "光线"');
  ui.wb.render();
  assert.equal(ui.html(), before, '输入期间不重建字段表单');
  assert.ok(ui.document.activeElement, '保留当前输入焦点');
  ui.input('S01-01', ['shot', 'action_sequence', 0, 'action'], '男孩挥手');
  ui.input('S01-01', ['shot', 'action_sequence', 0, 'speaker'], 'a');
  ui.input('S01-01', ['shot', 'action_sequence', 0, 'line'], 'Hello!');
  assert.equal(JSON.parse(raw.value).shot.action_sequence[0].line, 'Hello!');
  await ui.click('videoPromptShot', 'S01-02');
  ui.input('S01-02', ['camera_movement'], '缓慢推进');
  await ui.click('videoPromptShot', 'S01-01');
  assert.ok(ui.html().includes('门口 &lt;&amp;&gt; &quot;光线&quot;'));
  await ui.click('videoFieldsSave', 'S01-01');
  const prompt = JSON.parse(ui.saved['S01-01']);
  assert.equal(prompt.scene_layout, '门口 <&> "光线"');
  assert.equal(prompt.camera_movement, '固定机位');
  assert.equal(prompt.shot.characters[0].appearance, '红衣男孩');
  assert.equal(prompt.shot.action_sequence[0].line, 'Hello!');
  assert.deepEqual(ui.state.storyboardResult, original, '不能改动原始分镜');
  const sheet = clone(ui.state.storyboardResult.storyboard_sheet);
  sheet.shots.forEach(shot => { shot.media = { keyframe: { first_frame: { file_path: shot.shot_id + '.png' } } }; });
  const plan = await planFromSheet(sheet, ui.saved);
  const payload = buildRequest(plan.shots[0].input, { model: 'offline-test' }, { first_frame: 'image' });
  assert.equal(payload.content[0].text, ui.saved['S01-01']);
  await ui.click('videoPromptShot', 'S01-02');
  assert.ok(ui.html().includes('缓慢推进'), '另一镜草稿仍保留');
  const reopened = await harness(ui.saved);
  assert.ok(reopened.html().includes('Hello!'), '重新读取已保存 Prompt 后恢复字段');
});

test('支持增删角色、动作与连续性约束，非法数字阻止保存，失败后可重试', async () => {
  const ui = await harness();
  await ui.click('videoFieldAdd', 'S01-01', { videoFieldPath: JSON.stringify(['shot', 'characters']) });
  ui.input('S01-01', ['shot', 'characters', 1, 'id'], 'b');
  ui.input('S01-01', ['shot', 'characters', 1, 'appearance'], '蓝衣女孩');
  await ui.click('videoFieldAdd', 'S01-01', { videoFieldPath: JSON.stringify(['shot', 'action_sequence']) });
  assert.ok(ui.html().includes('shot.action_sequence[1].props'));
  await ui.click('videoFieldRemove', 'S01-01', { videoFieldPath: JSON.stringify(['shot', 'action_sequence', 1]) });
  await ui.click('videoFieldAdd', 'S01-01', { videoFieldPath: JSON.stringify(['shot', 'continuity_locks']) });
  ui.input('S01-01', ['shot', 'continuity_locks', 1], '道具位置不变');
  await ui.click('videoFieldRemove', 'S01-01', { videoFieldPath: JSON.stringify(['shot', 'continuity_locks', 0]) });
  ui.input('S01-01', ['shot', 'duration_seconds'], '', 'number');
  await ui.click('videoPromptShot', 'S01-02');
  await ui.click('videoPromptShot', 'S01-01');
  assert.match(ui.html(), /data-video-fields-save="S01-01" disabled/);
  await ui.click('videoFieldsSave', 'S01-01');
  assert.equal(ui.calls.filter(call => call.path === '/api/node/seedance/prompt').length, 0);
  ui.input('S01-01', ['shot', 'duration_seconds'], '6', 'number');
  ui.input('S01-01', ['shot', 'action_sequence', 0, 'end_seconds'], '6', 'number');
  ui.failSave(true);
  await ui.click('videoFieldsSave', 'S01-01');
  assert.ok(ui.html().includes('模拟磁盘写入失败'));
  assert.ok(ui.html().includes('蓝衣女孩'), '保存失败保留草稿');
  ui.failSave(false);
  await ui.click('videoFieldsSave', 'S01-01');
  const saved = JSON.parse(ui.saved['S01-01']);
  assert.equal(ui.durations['S01-01'], 6, '字段总时长同步实际生成时长');
  assert.equal(saved.shot.duration_seconds, 6);
  assert.equal(saved.shot.characters.length, 2);
  assert.deepEqual(saved.shot.continuity_locks, ['道具位置不变']);
  await ui.click('seedancePromptReset', 'S01-01');
  assert.equal(ui.saved['S01-01'], undefined);
});

test('兼容旧整段和非 JSON Prompt：编辑前保留原文，明确提示替换，可撤销草稿', async () => {
  const legacy = '旧 Prompt 原文，不是 JSON';
  const ui = await harness({ 'S01-01': legacy });
  assert.ok(ui.node('seedanceWorkspace').innerHTML.includes(legacy));
  assert.ok(ui.html().includes('保存字段后才会替换原有整段 Prompt'));
  ui.input('S01-01', ['scene_layout'], '新场景');
  assert.equal(ui.saved['S01-01'], legacy);
  await ui.click('videoFieldsDiscard', 'S01-01');
  assert.equal(ui.saved['S01-01'], legacy);
  assert.ok(ui.node('seedanceWorkspace').innerHTML.includes(legacy));
  ui.input('S01-01', ['scene_layout'], '新场景');
  await ui.click('videoFieldsSave', 'S01-01');
  assert.equal(JSON.parse(ui.saved['S01-01']).scene_layout, '新场景');
});

test('只修改场景字段不会改变另行选择的生成时长，撤销会重置已输入的控件', async () => {
  const saved = { ...clone(shotSpec), music: false };
  const ui = await harness({ 'S01-01': JSON.stringify(saved) });
  await ui.click('videoPromptShot', 'S01-01');
  const before = ui.html();
  ui.input('S01-01', ['scene_layout'], '待撤销的内容');
  // DOM 控件值改变不会更新 innerHTML 缓存；撤销也必须实际重建。
  ui.node('seedancePromptFields').innerHTML = '模拟已输入的字段控件';
  await ui.click('videoFieldsDiscard', 'S01-01');
  assert.equal(ui.html(), before);
  // 用户从时长选择器改执行时长，原有自定义 Prompt 的时长保持独立。
  await ui.changeDuration('4');
  ui.input('S01-01', ['scene_layout'], '只改场景');
  await ui.click('videoFieldsSave', 'S01-01');
  assert.equal(ui.calls.filter(call => call.path === '/api/node/seedance/duration').length, 1);
  assert.equal(ui.durations['S01-01'], 4);
  assert.equal(JSON.parse(ui.saved['S01-01']).scene_layout, '只改场景');
});

test('成片页按镜号排列视频：标注 continuous/cut、附首帧图、未生成留空位', async () => {
  const ui = await harness();
  ui.state.storyboardResult.storyboard_sheet.shots.push({
    shot_id: 'S01-03', shot_spec: clone(shotSpec), duration_seconds: 8, transition_to_next: 'scene_end',
  });
  ui.state.seedanceResult = {
    results: [
      { shot_id: 'S01-02', mode: 'continuous', status: 'succeeded', video: { file_path: 'video-02.mp4' } },
      { shot_id: 'S01-01', mode: 'cut', status: 'succeeded', video: { file_path: 'video-01.mp4' } },
    ],
  };
  ui.state.activeView = 'cut';
  ui.wb.open('cut');
  await new Promise(resolve => setTimeout(resolve, 0));
  const html = ui.node('cutContainer').innerHTML;
  assert.match(html, /成片视频 · 2\/3 镜/);
  assert.match(html, /download="成片视频.mp4"/);
  assert.match(html, /src="final.mp4"/);
  assert.match(html, /已跳过未就绪的镜头：S01-03/);
  const order = [...html.matchAll(/class="cut-shot">(S01-\d\d)</g)].map(match => match[1]);
  assert.deepEqual(order, ['S01-01', 'S01-02', 'S01-03'], '按镜号排列，未生成的镜头也占位');
  assert.match(html, /cut · 首帧/);
  assert.match(html, /continuous · 首尾帧/);
  assert.ok(html.includes('src="video-01.mp4"'));
  assert.ok(html.includes('src="video-02.mp4"'));
  assert.ok(html.includes('src="S01-01.png"'), '贴上首帧图');
  assert.ok(html.includes('尚未生成'), 'S01-03 没有视频时显示空位');
  assert.ok(!html.includes('src="video-03.mp4"'));
  // 页面入口与容器在 index.html 里接好，刷新后 #cut 可直接打开。
  const page = await readFile(new URL('./ui/index.html', import.meta.url), 'utf8');
  assert.match(page, /data-view="cut"/);
  assert.match(page, /id="viewCut"/);
  assert.match(page, /id="cutContainer"/);
});

test('成片按分镜表顺序跳过失败、缺失和已移除的镜头', () => {
  const shots = ['B', 'C', 'A', 'D'].map(shot_id => ({ shot_id }));
  const results = ['A', 'B', 'C', 'E'].map(shot_id => ({
    shot_id, status: shot_id === 'C' ? 'failed' : 'succeeded', video: { file_path: shot_id + '.mp4' },
  }));
  assert.deepEqual(orderedClips(shots, results).map(r => r.shot_id), ['B', 'A']);
});
