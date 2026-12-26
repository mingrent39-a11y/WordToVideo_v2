'use strict';

// 批量生成：服务端会把所选镜头一次性全部提交，谁先出片谁先下载，前端不再限并发。

const workflowNodes = {
  interaction: { name: '交互', title: '创作对话', summary: '梳理需求 · 多轮创作', icon: '⋯', position: [50, 11], pane: '创作对话' },
  outline: { name: '大纲', title: '大纲节点', summary: '审阅并确认定稿', icon: '≡', position: [50, 94], pane: '大纲审阅' },
  script: { name: '剧本', title: '剧本节点', summary: '规划场次 · 扩写正文', icon: '▤', position: [50, 187], pane: '拆场与正文' },
  action: { name: '动作序列', title: '动作序列节点', summary: '动作、时间和台词', icon: '⌁', position: [20, 283], pane: '动作时间轴' },
  atlas: { name: '场景图集', title: '场景图集节点', summary: '按地点选图或生成四视图', icon: '▧', position: [50, 283], pane: '场景图集' },
  art: { name: '美术资产', title: '美术资产节点', summary: '人物三视图 · 道具参考图', icon: '◫', position: [80, 283], pane: '资产预览' },
  storyboard: { name: '分镜', title: '分镜节点', summary: '合镜 · 规划机位和首帧', icon: '▥', position: [50, 399], pane: '场次与镜头' },
  camera_fallback: { name: '架设机位', title: '架设机位', summary: '已有四视图 · 选图裁剪', icon: '⌗', position: [50, 512], pane: '选图与裁剪' },
  keyframe: { name: '首帧', title: '首帧节点', summary: '生成镜头第 0 秒画面', icon: '▣', position: [50, 632], pane: '首帧预览' },
  seedance: { name: 'Seedance 视频', title: 'Seedance 视频节点', summary: '镜头规格和参考帧 · 生成视频', icon: '▷', position: [80, 632], pane: '单镜视频输入' },
  cut: { name: '视频审核与交付', title: '视频审核与交付', position: [80, 736], summary: '逐镜审核通过后，即可生成正式成片', icon: '✦', pane: '成片预览' },
  review: { name: '分镜表', title: '汇总分镜表', summary: '逐镜审阅和导出' },
};

function seedancePromptPreview(spec, selectedDuration = spec.duration_sec ?? spec.shot.duration_seconds) {
  const { scene_layout, camera_movement, shot } = spec;
  if (!shot) {
    const scale = t => Number((t / spec.duration_sec * selectedDuration).toFixed(6));
    return JSON.stringify({ scene_layout, camera_movement, music: false, shot: {
      duration_seconds: selectedDuration, characters: spec.characters,
      action_sequence: spec.action_sequence.map(a => ({
        start_seconds: scale(a.start_sec), end_seconds: scale(a.end_sec),
        action: a.action, dialogues: a.dialogues, performance_direction: a.performance_direction
      })),
      continuity_locks: spec.continuity_locks
    } }, null, 2);
  }
  const { characters, action_sequence, continuity_locks } = shot;
  const scaleTime = value => selectedDuration === shot.duration_seconds ? value
    : Number((value / shot.duration_seconds * selectedDuration).toFixed(6));
  return JSON.stringify({
    scene_layout,
    camera_movement,
    music: false,
    shot: {
      duration_seconds: selectedDuration,
      characters: characters.map(({ id, appearance }) => ({ id, appearance })),
      action_sequence: action_sequence.map(({ start_seconds, end_seconds, action, speaker, line, props }) => ({
        start_seconds: scaleTime(start_seconds), end_seconds: scaleTime(end_seconds), action,
        speaker: speaker?.trim() || undefined,
        line: line?.trim() || undefined,
        props: props?.trim() || undefined,
      })),
      continuity_locks,
    },
  }, null, 2);
}

function seedanceErrorMessage(error) {
  if (error?.details?.http_status === 401) {
    return '视频网关鉴权失败（HTTP 401）。请核对项目 .env 中的 SEEDANCE_API_KEY 和 SEEDANCE_ENDPOINT，更新后重启工作台服务。';
  }
  return error?.message || '';
}

function partiallyGenerated(key,result) {
  if(result?.all_ready!==false)return false;
  if(['camera_fallback','keyframe'].includes(key))return result.failed_shots?.length===0;
  if(!['action','storyboard'].includes(key))return false;
  const rows=result[key+'_results']??[];
  return rows.some(row=>row.status==='ready') && rows.every(row=>['ready','stale'].includes(row.status));
}

