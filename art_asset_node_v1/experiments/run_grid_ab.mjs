import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { generateSeedreamImage } from '../../shared/seedream.mjs';
import { cropFourGridImage } from './crop_grid.mjs';
import {
  buildGridVariant,
  DEFAULT_VARIANTS,
  VARIANT_IDS,
  VARIANT_META,
} from './grid_prompt_variants.mjs';
import { DEFAULT_SCENES, getSceneFixture, sceneFixtures } from './scene_fixtures.mjs';

const DEFAULT_SIZE = '3840x2160';
const DEFAULT_TRIM = 0.012;

function usage() {
  console.log(`用法:
  1) 离线预览所有四宫格变体 Prompt（零费用）:
     node art_asset_node_v1/experiments/run_grid_ab.mjs preview [--scenes=01,02,03|--all] [--variants=A_wall_contact,B_center_pivot,C_compact_lock] [--scene-file=自定义场景.json] [--out=目录]

  2) 调用 Seedream 执行四宫格 A/B 实测 + 自动 2×2 裁切 + 生成 review.html:
     node art_asset_node_v1/experiments/run_grid_ab.mjs run [--scenes=01,02,03|--all] [--variants=A_wall_contact,B_center_pivot,C_compact_lock] [--repeats=1] [--size=3840x2160] [--trim=0.012] [--delay-ms=500] [--out=目录] [--resume=已有目录]

  3) 对任意已有 2×2 四宫格图片执行安全裁切（切出 front/back/left/right）:
     node art_asset_node_v1/experiments/run_grid_ab.mjs crop <四宫格图片路径> <输出目录> [--variant=A_wall_contact] [--trim=0.012]

  4) 根据已有 manifest.json 重新生成 review.html:
     node art_asset_node_v1/experiments/run_grid_ab.mjs render-report <运行目录>

环境变量（run 模式）:
  ART_ASSET_API_KEY 或 ARK_API_KEY    必填，火山方舟或兼容网关密钥
  ART_ASSET_MODEL                     可选，默认 doubao-seedream-5-0-lite-260128
  ART_ASSET_API_URL                   可选，默认 https://ark.cn-beijing.volces.com/api/v3/images/generations
  ART_ASSET_GRID_SIZE                 可选，默认 3840x2160（4K 16:9，每格切完约 1080p）`);
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const flags = {};
  const positional = [];
  for (const arg of rest) {
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq >= 0) flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      else flags[arg.slice(2)] = true;
    } else {
      positional.push(arg);
    }
  }
  return { command, flags, positional };
}

function stamp() {
  const now = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
}

async function saveJson(filePath, value) {
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmpPath, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
  await rename(tmpPath, filePath);
}

export async function selectScenes(flags = {}) {
  if (flags['scene-file']) {
    const raw = JSON.parse(await readFile(resolve(flags['scene-file']), 'utf8'));
    return Array.isArray(raw) ? raw : [raw];
  }
  if (flags.all) return [...sceneFixtures];
  const rawList = typeof flags.scenes === 'string'
    ? flags.scenes.split(',').map(s => s.trim()).filter(Boolean)
    : [...DEFAULT_SCENES];
  return rawList.map(id => {
    const found = getSceneFixture(id);
    if (!found) throw new Error(`未找到场景：${id}（内置可选：01/classroom, 02/cafe_study, 03/school_track）`);
    return found;
  });
}

export function selectVariants(flags = {}) {
  if (flags['all-variants']) return [...VARIANT_IDS];
  const list = typeof flags.variants === 'string'
    ? flags.variants.split(',').map(s => s.trim()).filter(Boolean)
    : [...DEFAULT_VARIANTS];
  for (const id of list) {
    if (!VARIANT_IDS.includes(id)) {
      throw new Error(`未知变体：${id}（可选：${VARIANT_IDS.join(', ')}）`);
    }
  }
  return list;
}

