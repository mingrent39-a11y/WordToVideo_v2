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

async function harness(prompts = {}, stages = [], history) {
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
  const context = { document, URLSearchParams, crypto, localStorage: storage, sessionStorage: storage, window: {confirm:message=>{ calls.push({message}); return true; }}, console };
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
  const clipApprovals = new Map();
  let reviewStep = 0;
  let failSave = false;
  const batches = [];
  const wb = createWorkbench({ state, stages, selectView() {}, stageInput(key) { if(key==='camera_fallback') return {}; },
    runArtAsset(kind,id) { calls.push({kind,id}); },
    runScene(key,sceneId) { calls.push({key,sceneId}); },
    runCameraShots(ids) { calls.push({cameras:[...ids]}); },
    runCameraShot(id) { calls.push({camera:id}); }, runKeyframeShot() {}, runKeyframeShots() {},
    runSeedanceShot(id) {calls.push({review:id});}, runSeedanceShots(ids, options) { batches.push({ ids:[...ids], stay:options?.stay }); }, mediaUrl: path => path, escapeHtml,
    async requestJson(path, options = {}) {
      const body = options.body ? JSON.parse(options.body) : null;
      calls.push({ path, body });
      if(path==='/api/scripts/open') return {base_id:'p14',selected:'s2',revisions:history};
      if(path==='/api/scripts/impact') return {dialogues:['scene_001'],art:['character/mike'],atlas:['room'],videos:['B']};
      if(path==='/api/scripts/publish') return {script_stage:{...state.scriptResult,version:3},action_stage:{version:4},
        atlas_stage:{all_ready:false},art_stage:{pending_assets:['mike']},seedance_stage:{publication_id:'p15'}};
      if(path==='/api/actions/open') return {base_id:'p11',selected:'a2',revisions:history};
      if(path==='/api/actions/impact') return {shots:['S01-02'],videos:['S01-02']};
      if(path==='/api/actions/publish') return {action_stage:{...state.actionResult,version:3},
        storyboard_stage:{...state.storyboardResult,version:4},camera_fallback_stage:{results:[]},
        keyframe_stage:{results:[]},seedance_stage:{publication_id:'p12',results:[]}};
      if(path==='/api/storyboards/open') return {base_id:'p9',storyboard_stage:clone(state.storyboardResult),
        selected:'b2',revisions:[{id:'b2',order:['S01-01','S01-02'],label:'编辑本镜',version:2,publication_id:'p9'},
          {id:'b1',order:['S01-01','S01-02'],label:'生成分镜',version:1,publication_id:'p8'}]};
      if(path==='/api/storyboards/impact') return {order:['S01-02','S01-01'],cameras:['S01-01'],videos:['S01-02']};
      if(path==='/api/storyboards/publish') return {storyboard_stage:{...state.storyboardResult,version:3},
        camera_fallback_stage:{publication_id:'p10',results:[]},keyframe_stage:{publication_id:'p10',results:[]},
        seedance_stage:{publication_id:'p10',results:[]}};
      if (path==='/api/scene-atlases') return {entries:[
        {atlas_id:'room-default',name:'教室',scene_type:'classroom',style:'3d_animation',views:[]},
        {atlas_id:'room-warm',name:'暖阳教室',scene_type:'classroom',style:'3d_animation',views:[]}]};
      if (path.startsWith('/api/atlas-views/history?')) return history;
      if (path==='/api/atlas-views/candidates') {
        history.revisions.unshift({id:'v2',version:2,path:'warm.png',atlas_id:body.atlas_id});
        return {revision_id:'v2'};
      }
      if (path==='/api/atlas-views/impact') return {cameras:['B'],frames:[{shot_id:'B'}],videos:['A','B']};
      if (path==='/api/atlas-views/publish') return {atlas_stage:{publication_id:'p2'},
        camera_fallback_stage:{publication_id:'p2',results:[]},keyframe_stage:{publication_id:'p2',results:[]},
        seedance_stage:{publication_id:'p2',results:[]}};
      if (path.startsWith('/api/art-assets/history?')) return history;
      if (path==='/api/art-assets/impact') return {frames:[{shot_id:'S01-02'}],videos:['S01-01']};
      if (path==='/api/art-assets/publish') return {art_stage:{characters:[{id:body.asset_id,revision_id:body.revision_id}]},
        keyframe_stage:{publication_id:'p5',results:[]},seedance_stage:{publication_id:'p5',results:[]}};
      if (path.startsWith('/api/cameras/history?')) return history;
      if (path.startsWith('/api/keyframes/history?')) return history;
      if (path==='/api/keyframes/impact') return {frames:[],videos:['S01-02']};
      if (path==='/api/keyframes/publish') return {keyframe_stage:{publication_id:'approved',results:[]}};
      if (path==='/api/cameras/impact') return {frames:[],videos:[],restored_frames:['S01-01'],restored_videos:['S01-02']};
      if (path==='/api/cameras/publish') return {camera_fallback_stage:{results:[{shot_id:'S01-01',revision_id:body.revision_id}]},
        keyframe_stage:{publication_id:'p4',results:[]},seedance_stage:{publication_id:'p4',results:[]}};
      if (path.startsWith('/api/videos/history?')) return history;
      if (path==='/api/videos/publish') return {publication_id:'p3',
        seedance_stage:{results:history.revisions.filter(r=>r.revision_id===body.revision_id)}};
      if (path === '/api/node/keyframe/route') {
        if (failSave) throw new Error('模拟磁盘写入失败');
        const routes = {...state.storyboardResult.keyframe_routes};
        if (body.route === 'auto') delete routes[body.shot_id];
        else routes[body.shot_id] = body.route;
        return {keyframe_routes:routes};
      }
      if (path === '/api/node/cut' || path === '/api/node/cut/review') {
        if (path.endsWith('/review')) {
          assert.equal(body.review_id,'review-'+reviewStep);
          for(const {shot_id,revision_id} of body.clips) {
            assert.equal(state.seedanceResult.results.find(r=>r.shot_id===shot_id).revision_id,revision_id);
            clipApprovals.set(shot_id+'/'+revision_id,body.decision==='approve'?{status:'approved'}:
              {status:'rejected',target:body.target,reason:body.reason});
          }
          reviewStep++;
        }
        const expected_shot_ids=state.storyboardResult.storyboard_sheet.shots.map(s=>s.shot_id);
        const issues=expected_shot_ids.flatMap((id,i)=>{
          const row=state.seedanceResult.results.find(r=>r.shot_id===id);
          return row?.status==='succeeded'?[]:[{index:i+1,shot_id:id,kind:row?'stale':'missing',reason:row?'版本过期':'尚未生成'}];
        });
        const shot_ids=expected_shot_ids.filter(id=>!issues.some(i=>i.shot_id===id));
        const complete=!issues.length;
        const delivery_id=JSON.stringify(shot_ids);
        const items=shot_ids.map(shot_id=>{
          const {revision_id}=state.seedanceResult.results.find(r=>r.shot_id===shot_id);
          return {shot_id,revision_id,status:'pending_review',...clipApprovals.get(shot_id+'/'+revision_id)};
        });
        const ids=status=>items.filter(i=>i.status===status).map(i=>i.shot_id);
        const exportable=complete && items.every(i=>i.status==='approved');
        const review={items,review_id:'review-'+reviewStep,approved_shot_ids:ids('approved'),
          pending_shot_ids:ids('pending_review'),rejected_shot_ids:ids('rejected'),
          ...(!exportable && {interrupt_id:'wait-'+reviewStep}),status:exportable?'approved':'waiting'};
        if(body.mode==='export') {
          assert.equal(body.delivery_id,delivery_id);
          assert.ok(exportable);
        }
        return {expected_shot_ids,shot_ids,complete,issues,delivery_id,exportable,review,
          mode:body.mode??'review',status:body.mode==='export'?'delivered':'partial',
          ...(body.mode && {file_path:body.mode==='export'?'final.mp4':'preview.mp4'})};
      }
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
    selectCamera(id,checked) {
      for(const callback of handlers.change) callback({target:{closest:selector=>selector==='[data-camera-shot]'
        ? {dataset:{cameraShot:id},checked} : null}});
    },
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
      { shot_id: 'S01-02', revision_id:'b', mode: 'continuous', status: 'succeeded', video: { file_path: 'video-02.mp4' } },
      { shot_id: 'S01-01', revision_id:'a', mode: 'cut', status: 'succeeded', video: { file_path: 'video-01.mp4' } },
    ],
  };
  ui.state.activeView = 'cut';
  ui.wb.open('cut');
  await new Promise(resolve => setTimeout(resolve, 0));
  const html = ui.node('cutContainer').innerHTML;
  assert.match(html, /部分预览 · 2\/3 镜/);
  assert.doesNotMatch(html, /download=|data-export-cut|完整拼接/);
  assert.match(html, /src="preview.mp4"/);
  assert.match(html, /第 3 镜（S01-03）/);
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

test('首帧面板按镜选路由，切镜保留，保存失败保持原值',async()=>{
  const {state,wb,node,click,failSave}=await harness({},[{key:'keyframe'}]);
  state.activeView='keyframe';
  for(const shot of state.storyboardResult.storyboard_sheet.shots) shot.scene_id='room';
  wb.open('keyframe');
  const html=()=>node('keyframeWorkspace').innerHTML;
  assert.match(html(),/data-frame-route="C"[^>]*disabled/);
  await click('shotPicker','keyframe',{shotId:'S01-02'});
  assert.doesNotMatch(html(),/data-frame-route="C"[^>]*disabled/);
  await click('frameRoute','D1',{routeShot:'S01-02'});
  assert.match(html(),/data-frame-route="D1"[^>]*aria-pressed="true"/);
  await click('frameRoute','D2',{routeShot:'S01-02'});
  assert.match(html(),/data-frame-route="D2"[^>]*aria-pressed="true"/);
  await click('frameRoute','C',{routeShot:'S01-02'});
  assert.match(html(),/data-frame-route="C"[^>]*aria-pressed="true"/);
  await click('shotPicker','keyframe',{shotId:'S01-01'});
  assert.match(html(),/data-frame-route="auto"[^>]*aria-pressed="true"/);
  assert.match(html(),/batch-route">C 裁切编辑/);
  await click('frameRoute','A',{routeShot:'S01-01'});
  assert.deepEqual(clone(state.storyboardResult.keyframe_routes),{'S01-01':'A','S01-02':'C'});
  await click('frameRoute','auto',{routeShot:'S01-01'});
  assert.deepEqual(clone(state.storyboardResult.keyframe_routes),{'S01-02':'C'});
  failSave(true);
  await click('frameRoute','A',{routeShot:'S01-01'});
  assert.match(html(),/路由保存失败/);
  assert.match(html(),/data-frame-route="auto"[^>]*aria-pressed="true"/);
});

test('成图审核面板展示选中候选、预算和经转义的证据，通过确认后人工发布',async()=>{
  const id='S01-01';
  const ui=await harness({},[{key:'keyframe'}],{base_id:'p1',selected:null,revisions:[
    {version:1,id:'pending',path:'red.png',requires_review:true,issue:'主角服装不符',
      comparisons:[{index:1,route:'A',score:40,path:'blue.png',status:'fail'}]}]});
  ui.state.configStatus={models:{keyframe_quality:{enabled:true,maxImages:2,targetPasses:1}}};
  ui.state.activeView='keyframe';
  ui.state.keyframeResult={publication_id:'p1',pending_reviews:{['keyframe/room/'+id]:'pending'},results:[
    {status:'needs_review',shot_id:id,candidate_image:'red.png',quality_review:{
      status:'needs_review',selected:2,max_images:2,attempts:[
        {index:1,image:'blue.png',status:'fail',score:40,route:'A',issues:[{check:'identity',evidence:'<b>衣服</b>',fix:'颜色'}]},
        {index:2,image:'red.png',status:'fail',score:65,route:'repair',issues:[{check:'pose',evidence:'举起了手',fix:'放下手'}]},
      ],
    }},
  ]};
  const dialog=ui.node('dialog'),create=ui.document.createElement;
  dialog.showModal=()=>{dialog.open=true;};
  dialog.close=()=>{dialog.open=false;};
  ui.document.createElement=tag=>tag==='dialog'?dialog:create(tag);
  ui.document.body=ui.node('body');
  ui.wb.open('keyframe');
  const html=ui.node('keyframeWorkspace').innerHTML;
  assert.match(html,/复核候选与版本历史/);
  assert.match(html,/每镜最多生成 2 张/);
  assert.match(html,/局部修图 · 未通过 · 65 分 · 保留候选/);
  assert.match(html,/&lt;b&gt;衣服&lt;\/b&gt;/);
  assert.doesNotMatch(html,/<b>衣服/);
  await ui.click('frameHistory',id);
  assert.match(dialog.querySelector('.frame-version-grid').innerHTML,/人工复核并采用/);
  assert.match(dialog.querySelector('.frame-version-grid').innerHTML,/第 1 张 · A · 未通过 · 40 分/);
  await dialog.onclick({target:{closest:()=>({dataset:{adopt:'pending'}})}});
  assert.equal(ui.calls.at(-3).path,'/api/keyframes/impact');
  assert.match(ui.calls.at(-2).message,/确认人工采用/);
  assert.equal(ui.calls.at(-1).path,'/api/keyframes/publish');
  assert.equal(ui.calls.at(-1).body.confirm_review,true);
  assert.equal(ui.state.keyframeResult.publication_id,'approved');
});

test('视频历史弹窗允许回看过期片段，只能切换到输入匹配的版本',async()=>{
  const revisions=[3,2,1].map(version=>({
    version,revision_id:'r'+version,shot_id:'S01-01',status:version===2?'stale':'succeeded',
    mode:'continuous',video:{file_path:version+'.mp4'},duration_seconds:8,model:'test',
    frame_inputs:[{role:'first_frame',shot_id:'S01-01'},{role:'last_frame',shot_id:'S01-02'}]
  }));
  const ui=await harness({},[],{base_id:'p2',selected:'r3',revisions});
  ui.state.seedanceResult={results:[revisions[0]]};
  const dialog=ui.node('history');
  dialog.showModal=()=>{dialog.open=true;};
  dialog.close=()=>{dialog.open=false;};
  const create=ui.document.createElement;
  ui.document.createElement=tag=>tag==='dialog'?dialog:create(tag);
  ui.document.body=ui.node('body');
  ui.wb.render();
  assert.match(ui.node('seedanceWorkspace').innerHTML,/data-video-history="S01-01"/);
  await ui.click('videoHistory','S01-01');
  const grid=dialog.querySelector('.frame-version-grid').innerHTML;
  assert.match(grid,/尾帧 S01-02/);
  assert.match(grid,/2.mp4/);
  assert.doesNotMatch(grid,/data-select-video="r[23]"/);
  assert.match(grid,/data-select-video="r1"/);
  await dialog.onclick({target:{closest:()=>({dataset:{selectVideo:'r1'}})}});
  assert.equal(ui.calls.at(-1).body.base_id,'p2');
  assert.equal(ui.state.seedanceResult.results[0].revision_id,'r1');
  assert.equal(ui.state.keyframeResult.publication_id,'p3');
  assert.equal(dialog.open,false);
});

test('机位面板按镜取景，预览将恢复的首帧与视频，采用后同步三个节点',async()=>{
  const id='S01-01';
  const ui=await harness({},[],{base_id:'p3',selected:'c2',revisions:[
    {id:'c2',version:2,path:'second.png'},{id:'c1',version:1,path:'first.png'}]});
  ui.state.activeView='camera_fallback';
  ui.state.camera_fallbackResult={results:[{shot_id:id,status:'succeeded',revision_id:'c2',version:2}]};
  const dialog=ui.node('camera-history');
  dialog.showModal=()=>{dialog.open=true;};
  dialog.close=()=>{dialog.open=false;};
  const create=ui.document.createElement;
  ui.document.createElement=tag=>tag==='dialog'?dialog:create(tag);
  ui.document.body=ui.node('body');
  ui.wb.render();
  const html=ui.node('camera_fallbackWorkspace').innerHTML;
  assert.match(html,/data-camera-history="S01-01"/);
  assert.match(html,/data-run-camera-shot="S01-01"/);
  await ui.click('runCameraShot',id);
  assert.equal(ui.calls.at(-1).camera,id);
  await ui.click('cameraHistory',id);
  assert.match(dialog.querySelector('.frame-version-grid').innerHTML,/data-adopt="c1"/);
  await dialog.onclick({target:{closest:()=>({dataset:{adopt:'c1'}})}});
  assert.equal(ui.calls.at(-3).path,'/api/cameras/impact');
  assert.match(ui.calls.at(-2).message,/恢复历史首帧：S01-01/);
  assert.match(ui.calls.at(-2).message,/恢复历史视频：S01-02/);
  assert.equal(ui.calls.at(-1).path,'/api/cameras/publish');
  assert.equal(ui.state.camera_fallbackResult.results[0].revision_id,'c1');
  assert.equal(ui.state.keyframeResult.publication_id,'p4');
  assert.equal(ui.state.seedanceResult.publication_id,'p4');
});

test('美术面板按类型和 ID 重画及采用，预览对首帧与视频的影响',async()=>{
  const ui=await harness({},[],{base_id:'p4',selected:'a1',revisions:[
    {id:'a2',version:2,path:'second.png'},{id:'a1',version:1,path:'first.png'}]});
  ui.state.activeView='art';
  ui.state.artResult={asset_plan:{},characters:[{id:'Amy',image:'first.png',revision_id:'a1',version:1}]};
  const dialog=ui.node('art-history');
  dialog.showModal=()=>{dialog.open=true;};
  dialog.close=()=>{dialog.open=false;};
  const create=ui.document.createElement;
  ui.document.createElement=tag=>tag==='dialog'?dialog:create(tag);
  ui.document.body=ui.node('body');
  ui.wb.render();
  const html=ui.node('artWorkspace').innerHTML;
  assert.match(html,/data-art-history="Amy"/);
  assert.match(html,/data-run-art="Amy"/);
  await ui.click('runArt','Amy',{kind:'character'});
  assert.deepEqual(ui.calls.at(-1),{kind:'character',id:'Amy'});
  await ui.click('artHistory','Amy',{kind:'character'});
  assert.match(ui.calls.at(-1).path,/asset_kind=character&asset_id=Amy/);
  assert.match(dialog.querySelector('.frame-version-grid').innerHTML,/data-adopt="a2"/);
  await dialog.onclick({target:{closest:()=>({dataset:{adopt:'a2'}})}});
  assert.equal(ui.calls.at(-3).path,'/api/art-assets/impact');
  assert.match(ui.calls.at(-2).message,/检查的首帧：S01-02/);
  assert.match(ui.calls.at(-2).message,/更新的视频：S01-01/);
  assert.equal(ui.calls.at(-1).path,'/api/art-assets/publish');
  assert.equal(ui.state.artResult.characters[0].revision_id,'a2');
  assert.equal(ui.state.keyframeResult.publication_id,'p5');
  assert.equal(ui.state.seedanceResult.publication_id,'p5');
});

test('Scene Atlas 面板按地点和方向保存底图候选、预览和采用',async()=>{
  const ui=await harness({},[],{base_id:'p1',selected:'v1',revisions:[
    {id:'v1',version:1,path:'original.png',atlas_id:'room-default'}]});
  ui.state.scriptResult={script:{scenes:[{id:'scene',location:{id:'room',name:'教室'}}]}};
  ui.state.atlasResult={all_ready:true,matched:[{location_id:'room',atlas_id:'room-default'}],
    view_versions:[{view_id:'room-front',location_id:'room',direction:'front',version:1,
      revision_id:'v1',image:'original.png',atlas_id:'room-default'}]};
  const dialog=ui.node('atlas-history');
  dialog.showModal=()=>{dialog.open=true;};
  dialog.close=()=>{dialog.open=false;};
  const create=ui.document.createElement;
  ui.document.createElement=tag=>tag==='dialog'?dialog:create(tag);
  ui.document.body=ui.node('body');
  ui.state.activeView='atlas';
  ui.wb.open('atlas');
  await new Promise(resolve=>setTimeout(resolve,0));
  ui.wb.render();
  assert.match(ui.node('atlasWorkspace').innerHTML,/data-atlas-history="room-front"/);
  await ui.click('atlasHistory','room-front');
  assert.match(ui.calls.at(-1).path,/location_id=room&direction=front/);
  const button=dialog.querySelector('[data-add-view]');
  dialog.querySelector('[data-view-choice]').value='room-warm';
  await button.onclick({currentTarget:button});
  assert.equal(ui.calls.at(-2).body.atlas_id,'room-warm');
  assert.match(dialog.querySelector('.frame-version-grid').innerHTML,/data-adopt="v2"/);
  assert.equal(ui.state.atlasResult.view_versions[0].revision_id,'v1');
  await dialog.onclick({target:{closest:()=>({dataset:{adopt:'v2'}})}});
  assert.equal(ui.calls.at(-3).path,'/api/atlas-views/impact');
  assert.match(ui.calls.at(-2).message,/重新架设的机位：B/);
  assert.match(ui.calls.at(-2).message,/更新的视频：A、B/);
  assert.equal(ui.calls.at(-1).path,'/api/atlas-views/publish');
  for(const key of ['atlas','camera_fallback','keyframe','seedance']) assert.equal(ui.state[key+'Result'].publication_id,'p2');
});

test('Storyboard 面板编辑分镜、查看影响、发布并同步各节点',async()=>{
  const ui=await harness();
  const {state,document}=ui;
  const id='S01-01';
  state.activeView='storyboard';
  state.scriptResult={script:{scenes:[{id:'classroom',location:{id:'room',name:'教室'}}]}};
  for(const shot of state.storyboardResult.storyboard_sheet.shots)
    Object.assign(shot,{scene_id:'classroom',opening_camera:{shot_size:'中景'},first_frame:{content:'教室前排'}});
  const dialog=ui.node('board-editor');
  dialog.showModal=()=>{dialog.open=true;};
  dialog.close=()=>{dialog.open=false;};
  const create=document.createElement;
  document.createElement=tag=>tag==='dialog'?dialog:create(tag);
  document.body=ui.node('body');
  ui.wb.render();
  const html=ui.node('storyboardWorkspace').innerHTML;
  for(const op of ['edit','insert','up','down','delete','history']) assert.ok(html.includes('data-board-op="'+op+'"'));
  await ui.click('boardOp','edit',{boardShot:id});
  const panel=dialog.querySelector('[data-board-body]');
  assert.match(panel.innerHTML,/教室前排/);
  const fields={camera:'{}',actors:'{}',frame:'讲台中央',movement:'推近',layout:'教室',spec:'{}',transition:'cut'};
  for(const [key,value] of Object.entries(fields)) dialog.querySelector('[data-board-field="'+key+'"]').value=value;
  await dialog.onclick({target:{closest:()=>({dataset:{boardSubmit:'edit'}})}});
  assert.equal(ui.calls.at(-3).path,'/api/storyboards/impact');
  assert.match(ui.calls.at(-2).message,/重做机位：S01-01/);
  assert.match(ui.calls.at(-2).message,/更新视频：S01-02/);
  assert.equal(ui.calls.at(-1).path,'/api/storyboards/publish');
  assert.equal(ui.calls.at(-1).body.patch.first_frame.content,'讲台中央');
  assert.equal(ui.calls.at(-1).body.base_id,'p9');
  assert.equal(state.storyboardResult.version,3);
  assert.equal(state.seedanceResult.publication_id,'p10');
  await ui.click('boardOp','history',{boardShot:id});
  assert.match(panel.innerHTML,/仅恢复 S01-01/);
  await dialog.onclick({target:{closest:()=>({dataset:{boardSubmit:'restore',publication:'p8'}})}});
  assert.equal(ui.calls.at(-1).body.restore_id,'p8');
});

test('动作面板按场查看关联镜号，编辑对白和时长前预览，支持单动作历史',async()=>{
  const action={action_id:'action_001',action:'招手[D01]',duration_sec:4,dialogues:[{id:'D01',speaker:'Mike',line:'Hi'}]};
  const ui=await harness({},[],[{id:'a2',action,version:2},{id:'a1',action,version:1,publication_id:'p8'}]);
  const {state,document}=ui;
  state.activeView='action';
  state.scriptResult={script:{scenes:[{id:'scene_001'},{id:'scene_002'}]}};
  state.actionResult={node_id:'action_sequence_node_v3',all_ready:true,action_results:[
    {scene_id:'scene_001',action_sequence:[action]}]};
  state.storyboardResult.storyboard_sheet.shots.forEach((s,i)=>{
    s.scene_id=i?'scene_001':'scene_002';
    s.video_spec={action_sequence:[action]};
  });
  const dialog=ui.node('action-editor');
  dialog.showModal=()=>{dialog.open=true;};
  dialog.close=()=>{dialog.open=false;};
  const create=document.createElement;
  document.createElement=tag=>tag==='dialog'?dialog:create(tag);
  document.body=ui.node('body');
  ui.wb.render();
  const html=ui.node('actionWorkspace').innerHTML;
  assert.match(html,/data-action-shot="S01-02"/);
  assert.doesNotMatch(html,/S01-01/);
  await ui.click('actionShot','S01-02');
  state.activeView='storyboard';
  ui.wb.render();
  assert.match(ui.node('storyboardWorkspace').innerHTML,/data-board-shot="S01-02"/);
  assert.match(ui.node('storyboardWorkspace').innerHTML,/招手/);
  state.activeView='action';
  const data={unit:'action_001',scene:'scene_001'};
  await ui.click('actionOp','edit',data);
  const panel=dialog.querySelector('section');
  assert.match(panel.innerHTML,/Mike/);
  panel.querySelector('[name="duration"]').valueAsNumber=5;
  panel.querySelector('[name="action"]').value=action.action;
  panel.querySelectorAll=selector=>selector==='[name="line"]'?[{value:'Hello!'}]:[];
  await panel.onclick({target:{closest:()=>({dataset:{actionSubmit:'edit'}})}});
  const [preview,message,publish]=ui.calls.slice(-3);
  assert.equal(preview.path,'/api/actions/impact');
  assert.match(message.message,/更新视频：S01-02/);
  assert.deepEqual(publish.body,preview.body);
  assert.equal(publish.path,'/api/actions/publish');
  assert.equal(publish.body.patch.dialogues[0].line,'Hello!');
  assert.equal(publish.body.patch.duration_sec,5);
  assert.equal(state.actionResult.version,3);
  assert.equal(state.storyboardResult.version,4);
  assert.equal(state.seedanceResult.publication_id,'p12');
  await ui.click('actionOp','history',data);
  assert.match(panel.innerHTML,/仅恢复本动作/);
  await panel.onclick({target:{closest:()=>({dataset:{actionSubmit:'revert_action',publication:'p8'}})}});
  assert.equal(ui.calls.at(-1).body.restore_id,'p8');
});

test('剧本面板修改全剧角色、本场对白和地点，预览三支影响并恢复本场',async()=>{
  const master={characters:[{id:'mike',name:'Mike',appearance:'白衣'}],props:[],locations:[{id:'room',name:'教室'}],
    scene_001:{location_id:'room',script:'Mike: Yes!',estimated_duration_sec:5}};
  const ui=await harness({},[],[{id:'s2',version:2,master},{id:'s1',version:1,master,publication_id:'p8'}]);
  const {state,document}=ui;
  state.activeView='script';
  state.scriptResult={script:{packages:{action_input:{}},scenes:[{id:'scene_001',...master,...master.scene_001,location:master.locations[0]}]}};
  const dialog=ui.node('script-editor');
  dialog.showModal=()=>{dialog.open=true;};
  dialog.close=()=>{dialog.open=false;};
  const create=document.createElement;
  document.createElement=tag=>tag==='dialog'?dialog:create(tag);
  document.body=ui.node('body');
  ui.wb.render();
  assert.match(ui.node('scriptWorkspace').innerHTML,/编辑剧本/);
  await ui.click('scriptOp','edit',{scene:'scene_001'});
  const panel=dialog.querySelector('section');
  assert.match(panel.innerHTML,/Mike: Yes!/);
  const fields={script:'Mike: Ready?',duration:'5',location:'room','characters-0-name':'Mike',
    'characters-0-appearance':'红衣','locations-0-name':'操场'};
  for(const [key,value] of Object.entries(fields)) panel.querySelector('[name="'+key+'"]').value=value;
  await panel.onclick({target:{closest:()=>({dataset:{boardSubmit:'edit'}})}});
  const [preview,confirm,publish]=ui.calls.slice(-3);
  assert.equal(preview.path,'/api/scripts/impact');
  assert.match(confirm.message,/同步对白：scene_001.*重新匹配地点：room.*更新美术：character\/mike/s);
  assert.deepEqual(publish.body,preview.body);
  assert.equal(publish.body.patch.scene_001.script,'Mike: Ready?');
  assert.equal(publish.body.patch.characters[0].appearance,'红衣');
  assert.equal(state.scriptResult.version,3);
  assert.equal(state.actionResult.version,4);
  assert.equal(state.artResult.pending_assets[0],'mike');
  assert.equal(state.atlasResult.all_ready,false);
  await ui.click('scriptOp','history',{scene:'scene_001'});
  assert.match(panel.innerHTML,/仅恢复本场/);
  await panel.onclick({target:{closest:()=>({dataset:{boardSubmit:'revert_scene',id:'p8'}})}});
  assert.equal(ui.calls.at(-1).body.restore_id,'p8');
  assert.equal(ui.calls.at(-1).body.scene_id,'scene_001');
});

test('工作台本场入口保留场次，批量机位只派发勾选项',async()=>{
  const ui=await harness();
  ui.state.scriptResult={script:{packages:{action_input:{}},scenes:[{id:'scene_002'},{id:'scene_003'}]}};
  for(const key of ['action','storyboard']){
    ui.state.activeView=key;
    ui.wb.render();
    assert.match(ui.node(key+'Workspace').innerHTML,new RegExp('data-run-scene="'+key+'" data-scene="scene_002"'));
    await ui.click('runScene',key,{scene:'scene_002'});
    assert.deepEqual(ui.calls.at(-1),{key,sceneId:'scene_002'});
  }
  ui.state.activeView='camera_fallback';
  ui.wb.render();
  assert.match(ui.node('camera_fallbackWorkspace').innerHTML,/data-camera-shot="S01-02"/);
  ui.selectCamera('S01-01',true);
  ui.selectCamera('S01-02',true);
  ui.selectCamera('S01-01',false);
  await ui.click('runCameraShots','');
  assert.deepEqual(ui.calls.at(-1),{cameras:['S01-02']});
});


test('成片页须经逐镜审核，退回后可进入修改、单独复审，旧版本和缺镜不能导出',async()=>{
  const ui=await harness();
  const rows=ui.state.seedanceResult={results:['S01-01','S01-02'].map(shot_id=>({
    shot_id,revision_id:'v1',status:'succeeded',video:{file_path:shot_id+'.mp4'}}))};
  const html=()=>ui.node('cutContainer').innerHTML;
  ui.state.activeView='cut';
  ui.wb.open('cut');
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.match(html(),/完整预览 · 2\/2 镜/);
  assert.doesNotMatch(html(),/data-export-cut|download=/);
  assert.match(html(),/待审核 2 · 已退回 0/);
  await ui.click('approveClip','S01-01');
  assert.equal(ui.calls.at(-1).path,'/api/node/cut/review');
  assert.equal(ui.calls.at(-1).body.interrupt_id,'wait-0');
  assert.deepEqual(ui.calls.at(-1).body.clips,[{shot_id:'S01-01',revision_id:'v1'}]);
  assert.match(html(),/已通过 1\/2/);
  ui.node('clipTarget1').value='video';
  ui.node('clipReason1').value='动作太快 <重做>';
  await ui.click('returnClip','S01-02',{index:'1'});
  assert.equal(ui.calls.at(-1).body.decision,'reject');
  assert.match(html(),/动作太快 &lt;重做&gt;/);
  assert.doesNotMatch(html(),/data-clip-select|data-export-cut|<重做>/);
  assert.ok(!ui.calls.some(c=>c.review));
  await ui.click('reviseClip','S01-02');
  assert.deepEqual(ui.calls.at(-1),{review:'S01-02'});
  await ui.click('approveClip','S01-02');
  assert.match(ui.calls.at(-2).message,/确认已审看/);
  assert.match(html(),/data-export-cut/);
  assert.doesNotMatch(html(),/download=/);
  await ui.click('exportCut','');
  assert.match(html(),/download="成片视频.mp4">下载完整视频/);
  rows.results[1].status='stale';
  ui.wb.render();
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.doesNotMatch(html(),/download=|data-export-cut|src="S01-02.mp4"/);
  assert.match(html(),/版本过期/);
  assert.match(html(),/data-run-seedance-shot="S01-02"/);
  await ui.click('runSeedanceShot','S01-02');
  assert.deepEqual(ui.calls.at(-1),{review:'S01-02'});
});

test('成片审核全选后明确提交所选版本，重新生成后只开放新版本审核',async()=>{
  const ui=await harness();
  const rows=ui.state.seedanceResult={results:['S01-01','S01-02'].map(shot_id=>({
    shot_id,revision_id:shot_id+'-v1',status:'succeeded',video:{file_path:shot_id+'.mp4'}}))};
  const panel=ui.node('cutContainer');
  const boxes=rows.results.map(r=>({dataset:{clipSelect:r.shot_id},checked:false}));
  panel.querySelectorAll=selector=>selector==='[data-clip-select]'?boxes:[];
  ui.state.activeView='cut';
  ui.wb.open('cut');
  await new Promise(resolve=>setTimeout(resolve,0));
  await ui.click('selectPendingClips','');
  assert.equal(ui.node('approveSelectedClips').textContent,'通过选中（2）');
  assert.equal(ui.calls.filter(c=>c.path==='/api/node/cut/review').length,0);
  await ui.click('approveSelected','');
  assert.match(ui.calls.at(-2).message,/确认已审看.*2 镜/);
  assert.deepEqual(ui.calls.at(-1).body.clips,rows.results.map(({shot_id,revision_id})=>({shot_id,revision_id})));
  assert.match(panel.innerHTML,/data-export-cut/);
  rows.results[0].revision_id='S01-01-v2';
  ui.wb.render();
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.doesNotMatch(panel.innerHTML,/data-export-cut|data-approve-clip="S01-02"/);
  assert.match(panel.innerHTML,/data-approve-clip="S01-01"/);
});