function createWorkbench({ state, creative, stages, onFrameChange, onTaskState, onAtlasChange, onStoryboardChange, onVideoReview, selectView, stageInput, runArtAsset, runScene, runCameraShots, runCameraShot, runKeyframeShot, runKeyframeShots, runSeedanceShot, runSeedanceShots, requestJson, mediaUrl, escapeHtml: h }) {
  const $ = id => document.getElementById(id);
  const cap = key => key[0].toUpperCase() + key.slice(1);
  const stageKeys = new Set(stages.map(({ key }) => key));
  const room = key => $('view' + cap(key));
  const picked = {};
  const keyframeSelected = new Set();
  const cameraSelected = new Set();
  // 视频面板里勾选要一起并行生成的镜头。
  const seedanceSelected = new Set();
  const tabs = {};
  let sceneConfig = {};
  let previewScript;
  let previewError = '';
  let pending = null;
  let revision = '';
  let atlasCatalog = null;
  let atlasCatalogLoading = false;
  let atlasCatalogError = '';
  let atlasCatalogStyle = '3d_animation';
  const atlasViewLabels = { front:'正面', left:'左侧面', right:'右侧面', back:'反面' };
  const sceneStyles = new Map([['auto', '自动匹配']]);

  function buildGraph() {
    const graph = $('flowCanvas');
    const edges = [
      [[50,71],[50,94]], [[50,154],[50,187]],
      [[50,247],[50,265],[20,265],[20,283]],
      [[50,247],[50,283]],
      [[50,247],[50,265],[80,265],[80,283]],
      [[20,343],[20,372],[44,372],[44,399]],
      [[50,343],[50,399]],
      [[56,343],[56,371],[67,371],[67,491],[56,491],[56,512]],
      [[50,459],[50,512]],
      [[44,459],[44,480],[25,480],[25,600],[44,600],[44,632]],
      [[50,572],[50,632]],
      [[80,343],[80,603],[56,603],[56,632]],
      [[62,662],[68,662]],
      [[80,692],[80,736]],
    ];
    const labels = [[35,265,'场次'],[65,265,'出镜地点'],[31,372,'动作序列'],[50,372,'视角说明'],
      [67,430,'四视图'],[50,483,'开场机位'],[25,540,'首帧布置'],[80,535,'人物与道具'],
      [50,597,'图集底图'],[65,662,'参考帧']];
    for (const [index, points] of edges.entries()) {
      for (let i = 1; i < points.length; i++) {
        const [x,y] = points[i-1], [endX,endY] = points[i];
        const segment = document.createElement('span');
        segment.className = 'edge ' + (x === endX ? 'edge-v' : 'edge-h');
        if (index === edges.length - 2) segment.classList.add('planned');
        if (i === points.length-1) segment.classList.add('arrow');
        if (endY < y) segment.classList.add('edge-up');
        segment.style.left = Math.min(x,endX) + '%';
        segment.style.top = Math.min(y,endY) + 'px';
        if (x === endX) segment.style.height = Math.abs(endY-y) + 'px';
        else segment.style.width = Math.abs(endX-x) + '%';
        segment.setAttribute('aria-hidden','true');
        graph.append(segment);
      }
    }
    for (const [x,y,label] of labels) {
      const tag = document.createElement('span');
      tag.className = 'edge-label';
      tag.style.left = x + '%';
      tag.style.top = y + 'px';
      tag.textContent = label;
      tag.setAttribute('aria-hidden','true');
      graph.append(tag);
    }
    for (const [key,node] of Object.entries(workflowNodes)) {
      if (!node.position) continue;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'flow-card' + (key === 'interaction' ? ' entry' : key === 'seedance' ? ' planned' : '');
      button.dataset.view = key;
      button.style.left = node.position[0] + '%';
      button.style.top = node.position[1] + 'px';
      button.innerHTML = `<span class="flow-icon" aria-hidden="true">${node.icon}</span><span><strong>${key === 'interaction' ? '开始交互' : node.name}</strong><small>${node.summary}</small><span class="flow-state" data-flow-state="${key}"></span></span><span class="flow-chevron" aria-hidden="true">›</span>`;
      graph.append(button);
    }
  }

  function mountPanels() {
    for (const [key,node] of Object.entries(workflowNodes)) {
      if (key === 'review' || key === 'cut') continue;
      if (!room(key)) {
        const section = document.createElement('section');
        section.id = 'view' + cap(key);
        section.className = 'view';
        section.innerHTML = `<div class="pane pane-left"><div class="pane-header"><div class="pane-title">${node.pane}</div></div><div class="pane-body" id="${key}Workspace"></div></div><div class="pane pane-right"></div>`;
        $('viewReview').before(section);
      } else if (stageKeys.has(key)) {
        const section = room(key);
        section.querySelector('.pane-title').textContent = node.pane;
        const detail = document.createElement('div');
        detail.className = 'node-review';
        detail.id = key + 'Workspace';
        section.querySelector('.pane-left .pane-body').append(detail);
      }
      room(key).querySelector('.pane-right').innerHTML = `
        <div class="pane-header"><div class="pane-title">节点交付包</div><div class="pane-tabs" aria-label="查看方式">
          ${key==='interaction'?'<button class="tab-btn" data-packet-tab="outline" type="button" hidden>实时大纲</button>':''}
          <button class="tab-btn active" data-packet-tab="fields" type="button" aria-pressed="true">字段</button>
          <button class="tab-btn" data-packet-tab="json" type="button" aria-pressed="false">JSON</button>
        </div></div><div class="pane-body" id="${key}Packets"></div>
        ${key === 'seedance' ? '<div class="pane-body video-fields-panel" id="seedancePromptFields"></div>' : ''}`;
    }
  }

  const packet = (title, route, fields, mapping, view, planned = false) =>
    ({ title, route, fields: fields ?? null, mapping, view, planned });
  const take = (value, ...keys) => value && Object.fromEntries(keys.filter(key => Object.hasOwn(value,key)).map(key => [key,value[key]]));
  const named = (key,value) => value == null ? null : { [key]:value };
  const choose = (list,key,id) => {
    const option = list?.find(item => item[id] === picked[key]) || list?.[0];
    return option || null;
  };
  const confirmed = () => state.latestTurn?.stage === 'confirmed';
  const outline = () => state.latestTurn?.draft_outline || state.session?.draft_outline;
  const locations = () => outline()?.locations?.items || outline()?.locations || [];
  const shots = () => state.storyboardResult?.storyboard_sheet?.shots || [];
  const selectOptions = (items, key, id, label) => items.map(item =>
    `<option value="${h(item[id])}" ${choose(items,key,id) === item ? 'selected' : ''}>${h(label(item))}</option>`).join('');
  const selector = (label,key,items,id,text) => items.length ? `<label>${label}<select data-pick="${key}">${selectOptions(items,key,id,text)}</select></label>` : '';
  const sceneLabel = item => item.id + ' · ' + (item.location?.name || '');
  const shotLabel = item => item.shot_id + ' · ' + (item.duration_seconds == null ? '' : item.duration_seconds + ' 秒 · ') + (item.opening_camera?.shot_size || '');
  const shotButtons = ({ shot, shotList }, key) => !shot ? '' : `<div class="shot-picker">
    <div class="shot-picker-header"><span>镜头</span><span>${h(shotLabel(shot))}</span></div>
    <div class="shot-picker-buttons" role="group" aria-label="选择镜头">
      ${shotList.map((item,index) => `<button type="button" data-shot-picker="${key}" data-shot-id="${h(item.shot_id)}"
        aria-label="镜头 ${index + 1}" aria-pressed="${item === shot}" title="${h(shotLabel(item))}">${index + 1}</button>`).join('')}
    </div>
  </div>`;
  const locationLabel = item => item.location_id + ' · ' + (item.name || '');
  const keyframeFrameStatus = shotId => {
    if (state.keyframeRunningShot === 'batch' && keyframeSelected.has(shotId)) return { label: '生成中', tone: 'running' };
    const frame = state.keyframeResult?.results?.find(item => item.shot_id === shotId);
    if (!frame) return { label: '未生成', tone: 'missing' };
    if (frame.status==='needs_review') return {label:'待复核',tone:'failed'};
    if (frame.status==='unknown') return {label:'回执待核对',tone:'failed'};
    if (frame.status === 'succeeded') return { label: '已生成', tone: 'ok' };
    if (frame.freshness && frame.freshness !== 'fresh') return { label: frame.freshness==='missing'?'缺少文件':'需更新', tone: 'failed' };
    if (frame.status === 'needs_reframe') return { label: '需重取景', tone: 'failed' };
    return { label: frame.status === 'failed' ? '失败' : (frame.status || '待生成'), tone: 'failed' };
  };
  const frameRoutes = {
    auto: ['自动', '根据前镜转场和实际机位自动选择，默认不裁切。'],
    A: ['A 独立生成', '使用本镜机位图与角色资产，独立生成首帧。'],
    B: ['B 原图编辑', '直接编辑前镜首帧。机位或画幅不兼容时改用双图参考。'],
    C: ['C 裁切编辑', '推近时先裁切前镜再编辑。无法安全裁切时沿用原图或双图参考。'],
    D: ['D 双图参考', '以本镜机位图为底图，生图时参考上一镜首帧。'],
    D1: ['D1 双图推演', '摆位时同时看本镜机位和上镜首帧，结合上镜动作推演每个人的落点。'],
    D2: ['D2 布局引导', '双图推演后，按人物框和头部中心绘制布局图，作为额外的生图参考。'],
  };
  const routeFor = id => state.storyboardResult?.keyframe_routes?.[id] ?? 'auto';
  let routeError;
  function frameRoutePicker({shot, shotList}, output) {
    if (!shot) return '';
    const id = shot.shot_id;
    const previous = shotList[shotList.indexOf(shot)-1];
    const hasPrevious = previous?.scene_id && previous.scene_id === shot.scene_id;
    const chosen = routeFor(id);
    const busy = state.keyframeRouteSave || state.busy || state.keyframeJob || state.chainRunning || state.artJob;
    const used = output?.used_route ?? (output?.status === 'succeeded'
      ? output.route_c?.path ? 'C' : output.edit_reference?.mode === 'edit' ? 'B'
        : output.edit_reference?.mode === 'reference' ? 'D' : output.edit_reference ? 'repair' : 'A'
      : null);
    const actual = used === 'repair' ? '修图' : frameRoutes[used]?.[0];
    const notice = routeError?.id === id ? routeError.message
      : state.keyframeRouteSave ? '正在保存…'
      : actual ? '上次使用 ' + actual + (output.route_fallback ? ' · ' + output.route_fallback : '') : '';
    return `<section class="frame-route" aria-label="首帧生成路由">
      <div class="shot-picker-header"><strong>首帧生成路由</strong><span>仅本镜 · 下次生成生效</span></div>
      <div class="transition-choice" role="group" aria-label="选择本镜首帧生成路由">
        ${Object.entries(frameRoutes).map(([value,[label,hint]])=>{
          const unavailable = !hasPrevious && !['auto','A'].includes(value);
          return `<button type="button" data-frame-route="${value}" data-route-shot="${h(id)}"
            aria-pressed="${chosen === value}" title="${unavailable ? '本场没有前镜' : hint}"
            ${busy || unavailable ? 'disabled' : ''}>${label}</button>`;
        }).join('')}
      </div>
      <p class="pane-note">${frameRoutes[chosen][1]}${hasPrevious ? '' : ' 本场第一镜可选自动或独立生成。'}</p>
      ${notice ? `<p class="pane-note" role="status">${h(notice)}</p>` : ''}
    </section>`;
  }

  async function saveFrameRoute(id, route) {
    const board = state.storyboardResult;
    if (!board || state.keyframeRouteSave || routeFor(id) === route) return;
    routeError = null;
    state.keyframeRouteSave = requestJson('/api/node/keyframe/route', {
      method:'POST', headers:{'content-type':'application/json'},
      body:JSON.stringify({session_id:state.session.session_id,shot_id:id,route}),
    });
    renderActive();
    try {
      const result = await state.keyframeRouteSave;
      board.keyframe_routes = result.keyframe_routes;
    } catch (error) {
      routeError = {id, message:error.status === 404 ? '请重启本地工作台以启用逐镜路由。' : '路由保存失败：' + error.message};
    } finally {
      state.keyframeRouteSave = null;
      renderActive();
    }
  }

  function cameraBatchPanel(shotList) {
    if (shotList.length<2) return '';
    const selected=shotList.filter(row=>cameraSelected.has(row.shot_id));
    const blocked=state.chainRunning || state.busy || state.seedanceJob || !stageInput('camera_fallback');
    return `<section class="batch-regenerate" aria-label="批量架设机位">
      <div class="batch-regenerate-head"><strong>批量架设机位</strong>
        <span>多镜会直接采用新机位，已有首帧可能需要更新。单镜沿用候选流程。</span></div>
      <div class="batch-shot-list">${shotList.map(({shot_id:id},index)=>
        `<label class="batch-shot${cameraSelected.has(id)?' checked':''}" title="${h(id)}">
          <input type="checkbox" data-camera-shot="${h(id)}" ${cameraSelected.has(id)?'checked':''} ${blocked?'disabled':''}>
          <span class="batch-shot-index">${index+1}</span></label>`).join('')}</div>
      <button type="button" data-run-camera-shots ${blocked || !selected.length?'disabled':''}>架设所选机位（${selected.length}）</button>
    </section>`;
  }

  function keyframeBatchPanel({ shotList }) {
    if (!shotList?.length) return '';
    const running = Boolean(state.chainRunning || state.busy || state.keyframeJob || state.artJob || state.keyframeRouteSave);
    const selected = shotList.filter(item => keyframeSelected.has(item.shot_id));
    const quality=state.configStatus?.models?.keyframe_quality;
    const cap=Number(quality?.maxImages);
    const budget=quality?.enabled && Number.isInteger(cap) && cap>0 && cap<=4
      ? '每镜最多生成 '+cap+' 张，合格 '+Number(quality.targetPasses)+' 张后停止。每张会调用一次视觉审核。'
        +(selected.length?' 选中 '+selected.length+' 镜，最多生成 '+selected.length*cap+' 张。':'')
      : quality?.enabled===false?'已关闭成图审核。每镜生成一张，需自行检查。':'';
    const blocked = selected.filter(item => !stageInput('keyframe', item.shot_id));
    const blockedReason = !state.artResult?.all_ready || state.artJob ? '请先完成美术资产，再生成首帧。'
      : '请先完成所选镜头的机位底图。';
    return `<section class="batch-regenerate" aria-label="批量重生成首帧">
      <div class="batch-regenerate-head">
        <strong>批量重生成</strong>
        <span>按各镜路由生成，依赖前镜时会等待前镜完成。</span>
      </div>
      ${budget?`<p class="pane-note">${h(budget)}</p>`:''}
      <div class="batch-shot-list">
        ${shotList.map((item, index) => {
          const status = keyframeFrameStatus(item.shot_id);
          const checked = keyframeSelected.has(item.shot_id);
          return `<label class="batch-shot batch-${status.tone}${checked ? ' checked' : ''}">
            <input type="checkbox" data-keyframe-shot="${h(item.shot_id)}" ${checked ? 'checked' : ''} ${running ? 'disabled' : ''}>
            <span class="batch-shot-index">${index + 1}</span>
            <span class="batch-shot-status">${h(status.label)}</span>
            <span class="batch-route">${frameRoutes[routeFor(item.shot_id)][0]}</span>
          </label>`;
        }).join('')}
      </div>
      <div class="batch-regenerate-actions">
        <button type="button" data-keyframe-select-pending ${running ? 'disabled' : ''}>选中未成功</button>
        <button type="button" data-keyframe-select-all ${running ? 'disabled' : ''}>全选</button>
        <button type="button" data-keyframe-select-clear ${running || !selected.length ? 'disabled' : ''}>清除</button>
        <button class="btn-primary" type="button" data-run-keyframe-shots
          ${running || !selected.length || blocked.length ? 'disabled' : ''}
          title="${blocked.length ? blockedReason : '重新生成勾选的首帧'}">
          ${state.keyframeRunningShot === 'batch' ? '正在批量生成…' : '重新生成选中 ' + selected.length + ' 张'}
        </button>
      </div>
      ${blocked.length ? `<p class="pane-note">${h(blocked.map(item => item.shot_id).join('、'))} ${blockedReason}</p>` : ''}
    </section>`;
  }
  const text = (value,fallback = '—') => h(value ?? fallback);
  const block = (title,value) => value ? `<div class="review-detail"><strong>${h(title)}</strong><p>${text(value)}</p></div>` : '';
  const gallery = (items,single = false,actions = () => '') => {
    const figures = items.filter(item => item.path || item.url).map(item => {
      const {label,path,url}=item;
      const src = h(url || mediaUrl(path));
      return `<figure><a href="${src}" target="_blank" rel="noopener"><img src="${src}" alt="${h(label)}" loading="lazy"></a><figcaption>${h(label)}</figcaption>${actions(item)}</figure>`;
    });
    return figures.length ? `<div class="node-gallery${single ? ' single' : ''}">${figures.join('')}</div>` : '';
  };

  function frameQualityPanel(frame) {
    const report=frame?.quality_review;
    if(!report?.attempts?.length)return '';
    const labels={pass:'通过',fail:'未通过',uncertain:'无法判断',error:'审核未完成',manual_pass:'人工已采用',needs_review:'待人工复核'};
    const checks={identity:'人物身份',pose:'起始姿态',props:'道具',layout:'人物站位',background:'布景',
      framing:'取景空间',concealment:'提前揭示',continuity:'跨镜连续性'};
    const heading=frame.status==='unknown'?'请先核对请求回执':labels[report.status]??'待核对';
    const rows=report.attempts.map(a=>{
      const title=['第 '+a.index+' 张',a.route==='repair'?'局部修图':a.route,labels[a.status],a.score==null?'':a.score+' 分',
        a.index===report.selected?(['needs_review','unknown'].includes(report.status)?'保留候选':'选中'):''].filter(Boolean).join(' · ');
      const details=(a.issues??[]).map(d=>checks[d.check]+' · '+d.evidence+'。'+d.fix).join('\n');
      return {label:title,path:a.image,details:details||a.error?.message};
    });
    const summary=[heading,report.attempts.length+'/'+report.max_images+' 张',
      report.previous_shot_id && '对照前镜 '+report.previous_shot_id,report.model].filter(Boolean).join(' · ');
    return `<section class="node-review frame-quality" aria-label="成图审核">
      <h3>成图审核 · ${h(summary)}</h3>
      ${rows.length>1 || frame.status!=='succeeded'?gallery(rows,false,row=>row.details?`<p>${h(row.details)}</p>`:''):block('审核结果',rows[0].label)}
      ${report.render_error?.message?block('后续尝试未完成',report.render_error.message):''}
      ${frame.status==='needs_review'?'<p class="pane-note">候选未交付。请核对画面后从版本历史人工采用，或调整本镜后重画。</p>':''}
    </section>`;
  }

  function sceneContext() {
    const atlas = state.atlasResult;
    return { atlas, atlasInput: atlas?.input };
  }

  function showAtlasCatalog() {
    if (!atlasCatalog) return `<section class="atlas-catalog"><h3>已入库场景图集</h3><p class="pane-note">${h(atlasCatalogError || '正在加载场景图集…')}</p>${atlasCatalogError ? '<button type="button" data-reload-atlas>重新加载</button>' : ''}</section>`;
    const styles = new Map(atlasCatalog.map(entry => [entry.style, entry.style_name]));
    const entries = atlasCatalog.filter(entry => !atlasCatalogStyle || entry.style === atlasCatalogStyle);
    return `<section class="atlas-catalog"><h3>已入库场景图集</h3>
      <div class="scene-controls"><label>浏览风格<select data-atlas-catalog-style><option value="" ${!atlasCatalogStyle ? 'selected' : ''}>全部风格</option>${[...styles].map(([id,label]) => `<option value="${h(id)}" ${id === atlasCatalogStyle ? 'selected' : ''}>${h(label)}</option>`).join('')}</select></label></div>
      <p class="pane-note">${entries.length} 组场景 · ${entries.reduce((sum,entry) => sum + entry.views.length,0)} 张独立视角 · 点击图片查看原图</p>
      ${entries.map(entry => `<article data-catalog-atlas="${h(entry.atlas_id)}"><h4>${h(entry.name)}</h4>${gallery(entry.views.map(view => ({ label:atlasViewLabels[view.direction], url:view.url })))}</article>`).join('') || '<p class="pane-note">该风格暂无场景图集。</p>'}
      <p><a href="/art-library" target="_blank" rel="noopener">打开完整美术图集 ↗</a></p></section>`;
  }

  async function loadAtlasCatalog() {
    if (atlasCatalogLoading) return;
    atlasCatalogLoading = true;
    atlasCatalogError = '';
    try {
      const result = await requestJson('/api/scene-atlases');
      atlasCatalog = result.entries.sort((a,b) => Number(b.style === '3d_animation') - Number(a.style === '3d_animation'));
      if (!atlasCatalog.some(entry => entry.style === atlasCatalogStyle)) atlasCatalogStyle = '';
      for (const entry of atlasCatalog) sceneStyles.set(entry.style, entry.style_name);
    } catch (error) {
      atlasCatalogError = error.message;
    } finally {
      atlasCatalogLoading = false;
      renderActive();
    }
  }

  function showSceneControls(view,context) {
    const all = [...new Map((state.scriptResult?.script?.scenes ?? [])
      .filter(scene => scene.location?.id).map(({ location }) => [location.id, {...location, location_id:location.id}])).values()];
    const place = choose(all,'place','location_id');
    const id = place?.location_id;
    const opts = [...sceneStyles].map(([key,label]) => `<option value="${h(key)}" ${key === (sceneConfig.scene_atlas_style || 'auto') ? 'selected' : ''}>${h(label)}</option>`);
    const selections = sceneConfig.scene_atlas_by_location || {};
    const selectedId = id && Object.hasOwn(selections,id) ? selections[id] : '';
    const missing=context.atlas?.unmatched?.find(p=>p.location_id===id) ??
      (!context.atlas && state.scriptResult?.atlas_preview?.selections?.find(p=>p.id===id && !p.atlas_id));
    const suggestions=new Set(missing?.alternatives?.map(e=>e.atlas_id)??[]);
    const variants = [...(atlasCatalog || [])].sort((a,b)=>Number(suggestions.has(b.atlas_id))-Number(suggestions.has(a.atlas_id)));
    const unavailable = selectedId && !variants.some(entry => entry.atlas_id === selectedId)
      ? `<option value="${h(selectedId)}" selected disabled>${h(selectedId)}</option>` : '';
    const variantOptions = variants.map(entry => `<option value="${h(entry.atlas_id)}" ${entry.atlas_id === selectedId ? 'selected' : ''}>${suggestions.has(entry.atlas_id)?'候选 · ':''}${h(entry.name)}</option>`).join('');
    const atlasDisabled = !confirmed() || !all.length || pending || state.chainRunning;
    const fields = `<label>自动匹配风格<select id="sceneAtlasStyle" ${atlasDisabled ? 'disabled' : ''}>${opts}</select></label>
        <label class="atlas-choice">使用的场景图集<select id="sceneAtlasChoice" ${atlasDisabled || (!variantOptions && !selectedId) ? 'disabled' : ''}>
          <option value="">按风格自动选择</option>${variantOptions}${unavailable}</select></label>`;
    const currentMatch = context.atlas?.matched?.find(entry => entry.location_id === id);
    const matchedAtlas = atlasCatalog?.find(entry => entry.atlas_id === currentMatch?.atlas_id);
    const versions=context.atlas?.view_versions?.filter(v=>v.location_id===id)??[];
    const shownViews=versions.length ? versions.map(v=>({...v,path:v.image,
      label:atlasViewLabels[v.direction]+' · '+(variants.find(e=>e.atlas_id===v.atlas_id)?.name || v.atlas_id || id)}))
      : matchedAtlas ? matchedAtlas.views.map(view=>({label:atlasViewLabels[view.direction],url:view.url}))
      : (context.atlas?.bindings?.[id] || []).map(image=>({label:image.id,path:image.image}));
    const actions=v=>v.revision_id?`<button type="button" data-atlas-history="${h(v.view_id)}"
      ${atlasDisabled || state.artJob || state.seedanceJob?'disabled':''}>更换底图 / 版本历史 · v${v.version}</button>`:'';
    const overview = gallery(shownViews,false,actions) + block('空间说明来源', matchedAtlas?.name || currentMatch?.atlas_id ||
          (context.atlas && id ? '此地点尚未绑定四视图，可从图集选择、手动生成或导入。' : ''));
    const errors = context.atlas?.errors || [];
    const controls = `<div class="scene-controls">${selector('地点','place',all,'location_id',locationLabel)}${fields}</div>
      <div class="action-row"><button type="button" class="btn-primary" data-preview="${view}" ${atlasDisabled ? 'disabled' : ''}>${pending ? '正在读取…' : '重新匹配四视图'}</button>
      ${state.scriptResult?.script?.packages?.scene_input?`<button type="button" class="si-open" data-generate-atlas="${h(id??'')}" ${atlasDisabled || !id?'disabled':''}>生成场景图 / 查看候选</button>`:''}
      <button type="button" data-import-atlas="${h(id??'')}" ${atlasDisabled || !id?'disabled':''}>导入本地四视图</button>
      <button type="button" data-view="storyboard">查看分镜</button></div>
      ${suggestions.size?block('可选替代 · 选择前请核对地点和画风',missing.alternatives.map(a=>a.name).join('、')):''}
      <div class="scene-review node-review"><p class="pane-note">${!all.length ? '完成剧本后可按出镜地点选择图集。' :
        '单张换图保留原空间说明。整套重新匹配会替换所有视角，空间说明改变时需重跑分镜。'}</p>
      ${previewError ? block('匹配异常',previewError) : ''}${errors.length ? block('待匹配地点',errors.join('\n')) : ''}${overview}</div>`;
    return controls + showAtlasCatalog();
  }

  function sceneOptionsFromAtlas(saved) {
    return {scene_atlas_style:saved.style||'auto',scene_atlas_by_location:saved.atlasByLocation||{},
      scene_atlas_variant:saved.variant,scene_atlas_allow_any_style:saved.allowAnyStyle};
  }

  function generateAtlas(locationId) {
    if(!locationId || pending || state.chainRunning)return;
    const project=state.session.session_id;
    openSceneImageDialog({project,locationId,style:$('sceneAtlasStyle')?.value||'auto',requestJson,mediaUrl,
      async onAdopt(result){
        if(project!==state.session?.session_id)return;
        sceneConfig=sceneOptionsFromAtlas(result.atlas_stage.input);
        try {localStorage.setItem('workflow-scene-options:'+revision,JSON.stringify(sceneConfig));} catch {}
        for(const key of ['atlas','storyboard','camera_fallback','keyframe','seedance'])
          state[key+'Result']=result[key+'_stage']??null;
        previewError='';
        if(result.storyboard_stage)onStoryboardChange();
        else onAtlasChange(result.invalidated);
        await loadAtlasCatalog();
      },
    });
  }

  function importAtlas(id) {
    const place=state.scriptResult?.script?.scenes?.find(s=>s.location?.id===id)?.location;
    const selectedStyle=$('sceneAtlasStyle')?.value || sceneConfig.scene_atlas_style || 'auto';
    const style=selectedStyle!=='auto' ? selectedStyle:state.scriptResult?.script?.visual_style?.style_id;
    if(!place || !style || pending || state.chainRunning)return;
    const project=state.session.session_id;
    const dialog=document.createElement('dialog');
    dialog.className='frame-versions atlas-import';
    dialog.innerHTML=`<form method="dialog"><strong>导入 · ${h(place.name)} · ${h(sceneStyles.get(style)??style)}</strong><button>取消</button></form>
      <p>选择同一空间的四张无人 PNG 底图，每张不超过 10 MB。导入后会保存在本机图集库，其他本地项目也可以使用。</p>
      <div class="atlas-import-grid">${Object.entries(atlasViewLabels).map(([d,title])=>`<label>${title}
        <input type="file" accept="image/png" data-file="${d}"><img hidden alt="${title}预览">
        <input type="text" maxlength="500" placeholder="可选，描述这一面的地标和位置" data-description="${d}"></label>`).join('')}</div>
      <p role="status"></p><button type="button" class="btn-primary" data-save>保存四视图并选用</button>`;
    document.body.append(dialog);
    const status=dialog.querySelector('[role=status]'),save=dialog.querySelector('[data-save]');
    const inputs=[...dialog.querySelectorAll('[data-file]')];
    const urls=new Map();
    for(const file of inputs)file.onchange=()=>{
      const image=file.nextElementSibling,selected=file.files[0];
      if(urls.has(file))URL.revokeObjectURL(urls.get(file));
      image.hidden=true;
      if(!selected)return;
      if(selected.size>10*1024*1024 || selected.type!=='image/png') {
        status.textContent='请选择 10 MB 以内的 PNG 图片。';
        file.value='';
        return;
      }
      status.textContent='';
      const url=URL.createObjectURL(selected);
      urls.set(file,url);
      image.src=url;
      image.hidden=false;
    };
    dialog.addEventListener('close',()=>{for(const url of urls.values())URL.revokeObjectURL(url);dialog.remove();},{once:true});
    dialog.addEventListener('cancel',event=>{if(save.disabled)event.preventDefault();});
    dialog.showModal();
    save.onclick=async()=>{
      if(inputs.some(file=>!file.files[0])) {status.textContent='请先选齐四个视角。';return;}
      const controls=dialog.querySelectorAll('input,button');
      controls.forEach(c=>c.disabled=true);
      status.textContent='正在校验四张底图…';
      try {
        const views={};
        for(const file of inputs) {
          const direction=file.dataset.file;
          const image=await new Promise((resolve,reject)=>{
            const reader=new FileReader();
            reader.onload=()=>resolve(reader.result);
            reader.onerror=()=>reject(Error('无法读取所选图片'));
            reader.readAsDataURL(file.files[0]);
          });
          views[direction]={image,description:dialog.querySelector('[data-description="'+direction+'"]').value.trim()};
        }
        const result=await requestJson('/api/scene-atlases/import',{method:'POST',headers:{'content-type':'application/json'},
          body:JSON.stringify({name:place.name,style,views})});
        dialog.close();
        if(state.session?.session_id!==project)return;
        const proposed={...sceneConfig,scene_atlas_style:selectedStyle,
          scene_atlas_by_location:{...sceneConfig.scene_atlas_by_location,[id]:result.atlas_id}};
        if(selectedStyle!==(sceneConfig.scene_atlas_style||'auto'))delete proposed.scene_atlas_variant;
        await loadAtlasCatalog();
        if(state.session?.session_id===project)await loadScene(false,proposed);
      } catch(error) {
        status.textContent=error.message;
        controls.forEach(c=>c.disabled=false);
      }
    };
  }

  async function loadScene(update = false, proposed = sceneConfig) {
    if (!confirmed() || !state.scriptResult?.script?.scenes?.length || pending || (update && state.chainRunning)) return false;
    const project=state.session.session_id;
    let options = proposed;
    if (update) {
      const id = room('atlas').querySelector('[data-pick="place"]')?.value;
      const style = $('sceneAtlasStyle').value;
      options = { ...options, scene_atlas_style:style };
      if (style !== (sceneConfig.scene_atlas_style || 'auto')) delete options.scene_atlas_variant;
      const choice = $('sceneAtlasChoice');
      if (id && choice && !choice.disabled) {
        const selections = { ...sceneConfig.scene_atlas_by_location, [id]:choice.value };
        if (!choice.value) delete selections[id];
        options.scene_atlas_by_location = selections;
      }
    }
    const token = {};
    pending = token;
    previewError = '';
    render();
    try {
      const result = await requestJson('/api/node/atlas', { method:'POST', headers:{'content-type':'application/json'},
        body:JSON.stringify({ session_id:state.session.session_id, ...options }) });
      if (pending !== token || state.session?.session_id!==project) return;
      sceneConfig = options;
      try { localStorage.setItem('workflow-scene-options:' + revision, JSON.stringify(options)); } catch {}
      state.atlasResult = result.atlas_stage;
      if ('camera_fallback_stage' in result) state.camera_fallbackResult=result.camera_fallback_stage;
      if ('keyframe_stage' in result) state.keyframeResult=result.keyframe_stage;
      if ('seedance_stage' in result) state.seedanceResult=result.seedance_stage;
      for (const style of result.styles || []) sceneStyles.set(style.id,style.label);
      pending = null;
      onAtlasChange(result.invalidated);
      return state.atlasResult.all_ready;
    } catch (error) {
      if (pending === token) previewError = error.message;
    } finally {
      if (pending === token) {
        pending = null;
        render();
      }
    }
  }

  function outlineReview() {
    if(creative?.enabled()) return creative.preview(true);
    const draft = outline();
    if (!draft) return '<p class="pane-note">等待交互节点生成大纲草稿。</p><button data-view="interaction" type="button">开始交互</button>';
    const dir = draft.direction || draft;
    const duration = dir.duration_range || draft.target_duration_range;
    return `<h2>${h(draft.title || draft.meta?.title_zh || draft.meta?.title_en || '大纲草稿')}</h2>
      <p>${text(draft.logline || draft.meta?.logline)}</p>
      ${block('画风',dir.visual_style?.label)}${block('镜头感',dir.camera_feel?.label)}
      ${duration ? block('目标时长',`${duration.min_sec}–${duration.max_sec} 秒`) : ''}
      ${block('地点',locations().map(item => item.name).join('、'))}
      ${block('角色',(draft.characters?.items || draft.characters || []).map(item => item.name).join('、'))}
      ${block('情节',(draft.story_beats?.items || []).map(beat => beat.visual_action).filter(Boolean).join('\n'))}
      ${state.scriptPending ? '<p class="pane-note">大纲输入已变更，请更新剧本。旧成果将按场次检查并复用。</p>' : ''}
      <button data-view="interaction" type="button">返回交互修改</button>`;
  }

  function selectedStage(key) {
    const result = state[key + 'Result'];
    const scenes = state.scriptResult?.script?.scenes || [];
    const scene = choose(scenes,key,'id');
    const sceneId = scene?.id;
    const shotList = key === 'storyboard' && sceneId ? shots().filter(item => item.scene_id === sceneId) : shots();
    const shot = choose(shotList,key + 'Shot','shot_id');
    const persistedInput = key === 'storyboard' ? result?.storyboard_inputs?.find(item => item.scene_id === sceneId) : null;
    return { result,scenes,scene,sceneId,shotList,shot,persistedInput };
  }

  async function openFrameHistory(id,{camera=false,kind,view}={}) {
    const endpoint=view?'/api/atlas-views/':kind?'/api/art-assets/':camera?'/api/cameras/':'/api/keyframes/';
    const label=view?'场景底图':kind?(kind==='character'?'角色':'道具'):camera?'机位':'首帧';
    const identity=view?{location_id:view.location_id,direction:view.direction}:kind?{asset_kind:kind,asset_id:id}:{shot_id:id};
    const dialog = document.createElement('dialog');
    dialog.className = 'frame-versions';
    const catalog=atlasCatalog??[];
    const type=view && catalog.find(e=>e.atlas_id===view.atlas_id)?.scene_type;
    const choices=view?catalog.filter(e=>!type || e.scene_type===type):[];
    dialog.innerHTML = `<form method="dialog"><strong>${h(id)} · ${label}版本</strong><button>关闭</button></form>
      ${choices.length?`<div class="review-controls"><label>从图集选择${atlasViewLabels[view.direction]}底图
        <select data-view-choice>${choices.map(e=>`<option value="${h(e.atlas_id)}">${h(e.name)} · ${h(e.style_name)}</option>`).join('')}</select></label>
        <button type="button" data-add-view>保存为候选</button></div>`:''}
      <div class="frame-version-grid"></div><p role="status">正在读取版本…</p>`;
    document.body.append(dialog);
    dialog.addEventListener('close',()=>dialog.remove(),{once:true});
    dialog.showModal();
    const notice = dialog.querySelector('p');
    const session_id = state.session.session_id;
    try {
      const readHistory=()=>requestJson(endpoint+'history?'+new URLSearchParams({session_id,...identity}));
      let data=await readHistory();
      function showHistory() {
        dialog.querySelector('.frame-version-grid').innerHTML = data.revisions.map(item=>
        `<figure><a href="${h(mediaUrl(item.path))}" target="_blank" rel="noopener"><img src="${h(mediaUrl(item.path))}" alt="版本 ${item.version}"></a>
          <figcaption>v${item.version} · ${h(item.created_at)} UTC${view?'<br>'+h(catalog.find(e=>e.atlas_id===item.atlas_id)?.name || item.atlas_id):''}${kind && item.fixed_appearance?'<br>'+h(item.fixed_appearance):''}</figcaption>
          ${item.requires_review?`<p>${h(item.issue || '请核对首帧')}</p>`:''}
          ${item.comparisons?.length?`<details><summary>查看同轮其他候选</summary>${item.comparisons.map(row=>
            `<a target="_blank" rel="noopener" href="${h(mediaUrl(row.path))}">第 ${h(row.index)} 张 · ${h(row.route)} · ${row.status==='pass'?'通过':'未通过'}${row.score==null?'':' · '+h(row.score)+' 分'}</a><br>`
          ).join('')}</details>`:''}
          ${item.id===data.selected?'<strong>当前使用</strong>':`<button type="button" data-adopt="${h(item.id)}">${item.requires_review?'人工复核并采用':'采用'} v${item.version}</button>`}</figure>`).join('');
      }
      showHistory();
      notice.textContent = view?'只替换这个方向的图片，保留分镜空间说明。请先核对地标和构图。':'采用后保留全部历史版本。点击图片可查看原图。';
      if(choices.length) dialog.querySelector('[data-add-view]').onclick=async event=>{
        const button=event.currentTarget;
        if(button.disabled || state.session?.session_id!==session_id) return;
        button.disabled=true;
        try {
          const atlas_id=dialog.querySelector('[data-view-choice]').value;
          await requestJson(endpoint+'candidates',{method:'POST',headers:{'content-type':'application/json'},
            body:JSON.stringify({...identity,session_id,atlas_id,base_id:data.base_id,request_id:crypto.randomUUID()})});
          data=await readHistory();
          showHistory();
          notice.textContent='候选已保存，当前底图未改变。点击采用可预览影响。';
        } catch(error) {notice.textContent=error.message;}
        finally {button.disabled=false;}
      };
      dialog.addEventListener('click',async event=>{
        const button=event.target.closest('[data-adopt]');
        if (!button || button.disabled || state.session?.session_id!==session_id) return;
        const buttons=dialog.querySelectorAll('[data-adopt]');
        buttons.forEach(b=>b.disabled=true);
        const pending=data.revisions.find(item=>item.id===button.dataset.adopt)?.requires_review;
        const body=JSON.stringify({session_id,...identity,revision_id:button.dataset.adopt,
          ...(pending && {confirm_review:true}),
          base_id:data.base_id,request_id:crypto.randomUUID()});
        const send=action=>requestJson(endpoint+action,{method:'POST',headers:{'content-type':'application/json'},body});
        try {
          const impact=await send('impact');
          if (!dialog.open || state.session?.session_id!==session_id) return;
          const lines=[pending?'该图未通过自动审核。已核对人物、道具和连续性，确认人工采用并允许后镜引用？':'确认采用这个版本？'];
          if (impact.restored_cameras?.length) lines.push('将自动恢复历史机位：'+impact.restored_cameras.join('、'));
          if (impact.cameras?.length) lines.push('采用后需要重新架设的机位：'+impact.cameras.join('、'));
          if (impact.restored_frames?.length) lines.push('将自动恢复历史首帧：'+impact.restored_frames.join('、'));
          if (impact.frames.length) lines.push('采用后需要检查的首帧：'+impact.frames.map(f=>f.shot_id).join('、'));
          if (impact.restored_videos?.length) lines.push('将自动恢复历史视频：'+impact.restored_videos.join('、'));
          if (impact.videos.length) lines.push('采用后需要更新的视频：'+impact.videos.join('、'));
          if (!window.confirm(lines.join('\n'))) return;
          const updated=await send('publish');
          if (state.session?.session_id!==session_id) return;
          if ('action_stage' in updated) state.actionResult=updated.action_stage;
          if ('storyboard_stage' in updated) state.storyboardResult=updated.storyboard_stage;
          if ('atlas_stage' in updated) state.atlasResult=updated.atlas_stage;
          if ('art_stage' in updated) state.artResult=updated.art_stage;
          if ('camera_fallback_stage' in updated) state.camera_fallbackResult=updated.camera_fallback_stage;
          state.keyframeResult=updated.keyframe_stage;
          state.seedanceResult=updated.seedance_stage;
          dialog.close();
          render();
          if(view) onAtlasChange?.(false);
          onFrameChange?.();
        } catch(e) { notice.textContent=e.message; }
        finally { buttons.forEach(b=>b.disabled=false); }
      });
    } catch(e) { notice.textContent=e.message; }
  }

  async function editScript(scene_id,history) {
    const session_id=state.session.session_id;
    const post=(path,body={})=>requestJson('/api/scripts/'+path,{method:'POST',
      headers:{'content-type':'application/json'},body:JSON.stringify({session_id,...body})});
    const dialog=document.createElement('dialog');
    dialog.className='frame-versions board-editor';
    dialog.innerHTML=`<form method="dialog"><strong>${history?'剧本版本历史':'编辑剧本'} · ${h(scene_id)}</strong>
      <button>关闭</button></form><section data-board-body></section><p role="status">正在读取剧本…</p>`;
    document.body.append(dialog);
    dialog.addEventListener('close',()=>dialog.remove(),{once:true});
    dialog.showModal();
    const notice=dialog.querySelector('p'),panel=dialog.querySelector('section');
    const current=()=>dialog.open && state.session?.session_id===session_id;
    try {
      const data=await post('open');
      if(!current()) return;
      const master=data.revisions.find(r=>r.id===data.selected)?.master;
      const scene=master?.[scene_id];
      if(!scene) throw Error('找不到该场次，请刷新项目');
      if(history) {
        panel.innerHTML=data.revisions.map(r=>`<article><strong>v${r.version} · ${h(r.label)}</strong>
          <p class="pane-note">${h(r.created_at)} UTC</p>
          ${block('本场正文',r.master[scene_id]?.script)}
          <details><summary>查看全剧设定与场次</summary><pre>${h(JSON.stringify(r.master,null,2))}</pre></details>
          ${r.id===data.selected?'<strong>当前使用</strong>':`
            ${r.master[scene_id]?`<button data-board-submit="revert_scene" data-id="${h(r.publication_id)}">仅恢复本场</button>`:''}
            <button data-board-submit="restore" data-id="${h(r.publication_id)}">恢复整版剧本</button>`}</article>`).join('');
      } else {
        const fields={name:'名称',role:'身份',age:'年龄',gender:'性别',appearance:'外观',story_function:'剧情作用'};
        const group=(key,title)=>`<details><summary>${title} · ${master[key].length}</summary>${
          master[key].map((a,i)=>`<article><strong>${h(a.id)}</strong>${Object.entries(fields).filter(([k])=>k in a)
            .map(([k,label])=>`<label>${label}${k==='appearance' || k==='story_function'
              ?`<textarea name="${key}-${i}-${k}" rows="2">${h(a[k])}</textarea>`
              :k==='gender'?`<select name="${key}-${i}-gender"><option value="male">男</option><option value="female" ${a.gender==='female'?'selected':''}>女</option></select>`
              :`<input name="${key}-${i}-${k}" type="${k==='age'?'number':'text'}" value="${h(a[k])}">`}</label>`).join('')}</article>`).join('')}</details>`;
        panel.innerHTML=`<label>本场地点<select name="location">${master.locations.map(l=>
          `<option value="${h(l.id)}" ${l.id===scene.location_id?'selected':''}>${h(l.name)} · ${h(l.id)}</option>`).join('')}</select></label>
          <label>预计时长（秒）<input type="number" min="1" step="1" name="duration" value="${scene.estimated_duration_sec}"></label>
          <label>剧情与对白 · 每句对白独占一行，格式为「角色名: 台词」<textarea rows="10" name="script">${h(scene.script)}</textarea></label>
          ${group('characters','全剧角色')}${group('locations','全剧地点')}${group('props','全剧道具')}
          <button class="btn-primary" data-board-submit="edit">预览影响</button>`;
      }
      notice.textContent='角色、地点和道具设定对全剧生效。仅恢复本场会沿用当前全剧设定。';
      panel.addEventListener('click',async event=>{
        const button=event.target.closest('[data-board-submit]');
        if(!button || button.disabled || !current()) return;
        const buttons=panel.querySelectorAll('button');
        buttons.forEach(b=>b.disabled=true);
        try {
          const operation=button.dataset.boardSubmit;
          const command={operation,base_id:data.base_id,request_id:crypto.randomUUID(),restore_id:button.dataset.id};
          if(operation==='revert_scene') command.scene_id=scene_id;
          if(operation==='edit') {
            const value=name=>panel.querySelector('[name="'+name+'"]').value;
            const patch={[scene_id]:{script:value('script'),location_id:value('location'),estimated_duration_sec:Number(value('duration'))}};
            for(const k of ['characters','locations','props']) patch[k]=master[k].map((item,i)=>{
              const next={...item};
              for(const field of Object.keys(item)) {
                if(field==='id') continue;
                const v=value(k+'-'+i+'-'+field);
                next[field]=field==='age'?Number(v):v||null;
              }
              return next;
            });
            command.patch=patch;
          }
          const impact=await post('impact',command);
          if(!current()) return;
          const lines=['确认发布这版剧本？'];
          for(const [key,label] of Object.entries({dialogues:'同步对白',actions:'重做动作',removed_scenes:'移除场次',
            restored_actions:'恢复动作',atlas:'重新匹配地点',removed_atlas:'移除地点',restored_atlas:'恢复图集',
            art:'更新美术',removed_art:'移除资产',restored_art:'恢复资产',storyboards:'重做分镜',restored_storyboards:'恢复分镜',shots:'同步镜头',
            cameras:'检查机位',frames:'检查首帧',videos:'更新视频',restored_cameras:'恢复机位',
            restored_frames:'恢复首帧',restored_videos:'恢复视频'}))
            if(impact[key]?.length) lines.push(label+'：'+impact[key].join('、'));
          lines.push('其余已有结果继续使用。发布不会调用模型，也不会改写大纲。');
          if(!window.confirm(lines.join('\n'))) return;
          const updated=await post('publish',command);
          if(!current()) return;
          for(const key of ['script','action','atlas','art','storyboard','camera_fallback','keyframe','seedance']) {
            state[key+'Result']=updated[key+'_stage'];
            delete state.nodeErrors[key];
          }
          transitionLoadedFor='';
          keyframeSelected.clear();
          cameraSelected.clear();
          seedanceSelected.clear();
          dialog.close();
          onStoryboardChange?.();
        } catch(e) {notice.textContent=e.message;}
        finally {buttons.forEach(b=>b.disabled=false);}
      });
    } catch(e) {notice.textContent=e.message;}
  }

  async function editAction(scene_id,action_id,history) {
    const session_id=state.session.session_id;
    const target={session_id,scene_id,action_id};
    const post=(path,command={})=>requestJson('/api/actions/'+path,{method:'POST',
      headers:{'content-type':'application/json'},body:JSON.stringify({...target,...command})});
    const dialog=document.createElement('dialog');
    dialog.className='frame-versions board-editor';
    dialog.innerHTML=`<form method="dialog"><strong>${history?'动作版本历史':'编辑动作'} · ${h(scene_id)} / ${h(action_id)}</strong>
      <button>关闭</button></form><section data-board-body></section><p role="status">正在读取动作版本…</p>`;
    document.body.append(dialog);
    dialog.addEventListener('close',()=>dialog.remove(),{once:true});
    dialog.showModal();
    const notice=dialog.querySelector('p'),panel=dialog.querySelector('section');
    const current=()=>dialog.open && state.session?.session_id===session_id;
    try {
      const data=await post('open');
      if(!current()) return;
      const unit=data.revisions.find(r=>r.id===data.selected)?.action;
      if(!unit) throw Error('找不到当前动作，请刷新项目');
      if(history) {
        panel.innerHTML=data.revisions.map(r=>`<article><strong>v${r.version} · ${h(r.label)}</strong>
          <p>${h(r.created_at)} UTC</p>${r.action?`<p>${r.action.duration_sec} 秒 · ${h(r.action.action)}</p>
          ${r.action.dialogues.map(d=>`<p>${h(d.speaker)} · ${h(d.line)}</p>`).join('')}`:''}
          ${r.id===data.selected?'<b>当前版本</b>':`${r.action?`<button data-action-submit="revert_action" data-publication="${h(r.publication_id)}">仅恢复本动作</button>`:''}
          <button data-action-submit="restore" data-publication="${h(r.publication_id)}">恢复全部场次动作</button>`}</article>`).join('');
      } else {
        panel.innerHTML=`<label>动作描述（保留原有对白标记及顺序）<textarea rows="4" name="action">${h(unit.action)}</textarea></label>
          <label>持续时间（2–15 整秒）<input name="duration" type="number" min="2" max="15" step="1" value="${unit.duration_sec}"></label>
          ${unit.dialogues.map(d=>`<label>[${h(d.id)}] ${h(d.speaker)}<textarea name="line" rows="2">${h(d.line)}</textarea></label>`).join('')}
          <button class="btn-primary" data-action-submit="edit">预览影响</button>`;
      }
      notice.textContent='修改只应用于动作和关联分镜。剧本原文、首帧描述、表演指导与视频覆盖设置保持不变。';
      panel.addEventListener('click',async event=>{
        const button=event.target.closest('[data-action-submit]');
        if(!button || button.disabled || !current()) return;
        const command={operation:button.dataset.actionSubmit,base_id:data.base_id,
          request_id:crypto.randomUUID(),restore_id:button.dataset.publication};
        const buttons=panel.querySelectorAll('button');
        buttons.forEach(b=>b.disabled=true);
        try {
          if(!history) {
            const lines=panel.querySelectorAll('[name="line"]');
            command.patch={action:panel.querySelector('[name="action"]').value,
              duration_sec:panel.querySelector('[name="duration"]').valueAsNumber,
              dialogues:unit.dialogues.map((d,i)=>({...d,line:lines[i].value}))};
          }
          const impact=await post('impact',command);
          if(!current()) return;
          const lines=['确认发布动作序列？','直接关联分镜：'+(impact.shots.join('、') || '当前无关联镜头')];
          for(const [key,label] of Object.entries({cameras:'重做机位',frames:'检查首帧',videos:'更新视频',
            restored_cameras:'恢复机位',restored_frames:'恢复首帧',restored_videos:'恢复视频'}))
            if(impact[key]?.length) lines.push(label+'：'+impact[key].join('、'));
          lines.push('发布不会调用模型。请核对相关镜头的画面和表演指导。');
          if(!window.confirm(lines.join('\n'))) return;
          const updated=await post('publish',command);
          if(!current()) return;
          for(const name of ['action','storyboard','atlas','art','camera_fallback','keyframe','seedance'])
            state[name+'Result']=updated[name+'_stage'];
          delete state.nodeErrors.action;
          transitionLoadedFor='';
          keyframeSelected.clear();
          cameraSelected.clear();
          seedanceSelected.clear();
          dialog.close();
          onStoryboardChange?.();
        } catch(e) {notice.textContent=e.message;}
        finally {buttons.forEach(b=>b.disabled=false);}
      });
    } catch(e) {notice.textContent=e.message;}
  }

  async function editStoryboard(id,action) {
    const session_id=state.session.session_id;
    const post=(path,payload)=>requestJson('/api/storyboards/'+path,{method:'POST',
      headers:{'content-type':'application/json'},body:JSON.stringify({session_id,...payload})});
    const dialog=document.createElement('dialog');
    dialog.className='frame-versions board-editor';
    const titles={edit:'编辑本镜',insert:'在本镜后新增',up:'上移',down:'下移',delete:'删除',history:'分镜版本历史'};
    dialog.innerHTML=`<form method="dialog"><strong>${titles[action]} · ${h(id)}</strong><button>关闭</button></form>
      <section data-board-body></section><p role="status">正在读取已发布分镜…</p>`;
    document.body.append(dialog);
    dialog.addEventListener('close',()=>dialog.remove(),{once:true});
    dialog.showModal();
    const notice=dialog.querySelector('p'), panel=dialog.querySelector('[data-board-body]');
    const current=()=>dialog.open && state.session?.session_id===session_id;
    try {
      const data=await post('open',{shot_id:id});
      if(!current()) return;
      const board=data.storyboard_stage;
      const shot=board.storyboard_sheet.shots.find(s=>s.shot_id===id);
      if(!shot) throw Error('镜头已被移除，请刷新项目');
      const newId='shot_'+crypto.randomUUID().slice(0,8);
      const field=(name,label,value,rows=2)=>`<label>${label}<textarea data-board-field="${name}" rows="${rows}">${h(value??'')}</textarea></label>`;
      const read=name=>dialog.querySelector('[data-board-field="'+name+'"]').value;
      const parse=name=>{try{return JSON.parse(read(name));}catch{throw Error('请检查高级字段中的 JSON 格式');}};
      const editing=action==='edit'||action==='insert';
      const frameKey=shot.first_frame?.content!=null?'content':'frame_layout';
      if(action==='history') {
        panel.innerHTML=data.revisions.map(r=>`<article><strong>v${r.version} · ${h(r.label)}</strong>
          <p>${h(r.created_at)} UTC · ${r.order.length} 镜</p><p>${h(r.order.join(' → '))}</p>
          ${r.shot?`<p>${h(id)} · v${r.shot.version} · ${h(r.shot.description)}</p>`:''}
          ${r.id===data.selected?'<b>当前版本</b>':`<button data-board-submit="restore" data-publication="${h(r.publication_id)}">恢复整版</button>
          ${r.order.includes(id)?`<button data-board-submit="revert_shot" data-publication="${h(r.publication_id)}">仅恢复 ${h(id)}</button>`:''}`}</article>`).join('');
      } else {
        const camera=shot.opening_camera??{},frame={...shot.first_frame},spec={...(shot.video_spec??shot.shot_spec)};
        const content=frame[frameKey],movement=spec.camera_movement,layout=spec.scene_layout;
        delete frame[frameKey]; delete spec.camera_movement; delete spec.scene_layout;
        const json=value=>JSON.stringify(value,null,2);
        panel.innerHTML=(editing?
          (action==='insert'?`<p>将以本镜为模板新增 ${h(newId)}。请核对动作、台词与时长。</p>`:'')+
          field('frame','首帧画面',content,3)+field('movement','运镜',movement)+field('layout','场景布局',layout)+
          `<label>与下一镜衔接<select data-board-field="transition">${transitionValues.map(([key,label])=>
            `<option value="${key}" ${key===shot.transition_to_next?'selected':''}>${h(label)}</option>`).join('')}</select></label>
          <details><summary>开场机位、人物道具与动作时间轴（JSON）</summary>
          ${field('camera','开场机位',json(camera),6)}${field('actors','首帧人物与道具',json(frame),6)}
          ${field('spec','时间轴、时长与其他镜头规格',json(spec),10)}</details>`
          :`<p>${h(titles[action])} ${h(id)}，其余镜头保留原镜号。可通过版本历史恢复。</p>`)+
          `<button type="button" class="btn-primary" data-board-submit="${action}">预览影响</button>`;
      }
      notice.textContent='确认后发布新版本。已有的转场和视频设置仍按镜号生效。';
      dialog.addEventListener('click',async event=>{
        const button=event.target.closest('[data-board-submit]');
        if(!button || button.disabled || !current()) return;
        const command={operation:button.dataset.boardSubmit,shot_id:id,base_id:data.base_id,
          request_id:crypto.randomUUID(),restore_id:button.dataset.publication};
        const buttons=dialog.querySelectorAll('[data-board-submit]');
        buttons.forEach(b=>b.disabled=true);
        try {
          if(editing) {
            if(action==='insert') command.new_shot_id=newId;
            command.patch={opening_camera:parse('camera'),first_frame:{[frameKey]:read('frame'),...parse('actors')},
              shot_spec:{...parse('spec'),camera_movement:read('movement'),scene_layout:read('layout')},
              transition_to_next:read('transition')};
          }
          const impact=await post('impact',command);
          if(!current()) return;
          const lines=['确认发布分镜？','镜头顺序：'+impact.order.join(' → ')];
          for(const [key,label] of Object.entries({added:'新增',removed:'移除',cameras:'重做机位',frames:'检查首帧',
              videos:'更新视频',restored_cameras:'恢复机位',restored_frames:'恢复首帧',restored_videos:'恢复视频'}))
            if(impact[key]?.length) lines.push(label+'：'+impact[key].join('、'));
          if(!window.confirm(lines.join('\n'))) return;
          const updated=await post('publish',command);
          if(!current()) return;
          for(const name of ['storyboard','atlas','art','camera_fallback','keyframe','seedance'])
            state[name+'Result']=updated[name+'_stage'];
          transitionLoadedFor='';
          keyframeSelected.clear();
          cameraSelected.clear();
          seedanceSelected.clear();
          picked.storyboardShot=command.new_shot_id??id;
          dialog.close();
          render();
          onStoryboardChange?.();
        } catch(e) {notice.textContent=e.message;}
        finally {buttons.forEach(b=>b.disabled=false);}
      });
    } catch(e) {notice.textContent=e.message;}
  }

  function stageReview(key,s) {
    const { result,scenes,scene,sceneId,shotList,shot } = s;
    let scenePicker = selector('场次',key,scenes,'id',sceneLabel);
    if (sceneId && state.scriptResult?.script?.packages?.action_input && ['action','storyboard'].includes(key)) {
      const blocked=state.busy || state.chainRunning || state.artJob || state.seedanceJob || pending ||
        !stageInput(key,null,sceneId);
      scenePicker += `<button type="button" data-run-scene="${key}" data-scene="${h(sceneId)}"
        ${blocked?'disabled':''}>仅运行本场${key==='action'?'动作':'分镜'}</button>`;
    }
    const shotPicker = selector('镜头',key + 'Shot',shotList,'shot_id',shotLabel);
    const controls = content => content ? `<div class="review-controls">${content}</div>` : '';
    if (key === 'script' && scene && result?.script?.packages?.action_input) {
      const disabled=state.busy || state.chainRunning || state.artJob || state.seedanceJob || pending?'disabled':'';
      return controls(scenePicker)+(creative?.script(result,sceneId)??'')+controls(`<button data-script-op="edit" data-scene="${h(sceneId)}" ${disabled}>编辑剧本</button>
        <button data-script-op="history" data-scene="${h(sceneId)}" ${disabled}>剧本版本历史${result.version?' · v'+result.version:''}</button>`)+
        block('本场地点与预计时长',scene.location.name+' · '+scene.estimated_duration_sec+' 秒')+
        block('剧情与对白',scene.script)+block('全剧角色',scene.characters.map(c=>c.name).join('、'))+
        block('全剧道具',scene.props.map(p=>p.name).join('、'));
    }
    if (key === 'script') return controls(scenePicker) + (scene ? block('场次正文',scene.script) +
      block('空间信息',scene.spatial_context) + block('锁定台词',(scene.locked_dialogue || []).map(x => `${x.speaker} · ${x.line}`).join('\n')) : '');
    if (key === 'action') {
      const actions = result?.action_results?.find(item => item.scene_id === sceneId);
      if(actions?.status==='stale') return controls(scenePicker)+block('本场动作待更新',actions.issues.join('，'));
      const editable=result?.node_id==='action_sequence_node_v3' && result.all_ready && !state.storyboardResult?.failed_scenes?.length;
      const busy=state.busy || state.chainRunning || state.artJob || state.seedanceJob;
      const button=(op,id,label)=>`<button type="button" data-action-op="${op}" data-scene="${h(sceneId)}"
        data-unit="${h(id)}" ${busy?'disabled':''}>${label}</button>`;
      const links=new Map();
      for(const shot of shotList) {
        if(shot.scene_id!==sceneId) continue;
        for(const {action_id} of shot.video_spec?.action_sequence??[]) {
          if(!links.has(action_id)) links.set(action_id,[]);
          links.get(action_id).push(shot.shot_id);
        }
      }
      return controls(scenePicker)+(actions?.action_sequence || []).map(item=>{
        const linked=links.get(item.action_id)??[];
        return `<div class="review-detail"><span class="act-time">${item.duration_sec ?? (text(item.start_seconds)+"–"+text(item.end_seconds))} 秒</span>${text(item.action)}
          ${(item.dialogues||[]).map(d=>`<p>${text(d.speaker)} · ${text(d.line)}</p>`).join("")}
          ${item.line ? `<p>${text(item.speaker)} · ${text(item.line)}</p>` : ''}
          ${editable?`<p class="pane-note">${h(item.action_id)} · ${linked.length?'关联镜头 '+linked.map(id=>
            `<button type="button" data-action-shot="${h(id)}">${h(id)} ↗</button>`).join(' '):'暂无关联镜头'}</p>
            ${controls(button('edit',item.action_id,'编辑动作')+button('history',item.action_id,'版本历史'))}`:''}</div>`;
      }).join('');
    }
    if (key === 'storyboard') {
      if(result?.pending_script?.[sceneId]) return controls(scenePicker)+block('本场分镜待更新','剧本已修改。完成动作和地点匹配后，运行分镜即可更新受影响场次。');
      if(!shot) {
        const draft=result?.storyboard_results?.find(row=>row.scene_id===sceneId);
        return controls(scenePicker+shotPicker)+(draft?.status==='ready'
          ? block('本场分镜已生成',draft.shots.length+' 镜。全部场次完成后可编辑和架设机位。') : '');
      }
      const index=shotList.indexOf(shot);
      const busy=state.busy || state.chainRunning || state.artJob || state.seedanceJob;
      const button=(op,label,disabled=false)=>`<button type="button" data-board-op="${op}" data-board-shot="${h(shot.shot_id)}"
        ${busy||disabled||!result.all_ready?'disabled':''}>${h(label)}</button>`;
      return controls(scenePicker+shotPicker)+controls(button('edit','编辑本镜')+button('insert','在后面加镜')+
        button('up','上移',index<=0)+button('down','下移',index===shotList.length-1)+button('delete','删除',shotList.length<2)+
        button('history','分镜版本历史'+(result.version?' · v'+result.version:'')))+
        block('镜内动作',shot.video_spec?.action_sequence?.map(a=>
          a.action_id+' · '+a.start_sec+'–'+a.end_sec+' 秒 · '+a.action+
          (a.dialogues??[]).map(d=>'\n['+d.id+'] '+d.speaker+' · '+d.line).join('')).join('\n'))+
        block('开场机位',shot.opening_camera?.angle || shot.opening_camera?.composition?.description || shot.opening_camera?.reference_view_id)+
        block('首帧',shot.first_frame?.content || shot.first_frame?.frame_layout)+block('合镜理由',shot.grouping_reason)+
        block('运镜与切点',[shot.camera_movement,shot.transition_to_next].filter(Boolean).join(' · '));
    }
    if (key === 'art') {
      const groups = {
        character: { name:'人物', items:(result?.characters || []).map(item => ({ ...item,label:item.name || item.id, path:item.image })) },
        prop: { name:'道具', items:(result?.props || []).map(item => ({ ...item,label:item.name || item.id, path:item.image })) },
      };
      const category = picked.artKind || 'character';
      const disabled=state.artJob || state.chainRunning || state.busy || state.seedanceJob ? ' disabled':'';
      const pending=Object.keys(result?.candidates??{});
      const actions=item=>`<div class="review-controls">
        ${item.revision_id?`<button type="button" data-art-history="${h(item.id)}" data-kind="${category}"${disabled}>${pending.some(k=>k.endsWith('/'+category+'/'+item.id))?'比较新候选':'版本历史 · v'+item.version}</button>`:''}
        ${result.asset_plan && !result.pending_assets?.length?`<button type="button" data-run-art="${h(item.id)}" data-kind="${category}"${disabled}>单独重画</button>`:''}
      </div>`;
      return result ? block('运行美术将补齐',result.pending_assets?.join('、'))+`<div class="review-controls"><label>资产类型<select data-pick="artKind">${Object.entries(groups).map(([id,group]) =>
        `<option value="${id}" ${id === category ? 'selected' : ''}>${group.name}</option>`).join('')}</select></label></div>` +
        (gallery(groups[category].items,false,actions) || '<p class="pane-note">此类资产暂无成图。</p>') : '';
    }
    const output = result?.results?.find(item => item.shot_id === shot?.shot_id);
    if (key === 'camera_fallback') {
      const meta = output?.meta;
      const box = meta?.crop_box;
      const busy=state.chainRunning || state.busy || state.seedanceJob;
      const attempt=result?.shot_attempt?.shot_id===shot?.shot_id ? result.shot_attempt : null;
      const candidate=attempt && Object.keys(result.candidates || {}).length;
      const actions=shot ? controls(`<button type="button" class="btn-primary" data-run-camera-shot="${h(shot.shot_id)}"
        ${busy || !stageInput(key,shot.shot_id)?'disabled':''}>${output?.revision_id?'重新架设本镜机位':'生成本镜机位'}</button>
        ${output?.revision_id ? `<button type="button" data-camera-history="${h(shot.shot_id)}" ${busy?'disabled':''}>
        ${candidate?'比较新候选':'机位版本历史'} · v${output.version}</button>` : ''}`) : '';
      return shotButtons(s,key) + actions + cameraBatchPanel(shotList) + (attempt?.issue ? block('本次取景失败',attempt.issue) : '') + transitionEditor(s) + gallery([
        { label:'场景原图 · ' + meta?.reference_view_id, path:meta?.source_image },
        { label:meta?.method === 'crop' ? '裁剪底图' : meta?.note ? '退回整图 · 景别未匹配' : '保留整图', path:output?.camera_base_image },
        { label:'候选裁剪 · 需确认', path:output?.preview_image },
      ]) + block('裁剪框', box && `左 ${box.x} px · 上 ${box.y} px · ${box.width} × ${box.height} px`) +
        block('参考图调整', meta?.requested_view_id && meta.requested_view_id !== meta.reference_view_id
          ? `${meta.requested_view_id} → ${meta.reference_view_id}` : '') +
        block('本镜取景', [meta?.seat_framing?.label, meta?.target_shot_size, output?.framing?.opening_camera?.angle]
          .filter(Boolean).join(' · ')) +
        block(output?.warning ? '已交付 · 构图偏差' : '构图说明', output?.issue || output?.warning || meta?.note || result?.framing_note);
    }
    const path = output?.first_frame_image || output?.first_frame?.file_path || output?.candidate_image;
    const placements = output?.placement_plan?.placements || [];
    const attempt = result?.shot_attempts?.find(row=>row.shot_id===shot?.shot_id) ??
      (result?.shot_attempt?.shot_id === shot?.shot_id ? result?.shot_attempt : null);
    const pendingReview=Object.keys(result?.pending_reviews??{}).some(key=>key.endsWith('/'+shot?.shot_id));
    const shotAction = key === 'keyframe' && shot ? controls(`<button class="btn-primary" type="button" data-run-keyframe-shot="${h(shot.shot_id)}"
      ${state.chainRunning || state.busy || state.keyframeRouteSave || !stageInput('keyframe',shot.shot_id) ? 'disabled' : ''}>
      ${state.keyframeRunningShot === shot.shot_id ? '正在生成本镜…' : pendingReview ? '重新出图（可能计费）' : path ? '重新生成本镜首帧' : '生成本镜首帧'}</button>
      ${result?.publication_id && (output?.revision_id || pendingReview) ? `<button type="button" data-frame-history="${h(shot.shot_id)}"
        ${state.chainRunning || state.busy ? 'disabled' : ''}>${pendingReview?'复核候选与版本历史':Object.values(result.candidates || {}).length && result.shot_attempt?.shot_id===shot.shot_id ? '比较新候选' : '版本历史'}</button>` : ''}`) : '';
    return (key === 'keyframe' ? shotButtons(s,key) + frameRoutePicker(s,output) + shotAction + keyframeBatchPanel(s) : controls(shotPicker)) +
      (output?.route_c && !output.route_fallback ? block('Route C', output.route_c.path ? '已裁切前镜 · ' + output.route_c.inliers + ' 个匹配内点' : '沿用原路由 · ' + output.route_c.reason) : '') +
      gallery([ { label:'首帧', path:output?.quality_review && output.status!=='succeeded'?null:path },
      ...(output?.placement_plan?.layout_image ? [{label:'D2 · 人物布局图', path:output.placement_plan.layout_image}] : []),
      ...(output?.route_c?.path ? [{label:'Route C · 编辑前底图',path:output.route_c.path}] : []),
      ...(output?.previous_frame_image ? [{ label: '补跑前的首帧', path: output.previous_frame_image }] : []),
    ],true) +
      (key==='keyframe'?frameQualityPanel(attempt?.quality_review?attempt:output):'')+
      (key === 'keyframe' && shot ? videoPromptEditor(key, shot) : '') +
      (key === 'keyframe' && output ? block('该首帧使用的底图来源',
        (output.camera_source ?? result.camera_source) === 'camera_fallback' ? workflowNodes.camera_fallback.name : '历史首帧') : '') +
      (key === 'keyframe' && output?.edit_reference ? block('生图参考', output.edit_reference.mode === 'repair'
        ? ['修补本镜已有首帧', output.continuity_reference_shot_id && ('连续参考 ' + output.continuity_reference_shot_id)].filter(Boolean).join(' · ')
        : output.edit_reference.shot_id + (output.edit_reference.mode === 'edit' ? ' · 沿用构图'
          : output.continuity_reference_shot_id ? ' · 场景与道具连续参考' : ' · 人物与道具参考')) : '') +
      (output?.placement_plan?.continuity_locks?.length ? block('空间连续性', output.placement_plan.continuity_locks.join('\n')) : '') +
      (output?.placement_plan?.conflicts?.length ? block('构图冲突', output.placement_plan.conflicts.join('\n')) : '') +
      (key === 'keyframe' && placements.length ? block('底图人物摆位', placements.map(person =>
        [person.character_id, person.previous_position, person.movement, person.position, person.relative_position, person.pose, person.occlusion].filter(Boolean).join(' · ')).join('\n')) : '') +
      (key === 'keyframe' ? block('摆位说明', result?.placement_note) : '') +
      (key === 'keyframe' ? block('取景调整原因', output?.reframe_reason) : '') +
      (key === 'keyframe' && attempt?.status !== 'succeeded' ? block('本次生成失败', attempt?.issue) : '') +
      block('生成结果',path && output?.status === 'needs_review' && !output?.quality_review ? '已生成' : output?.issue || output?.status);
  }

  function videoSpec(s) {
    const shot = s.shot;
    const image = state.keyframeResult?.results?.find(item => item.shot_id === shot?.shot_id);
    const path = image?.freshness && image.freshness!=='fresh' ? null : image?.first_frame?.file_path || image?.first_frame_image;
    return { shot,path };
  }

  // 视频 Prompt 覆盖：工作台直接改、按镜保存，seedance-node-v1 生成时优先用这里的文本。
  let videoPrompts = {};
  let videoPromptsFor = '';
  let videoPromptsLoading = false;
  let videoPromptSaving = false;
  let videoPromptDrafts = {};
  let videoPromptNotice = '';
  let videoFieldErrors = {};
  let videoFieldDurationChanged = {};
  let videoModes = {};
  let videoModeSaving = false;
  let videoModeNotice = '';
  let videoDurations = {};
  let videoDurationLimits = { min: 4, max: 15 };
  let videoDurationSaving = false;
  let videoDurationNotice = '';
  // 「架设机位」面板的衔接方式覆盖：shot_id → continuous/cut/scene_end；缺省跟随分镜。
  let transitionOverrides = {};
  let transitionDefaults = {};
  let transitionLoadedFor = '';
  let transitionLoading = false;
  let transitionSaving = false;
  let transitionNotice = '';
  const transitionValues = [
    ['continuous', 'continuous · 连续'],
    ['cut', 'cut · 切镜'],
    ['scene_end', 'scene_end · 场结束'],
  ];

  // 分镜时长传到网关前会四舍五入并夹进模型区间（与服务端 normalizePlanDurations 一致）。
  const normalizeDuration = value => typeof value !== 'number' || !Number.isFinite(value) ? value
    : Math.min(videoDurationLimits.max, Math.max(videoDurationLimits.min, Math.round(value)));
  const videoDuration = shot => normalizeDuration(videoDurations[shot.shot_id] ?? shot.shot_spec?.shot?.duration_seconds ?? shot.duration_seconds);

  function durationSelector(shot, busy) {
    const chosen = videoDurations[shot.shot_id];
    const original = shot.shot_spec?.shot?.duration_seconds ?? shot.duration_seconds;
    const effective = videoDuration(shot);
    const roundedNote = chosen == null && effective !== original ? `，提交按 ${effective} 秒` : '';
    const options = [];
    for (let seconds = Math.ceil(videoDurationLimits.min); seconds <= videoDurationLimits.max; seconds++) {
      options.push(`<option value="${seconds}"${chosen === seconds ? ' selected' : ''}>${seconds} 秒</option>`);
    }
    return `<select data-seedance-duration="${h(shot.shot_id)}" aria-label="${h(shot.shot_id)} 生成时长"${busy ? ' disabled' : ''}>
      <option value=""${chosen == null ? ' selected' : ''}>跟随分镜（${h(original)} 秒${roundedNote}）</option>${options.join('')}
    </select>`;
  }

  function generatedPrompt(shot) {
    try {
      if (!shot?.shot_spec) return '';
      const frame = state.keyframeResult?.results?.find(item => item.shot_id === shot.shot_id);
      const camera = frame?.camera_override ?? state.camera_fallbackResult?.results?.find(item => item.shot_id === shot.shot_id);
      const framing = camera?.framing;
      const spec = framing ? {
        ...shot.shot_spec,
        scene_layout: framing.scene_layout,
        camera_movement: framing.camera_movement ?? shot.camera_movement,
      } : shot.shot_spec;
      return seedancePromptPreview(shot.video_spec ? {
        ...shot.video_spec, scene_layout: spec.scene_layout, camera_movement: spec.camera_movement
      } : spec, videoDuration(shot));
    } catch {
      return '';
    }
  }

  async function loadVideoPrompts() {
    const sid = state.session?.session_id;
    if (!sid || videoPromptsLoading || videoPromptsFor === sid) return;
    videoPromptsLoading = true;
    renderActive();
    try {
      const result = await requestJson('/api/node/seedance/prompts?session_id=' + encodeURIComponent(sid));
      if (state.session?.session_id === sid) {
        videoPrompts = result.prompts || {};
        videoModes = result.modes || {};
        videoDurations = result.durations || {};
        videoDurationLimits = result.duration_limits || { min: 4, max: 15 };
        videoPromptsFor = sid;
        videoPromptNotice = '';
      }
    } catch (error) {
      videoPromptNotice = '读取已保存 Prompt 失败：' + error.message;
    } finally {
      videoPromptsLoading = false;
      renderActive();
    }
  }

  async function saveVideoPrompt(shotId, reset = false, fromFields = false) {
    const sid = state.session?.session_id;
    if (!sid || videoPromptsFor !== sid || videoPromptsLoading || videoPromptSaving) return;
    const prompt = reset ? null : videoPromptDrafts[shotId];
    if (prompt === undefined) return;
    if (!reset && Object.keys(videoFieldErrors[shotId] || {}).length) return;
    videoPromptSaving = true;
    videoPromptNotice = '正在保存…';
    renderActive(true);
    try {
      // 字段里的总时长也用于实际视频执行，避免正文与生成参数不一致。
      if (fromFields && !reset && videoFieldDurationChanged[shotId]) {
        const duration = JSON.parse(prompt).shot.duration_seconds;
        const shot = shots().find(item => item.shot_id === shotId);
        if (duration !== videoDuration(shot)) {
          if (!Number.isSafeInteger(duration) || duration < videoDurationLimits.min || duration > videoDurationLimits.max) {
            throw new Error(`总时长必须是 ${videoDurationLimits.min}～${videoDurationLimits.max} 秒之间的整数`);
          }
          const result = await requestJson('/api/node/seedance/duration', { method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ session_id: sid, shot_id: shotId, duration_seconds: duration }) });
          if (state.session?.session_id !== sid) return;
          updateVideoState(result);
          videoDurations = result.durations || {};
        }
      }
      const result = await requestJson('/api/node/seedance/prompt', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ session_id: sid, shot_id: shotId, prompt }) });
      if (state.session?.session_id === sid) {
        updateVideoState(result);
        videoPrompts = result.prompts || {};
        delete videoPromptDrafts[shotId];
        delete videoFieldErrors[shotId];
        delete videoFieldDurationChanged[shotId];
        videoPromptNotice = prompt?.trim() ? '已保存，生成视频时使用这段 Prompt' : '已恢复自动生成';
      }
    } catch (error) {
      if (state.session?.session_id === sid) videoPromptNotice = '保存失败：' + error.message;
    } finally {
      videoPromptSaving = false;
      renderActive(true);
    }
  }

  async function saveVideoMode(shotId, mode) {
    const sid = state.session?.session_id;
    if (!sid || videoModeSaving || videoDurationSaving || videoPromptsLoading || state.seedanceJob || state.chainRunning) return;
    videoModeSaving = true;
    videoModeNotice = '正在保存视频模式…';
    renderActive();
    try {
      const result = await requestJson('/api/node/seedance/mode', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ session_id: sid, shot_id: shotId, mode: mode || null }) });
      if (state.session?.session_id === sid) {
        updateVideoState(result);
        videoModes = result.modes || {};
        videoModeNotice = shotId + (mode ? ' 已保存为 ' + mode : ' 已恢复跟随分镜');
      }
    } catch (error) {
      if (state.session?.session_id === sid) videoModeNotice = '视频模式保存失败：' + error.message;
    } finally {
      videoModeSaving = false;
      renderActive();
    }
  }

  async function loadTransitionOverrides() {
    const sid = state.session?.session_id;
    if (!sid || transitionLoading || transitionLoadedFor === sid) return;
    transitionLoading = true;
    try {
      const result = await requestJson('/api/node/storyboard/transitions?session_id=' + encodeURIComponent(sid));
      if (state.session?.session_id === sid) {
        transitionOverrides = result.overrides || {};
        transitionDefaults = result.defaults || {};
        transitionLoadedFor = sid;
        transitionNotice = '';
      }
    } catch (error) {
      transitionNotice = '读取衔接方式失败：' + error.message;
    } finally {
      transitionLoading = false;
      renderActive();
    }
  }

  // transition 为 null 表示删除覆盖，回到分镜节点输出的值。
  async function saveTransition(shotId, transition) {
    const sid = state.session?.session_id;
    if (!sid || transitionSaving || state.chainRunning || state.busy) return;
    transitionSaving = true;
    transitionNotice = '正在保存衔接方式…';
    renderActive();
    try {
      const result = await requestJson('/api/node/storyboard/transition', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ session_id: sid, shot_id: shotId, transition }) });
      if (state.session?.session_id === sid) {
        updateVideoState(result);
        transitionOverrides = result.overrides || {};
        transitionNotice = shotId + (transition ? ' 已覆盖为 ' + transition : ' 已恢复跟随分镜');
        // 本地同步到分镜结果，首帧/Seedance 面板无需刷新就能看到新值。
        const shot = shots().find(item => item.shot_id === shotId);
        if (shot) shot.transition_to_next = transition ?? transitionDefaults[shotId] ?? shot.transition_to_next;
      }
    } catch (error) {
      if (state.session?.session_id === sid) transitionNotice = '衔接方式保存失败：' + error.message;
    } finally {
      transitionSaving = false;
      renderActive();
    }
  }

  function transitionEditor({ shot }) {
    if (!shot) return '';
    const sid = shot.shot_id;
    const fallback = transitionDefaults[sid] ?? shot.transition_to_next ?? '';
    const override = transitionOverrides[sid] ?? '';
    const analysis=fallback==='scene_end'?null:state.camera_fallbackResult?.results?.find(row=>row.shot_id===sid)?.transition_analysis;
    const defaultTransition = analysis?.transition || fallback;
    const effective = override || defaultTransition;
    const busy = transitionSaving || Boolean(state.chainRunning || state.busy);
    return `<section class="node-review transition-editor" aria-label="衔接方式">
      <h3>衔接方式 transition_to_next</h3>
      <p class="pane-note">作用于首帧链帧参考、Seedance 首尾帧/仅首帧编排和分镜表；分镜节点原输出保持不动。Seedance 面板里显式选过视频模式的镜头以视频模式为准。</p>
      <div class="transition-choice" role="group" aria-label="选择衔接方式">
        ${transitionValues.map(([value, label]) => `<button type="button" data-transition-shot="${h(sid)}" data-transition-value="${value}"
          aria-pressed="${effective === value}"${busy ? ' disabled' : ''}>${label}</button>`).join('')}
      </div>
      <div class="transition-meta">
        <button type="button" data-transition-reset="${h(sid)}"${busy || !override ? ' disabled' : ''}>恢复默认${defaultTransition ? '（' + h(defaultTransition) + '）' : ''}</button>
        <span class="transition-badge">${override ? '已覆盖' : analysis?.transition?'跟随机位':'跟随分镜'}</span>
        <span class="pane-note">分镜默认：${h(fallback || '未标注')}${override ? ' · 当前生效：' + h(override) : ''}</span>
      </div>
      ${analysis?.transition?block('机位判定', [analysis.transition,analysis.reason,
        Number.isFinite(analysis.center_offset) && '中心偏移 '+(100*analysis.center_offset).toFixed(1)+'%',
        Number.isFinite(analysis.zoom_ratio) && '取景倍率 '+analysis.zoom_ratio.toFixed(2),
        Number.isFinite(analysis.overlap_ratio) && '重叠 '+(100*analysis.overlap_ratio).toFixed(1)+'%'].filter(Boolean).join(' · ')):''}
      ${transitionNotice ? `<p class="pane-note" role="status">${h(transitionNotice)}</p>` : ''}
    </section>`;
  }

  function seedanceMode(shot) {
    const list = shots();
    const next = list[list.findIndex(item => item.shot_id === shot.shot_id) + 1];
    const nextFrame = state.keyframeResult?.results?.find(item => item.shot_id === next?.shot_id);
    const tail = nextFrame?.freshness && nextFrame.freshness!=='fresh' ? null : nextFrame?.first_frame?.file_path || nextFrame?.first_frame_image;
    const chosen = videoModes[shot.shot_id] ?? '';
    const transition = chosen || shot.transition_to_next;
    const error = chosen === 'continuous' && !tail
      ? next ? '下一镜 ' + next.shot_id + ' 缺首帧，请先生成或改选 cut' : '没有下一镜，请改选 cut' : '';
    const linked = nextFrame?.continuity_reference_shot_id === shot.shot_id || nextFrame?.edit_reference?.shot_id === shot.shot_id;
    const warning = transition === 'continuous' && tail && !linked
      ? '未找到下一镜参考本镜生成的记录。请核对人物与门框、桌椅的相对位置。若站位不符，保持连续模式并重新生成下一镜首帧。' : '';
    return { chosen, next, tail, error, warning, mode: transition === 'continuous' && tail ? 'continuous' : 'cut' };
  }

  async function saveVideoDuration(shotId, value) {
    const sid = state.session?.session_id;
    if (!sid || videoDurationSaving || videoModeSaving || videoPromptsLoading || state.seedanceJob || state.chainRunning) return;
    videoDurationSaving = true;
    videoDurationNotice = '正在保存生成时长…';
    renderActive();
    try {
      const result = await requestJson('/api/node/seedance/duration', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ session_id: sid, shot_id: shotId, duration_seconds: value === '' ? null : Number(value) }) });
      if (state.session?.session_id === sid) {
        updateVideoState(result);
        videoDurations = result.durations || {};
        videoDurationNotice = shotId + (value === '' ? ' 已恢复分镜时长' : ' 生成时长已保存为 ' + value + ' 秒');
      }
    } catch (error) {
      if (state.session?.session_id === sid) videoDurationNotice = '生成时长保存失败：' + error.message;
    } finally {
      videoDurationSaving = false;
      renderActive();
    }
  }

  // 有首帧、能直接生成的镜头（并行批量用）。
  function seedanceReadyShots() {
    return shots().filter(item => {
      const frame = state.keyframeResult?.results?.find(x => x.shot_id === item.shot_id);
      return (!frame?.freshness || frame.freshness==='fresh') && Boolean(frame?.first_frame?.file_path || frame?.first_frame_image) && !seedanceMode(item).error;
    }).map(item => item.shot_id);
  }

  /** 每出一镜就展示一镜：所有已生成结果按镜列出，视频直接可播，并给出本地文件路径。 */
  function updateVideoState(data) {
    if ('seedance_stage' in data) state.seedanceResult=data.seedance_stage;
    if (state.keyframeResult && data.publication_id) state.keyframeResult.publication_id=data.publication_id;
  }

  function videoIssue(item) {
    if (item.status==='unverified') return '旧项目视频，生成参数不完整，仅供预览';
    if (item.status==='missing') return '视频文件缺失或损坏';
    if (item.status==='pending_validation') return '首尾帧或生成参数待校验';
    return '生成输入已变化，需更新';
  }

  async function openVideoHistory(id) {
    const session_id=state.session.session_id;
    const dialog=document.createElement('dialog');
    dialog.className='frame-versions';
    dialog.innerHTML=`<form method="dialog"><strong>${h(id)} · 视频版本</strong><button>关闭</button></form>
      <p role="status">正在读取版本…</p><div class="frame-version-grid"></div>`;
    document.body.append(dialog);
    dialog.addEventListener('close',()=>dialog.remove(),{once:true});
    dialog.showModal();
    const notice=dialog.querySelector('p');
    try {
      const data=await requestJson('/api/videos/history?'+new URLSearchParams({session_id,shot_id:id}));
      if (!dialog.open || state.session?.session_id!==session_id) return;
      notice.textContent=data.revisions.length ? '可预览历史视频。只有首尾帧、提示词和生成参数都匹配的版本可以采用。' : '暂无历史版本';
      dialog.querySelector('.frame-version-grid').innerHTML=data.revisions.map(item=>{
        const selected=item.revision_id===data.selected;
        const review={approved:'已通过',pending_review:'待审核',rejected:'已退回'}[item.review_status];
        const refs=item.frame_inputs.map(f=>(f.role==='last_frame'?'尾帧 ':'首帧 ')+f.shot_id).join(' · ');
        return `<figure>
          ${item.video ? `<video controls playsinline preload="metadata" src="${h(mediaUrl(item.video.file_path))}"></video>` : ''}
          <strong>v${item.version} · ${item.duration_seconds ? h(item.duration_seconds)+' 秒' : '旧版'}${selected && item.status==='succeeded'?' · 当前使用':''}</strong>
          <figcaption>${h(refs)}<br>${h(item.model || '')}<br>${h(item.created_at)} UTC</figcaption>
          ${review ? `<span class="clip-state ${h(item.review_status)}">${review}</span>` : ''}
          ${item.review_reason ? `<p class="clip-reason">${h(item.review_reason)}</p>` : ''}
          ${item.status!=='succeeded' ? h(videoIssue(item)) : selected ? '' :
            `<button type="button" data-select-video="${h(item.revision_id)}">采用 v${item.version}</button>`}
        </figure>`;
      }).join('');
      dialog.addEventListener('click',async event=>{
        const button=event.target.closest('[data-select-video]');
        if (!button || button.disabled || state.session?.session_id!==session_id) return;
        const buttons=dialog.querySelectorAll('[data-select-video]');
        buttons.forEach(b=>b.disabled=true);
        try {
          const result=await requestJson('/api/videos/publish',{method:'POST',headers:{'content-type':'application/json'},
            body:JSON.stringify({session_id,shot_id:id,base_id:data.base_id,revision_id:button.dataset.selectVideo,request_id:crypto.randomUUID()})});
          if (state.session?.session_id!==session_id) return;
          updateVideoState(result);
          dialog.close();
          render();
        } catch (error) { notice.textContent=error.message; }
        finally { buttons.forEach(b=>b.disabled=false); }
      });
    } catch(error) { notice.textContent=error.message; }
  }

  function seedanceResultsGallery() {
    const results = state.seedanceResult?.results || [];
    if (!results.length) return '';
    const cards = results.map(item => {
      const path = item.video?.file_path;
      const modeLabel = item.mode === 'continuous' ? '首帧 + 尾帧模式' : '首帧模式';
      if (item.status === 'succeeded' && path) {
        return `<figure class="video-card" data-video-shot="${h(item.shot_id)}">
          <video class="shot-video" controls preload="metadata" src="${h(mediaUrl(path))}"></video>
          <figcaption>${h(item.shot_id)} · ${h(modeLabel)} · 任务 ${h(item.task_id || '—')}<br>
          <code class="video-path">已保存：${h(path)}</code></figcaption>
        </figure>`;
      }
      const label = item.status === 'running' || item.status === 'queued' ? '生成中…'
        : item.frame_invalidated ? videoIssue(item) : item.status === 'blocked' ? '未提交' : item.status;
      return `<p class="pane-note" data-video-shot="${h(item.shot_id)}">${h(item.shot_id)}：${h(label)}${item.error ? ' · ' + h(seedanceErrorMessage(item.error)) : ''}</p>`;
    }).join('');
    return `<section class="node-review" id="seedanceResults"><h3>视频结果（${results.filter(item => item.status === 'succeeded').length}/${results.length}）</h3>
      <button type="button" data-view="cut" class="btn-primary">审核视频与交付 →</button>${cards}</section>`;
  }

  /** 勾选镜头并行生成：可以只选几个，也可以一键全选/选未生成/生成全部。 */
  function seedancePicker(busy) {
    const resultById = new Map((state.seedanceResult?.results || []).map(item => [item.shot_id, item]));
    const rows = shots().map(item => {
      const sid = item.shot_id;
      const frame = state.keyframeResult?.results?.find(x => x.shot_id === sid);
      const modeInfo = seedanceMode(item);
      const ready = (!frame?.freshness || frame.freshness==='fresh') && Boolean(frame?.first_frame?.file_path || frame?.first_frame_image) && !modeInfo.error;
      const res = resultById.get(sid);
      const status = modeInfo.error ? '缺尾帧' : !ready ? '缺首帧'
        : !res ? '未生成'
          : res.frame_invalidated ? videoIssue(res) : res.status === 'succeeded' ? '已生成'
            : res.status === 'running' || res.status === 'queued' ? '生成中' : res.status;
      const mode = modeInfo.mode === 'continuous' ? '首尾帧' : '首帧';
      const tone = ready && status === '已生成' ? 'ok' : ready ? 'todo' : 'off';
      return `<div class="seedance-pick">
        <label><input type="checkbox" data-seedance-select="${h(sid)}"${seedanceSelected.has(sid) ? ' checked' : ''}${ready && !busy ? '' : ' disabled'}>
        <span>${h(sid)} · ${h(mode)} · ${h(videoDuration(item) ?? '?')}s</span></label>
        ${durationSelector(item, busy)}
        <select data-seedance-mode="${h(sid)}" aria-label="${h(sid)} 视频模式"${busy ? ' disabled' : ''}>
          <option value=""${modeInfo.chosen ? '' : ' selected'}>跟随分镜</option>
          <option value="continuous"${modeInfo.chosen === 'continuous' ? ' selected' : ''}${modeInfo.next ? '' : ' disabled'}>continuous（首尾帧）</option>
          <option value="cut"${modeInfo.chosen === 'cut' ? ' selected' : ''}>cut（仅首帧）</option>
        </select>
        <span class="seedance-pick-status ${tone}">${h(status)}</span>
        ${modeInfo.error ? `<small class="seedance-mode-error">${h(modeInfo.error)}</small>` : ''}
      </div>`;
    }).join('');
    const readyCount = seedanceReadyShots().length;
    const selectedCount = [...seedanceSelected].filter(id => seedanceReadyShots().includes(id)).length;
    return `<section class="node-review" id="seedancePicker">
      <h3>选择镜头并行生成</h3>
      <p class="pane-note">提交前会展示所选镜头的参考图，人工确认后才会生成。逐镜选择，修改后自动保存。continuous 使用本镜首帧 + 下一镜首帧；cut 只使用本镜首帧。</p>
      ${videoModeNotice ? `<p class="pane-note" role="status">${h(videoModeNotice)}</p>` : ''}
      ${videoDurationNotice ? `<p class="pane-note" role="status">${h(videoDurationNotice)}</p>` : ''}
      <div class="prompt-actions seedance-pick-actions">
        <button type="button" data-seedance-select-all${readyCount && !busy ? '' : ' disabled'}>全选</button>
        <button type="button" data-seedance-select-pending${readyCount && !busy ? '' : ' disabled'}>选未生成</button>
        <button type="button" data-seedance-select-clear${seedanceSelected.size ? '' : ' disabled'}>清空</button>
      </div>
      <div class="seedance-pick-list">${rows || '<p class="pane-note">还没有镜头。</p>'}</div>
      <div class="prompt-actions">
        <button type="button" data-run-seedance-selected${selectedCount && !busy ? '' : ' disabled'}>${busy ? '并行生成中…' : `并行生成所选（${selectedCount}）`}</button>
        <button type="button" data-run-seedance-batch${readyCount && !busy ? '' : ' disabled'}>${busy ? '并行生成中…' : `生成全部（${readyCount}）`}</button>
      </div>
    </section>`;
  }

  function videoPromptEditor(key, shot) {
    const shotId = shot.shot_id;
    const generated = generatedPrompt(shot);
    const saved = Object.hasOwn(videoPrompts, shotId);
    const original = videoPrompts[shotId] ?? generated;
    const draft = videoPromptDrafts[shotId] ?? original;
    const disabled = videoPromptsLoading || videoPromptSaving || videoPromptsFor !== state.session?.session_id;
    const source = saved ? '已保存自定义 Prompt' : generated ? '自动生成（来自镜头规格）' : '可手动填写 Prompt';
    return `<section class="node-review">
      <h3 id="${key}PromptHeading">Seedance 视频 Prompt</h3>
      <p class="pane-note">${h(source)}${videoPromptsLoading ? ' · 正在读取已保存的 Prompt' : ''}<span data-video-prompt-dirty${draft === original ? ' hidden' : ''}> · 有未保存修改</span></p>
      <textarea class="prompt-editor" data-seedance-prompt="${h(shotId)}" rows="16" spellcheck="false"
        aria-labelledby="${key}PromptHeading" placeholder="直接编辑发给 Seedance 的提示词"${disabled ? ' disabled' : ''}>
${h(draft)}</textarea>
      <div class="prompt-actions">
        <button type="button" data-seedance-prompt-save="${h(shotId)}"${disabled || draft === original ? ' disabled' : ''}>保存 Prompt</button>
        <button type="button" data-seedance-prompt-reset="${h(shotId)}"${disabled || !saved ? ' disabled' : ''}>恢复自动生成</button>
      </div>
      ${videoPromptNotice ? `<p class="pane-note" role="status">${h(videoPromptNotice)}</p>` : ''}
    </section>`;
  }

  // 字段编辑和整段文本编辑共用按镜草稿、保存接口与实际生成输入。
  function videoFieldDocument(shot) {
    let base;
    try { base = JSON.parse(generatedPrompt(shot)); } catch {
      base = { scene_layout: '', camera_movement: '', music: false,
        shot: { duration_seconds: videoDuration(shot), characters: [], action_sequence: [], continuity_locks: [] } };
    }
    const source = videoPromptDrafts[shot.shot_id] ?? videoPrompts[shot.shot_id];
    let value = base, legacy = false;
    if (source !== undefined) {
      try {
        const parsed = JSON.parse(source);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
            || !parsed.shot || typeof parsed.shot !== 'object' || Array.isArray(parsed.shot)) throw new Error();
        value = { ...base, ...parsed, shot: { ...base.shot, ...parsed.shot } };
      } catch { legacy = true; }
    }
    // 自动拼装会省略空台词和道具，表单仍展示它们，方便用户补写。
    if (Array.isArray(value.shot.action_sequence)) {
      value.shot.action_sequence = value.shot.action_sequence.map(action =>
        action && typeof action === 'object' && !action.dialogues ? { ...action, speaker: action.speaker ?? '', line: action.line ?? '', props: action.props ?? '' } : action);
    }
    return { value, legacy };
  }

  const videoFieldNames = { scene_layout: '场景布局', camera_movement: '运镜', music: '背景音乐', shot: '镜头内容',
    duration_seconds: '总时长（秒）', characters: '角色', id: '角色 ID', appearance: '角色外观',
    action_sequence: '动作序列', start_seconds: '开始时间（秒）', end_seconds: '结束时间（秒）',
    dialogues: '对白', performance_direction: '表演指导', action: '动作', speaker: '说话人', line: '台词', props: '道具', continuity_locks: '连续性约束' };

  function videoFieldControls(value, path, shotId, disabled) {
    const key = path.at(-1);
    const label = typeof key === 'number' ? '第 ' + (key + 1) + ' 项' : videoFieldNames[key] || key;
    const name = path.map(part => typeof part === 'number' ? '[' + part + ']' : part).join('.').replaceAll('.[', '[');
    const pathAttr = h(JSON.stringify(path));
    const off = disabled ? ' disabled' : '';
    if (value && typeof value === 'object') {
      const entries = Array.isArray(value) ? value.map((item, index) => [index, item]) : Object.entries(value);
      return `<fieldset class="video-field-group"><legend>${h(label)} <code>${h(name)}</code></legend>
        ${entries.map(([part, item]) => videoFieldControls(item, [...path, part], shotId, disabled)).join('')}
        ${Array.isArray(value) ? `<button type="button" data-video-field-add="${h(shotId)}" data-video-field-path="${pathAttr}"${off}>添加${h(label)}</button>` : ''}
        ${typeof key === 'number' ? `<button type="button" class="video-field-remove" data-video-field-remove="${h(shotId)}" data-video-field-path="${pathAttr}"${off}>删除这一项</button>` : ''}
      </fieldset>`;
    }
    const kind = typeof value;
    const attrs = `data-video-field="${h(shotId)}" data-video-field-path="${pathAttr}" data-video-field-type="${kind}" aria-label="${h(name)}"${off}`;
    const error = videoFieldErrors[shotId]?.[JSON.stringify(path)];
    const control = kind === 'boolean'
      ? `<select ${attrs}><option value="false"${value ? '' : ' selected'}>false（关闭）</option><option value="true"${value ? ' selected' : ''}>true（开启）</option></select>`
      : kind === 'number' ? `<input type="number" step="any" value="${h(error?.value ?? value)}" ${attrs}>`
        : `<textarea rows="${String(value ?? '').length > 80 ? 4 : 2}" spellcheck="false" ${attrs}>\n${h(value ?? '')}</textarea>`;
    const durationNote = name === 'shot.duration_seconds'
      ? `<small class="pane-note">当前生成时长：${h(videoDuration(shots().find(item => item.shot_id === shotId)))} 秒。修改本字段并保存会同步生成时长，请同时调整动作时间。</small>` : '';
    const field = `<label class="video-field"><span>${h(label)} <code>${h(name)}</code></span>${control}${durationNote}</label>`;
    return typeof key === 'number' ? `<div class="video-field-item">${field}<button type="button" class="video-field-remove" data-video-field-remove="${h(shotId)}" data-video-field-path="${pathAttr}"${off}>删除这一项</button></div>` : field;
  }

  function videoPromptFields() {
    const list = shots();
    const shot = list.find(item => item.shot_id === picked.videoPromptShot) || list[0];
    if (!shot) return '<h3>逐镜 Prompt 字段编辑</h3><p class="pane-note">生成分镜后可选择镜头并编辑字段。</p>';
    const sid = shot.shot_id;
    const { value, legacy } = videoFieldDocument(shot);
    const frame = state.keyframeResult?.results?.find(item => item.shot_id === sid);
    const firstFrame = frame?.first_frame?.file_path || frame?.first_frame_image;
    const dirty = Object.hasOwn(videoPromptDrafts, sid) || Object.keys(videoFieldErrors[sid] || {}).length > 0;
    const disabled = videoPromptsLoading || videoPromptSaving || videoDurationSaving || videoPromptsFor !== state.session?.session_id;
    return `<section class="video-field-editor" data-video-fields-shot="${h(sid)}">
      <h3>逐镜 Prompt 字段编辑</h3>
      <p class="pane-note">选择镜号，修改下面各字段，保存后会拼装为该镜头实际使用的 Prompt。</p>
      <div class="video-field-shots" role="group" aria-label="选择要修改 Prompt 的镜头">
        ${list.map(item => `<button type="button" data-video-prompt-shot="${h(item.shot_id)}" aria-pressed="${item === shot}">${h(item.shot_id)}${Object.hasOwn(videoPromptDrafts, item.shot_id) ? ' *' : ''}</button>`).join('')}
      </div>
      <div class="video-field-frame">
        ${firstFrame
          ? `<a href="${h(mediaUrl(firstFrame))}" target="_blank" rel="noopener" title="打开 ${h(sid)} 首帧原图"><img src="${h(mediaUrl(firstFrame))}" alt="${h(sid)} 首帧" loading="lazy"></a>
             <p class="pane-note">${h(sid)} · 首帧（生成视频时使用${frame?.status && frame.status !== 'succeeded' ? ' · 最近一次生成未成功，沿用已保存的首帧' : ''}）</p>`
          : `<p class="pane-note" data-video-field-frame-missing>${h(sid)} 首帧尚未生成${frame?.status ? ' · 当前状态：' + h(frame.status) : ''}，生成首帧后可在这里对照。</p>`}
      </div>
      <h4>${h(sid)} · Prompt 字段</h4>
      ${legacy ? '<p class="pane-note">原有整段 Prompt 无法拆成字段，仍保留在左侧文本框。下方先显示分镜字段，保存字段后才会替换原有整段 Prompt。</p>' : ''}
      <p class="pane-note" data-video-fields-state role="status">${h(videoPromptNotice || (dirty ? '有未保存修改' : Object.hasOwn(videoPrompts, sid) ? '已保存自定义 Prompt' : '来自镜头规格'))}</p>
      ${Object.entries(value).map(([key, item]) => videoFieldControls(item, [key], sid, disabled)).join('')}
      <div class="prompt-actions">
        <button type="button" data-video-fields-save="${h(sid)}"${disabled || !dirty || Object.keys(videoFieldErrors[sid] || {}).length ? ' disabled' : ''}>保存本镜字段</button>
        <button type="button" data-video-fields-discard="${h(sid)}"${disabled || !dirty ? ' disabled' : ''}>撤销未保存修改</button>
        <button type="button" data-seedance-prompt-reset="${h(sid)}"${disabled || !Object.hasOwn(videoPrompts, sid) ? ' disabled' : ''}>恢复自动拼装</button>
      </div>
      <details class="video-field-preview"><summary>查看拼装后的 Prompt</summary><pre data-video-fields-preview>${h(videoPromptDrafts[sid] ?? videoPrompts[sid] ?? generatedPrompt(shot))}</pre></details>
    </section>`;
  }

  function renderVideoPromptFields(refresh = false) {
    const panel = $('seedancePromptFields');
    if (!panel) return;
    const html = videoPromptFields();
    const focused = document.activeElement;
    const selected = shots().find(item => item.shot_id === picked.videoPromptShot) || shots()[0];
    if (!refresh && focused?.dataset?.videoField === selected?.shot_id && panel.contains(focused)) return;
    if (refresh || panel._lastFields !== html) {
      panel.innerHTML = html;
      panel._lastFields = html;
    }
  }

  function updateVideoFieldDraft(shotId, value) {
    videoPromptDrafts[shotId] = JSON.stringify(value, null, 2);
    videoPromptNotice = '';
    // 输入时只同步状态与整段预览，不重建表单，保留光标。
    const panel = $('seedancePromptFields');
    const invalid = Object.keys(videoFieldErrors[shotId] || {}).length > 0;
    const save = panel?.querySelector('[data-video-fields-save]');
    if (save) save.disabled = invalid;
    const discard = panel?.querySelector('[data-video-fields-discard]');
    if (discard) discard.disabled = false;
    const status = panel?.querySelector('[data-video-fields-state]');
    if (status) status.textContent = invalid ? '数字字段必须填写有效数字' : '有未保存修改，点击“保存本镜字段”后用于生成';
    const preview = panel?.querySelector('[data-video-fields-preview]');
    if (preview) preview.textContent = videoPromptDrafts[shotId];
    for (const editor of document.querySelectorAll('[data-seedance-prompt]')) {
      if (editor.dataset.seedancePrompt !== shotId) continue;
      editor.value = videoPromptDrafts[shotId];
      const section = editor.closest?.('section');
      const savePrompt = section?.querySelector('[data-seedance-prompt-save]');
      if (savePrompt) savePrompt.disabled = invalid;
      const indicator = section?.querySelector('[data-video-prompt-dirty]');
      if (indicator) indicator.hidden = false;
    }
  }

  function editVideoField(editor) {
    const shotId = editor.dataset.videoField;
    const shot = shots().find(item => item.shot_id === shotId);
    if (!shot || editor.disabled) return;
    const path = JSON.parse(editor.dataset.videoFieldPath);
    if (path.length === 2 && path[0] === 'shot' && path[1] === 'duration_seconds') videoFieldDurationChanged[shotId] = true;
    const { value } = videoFieldDocument(shot);
    const kind = editor.dataset.videoFieldType;
    const invalid = kind === 'number' && (!editor.value.trim() || !Number.isFinite(Number(editor.value)));
    const errors = videoFieldErrors[shotId] ||= {};
    if (invalid) errors[JSON.stringify(path)] = { value: editor.value };
    else {
      delete errors[JSON.stringify(path)];
      let parent = value;
      for (const part of path.slice(0, -1)) parent = parent[part];
      parent[path.at(-1)] = kind === 'number' ? Number(editor.value) : kind === 'boolean' ? editor.value === 'true' : editor.value;
    }
    updateVideoFieldDraft(shotId, value);
  }

  function seedanceReview(s) {
    const { shot,path } = videoSpec(s);
    const galleryHtml = seedanceResultsGallery();
    const running = Boolean(state.seedanceJob);
    const busy = running || state.chainRunning || state.artJob || videoModeSaving || videoDurationSaving || videoPromptSaving || videoPromptsLoading || videoPromptsFor !== state.session?.session_id;
    const picker = seedancePicker(busy);
    if (!shot) return `<p class="pane-note">生成分镜后可查看逐镜视频 Prompt。</p>
      ${picker}${galleryHtml}
      ${galleryHtml ? '' : '<p class="pane-note"><button type="button" data-view="cut">审核视频与交付 →</button></p>'}`;
    const shotId = shot.shot_id;
    const result = state.seedanceResult?.results?.find(item => item.shot_id === shotId);
    const modeInfo = seedanceMode(shot);
    const canSubmit = Boolean(path) && !busy && !modeInfo.error;
    const events = (state.seedanceEvents || []).slice(-5);
    const statusLine = running ? '正在生成视频（网关通常需要 2～4 分钟，多镜并行同时跑）…'
      : result?.frame_invalidated ? videoIssue(result) : result ? (result.status === 'succeeded' ? '' : `上次生成：${result.status} · ${seedanceErrorMessage(result.error)}`) : '';
    return `${shotButtons(s,'seedance')}
      ${picker}
      ${galleryHtml}
      ${gallery([{label:'首帧参考',path}],true) || '<p class="pane-note">当前镜头暂无首帧参考。</p>'}
      ${modeInfo.mode === 'continuous' ? gallery([{label:'尾帧参考（' + modeInfo.next.shot_id + ' 首帧）',path:modeInfo.tail}],true) : ''}
      ${modeInfo.error ? `<p class="pane-note" role="alert">${h(modeInfo.error)}</p>` : ''}
      ${modeInfo.warning ? `<p class="pane-note" role="status">${h(modeInfo.warning)}</p>` : ''}
      ${videoPromptEditor('seedance', shot)}
      <section class="node-review">
        <h3>生成时长</h3>
        ${durationSelector(shot, busy)}
        <p class="pane-note">选择后自动保存；下次生成使用 ${h(videoDuration(shot))} 秒。自定义 Prompt 正文不自动修改，请同步其中的动作时间。</p>
        ${videoDurationNotice ? `<p class="pane-note" role="status">${h(videoDurationNotice)}</p>` : ''}
      </section>
      ${block('镜头时长',videoDuration(shot) == null ? '' : videoDuration(shot) + ' 秒')}
      ${statusLine ? `<p class="pane-note" role="status">${h(statusLine)}</p>` : ''}
      ${events.length ? `<div class="seedance-events">${events.map(line => `<p class="pane-note">${h(line.message || line.type)}</p>`).join('')}</div>` : ''}
      <button type="button" data-run-seedance-shot="${h(shotId)}"${canSubmit ? '' : ' disabled'}>${running ? '视频生成中…' : result?.status === 'succeeded' ? '重新生成这一镜' : '提交视频任务'}</button>
      ${result?.revision_id ? `<button type="button" data-video-history="${h(shotId)}"${busy?' disabled':''}>视频版本历史 · v${result.version}</button>` : ''}
      ${path ? '' : '<p class="pane-note">先生成这一镜的首帧，才能提交视频任务。</p>'}
      ${galleryHtml ? '' : '<p class="pane-note"><button type="button" data-view="cut">审核视频与交付 →</button></p>'}`;
  }

  let movie = null;
  function movieInputs() {
    const rows = state.seedanceResult?.results || [];
    const key = JSON.stringify([state.session?.session_id, state.latestTurn?.turn_number, state.latestTurn?.stage,
      state.storyboardResult?.publication_id, state.keyframeResult?.publication_id, state.seedanceResult?.publication_id,
      shots().map(shot => shot.shot_id),
      rows.map(r => [r.shot_id, r.revision_id, r.status, r.input_fingerprint, r.video_sha, r.video?.file_path])]);
    return { key, hasShots: shots().length > 0 };
  }

  const returnTargets = { video:'重新生成视频', prompt:'修改视频提示词', keyframe:'调整首帧', storyboard:'修改分镜' };
  function updateReview(task, result) {
    task.result = result;
    if (task !== movie || task.key !== movieInputs().key) return;
    state.videoReview = result.review;
    onVideoReview?.();
  }

  function startMovie(key, mode = 'preview') {
    if (movie?.key === key && movie.saving) return;
    const delivery_id = mode === 'export' ? movie?.result?.delivery_id : undefined;
    const task = movie = { key, mode, busy:true };
    const session_id = state.session.session_id;
    const load = action => requestJson('/api/node/cut', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ session_id, mode:action, delivery_id:action === 'export' ? delivery_id : undefined }) });
    load(mode)
      .catch(error => {
        // 拼接失败时仍允许逐镜查看和审核，过期的下载按钮不能继续显示。
        task.warning = error.message;
        return load('check');
      })
      .then(result => updateReview(task,result))
      .catch(error => { task.error = error.message; })
      .finally(() => { task.busy = false; if (movie === task) render(); });
    renderFlowStatus();
    renderTasks();
  }

  function moviePlayer() {
    if (state.seedanceJob || state.chainRunning) return '<p>任务结束后将核对当前分镜和视频版本。</p>';
    const { key } = movieInputs();
    if (movie?.key !== key) startMovie(key);
    if (movie.busy) return '<p role="status">' + (movie.mode === 'export' ? '正在核验并生成正式成片…' : '正在核对镜头并准备预览…') + '</p>';
    if (movie.error) return `<p role="alert">${h(movie.error)} <button type="button" data-retry-cut>重新检查并拼接</button></p>`;
    const result = movie.result;
    const total = result.expected_shot_ids.length;
    const count = result.shot_ids.length;
    const src = result.file_path && h(mediaUrl(result.file_path));
    const delivered = result.exportable && result.status === 'delivered' && src;
    const label = delivered ? '正式成片' : !src && count ? '有效片段' : result.complete ? '完整预览' : count ? '部分预览' : '暂无可用片段';
    const ready = new Set(seedanceReadyShots());
    const issues = result.issues.map(({shot_id, index, kind, reason}) => {
      const repair = kind !== 'duplicate' && ready.has(shot_id);
      const action = kind === 'missing' ? '补' : '更新';
      return `<li>第 ${index} 镜（${h(shot_id)}） · ${h(reason)}
        ${repair ? `<button type="button" data-run-seedance-shot="${h(shot_id)}">${action}第 ${index} 镜 · 先审核</button>`
          : kind === 'duplicate' ? '<button type="button" data-view="storyboard">检查分镜</button>'
          : '<button type="button" data-view="keyframe">检查首帧</button>'}</li>`;
    }).join('');
    return `<section class="review-card">
      <div class="cut-head"><strong>${label} · ${count}/${total} 镜</strong>
        <button type="button" data-retry-cut>重新检查</button>
      </div>
      ${movie.warning ? `<p role="alert">${h(movie.warning)}</p>` : ''}
      ${result.production_review ? `<details class="cut-note" ${result.production_review.warnings.length?'open':''}>
        <summary>制作复核 · ${result.production_review.complete?'片段合计 '+h(result.production_review.duration_sec)+' 秒':'片段未齐'}${result.silent?' · 导出静音':''}</summary>
        ${result.production_review.warnings.map(text=>`<p>${h(text)}</p>`).join('')}
        ${result.production_review.beats.map((b,i)=>!b.subtitle && !b.narration?'':`<p>第 ${i+1} 段 · ${b.start_sec==null?'时间待定':h(b.start_sec)+'–'+h(b.end_sec)+' 秒'}
          ${b.subtitle?'字幕「'+h(b.subtitle)+'」':''}${b.narration?' 旁白「'+h(b.narration)+'」':''}</p>`).join('')}
      </details>` : ''}
      <p class="cut-note">${result.exportable ? '所有镜头均已审核通过。' : result.complete ? '预览包含待审核或已退回的镜头。请在下方逐镜确认，通过全部镜头后才能正式交付。'
        : '仅预览当前有效的片段。请补齐或更新下列镜头后再导出。'}</p>
      ${issues ? `<ul class="cut-issues">${issues}</ul>` : ''}
      ${src ? `<video class="final-player" controls playsinline preload="metadata" src="${src}"></video>` : ''}
    </section>`;
  }

  function clipActions(item, index) {
    const id = h(item.shot_id);
    const pending = item.status === 'pending_review', rejected = item.status === 'rejected';
    const label = pending ? '待审核' : rejected ? '已退回' : '已通过';
    return `${rejected ? `<p class="clip-reason">${h(returnTargets[item.target])}${item.reason ? ' · ' + h(item.reason) : ''}</p>` : ''}
      <div class="clip-actions">
        <span class="clip-state ${h(item.status)}">${label}</span>
        ${pending ? `<label><input type="checkbox" data-clip-select="${id}" aria-label="选择 ${id} 批量通过">选中</label>` : ''}
        ${rejected ? `<button type="button" data-revise-clip="${id}">${h(returnTargets[item.target])}${item.target === 'video' ? ' · 先确认参考图' : ' →'}</button>` : ''}
        ${item.status !== 'approved' ? `<button type="button" class="${pending ? 'btn-success' : ''}" data-approve-clip="${id}">${pending ? '通过本镜' : '复审通过当前版本'}</button>` : ''}
        <details class="clip-return">
          <summary>${rejected ? '更改退回说明' : '退回修改'}</summary>
          <select id="clipTarget${index}" aria-label="退回环节">${Object.entries(returnTargets).map(([target,title])=>
            `<option value="${target}"${item.target === target ? ' selected' : ''}>${title}</option>`).join('')}</select>
          <textarea id="clipReason${index}" rows="2" maxlength="500" aria-label="退回说明" placeholder="说明需要调整的地方（选填）">${h(item.reason)}</textarea>
          <button type="button" data-return-clip="${id}" data-index="${index}">确认退回</button> 仅记录修改要求，不会自动生成
        </details>
      </div>`;
  }

  function clipToolbar(review, total, mismatch) {
    if (!review?.items.length) return '<strong>分镜预览</strong>';
    if (mismatch) return '<p role="alert">当前页面与已采用的视频版本不同，请刷新项目后再审核。 <button type="button" data-refresh-clips>刷新项目</button></p>';
    return `<div class="clip-bar">
      <strong>逐镜审核 · 已通过 ${review.approved_shot_ids.length}/${total}</strong>
      <span class="cut-note">待审核 ${review.pending_shot_ids.length} · 已退回 ${review.rejected_shot_ids.length}</span>
      ${review.rejected_shot_ids.length ? '<button type="button" data-find-clip="rejected">查看退回</button>' : ''}
      ${review.pending_shot_ids.length ? '<button type="button" data-find-clip="pending_review">定位待审</button>' : ''}
      ${review.pending_shot_ids.length ? `<button type="button" data-select-pending-clips>全选待审核</button>
        <button type="button" data-approve-selected id="approveSelectedClips" class="btn-success" disabled>通过选中（0）</button>` : ''}
      ${!movie.result.exportable ? '' : movie.result.status === 'delivered' && movie.result.file_path
        ? `<a class="clip-download" href="${h(mediaUrl(movie.result.file_path))}" download="成片视频.mp4">下载完整视频</a>`
        : '<button type="button" class="btn-primary" data-export-cut>生成正式成片</button>'}
      <span id="clipNotice" role="status" aria-live="polite">${h(movie.notice)}</span>
    </div>`;
  }

  function cutReview() {
    const list = shots();
    if (!list.length) return '<div class="empty-state">完成分镜后才能查看成片。</div>';
    const player = moviePlayer();
    const current = !state.seedanceJob && !state.chainRunning && movie?.key === movieInputs().key ? movie.result : null;
    const issues = new Map((current?.issues || []).map(issue => [issue.shot_id,issue.reason]));
    const frames = new Map((state.keyframeResult?.results || []).map(item => [item.shot_id, item]));
    const results = new Map((state.seedanceResult?.results || []).map(item => [item.shot_id, item]));
    const review = current?.review;
    const clips = new Map((review?.items || []).map(item => [item.shot_id, item]));
    // 只有播放器实际展示的版本与服务端完全一致，才显示审核按钮。
    const mismatch = review && (JSON.stringify(current.expected_shot_ids) !== JSON.stringify(list.map(s=>s.shot_id)) ||
      review.items.some(item => {
        const row = results.get(item.shot_id);
        return !row?.video?.file_path || row.status !== 'succeeded' || row.revision_id !== item.revision_id ||
          row.video_sha !== item.video_sha || row.input_fingerprint !== item.input_fingerprint;
      }));
    const cards = list.map((item,index) => {
      const sid = item.shot_id;
      const frame = frames.get(sid);
      const framePath = frame?.first_frame?.file_path || frame?.first_frame_image
        || item.media?.keyframe?.first_frame?.file_path || item.media?.keyframe?.first_frame_image;
      const result = results.get(sid);
      const videoPath = !mismatch && !issues.has(sid) && result?.status === 'succeeded' ? result?.video?.file_path : null;
      const mode = result?.mode || seedanceMode(item).mode;
      const modeLabel = mode === 'continuous' ? 'continuous · 首尾帧' : 'cut · 首帧';
      const status = issues.has(sid) ? issues.get(sid) : !result ? '未生成'
        : result.frame_invalidated ? videoIssue(result) : result.status === 'succeeded' ? '已生成'
          : result.status === 'running' || result.status === 'queued' ? '生成中'
            : result.status === 'blocked' ? '未提交' : '生成失败';
      const errorNote = result?.error ? `<p class="cut-note" role="note">${h(seedanceErrorMessage(result.error))}</p>` : '';
      const frameHtml = framePath
        ? `<figure class="cut-frame"><img loading="lazy" src="${h(mediaUrl(framePath))}" alt="${h(sid)} 首帧"><figcaption>${h(sid)} · 首帧</figcaption></figure>`
        : '<div class="cut-empty">首帧未生成</div>';
      const pending = result && (result.status === 'running' || result.status === 'queued');
      const videoHtml = videoPath
        ? `<video controls preload="metadata" playsinline src="${h(mediaUrl(videoPath))}"></video>`
        : `<div class="cut-empty">${pending ? '视频生成中…' : '尚未生成'}</div>`;
      return `<article class="cut-card">
        <header class="cut-card-head">
          <span class="cut-shot">${h(sid)}</span>
          <span class="cut-badge ${mode}">${h(modeLabel)}</span>
          <span class="cut-status">${h(status)}${result?.version ? ' · v' + h(result.version) : ''}</span>
        </header>
        <div class="cut-media">${frameHtml}<div class="cut-video">${videoHtml}</div></div>
        ${errorNote}
        ${videoPath && clips.has(sid) ? `<div data-clip-controls="${h(clips.get(sid).request_id)}">${clipActions(clips.get(sid),index)}</div>` : ''}
      </article>`;
    }).join('');
    return `${clipToolbar(review,list.length,mismatch)}
      ${player}
      <div class="cut-grid">${cards}</div>`;
  }

  function selectedClips(toggle = false) {
    const boxes = [...$('cutContainer').querySelectorAll('[data-clip-select]')];
    const select = !boxes.every(box=>box.checked);
    if (toggle) boxes.forEach(box=>{ box.checked = select; });
    const ids = boxes.filter(box=>box.checked).map(box=>box.dataset.clipSelect);
    const button = $('approveSelectedClips');
    button.disabled = !ids.length;
    button.textContent = '通过选中（' + ids.length + '）';
    $('cutContainer').querySelector('[data-select-pending-clips]').textContent = ids.length === boxes.length ? '取消全选' : '全选待审核';
    return ids;
  }

  // 审核同一批视频时保留播放器进度、其余勾选和还没提交的退回说明。
  function patchClipControls(panel,html) {
    const selector = '.clip-bar, .review-card > .cut-note, [data-clip-controls]';
    const old = panel.querySelectorAll(selector);
    if (!old.length) return false;
    const template = document.createElement('template');
    template.innerHTML = html;
    const next = template.content.querySelectorAll(selector);
    if (old.length !== next.length) return false;
    old.forEach((el,i)=>{
      if (el.dataset.clipControls === undefined || el.dataset.clipControls !== next[i].dataset.clipControls)
        el.replaceWith(next[i]);
    });
    if ($('approveSelectedClips')) selectedClips();
    return true;
  }

  async function decideClips(ids, change = {}) {
    const task = movie, result = task?.result, review = result?.review;
    if (!review || !ids.length || task.busy || task.saving || task.key !== movieInputs().key || state.chainRunning || state.seedanceJob) return;
    const choice = new Set(ids);
    const selected = review.items.filter(c=>choice.has(c.shot_id));
    if (selected.length !== ids.length) return;
    if (change.decision !== 'reject' && (ids.length > 1 || selected[0].status === 'rejected') &&
        !window.confirm('确认已审看并通过以下 ' + ids.length + ' 镜的当前视频版本？\n' + ids.join('、'))) return;
    const clips = selected.map(({shot_id,revision_id})=>({shot_id,revision_id}));
    const body = { session_id:state.session.session_id,request_id:crypto.randomUUID(),decision:'approve',
      review_id:review.review_id,interrupt_id:review.interrupt_id,clips,...change };
    task.saving = true;
    $('clipNotice').textContent = '正在保存审核…';
    try {
      const next = await requestJson('/api/node/cut/review',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
      if (task !== movie || task.key !== movieInputs().key) return;
      // 当前媒体未变时保留预览。撤回已交付镜头后不沿用正式下载地址。
      if (result.mode === 'preview' && next.delivery_id === result.delivery_id) {
        next.mode = 'preview';
        next.file_path = result.file_path;
        task.patchReview = true;
      }
      task.notice = change.decision === 'reject' ? ids[0] + ' 已退回' : '已通过 ' + ids.length + ' 镜';
      updateReview(task,next);
    } catch (error) {
      task.error = error.message;
      task.result = null;
    } finally {
      task.saving = false;
      if (task === movie) render();
    }
  }

  function reviseClip(id) {
    const item = movie?.result?.review?.items.find(c=>c.shot_id===id);
    if (item?.status !== 'rejected' || movie.saving || movie.key !== movieInputs().key) return;
    if (item.target === 'video') return runSeedanceShot(id);
    if (item.target === 'prompt') {
      picked.videoPromptShot = picked.seedanceShot = id;
      videoPromptNotice = '';
      return selectView('seedance');
    }
    picked[item.target] = shots().find(s=>s.shot_id===id)?.scene_id;
    picked[item.target+'Shot'] = id;
    selectView(item.target);
  }

  function inspect(key,s,context) {
    const t = state.latestTurn, draft = outline(), from = name => '来自 ' + name, to = name => '去往 ' + name;
    const p = packet;
    const art = state.artResult, bindings = art?.downstream_bindings;
    const scene = s.scene, shot = s.shot, result = s.result;
    if (key === 'interaction') {
      const history = state.session?.history || [];
      const lastUser = history.findLast(entry => entry.role === 'user');
      const request = t?.input_payload || take(lastUser,'source_text','user_text','selected_options');
      return [
        [p('本轮请求',from('用户'),request),
         p('材料与前序对话',from('会话'),state.session && { source_text:state.session.source_text,
           sources:state.session.node_state?.sources,conversation_history:history.filter(entry => entry.turn < t?.turn_number).slice(-8) })],
        [p('大纲草稿',to('大纲'),named('draft_outline',draft),'draft_outline → 大纲工作区.draft_outline','outline'),
         p('对话响应',to('当前对话'),take(t,'stage','phase','assistant_reply','guidance','option_groups','ui_hints','guardrail_notes'))],
      ];
    }
    if (key === 'outline') return [
      [p('本轮结构化草稿',from('交互'),draft,'draft_outline → 大纲预览','interaction'),
       ...(t?.phase?[p('剧本交付预检',from('交互'),t.script_handoff??t.script_preflight)]:[])],
      [
       p('剧本输入',to('剧本'),t?.script_input,'script_input → 剧本输入对象','script'),

       p('导演设定',to('分镜'),t?.direction_spec,'direction_spec → direction_spec','storyboard')],
    ];
    if (key === 'atlas') return [
      [p('出镜地点与图集选择',from('剧本 / 本页配置'),context.atlasInput,'script.scenes[].location → locations','script')],
      [p('四视角说明',to('分镜'),take(context.atlas,'matched','unmatched','bindings'),'views[].angle → 分镜空间说明','storyboard'),
       p('场景四视图',to('架设机位'),named('bindings',context.atlas?.bindings),'bindings → 场景原图','camera_fallback')],
    ];
    if (key === 'script') return [
      [p('定稿剧本输入',from('大纲'),result?.script_input || t?.script_input,'script_input → 剧本输入对象','outline'),
       ...(result?.outline_review?[p('逐段核对与忠实度审阅',from('剧本'),take(result,'outline_review','fidelity_review','warnings'))]:[])],
      [p('出镜地点与画风',to('场景图集'),result?.script?.packages?.scene_input,'scene_input → 场景图集','atlas'),
       p('人物与道具',to('美术资产'),result?.script?.packages?.art_input,'art_input → 美术资产','art'),
       p('逐场动作输入',to('动作序列'),result?.action_inputs?.find(item => item.scene?.id === s.sceneId),'action_inputs[n] → 动作序列输入对象','action'),
       p('拆场计划与扩写正文',to('分镜 / 审阅'),result && { scene_plan:result.scene_plan, scene },'scene.script → scene_script；location / spatial_context 同名传递','storyboard')],
    ];
    if (key === 'action') {
      const input = (result?.action_inputs || state.scriptResult?.action_inputs)?.find(item => item.scene?.id === s.sceneId);
      return [
        [p('逐场动作输入',from('剧本'),input,'action_inputs[n] → 动作序列输入对象','script')],
        [p('本场动作序列',to('分镜'),result?.action_results?.find(item => item.scene_id === s.sceneId),
          'scene_id / action_sequence → 分镜同名字段；issues 用于就绪检查','storyboard')],
      ];
    }
    if (key === 'art') {
      return [
        [p('美术需求',from('剧本'),state.scriptResult?.script?.packages?.art_input ?? t?.art_input,'art_input → art_input','script')],
        [p('人物和道具参考',to('首帧'),bindings && { ...take(bindings,'character_images','prop_images'),visual_style:art.visual_style },
          'downstream_bindings.character_images / prop_images → 首帧同名字段','keyframe')],
      ];
    }
    if (key === 'storyboard') {
      const input = s.persistedInput;
      const action = state.actionResult?.action_results?.find(item => item.scene_id === s.sceneId);
      const request = stageInput('storyboard');
      return [
        [p('动作结果',from('动作序列'),input?.action_output ?? take(input || action,'scene_id','action_sequence'),'action_results[n].action_sequence → action_sequence','action'),
         p('场次上下文',from('剧本'),take(input,'script_outline','scene_script','location','spatial_context') ||
           (scene && { script_outline:state.scriptResult?.script?.script_outline, scene_script:scene.script, ...take(scene,'location','spatial_context') }),
           'action_inputs[n].scene.script → scene_script','script'),
         p('导演设定',from('大纲'),named('direction_spec',input?.direction_spec || t?.direction_spec),'direction_spec → direction_spec','outline'),
         p('参考视角',from('场景图集'),named('scene_views_by_location',input?.atlas?.bindings || input?.scene_views_by_location || (request?.use_atlas ? state.atlasResult?.bindings : null)),
           'bindings → scene_views_by_location','atlas'),
         p('镜头约束',from('流程配置'),named('shot_constraints',input?.shot_constraints || request?.shot_constraints))],
        [p('开场取景',to('架设机位'),take(shot,'shot_id','opening_camera','first_frame'),
           'opening_camera / first_frame → 选图与裁剪','camera_fallback'),
         p('首帧布置和镜头规格',to('首帧'),take(shot,'shot_id','first_frame','shot_spec'),'shots[n].first_frame / shot_spec → storyboard_shot.first_frame / shot_spec','keyframe'),
         p('镜头规格',to('Seedance 视频'),named('shot_spec',shot?.shot_spec),'shots[n].shot_spec → shot_spec','seedance'),
         p('逐镜审阅数据',to('分镜表'),shot,'shots[n] → storyboard_sheet.shots[n]','review')],
      ];
    }
    if (key === 'camera_fallback') {
      const views = state.atlasResult?.bindings?.[shot?.opening_camera?.location_id];
      return [
        [p('逐镜构图',from('分镜'),named('storyboard_shot',take(shot,'shot_id','opening_camera','first_frame')),
          'reference_view_id / shot_size / 必需地标 → 选图与裁剪','storyboard'),
         p('当前地点四视图',from('场景图集'),named('scene_views',views),'bindings[location_id] → 场景原图','atlas')],
        [p('原图与裁剪底图',to('首帧'),result?.results?.find(item => item.shot_id === shot?.shot_id),
          'camera_base_image → 首帧底图','keyframe')],
      ];
    }
    if (key === 'keyframe') {
      const output = result?.results?.find(item => item.shot_id === shot?.shot_id);
      const source = 'camera_fallback';
      const camera = output?.camera_override || state[source+'Result']?.results?.find(item => item.shot_id === shot?.shot_id);
      const framing = camera?.framing;
      const framedShot = take(shot,'shot_id','first_frame','shot_spec');
      if (framing && framedShot?.first_frame) {
        framedShot.first_frame = {
          ...framedShot.first_frame, frame_layout: framing.frame_layout,
          characters: framedShot.first_frame.characters.map(character => ({
            ...character, state: framing.character_states?.[character.id] ?? character.state,
          })),
        };
        framedShot.shot_spec = { ...framedShot.shot_spec, scene_layout: framing.scene_layout,
          camera_movement: framing.camera_movement ?? framedShot.shot_spec.camera_movement };
      }
      return [
        [p('同镜无人底图',from(workflowNodes[source].name),named('camera_base_image',camera?.camera_base_image),'camera_base_image → camera_base_image',source),
         p('首帧布置和角色规格',from(framing ? '保底取景 / 分镜' : '分镜'),named('storyboard_shot',framedShot),
           'shot_id / first_frame / shot_spec → storyboard_shot','storyboard'),
         p('人物、道具及画风',from('美术资产'),bindings && { ...take(bindings,'character_images','prop_images'), visual_style:art.visual_style },
           'character_images / prop_images / visual_style → 首帧同名字段','art')],
        [p('首帧图及生图提示词',to('分镜表'),output,'first_frame_image → media.keyframe.first_frame_image','review'),
         p('视频参考帧',to('Seedance 视频'),take(output,'first_frame'),'first_frame.file_path → reference_frames.first_frame','seedance',true)],
      ];
    }
    const video = videoSpec(s);
    return [
      [p('逐镜规格',from('分镜 · 待接入'),named('shot_spec',video.shot?.shot_spec),'shot_spec → shot_spec','storyboard',true),
       p('参考帧',from('首帧 · 待接入'),video.path ? { reference_frames:{ first_frame:video.path } } : null,
         'first_frame.file_path → reference_frames.first_frame；last_frame 由视频编排按需提供','keyframe',true)],
      [p('视频任务响应',to('视频工作区 · 待接入'),null,'响应字段：status / task_id / video.file_path / error',null,true)],
    ];
  }

  function packetHtml(item,open) {
    const rows = item.fields ? Object.entries(item.fields).map(([key,value]) => {
      const json = JSON.stringify(value,null,2);
      const collapsible = value !== null && typeof value === 'object' || (typeof value === 'string' && value.length > 240);
      return `<div class="packet-field"><code>${h(key)}</code><div class="packet-field-value">${collapsible
        ? `<details class="packet-value"><summary>${Array.isArray(value) ? value.length + ' 项' : typeof value === 'object' ? Object.keys(value).length + ' 个字段' : value.length + ' 字符'}</summary><pre>${h(json)}</pre></details>`
        : h(value == null ? json ?? '—' : String(value))}</div></div>`;
    }).join('') : '<p class="packet-empty">暂无数据</p>';
    const target = item.view ? ` <button type="button" class="back-link" data-view="${item.view}">打开节点 ↗</button>` : '';
    return `<details class="packet ${item.planned ? 'planned' : ''}" ${open ? 'open' : ''}>
      <summary><span class="packet-route">${h(item.route)}</span>${h(item.title)}</summary>
      <div class="packet-content">${rows}${item.mapping ? `<div class="packet-map">字段映射 <code>${h(item.mapping)}</code>${target}</div>` : ''}</div></details>`;
  }

  function renderPackets(key,lists) {
    const panel = $(key + 'Packets');
    const before = [...panel.querySelectorAll('.packet')].map(detail => detail.open);
    const live=key==='interaction' && creative?.enabled();
    const mode = tabs[key] || (live?'outline':'fields');
    if(key==='interaction' && creative)room(key).querySelector('.pane-right .pane-title').textContent=live?'创作工作区':'节点交付包';
    room(key).querySelectorAll('[data-packet-tab]').forEach(button => {
      if(button.dataset.packetTab==='outline')button.hidden=!live;
      const active = button.dataset.packetTab === mode;
      button.classList.toggle('active',active);
      button.setAttribute('aria-pressed',active);
    });
    const html = live && mode==='outline' ? creative.preview() : lists.map((list,index) => {
      const label = index === 0 ? '输入交付包' : '输出交付包';
      if (mode === 'json') {
        const data = list.map(item => ({ package:item.title, route:item.route, fields:item.fields, ...(item.mapping && { mapping:item.mapping }) }));
        return `<section class="packet-section"><h3>${label}</h3><pre class="packet-json">${h(JSON.stringify(data,null,2))}</pre></section>`;
      }
      const offset = index === 0 ? 0 : lists[0].length;
      return `<section class="packet-section"><h3>${label}</h3>${list.map((item,i) => packetHtml(item,before[offset+i] ?? i === 0)).join('')}</section>`;
    }).join('');
    if (panel._lastPackets !== html) {
      panel.innerHTML = html;
      panel._lastPackets = html;
    }
  }

  const taskButtons = new Map();
  let taskOpen = false;
  function toggleTasks(open, {restoreFocus = true} = {}) {
    taskOpen = open;
    $('taskDrawer').classList.toggle('open',open);
    $('taskPanel').inert = !open;
    $('taskHandle').setAttribute('aria-expanded',String(open));
    $('taskHandle').setAttribute('aria-label',open ? '收起任务栏' : '展开任务栏');
    if (open) {
      renderFlowStatus();
      renderTasks();
    } else if (restoreFocus) $('taskHandle').focus({preventScroll:true});
  }

  function mountTasks(runStage) {
    const handle = $('taskHandle');
    let dragStart = null;
    let dragged = false;
    handle.addEventListener('pointerdown',event => {
      if (!event.isPrimary || event.button !== 0) return;
      dragged = false;
      dragStart = event.clientX;
      handle.setPointerCapture(event.pointerId);
    });
    handle.addEventListener('pointermove',event => {
      if (dragStart === null) return;
      const width = $('taskDrawer').offsetWidth;
      const offset = Math.max(0, Math.min(width,(taskOpen ? 0 : width) + event.clientX - dragStart));
      $('taskDrawer').style.transform = 'translateX(' + offset + 'px)';
    });
    handle.addEventListener('pointercancel',() => {
      dragStart = null;
      $('taskDrawer').style.transform = '';
    });
    handle.addEventListener('pointerup',event => {
      if (dragStart === null) return;
      const dx = event.clientX - dragStart;
      dragged = Math.abs(dx) >= 6;
      dragStart = null;
      $('taskDrawer').style.transform = '';
      if (dragged) toggleTasks(dx < 0);
    });
    handle.addEventListener('click',event => {
      if (!dragged || !event.detail) toggleTasks(!taskOpen);
    });
    $('taskClose').addEventListener('click',() => toggleTasks(false));
    document.addEventListener('click',event => {
      // 栏内操作会调用主页面按钮的 click()，只响应用户实际点击的外部区域。
      if (taskOpen && event.isTrusted && !$('taskDrawer').contains(event.target)) {
        toggleTasks(false,{restoreFocus:false});
      }
    },true);
    document.addEventListener('keydown',event => {
      if (taskOpen && event.key === 'Escape' && !$('configModal').classList.contains('show')) toggleTasks(false);
    });

    $('taskCancel').addEventListener('click',() => { $('taskInput').hidden = true; });
    $('taskInput').addEventListener('submit',event => {
      event.preventDefault();
      const value = $('taskText').value.trim();
      if (!value || state.busy || state.chainRunning || state.artJob || pending) return;
      $(state.latestTurn ? 'userInput' : 'sourceTextInput').value = value;
      $('taskInput').hidden = true;
      $(state.latestTurn ? 'btnSend' : 'btnStart').click();
    });
    for (const [key,node] of Object.entries(workflowNodes)) {
      if (!node.position) continue;
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.task = key;
      button.className = 'task-node';
      const name = key === 'camera_fallback' ? '架设机位' : node.name;
      button.innerHTML = `<strong>${name}</strong><small></small><i aria-hidden="true"></i>`;
      button.addEventListener('click',() => {
        const action = taskAction(key);
        if (!action) return;
        if (stageKeys.has(key)) runStage(key);
        else action.run();
      });
      taskButtons.set(key,button);
      $('taskGraph').append(button);
    }
  }

  function taskAction(key) {
    if (!state.session || state.busy) return;
    const locked = state.chainRunning || state.artJob || pending;
    if (key === 'interaction') {
      if (locked) return;
      if (state.pendingOutline) return { label:'继续生成', run:() => $('btnResumeOutline').click() };
      return { label:state.latestTurn ? '继续对话' : '说说想法', run:() => {
        if (!$('taskInput').hidden) return $('taskText').focus();
        $('taskInput').hidden = false;
        $('taskSubmit').textContent = state.latestTurn ? '发送' : '开始对话';
        $('taskText').placeholder = state.latestTurn ? '补充需求或提出修改…' : '说说你想拍什么…';
        $('taskText').value = $(state.latestTurn ? 'userInput' : 'sourceTextInput').value;
        $('taskText').focus();
      }};
    }
    if (key === 'outline') {
      if(creative?.enabled() && !locked && !state.pendingOutline && state.latestTurn && !confirmed())
        return {label:'审阅大纲',run:creative.openReview};
      if (!locked && !state.pendingOutline && state.latestTurn?.stage === 'ready_to_confirm')
        return { label:'确认定稿', run:() => $('btnConfirmOutline').click() };
      return;
    }
    if (!confirmed() || state.pendingOutline) return;
    if (stageKeys.has(key)) {
      if ($('btnRun' + cap(key)).disabled || (pending && key !== 'art')) return;
      return { label:key === 'keyframe' ? '生成全部 ' + shots().length + ' 镜' : '' };
    }
    if (key === 'atlas' && !state.chainRunning && !pending && state.scriptResult?.script?.scenes?.length)
      return { label:'', run:() => loadScene() };
    if (locked) return;
    if (key === 'seedance') {
      if (!state.keyframeResult?.results?.length) return;
      if (videoPromptsLoading || videoModeSaving || videoDurationSaving || videoPromptSaving || transitionSaving) return;
      if (videoPromptsFor !== state.session.session_id) return { label:'读取视频配置', run:loadVideoPrompts };
      const ids = seedanceReadyShots();
      if (ids.length) return { label:'生成全部 ' + ids.length + ' 镜', run:() => runSeedanceShots(ids,{stay:true}) };
    }
    if (key === 'cut') {
      const { key:movieKey, hasShots } = movieInputs();
      if (hasShots && (movie?.key !== movieKey || !movie.busy))
        return { label:'检查并预览', run:() => startMovie(movieKey) };
    }
  }

  function renderTasks() {
    if (!taskOpen) return;
    const visual = $('includeVisual').checked;
    if (state.busy || state.chainRunning || state.artJob || pending) $('taskInput').hidden = true;
    if (visual && state.keyframeResult?.results?.length && !videoPromptNotice &&
        !videoPromptsLoading && videoPromptsFor !== state.session?.session_id) loadVideoPrompts();
    $('taskGraph').classList.toggle('text-only',!visual);
    for (const [key,button] of taskButtons) {
      button.hidden = !visual && !(key === 'atlas' && state.scriptResult?.script?.packages) && !['interaction','outline','script','action','storyboard'].includes(key);
      if (button.hidden) continue;
      const action = taskAction(key);
      button.disabled = !action;
      const status = button.dataset.status;
      const verb = status === 'completed' ? '重新运行' : status === 'failed' ? '重试' : '运行';
      const label = action?.label || (action && button.dataset.state === '未执行' ? '可运行' : button.dataset.state);
      button.querySelector('small').textContent = label;
      button.title = [workflowNodes[key].name,button.dataset.state,action && (action.label || verb)].filter(Boolean).join(' · ');
      button.setAttribute('aria-label',button.title);
    }
    const error = (state.pendingOutline && !state.busy && $('errorBanner').textContent)
      || Object.values(state.nodeErrors).at(-1)
      || (visual && (previewError || (taskButtons.get('cut').dataset.status === 'failed' && movie?.error)
        || (videoPromptsFor !== state.session?.session_id && videoPromptNotice)));
    const hint = error || (visual ? '点击带 ▶ 的节点直接运行。重跑可能清空下游结果。' : '画面模式已关闭，当前只生成到分镜。');
    if ($('taskHint').textContent !== hint) $('taskHint').textContent = hint;
    onTaskState?.({
      stage:state.latestTurn?.stage || state.session?.stage,
      running:Boolean(state.busy || state.chainRunning || state.artJob || pending ||
        movie?.busy),
    });
  }

  function renderActive(refreshPrompt = false) {
    renderTasks();
    const key = state.activeView;
    if (key === 'cut') {
      const panel = $('cutContainer');
      if (panel) {
        const html = cutReview();
        if (panel._lastCut !== html) {
          if (!movie?.patchReview || !patchClipControls(panel,html)) panel.innerHTML = html;
          panel._lastCut = html;
        }
        if (movie) movie.patchReview = false;
      }
      return;
    }
    if (!workflowNodes[key] || key === 'review') return;
    const s = selectedStage(key), context = sceneContext();
    const panel = $(key + 'Workspace');
    if (panel) {
      const html = key === 'outline' ? outlineReview() : key === 'atlas' ? showSceneControls(key,context)
        : key === 'seedance' ? seedanceReview(s) : stageReview(key,s);
      // 正在输入 Prompt 时不重绘左栏，否则光标会被抢走。
      const editor = document.activeElement;
      const editingPrompt = !refreshPrompt && editor?.dataset?.seedancePrompt === s.shot?.shot_id
        && Boolean(s.shot) && panel.contains(editor);
      if ((refreshPrompt || panel._lastReview !== html) && !editingPrompt) {
        panel.innerHTML = html || '<p class="pane-note">节点输出会显示在这里。</p>';
        panel._lastReview = html;
      }
    }
    renderPackets(key,inspect(key,s,context));
    if (key === 'seedance') renderVideoPromptFields(refreshPrompt);
  }

  function setFlowStatus(key, status, label) {
    const card = document.querySelector(`.flow-card[data-view="${key}"]`);
    if (status) card.dataset.status = status;
    else delete card.dataset.status;
    const text = label || ({
      running: '执行中', failed: '执行失败', completed: '已完成',
    }[status] || '未执行');
    card.querySelector('.flow-state').textContent = text;
    const task = taskButtons.get(key);
    if (task) {
      task.dataset.status = status || 'idle';
      task.dataset.state = text;
    }
  }

  function renderFlowStatus() {
    const inputs = movieInputs();
    const current = movie?.key === inputs.key ? movie : null;
    const delivered = current?.result?.status === 'delivered';
    const checked = current?.result;
    setFlowStatus('cut', current?.error ? 'failed' : delivered ? 'completed' : current?.busy ? 'running' : null,
      checked && !delivered ? (checked.exportable ? '可交付' : checked.review?.status === 'waiting'
        ? '已审通过 ' + checked.review.approved_shot_ids.length + '/' + checked.expected_shot_ids.length
        : '预览 ' + checked.shot_ids.length + '/' + checked.expected_shot_ids.length)
        : !current && inputs.hasShots ? '待核对' : '');
    const submitting = state.pendingOutline && state.busy;
    setFlowStatus('interaction', submitting ? 'running' : state.latestTurn ? 'completed' : null);
    if (state.pendingOutline) setFlowStatus('outline', submitting ? 'running' : 'failed');
    else if (confirmed()) setFlowStatus('outline', 'completed', '已定稿');
    else setFlowStatus('outline', null, state.latestTurn?.phase && state.latestTurn.phase!=='drafted'
      ? '需求讨论中' : outline() ? (state.latestTurn.stage==='drafting'?'待调整':'草稿待确认') : '');

    const atlas = state.atlasResult;
    if (pending || state.atlasJob) setFlowStatus('atlas', 'running');
    else if (previewError || (atlas && !atlas.all_ready)) setFlowStatus('atlas', 'failed');
    else setFlowStatus('atlas', atlas ? 'completed' : null);

    for (const key of [...stageKeys, 'seedance']) {
      const result = state[key+'Result'];
      if (state[key+'Job']) setFlowStatus(key, 'running');
      else if (state.nodeErrors[key]) setFlowStatus(key, 'failed', state.interruptedStage === key ? '执行中断' : '');
      else if (key === 'seedance') {
        const videos = result?.results || [];
        if (videos.some(item => ['queued', 'running'].includes(item.status))) setFlowStatus(key, 'running');
        else if (videos.some(item => item.status !== 'succeeded')) setFlowStatus(key, 'failed');
        else if (videos.length && videos.length < shots().length) setFlowStatus(key, null, '部分已生成');
        else setFlowStatus(key, videos.length ? 'completed' : null);
      } else if (partiallyGenerated(key,result)) {
        setFlowStatus(key, null, '部分已生成');
      } else setFlowStatus(key, !result ? null : result.all_ready === false ? 'failed' : 'completed');
    }
  }

  function render() {
    const next = (state.session?.session_id || '') + ':' + (state.latestTurn?.turn_number || '');
    if (previewScript !== state.scriptResult?.script || revision !== next) {
      previewScript = state.scriptResult?.script;
      const saved = state.atlasResult?.input;
      if (saved) sceneConfig = sceneOptionsFromAtlas(saved);
      else if (revision !== next) {
        try {
          const key = 'workflow-scene-options:' + next;
          const cached = JSON.parse(localStorage.getItem(key) || sessionStorage.getItem(key)) || {};
          sceneConfig = Object.fromEntries(Object.entries(cached).filter(([name]) => name.startsWith('scene_atlas_')));
        }
        catch { sceneConfig = {}; }
      }
      previewError = '';
      pending = null;
    }
    if (revision !== next) {
      revision = next;
      for (const key of Object.keys(picked)) delete picked[key];
      keyframeSelected.clear();
      cameraSelected.clear();
      seedanceSelected.clear();
      videoPrompts = {};
      videoPromptsFor = '';
      videoPromptDrafts = {};
      videoFieldErrors = {};
      videoFieldDurationChanged = {};
      videoPromptNotice = '';
      videoModes = {};
      videoModeNotice = '';
      videoDurations = {};
      videoDurationLimits = { min: 4, max: 15 };
      videoDurationNotice = '';
      transitionOverrides = {};
      transitionDefaults = {};
      routeError = null;
      transitionLoadedFor = '';
      transitionNotice = '';
    }
    renderFlowStatus();
    $('btnReviewFlow').disabled = !state.storyboardResult?.storyboard_sheet;
    $('currentExecution').textContent = $('includeVisual').checked
      ? '大纲定稿后生成剧本，动作序列、场景图集和美术资产并行执行。'
      : '大纲定稿后生成剧本，动作序列和场景图集并行完成后生成分镜表。';
    renderActive();
  }

  document.addEventListener('click',event => {
    const findClip = event.target.closest('[data-find-clip]');
    if (findClip) {
      const status = findClip.dataset.findClip;
      const first = $('cutContainer').querySelector('.clip-state.'+status)?.closest('.cut-card');
      first?.scrollIntoView({block:'start'});
      return;
    }
    if (event.target.closest('[data-refresh-clips]')) return window.location.reload();
    if (event.target.closest('[data-select-pending-clips]')) return selectedClips(true);
    if (event.target.closest('[data-approve-selected]')) return decideClips(selectedClips());
    const approve = event.target.closest('[data-approve-clip]');
    if (approve) return decideClips([approve.dataset.approveClip]);
    const sendBack = event.target.closest('[data-return-clip]');
    if (sendBack) {
      const {returnClip,index} = sendBack.dataset;
      return decideClips([returnClip], {decision:'reject',target:$('clipTarget'+index).value,reason:$('clipReason'+index).value});
    }
    const revise = event.target.closest('[data-revise-clip]');
    if (revise) return reviseClip(revise.dataset.reviseClip);
    if (event.target.closest('[data-export-cut]')) {
      if (movie?.result?.exportable && movie.key === movieInputs().key) startMovie(movie.key, 'export');
      render();
      return;
    }
    if (event.target.closest('[data-retry-cut]')) {
      if (movie?.saving) return;
      movie = null;
      render();
      return;
    }
    const promptShot = event.target.closest('[data-video-prompt-shot]');
    if (promptShot) {
      picked.videoPromptShot = promptShot.dataset.videoPromptShot;
      videoPromptNotice = '';
      renderVideoPromptFields(true);
      return;
    }
    const fieldsSave = event.target.closest('[data-video-fields-save]');
    if (fieldsSave && !fieldsSave.disabled) {
      const id = fieldsSave.dataset.videoFieldsSave;
      const shot = shots().find(item => item.shot_id === id);
      if (!shot || Object.keys(videoFieldErrors[id] || {}).length) return;
      videoPromptDrafts[id] = JSON.stringify(videoFieldDocument(shot).value, null, 2);
      saveVideoPrompt(id, false, true);
      return;
    }
    const fieldsDiscard = event.target.closest('[data-video-fields-discard]');
    if (fieldsDiscard && !fieldsDiscard.disabled) {
      delete videoPromptDrafts[fieldsDiscard.dataset.videoFieldsDiscard];
      delete videoFieldErrors[fieldsDiscard.dataset.videoFieldsDiscard];
      delete videoFieldDurationChanged[fieldsDiscard.dataset.videoFieldsDiscard];
      videoPromptNotice = '';
      renderActive(true);
      return;
    }
    const addField = event.target.closest('[data-video-field-add]');
    const removeField = event.target.closest('[data-video-field-remove]');
    const fieldAction = addField || removeField;
    if (fieldAction && !fieldAction.disabled) {
      const id = addField?.dataset.videoFieldAdd ?? removeField.dataset.videoFieldRemove;
      const shot = shots().find(item => item.shot_id === id);
      if (!shot) return;
      const path = JSON.parse(fieldAction.dataset.videoFieldPath);
      const { value } = videoFieldDocument(shot);
      let parent = value;
      for (const part of (addField ? path : path.slice(0, -1))) parent = parent[part];
      if (addField) {
        const template = path.at(-1) === 'characters' ? { id: '', appearance: '' }
          : path.at(-1) === 'dialogues' ? { id: '', speaker: '', line: '' }
          : path.at(-1) === 'action_sequence' && shot.video_spec ? { start_seconds: parent.at(-1)?.end_seconds ?? 0,
            end_seconds: value.shot.duration_seconds, action: '', dialogues: [], performance_direction: '' }
          : path.at(-1) === 'action_sequence' ? { start_seconds: parent.at(-1)?.end_seconds ?? 0,
            end_seconds: value.shot.duration_seconds, action: '', speaker: '', line: '', props: '' } : '';
        parent.push(template);
      } else parent.splice(path.at(-1), 1);
      // 删除项后清除该数组中旧索引的输入错误，保留其他字段草稿。
      if (removeField) {
        const prefix = path.slice(0, -1);
        for (const key of Object.keys(videoFieldErrors[id] || {})) {
          const errorPath = JSON.parse(key);
          if (prefix.every((part, index) => errorPath[index] === part)) delete videoFieldErrors[id][key];
        }
      }
      updateVideoFieldDraft(id, value);
      renderActive(true);
      return;
    }
    const shot = event.target.closest('[data-shot-picker]');
    if (shot) {
      const key = shot.dataset.shotPicker;
      picked[key + 'Shot'] = shot.dataset.shotId;
      renderActive();
      $(key + 'Workspace').querySelector('[data-shot-picker][aria-pressed="true"]')?.focus({ preventScroll:true });
      return;
    }
    const transitionChoice = event.target.closest('[data-transition-shot]');
    if (transitionChoice && !transitionChoice.disabled) {
      saveTransition(transitionChoice.dataset.transitionShot, transitionChoice.dataset.transitionValue);
      return;
    }
    const transitionReset = event.target.closest('[data-transition-reset]');
    if (transitionReset && !transitionReset.disabled) {
      saveTransition(transitionReset.dataset.transitionReset, null);
      return;
    }
    const frameRoute = event.target.closest('[data-frame-route]');
    if (frameRoute && !frameRoute.disabled) {
      saveFrameRoute(frameRoute.dataset.routeShot, frameRoute.dataset.frameRoute);
      return;
    }
    const actionShot=event.target.closest('[data-action-shot]');
    if(actionShot) {
      const linked=shots().find(s=>s.shot_id===actionShot.dataset.actionShot);
      if(linked) {
        picked.storyboard=linked.scene_id;
        picked.storyboardShot=linked.shot_id;
        selectView('storyboard');
      }
      return;
    }
    const scriptButton=event.target.closest('[data-script-op]');
    if(scriptButton && !scriptButton.disabled) {
      editScript(scriptButton.dataset.scene,scriptButton.dataset.scriptOp==='history');
      return;
    }
    const sceneButton=event.target.closest('[data-run-scene]');
    if(sceneButton && !sceneButton.disabled) {
      runScene(sceneButton.dataset.runScene,sceneButton.dataset.scene);
      return;
    }
    const cameraBatch=event.target.closest('[data-run-camera-shots]');
    if(cameraBatch && !cameraBatch.disabled) {
      runCameraShots([...cameraSelected]);
      return;
    }
    const actionButton=event.target.closest('[data-action-op]');
    if(actionButton && !actionButton.disabled) {
      const {scene,unit,actionOp}=actionButton.dataset;
      editAction(scene,unit,actionOp==='history');
      return;
    }
    const boardButton=event.target.closest('[data-board-op]');
    if(boardButton && !boardButton.disabled) {
      editStoryboard(boardButton.dataset.boardShot,boardButton.dataset.boardOp);
      return;
    }
    const generate=event.target.closest('[data-generate-atlas]');
    if(generate && !generate.disabled) {generateAtlas(generate.dataset.generateAtlas);return;}
    const upload=event.target.closest('[data-import-atlas]');
    if(upload && !upload.disabled) {importAtlas(upload.dataset.importAtlas);return;}
    const atlasButton=event.target.closest('[data-atlas-history]');
    if(atlasButton && !atlasButton.disabled) {
      const view=state.atlasResult?.view_versions?.find(v=>v.view_id===atlasButton.dataset.atlasHistory);
      if(view) openFrameHistory(view.view_id,{view});
      return;
    }
    const artButton=event.target.closest('[data-art-history]') || event.target.closest('[data-run-art]');
    if(artButton && !artButton.disabled) {
      const {artHistory,runArt,kind}=artButton.dataset;
      if(artHistory) openFrameHistory(artHistory,{kind});
      else runArtAsset(kind,runArt);
      return;
    }
    const cameraHistory=event.target.closest('[data-camera-history]');
    if (cameraHistory && !cameraHistory.disabled) {
      openFrameHistory(cameraHistory.dataset.cameraHistory,{camera:true});
      return;
    }
    const cameraShot=event.target.closest('[data-run-camera-shot]');
    if (cameraShot && !cameraShot.disabled) {
      runCameraShot(cameraShot.dataset.runCameraShot);
      return;
    }
    const videoHistory = event.target.closest('[data-video-history]');
    if (videoHistory && !videoHistory.disabled) {
      openVideoHistory(videoHistory.dataset.videoHistory);
      return;
    }
    const history = event.target.closest('[data-frame-history]');
    if (history && !history.disabled) {
      openFrameHistory(history.dataset.frameHistory);
      return;
    }
    const regenerate = event.target.closest('[data-run-keyframe-shot]');
    if (regenerate && !regenerate.disabled) {
      runKeyframeShot(regenerate.dataset.runKeyframeShot);
      return;
    }
    const regenerateBatch = event.target.closest('[data-run-keyframe-shots]');
    if (regenerateBatch && !regenerateBatch.disabled && keyframeSelected.size) {
      runKeyframeShots([...keyframeSelected]);
      return;
    }
    const promptSave = event.target.closest('[data-seedance-prompt-save]');
    if (promptSave && !promptSave.disabled) {
      saveVideoPrompt(promptSave.dataset.seedancePromptSave);
      return;
    }
    const promptReset = event.target.closest('[data-seedance-prompt-reset]');
    if (promptReset && !promptReset.disabled) {
      saveVideoPrompt(promptReset.dataset.seedancePromptReset, true);
      return;
    }
    const runSeedance = event.target.closest('[data-run-seedance-shot]');
    if (runSeedance && !runSeedance.disabled) {
      runSeedanceShot(runSeedance.dataset.runSeedanceShot);
      return;
    }
    const runBatch = event.target.closest('[data-run-seedance-batch]');
    if (runBatch && !runBatch.disabled) {
      runSeedanceShots(seedanceReadyShots());
      return;
    }
    const runSelected = event.target.closest('[data-run-seedance-selected]');
    if (runSelected && !runSelected.disabled) {
      const ready = seedanceReadyShots();
      runSeedanceShots([...seedanceSelected].filter(id => ready.includes(id)));
      return;
    }
    if (event.target.closest('[data-seedance-select-all]')) {
      for (const id of seedanceReadyShots()) seedanceSelected.add(id);
      renderActive();
      return;
    }
    if (event.target.closest('[data-seedance-select-pending]')) {
      const done = new Set((state.seedanceResult?.results || [])
        .filter(item => item.status === 'succeeded').map(item => item.shot_id));
      for (const id of seedanceReadyShots()) if (!done.has(id)) seedanceSelected.add(id);
      renderActive();
      return;
    }
    if (event.target.closest('[data-seedance-select-clear]')) {
      seedanceSelected.clear();
      renderActive();
      return;
    }
    if (event.target.closest('[data-keyframe-select-all]')) {
      shots().forEach(item => keyframeSelected.add(item.shot_id));
      renderActive();
      return;
    }
    if (event.target.closest('[data-keyframe-select-pending]')) {
      shots().forEach(item => { if (keyframeFrameStatus(item.shot_id).tone !== 'ok') keyframeSelected.add(item.shot_id); });
      renderActive();
      return;
    }
    if (event.target.closest('[data-keyframe-select-clear]')) {
      keyframeSelected.clear();
      renderActive();
      return;
    }
    const link = event.target.closest('[data-view]');
    if (link) selectView(link.dataset.view);
    const tab = event.target.closest('[data-packet-tab]');
    if (tab) {
      tabs[state.activeView] = tab.dataset.packetTab;
      renderActive();
    }
    const preview = event.target.closest('[data-preview]');
    if (preview) loadScene(true);
    if (event.target.closest('[data-reload-atlas]')) loadAtlasCatalog();
  });
  document.addEventListener('input',event => {
    const field = event.target.closest('[data-video-field]');
    if (field) {
      if (field.tagName !== 'SELECT') editVideoField(field);
      return;
    }
    const editor = event.target.closest('[data-seedance-prompt]');
    if (!editor) return;
    // 只记草稿、不重绘：重绘会抢走光标。保存按钮先解锁，等用户点保存或切镜再统一刷新。
    const shotId = editor.dataset.seedancePrompt;
    delete videoFieldErrors[shotId];
    delete videoFieldDurationChanged[shotId];
    const original = videoPrompts[shotId] ?? generatedPrompt(shots().find(shot => shot.shot_id === shotId));
    const dirty = editor.value !== original;
    if (dirty) videoPromptDrafts[shotId] = editor.value;
    else delete videoPromptDrafts[shotId];
    const section = editor.closest('section');
    const save = section?.querySelector('[data-seedance-prompt-save]');
    if (save) save.disabled = !dirty;
    const indicator = section?.querySelector('[data-video-prompt-dirty]');
    if (indicator) indicator.hidden = !dirty;
    if (state.activeView === 'seedance') renderVideoPromptFields();
  });
  document.addEventListener('change',event => {
    if (event.target.closest('[data-clip-select]')) return selectedClips();
    const field = event.target.closest('[data-video-field]');
    if (field) {
      if (field.tagName === 'SELECT') editVideoField(field);
      return;
    }
    const durationSelect = event.target.closest('[data-seedance-duration]');
    if (durationSelect && !durationSelect.disabled) {
      saveVideoDuration(durationSelect.dataset.seedanceDuration, durationSelect.value);
      return;
    }
    const modeSelect = event.target.closest('[data-seedance-mode]');
    if (modeSelect && !modeSelect.disabled) {
      saveVideoMode(modeSelect.dataset.seedanceMode, modeSelect.value);
      return;
    }
    const seedancePick = event.target.closest('[data-seedance-select]');
    if (seedancePick) {
      const id = seedancePick.dataset.seedanceSelect;
      if (seedancePick.checked) seedanceSelected.add(id); else seedanceSelected.delete(id);
      renderActive();
      $('seedanceWorkspace')?.querySelector(`[data-seedance-select="${id}"]`)?.focus({ preventScroll:true });
      return;
    }
    const cameraPick = event.target.closest('[data-camera-shot]');
    if (cameraPick) {
      const id = cameraPick.dataset.cameraShot;
      if (cameraPick.checked) cameraSelected.add(id); else cameraSelected.delete(id);
      renderActive();
      [...($('camera_fallbackWorkspace')?.querySelectorAll('[data-camera-shot]') || [])]
        .find(box => box.dataset.cameraShot === id)?.focus({ preventScroll:true });
      return;
    }
    const keyframePick = event.target.closest('[data-keyframe-shot]');
    if (keyframePick) {
      const id = keyframePick.dataset.keyframeShot;
      if (keyframePick.checked) keyframeSelected.add(id); else keyframeSelected.delete(id);
      renderActive();
      [...($('keyframeWorkspace')?.querySelectorAll('[data-keyframe-shot]') || [])]
        .find(box => box.dataset.keyframeShot === id)?.focus({ preventScroll:true });
      return;
    }
    if (event.target.matches('[data-atlas-catalog-style]')) {
      atlasCatalogStyle = event.target.value;
      renderActive();
    }
    if (event.target.matches('#sceneAtlasChoice, #sceneAtlasStyle')) {
      loadScene(true);
      return;
    }
    if (event.target.dataset.pick) {
      picked[event.target.dataset.pick] = event.target.value;
      renderActive();
    }
  });
  buildGraph();
  mountPanels();
  return {
    render,
    mountTasks,
    toggleTasks,
    pickVideoShot(shotId) {
      picked.seedanceShot = picked.videoPromptShot = shotId;
      videoPromptNotice = '';
      renderActive(true);
    },
    pickKeyframeShot(shotId) {
      picked.keyframeShot = shotId;
      renderActive();
    },
    open(key) {
      if (key === 'cut' && !movie?.busy && !movie?.saving) movie = null;
      render();
      if (key === 'atlas' && !atlasCatalog && !atlasCatalogLoading) loadAtlasCatalog();
      if (key === 'atlas' && !state.chainRunning && !state.atlasResult && !previewError) loadScene();
      if (key === 'keyframe' || key === 'seedance') loadVideoPrompts();
      if (key === 'camera_fallback') loadTransitionOverrides();
    },
    sceneOptions: () => ({...sceneConfig}),
    matchingAtlas: () => Boolean(pending),
  };
}