export function buildExperimentCases(scenes, variants, repeats = 1) {
  if (!Number.isInteger(repeats) || repeats < 1 || repeats > 10) {
    throw new Error('repeats 应为 1~10 的整数');
  }
  const cases = [];
  for (const scene of scenes) {
    for (const variantId of variants) {
      const built = buildGridVariant(scene, variantId);
      for (let repeat = 1; repeat <= repeats; repeat++) {
        const key = `${scene.id}-${scene.slug}__${variantId}__r${repeat}`;
        cases.push({
          key,
          scene_id: scene.id,
          scene_slug: scene.slug,
          scene_name: scene.name,
          visual_style: scene.visual_style,
          variant_id: variantId,
          variant_name: VARIANT_META[variantId].name,
          hypothesis: VARIANT_META[variantId].hypothesis,
          repeat,
          slot_layout: built.slot_layout,
          prompt: built.prompt,
          prompt_chars: built.prompt.length,
        });
      }
    }
  }
  return cases;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function toRelPosix(baseDir, targetPath) {
  if (!targetPath) return '';
  return relative(baseDir, targetPath).split('\\').join('/');
}

const DIRECTION_LABEL = {
  front: '正面 (front)',
  back: '反面 (back)',
  left: '左侧 (left)',
  right: '右侧 (right)',
};

export function renderReviewHtml(manifest, outDir) {
  const dir = resolve(outDir);
  const byScene = new Map();
  for (const item of manifest.results) {
    const groupKey = `${item.scene_id} · ${item.scene_name}`;
    if (!byScene.has(groupKey)) byScene.set(groupKey, []);
    byScene.get(groupKey).push(item);
  }

  const sections = [];
  for (const [sceneTitle, items] of byScene.entries()) {
    const cards = items.map(item => {
      const gridRel = toRelPosix(dir, item.grid_image);
      const cropsHtml = Array.isArray(item.crops) && item.crops.length
        ? `<div class="crops-grid">${item.crops.map(c => {
            const rel = toRelPosix(dir, c.file_path);
            return `<figure class="crop-item">
              <img src="${escapeHtml(rel)}" alt="${escapeHtml(c.direction)}" onclick="openLightbox(this.src, '${escapeHtml(item.key + ' · ' + DIRECTION_LABEL[c.direction])}')" />
              <figcaption>${escapeHtml(c.label)} → <b>${escapeHtml(DIRECTION_LABEL[c.direction] || c.direction)}</b> (${c.width}×${c.height})</figcaption>
            </figure>`;
          }).join('')}</div>`
        : `<div class="empty-box">${escapeHtml(item.issue || '未生成裁切图')}</div>`;

      const statusBadge = item.status === 'succeeded'
        ? '<span class="badge ok">succeeded</span>'
        : `<span class="badge fail">${escapeHtml(item.status)}</span>`;

      return `<article class="card" data-key="${escapeHtml(item.key)}" data-variant="${escapeHtml(item.variant_id)}">
        <header class="card-head">
          <div>
            <h3>${escapeHtml(item.variant_name)} <span class="rep">第 ${item.repeat} 轮</span></h3>
            <p class="hypo">${escapeHtml(item.hypothesis)} · Prompt ${item.prompt_chars} 字 · ${item.elapsed_ms ? (item.elapsed_ms / 1000).toFixed(1) + 's' : '-'}</p>
          </div>
          ${statusBadge}
        </header>
        <div class="media-layout">
          <div class="grid-pane">
            <div class="pane-title">原始 2×2 四宫格（点击放大）</div>
            ${gridRel ? `<img class="grid-img" src="${escapeHtml(gridRel)}" alt="${escapeHtml(item.key)}" onclick="openLightbox(this.src, '${escapeHtml(item.key)}')" />` : `<div class="empty-box">${escapeHtml(item.issue || '生成失败')}</div>`}
          </div>
          <div class="crops-pane">
            <div class="pane-title">自动安全裁切结果（正 / 反 / 左 / 右）</div>
            ${cropsHtml}
          </div>
        </div>
        <div class="rubric">
          <span class="rubric-title">5 项硬验收：</span>
          <label><input type="checkbox" data-check="grid_clean" /> 1.网格洁净无字</label>
          <label><input type="checkbox" data-check="distinct_views" /> 2.四向区分明显</label>
          <label><input type="checkbox" data-check="topology_ok" /> 3.非对称拓扑准确</label>
          <label><input type="checkbox" data-check="lighting_ok" /> 4.光源方向自洽</label>
          <label><input type="checkbox" data-check="empty_clean" /> 5.空场无人干净</label>
          <input class="note-input" type="text" placeholder="记录穿帮点或备注..." data-note />
        </div>
        <details class="prompt-box">
          <summary>查看完整 Prompt（${item.prompt_chars} 字）</summary>
          <pre>${escapeHtml(item.prompt)}</pre>
        </details>
      </article>`;
    }).join('\n');

    sections.push(`<section class="scene-section"><h2>${escapeHtml(sceneTitle)}</h2>${cards}</section>`);
  }

  const storageKey = `grid-ab-review:${manifest.run_id}`;
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>四宫格场景 Prompt A/B 对比评审 · ${escapeHtml(manifest.run_id)}</title>
<style>
  :root { color-scheme: dark; --bg: #0f1115; --card: #171a21; --line: #2a303d; --text: #e6ebf5; --muted: #9aa4b8; --accent: #58a6ff; --ok: #2ea043; --fail: #da3633; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: var(--bg); color: var(--text); line-height: 1.5; }
  .topbar { position: sticky; top: 0; z-index: 20; background: rgba(15,17,21,.95); backdrop-filter: blur(8px); border-bottom: 1px solid var(--line); padding: 14px 24px; display: flex; flex-wrap: wrap; gap: 12px; align-items: center; justify-content: space-between; }
  .topbar h1 { margin: 0; font-size: 18px; }
  .meta { font-size: 13px; color: var(--muted); }
  .actions { display: flex; gap: 10px; align-items: center; }
  button { background: var(--accent); color: #08111d; border: 0; border-radius: 6px; padding: 7px 14px; font-weight: 600; cursor: pointer; }
  button.secondary { background: #262c38; color: var(--text); }
  main { max-width: 1680px; margin: 0 auto; padding: 20px 24px 60px; }
  .scoreboard { background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: 14px 18px; margin-bottom: 24px; }
  .scoreboard table { width: 100%; border-collapse: collapse; font-size: 13px; margin-top: 8px; }
  .scoreboard th, .scoreboard td { text-align: left; padding: 6px 10px; border-bottom: 1px solid var(--line); }
  .scene-section { margin-bottom: 36px; }
  .scene-section h2 { font-size: 17px; border-left: 4px solid var(--accent); padding-left: 10px; margin: 0 0 14px; }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: 16px; margin-bottom: 18px; }
  .card-head { display: flex; justify-content: space-between; gap: 12px; align-items: flex-start; margin-bottom: 12px; }
  .card-head h3 { margin: 0; font-size: 15px; }
  .rep { font-size: 12px; color: var(--muted); font-weight: 400; margin-left: 6px; }
  .hypo { margin: 4px 0 0; font-size: 12px; color: var(--muted); }
  .badge { font-size: 12px; padding: 2px 8px; border-radius: 999px; font-weight: 600; }
  .badge.ok { background: rgba(46,160,67,.2); color: #7ee787; }
  .badge.fail { background: rgba(218,54,51,.2); color: #ffa198; }
  .media-layout { display: grid; grid-template-columns: 1.05fr 1.25fr; gap: 14px; align-items: start; }
  @media (max-width: 1100px) { .media-layout { grid-template-columns: 1fr; } }
  .pane-title { font-size: 12px; color: var(--muted); margin-bottom: 6px; }
  .grid-img { width: 100%; border-radius: 6px; border: 1px solid var(--line); cursor: zoom-in; display: block; }
  .crops-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  .crop-item { margin: 0; background: #101319; border: 1px solid var(--line); border-radius: 6px; overflow: hidden; }
  .crop-item img { width: 100%; display: block; cursor: zoom-in; }
  .crop-item figcaption { padding: 5px 8px; font-size: 11px; color: var(--muted); }
  .empty-box { padding: 28px; text-align: center; color: #ffa198; background: #12151c; border: 1px dashed var(--line); border-radius: 6px; font-size: 13px; }
  .rubric { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--line); font-size: 13px; }
  .rubric-title { color: var(--muted); font-weight: 600; }
  .rubric label { display: inline-flex; align-items: center; gap: 5px; cursor: pointer; }
  .note-input { flex: 1; min-width: 220px; background: #0d1016; border: 1px solid var(--line); color: var(--text); border-radius: 6px; padding: 6px 10px; font-size: 12px; }
  .prompt-box { margin-top: 10px; }
  .prompt-box summary { cursor: pointer; font-size: 12px; color: var(--accent); }
  .prompt-box pre { margin: 8px 0 0; padding: 12px; background: #0c0e13; border: 1px solid var(--line); border-radius: 6px; white-space: pre-wrap; font-size: 12px; color: #c9d1d9; }
  #lightbox { position: fixed; inset: 0; background: rgba(0,0,0,.88); display: none; flex-direction: column; align-items: center; justify-content: center; z-index: 99; padding: 24px; cursor: zoom-out; }
  #lightbox.open { display: flex; }
  #lightbox img { max-width: 96vw; max-height: 88vh; border-radius: 6px; }
  #lightbox p { color: #d0d7de; font-size: 13px; margin: 10px 0 0; }
</style>
</head>
<body>
<div class="topbar">
  <div>
    <h1>四宫格场景 Prompt A/B 对比评审</h1>
    <div class="meta">运行 ID：${escapeHtml(manifest.run_id)} · 模型：${escapeHtml(manifest.config.model)} · 尺寸：${escapeHtml(manifest.config.size)} · 裁切内缩：${(manifest.config.trim_ratio * 100).toFixed(1)}% · 共 ${manifest.results.length} 条</div>
  </div>
  <div class="actions">
    <button class="secondary" onclick="exportScores()">导出评审 JSON</button>
  </div>
</div>
<main>
  <section class="scoreboard">
    <strong>变体得分汇总（按 5 项硬验收自动统计）</strong>
    <table>
      <thead><tr><th>变体</th><th>样本数</th><th>5/5 满分通过</th><th>平均通过项 (0–5)</th></tr></thead>
      <tbody id="score-body"></tbody>
    </table>
  </section>
  ${sections.join('\n')}
</main>
<div id="lightbox" onclick="this.classList.remove('open')">
  <img id="lb-img" src="" alt="" />
  <p id="lb-cap"></p>
</div>
<script>
const STORAGE_KEY = ${JSON.stringify(storageKey)};
const state = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
const CHECKS = ['grid_clean', 'distinct_views', 'topology_ok', 'lighting_ok', 'empty_clean'];

function openLightbox(src, cap) {
  document.getElementById('lb-img').src = src;
  document.getElementById('lb-cap').textContent = cap;
  document.getElementById('lightbox').classList.add('open');
}

function save() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  refreshSummary();
}

function refreshSummary() {
  const stats = {};
  document.querySelectorAll('.card').forEach(card => {
    const key = card.dataset.key;
    const vid = card.dataset.variant;
    if (!stats[vid]) stats[vid] = { count: 0, perfect: 0, sum: 0 };
    stats[vid].count++;
    const rec = state[key] || {};
    const score = CHECKS.reduce((acc, c) => acc + (rec[c] ? 1 : 0), 0);
    stats[vid].sum += score;
    if (score === CHECKS.length) stats[vid].perfect++;
  });
  const tbody = document.getElementById('score-body');
  tbody.innerHTML = Object.entries(stats).map(([vid, s]) =>
    '<tr><td>' + vid + '</td><td>' + s.count + '</td><td>' + s.perfect + ' / ' + s.count + '</td><td>' + (s.sum / s.count).toFixed(2) + '</td></tr>'
  ).join('');
}

document.querySelectorAll('.card').forEach(card => {
  const key = card.dataset.key;
  const rec = state[key] || {};
  card.querySelectorAll('input[type=checkbox]').forEach(cb => {
    cb.checked = Boolean(rec[cb.dataset.check]);
    cb.addEventListener('change', () => {
      state[key] = state[key] || {};
      state[key][cb.dataset.check] = cb.checked;
      save();
    });
  });
  const note = card.querySelector('[data-note]');
  note.value = rec.note || '';
  note.addEventListener('input', () => {
    state[key] = state[key] || {};
    state[key].note = note.value;
    save();
  });
});
refreshSummary();

function exportScores() {
  const blob = new Blob([JSON.stringify({ run_id: ${JSON.stringify(manifest.run_id)}, scores: state }, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'grid-ab-scores-' + ${JSON.stringify(manifest.run_id)} + '.json';
  a.click();
}
</script>
</body>
</html>`;
}

export async function runGridAbExperiment({
  scenes,
  variants,
  repeats = 1,
  outDir,
  resumeDir = null,
  size = DEFAULT_SIZE,
  trimRatio = DEFAULT_TRIM,
  delayMs = 500,
  seedreamConfig = {},
  seedreamFn = generateSeedreamImage,
  cropFn = cropFourGridImage,
  logger = console,
}) {
  const targetDir = resolve(resumeDir || outDir || `runs/scene-grid-ab/run-${stamp()}`);
  await mkdir(targetDir, { recursive: true });

  const manifestPath = join(targetDir, 'manifest.json');
  const existingByKey = new Map();
  let runId = `grid-ab-${stamp()}`;
  if (resumeDir) {
    try {
      const prev = JSON.parse(await readFile(manifestPath, 'utf8'));
      if (prev.run_id) runId = prev.run_id;
      for (const item of prev.results || []) {
        if (item.status === 'succeeded' && item.grid_image && Array.isArray(item.crops) && item.crops.length === 4) {
          existingByKey.set(item.key, item);
        }
      }
    } catch {
      // ignore missing manifest on fresh dir
    }
  }

  const cases = buildExperimentCases(scenes, variants, repeats);
  const manifest = {
    run_id: runId,
    updated_at: new Date().toISOString(),
    config: {
      model: seedreamConfig.model || 'doubao-seedream-5-0-lite-260128',
      size,
      trim_ratio: trimRatio,
      repeats,
      scenes: scenes.map(s => ({ id: s.id, slug: s.slug, name: s.name })),
      variants,
    },
    results: [],
  };

  for (const [index, entry] of cases.entries()) {
    if (existingByKey.has(entry.key)) {
      manifest.results.push(existingByKey.get(entry.key));
      logger?.log?.(`[${index + 1}/${cases.length}] 跳过已完成：${entry.key}`);
      continue;
    }

    const caseDir = join(targetDir, 'outputs', entry.key);
    await mkdir(caseDir, { recursive: true });
    await writeFile(join(caseDir, 'prompt.txt'), entry.prompt + '\n', 'utf8');

    logger?.log?.(`[${index + 1}/${cases.length}] 生成中：${entry.key} (${size})...`);
    const started = Date.now();
    const genRes = await seedreamFn(
      { roles: [], prompt: entry.prompt },
      { ...seedreamConfig, size, outputDir: caseDir },
      {
        dirPrefix: 'grid-',
        basename: 'grid',
        label: `四宫格场景图（${entry.key}）`,
        apiKeySetting: 'ART_ASSET_API_KEY',
        singleImage: true,
        exactDir: true,
      },
    );
    const elapsedMs = Date.now() - started;

    let record;
    if (genRes.status !== 'succeeded') {
      record = {
        ...entry,
        status: genRes.status,
        stage: genRes.stage,
        issue: genRes.issue,
        elapsed_ms: elapsedMs,
        grid_image: null,
        crops: [],
      };
    } else {
      try {
        const cropRes = await cropFn(genRes.file_path, join(caseDir, 'crops'), entry.slot_layout, { trimRatio });
        record = {
          ...entry,
          status: 'succeeded',
          elapsed_ms: elapsedMs,
          grid_image: genRes.file_path,
          grid_size: cropRes.source_size,
          crops: cropRes.crops,
        };
      } catch (error) {
        record = {
          ...entry,
          status: 'failed',
          stage: 'crop',
          issue: error.message,
          elapsed_ms: elapsedMs,
          grid_image: genRes.file_path,
          crops: [],
        };
      }
    }

    manifest.results.push(record);
    manifest.updated_at = new Date().toISOString();
    await saveJson(manifestPath, manifest);
    await writeFile(join(targetDir, 'review.html'), renderReviewHtml(manifest, targetDir), 'utf8');
    logger?.log?.(`  -> ${record.status}${record.issue ? `（${record.issue}）` : ''} [${(elapsedMs / 1000).toFixed(1)}s]`);

    if (delayMs > 0 && index < cases.length - 1) {
      await new Promise(r => setTimeout(r, delayMs));
    }
  }

  await saveJson(manifestPath, manifest);
  const reviewPath = join(targetDir, 'review.html');
  await writeFile(reviewPath, renderReviewHtml(manifest, targetDir), 'utf8');
  return { out_dir: targetDir, manifest_path: manifestPath, review_path: reviewPath, manifest };
}

async function main() {
  const { command, flags, positional } = parseArgs(process.argv.slice(2));
  if (!command || command === 'help' || command === '--help') {
    usage();
    return;
  }

  if (command === 'preview') {
    const scenes = await selectScenes(flags);
    const variants = selectVariants(flags);
    const cases = buildExperimentCases(scenes, variants, 1);
    if (flags.out) {
      const outDir = resolve(flags.out);
      await mkdir(outDir, { recursive: true });
      await saveJson(join(outDir, 'preview.json'), { count: cases.length, cases });
      for (const c of cases) {
        await writeFile(join(outDir, `${c.key}.txt`), c.prompt + '\n', 'utf8');
      }
      console.log(`已写出 ${cases.length} 份四宫格 Prompt 到：${outDir}`);
      return;
    }
    for (const c of cases) {
      console.log(`\n==================== ${c.key} (${c.prompt_chars} 字) ====================`);
      console.log(`格位映射：${c.slot_layout.map(s => `${s.label}=${s.direction}`).join(' | ')}`);
      console.log(c.prompt);
    }
    return;
  }

  if (command === 'crop') {
    const [gridImage, outDir] = positional;
    if (!gridImage || !outDir) throw new Error('用法：crop <四宫格图片路径> <输出目录> [--variant=A_wall_contact] [--trim=0.012]');
    const variantId = flags.variant || 'A_wall_contact';
    if (!VARIANT_META[variantId]) throw new Error(`未知变体：${variantId}`);
    const trimRatio = flags.trim !== undefined ? Number(flags.trim) : DEFAULT_TRIM;
    const res = await cropFourGridImage(gridImage, outDir, VARIANT_META[variantId].slot_layout, { trimRatio });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (command === 'render-report') {
    const [runDir] = positional;
    if (!runDir) throw new Error('用法：render-report <运行目录>');
    const dir = resolve(runDir);
    const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));
    const reviewPath = join(dir, 'review.html');
    await writeFile(reviewPath, renderReviewHtml(manifest, dir), 'utf8');
    console.log(`已更新评审看板：${reviewPath}`);
    return;
  }

  if (command === 'run') {
    const scenes = await selectScenes(flags);
    const variants = selectVariants(flags);
    const repeats = flags.repeats !== undefined ? Number(flags.repeats) : 1;
    const size = flags.size || process.env.ART_ASSET_GRID_SIZE || DEFAULT_SIZE;
    const trimRatio = flags.trim !== undefined ? Number(flags.trim) : DEFAULT_TRIM;
    const delayMs = flags['delay-ms'] !== undefined ? Number(flags['delay-ms']) : 500;
    const result = await runGridAbExperiment({
      scenes,
      variants,
      repeats,
      outDir: flags.out,
      resumeDir: flags.resume || null,
      size,
      trimRatio,
      delayMs,
      seedreamConfig: {
        apiKey: process.env.ART_ASSET_API_KEY || process.env.ARK_API_KEY,
        apiUrl: process.env.ART_ASSET_API_URL,
        model: process.env.ART_ASSET_MODEL,
      },
    });
    const okCount = result.manifest.results.filter(r => r.status === 'succeeded').length;
    console.log(`\n实验完成：${okCount}/${result.manifest.results.length} 成功`);
    console.log(`对比评审页：${result.review_path}`);
    if (okCount === 0) process.exitCode = 1;
    return;
  }

  throw new Error(`未知子命令：${command}`);
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isEntrypoint) {
  main().catch(error => {
    console.error('执行失败：' + error.message);
    process.exitCode = 1;
  });
}
