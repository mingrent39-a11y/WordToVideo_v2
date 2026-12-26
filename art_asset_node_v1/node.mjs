import { nodeIssue, NodeFailure } from '../shared/node-issue.mjs';
import {trackRequest,readModelJson} from '../shared/model-usage.mjs';
import { recordNodeIssues, withNodeErrorLog } from '../shared/agent-error-log.mjs';
import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { generateSeedreamImage, previewSeedreamRequest } from '../shared/seedream.mjs';
import {
  buildCharacterTurnaroundPlan,
  buildPropTurnaroundPlan,
  collectArtInput,
  collectAssets,
  collectScriptAssets,
  plannerMessages,
  plannerSystemPrompt,
  validateAssetPlan,
} from './prompt.mjs';

const DEFAULT_SEEDREAM_TURNAROUND_SIZE = '2560x1440';
const DEFAULT_OPENAI_IMAGE_SIZE = '1536x1024';

const PLAN_FIELDS = ['characters', 'props'];
const BATCH_SIZES = { characters: 2, props: 3 };

class PlanningError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export { collectArtInput, collectAssets, collectScriptAssets, validateAssetPlan };

function extractBalancedJsonObject(text) {
  const start = text.indexOf('{');
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

function unwrapJsonFence(raw) {
  if (typeof raw !== 'string') return raw;
  const trimmed = raw.trim();
  const exactFence = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (exactFence) return exactFence[1].trim();
  const embeddedFence = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (embeddedFence) return embeddedFence[1].trim();
  return extractBalancedJsonObject(trimmed) ?? trimmed;
}

function safeSlug(id, usedSlugs) {
  const cleaned = String(id)
    .normalize('NFKC')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_')
    .replace(/^\.+|\.+$/g, '')
    .replace(/\s+/g, '_')
    .slice(0, 64) || 'asset';
  if (!usedSlugs.has(cleaned)) {
    usedSlugs.add(cleaned);
    return cleaned;
  }
  const suffix = createHash('sha1').update(String(id)).digest('hex').slice(0, 6);
  const candidate = `${cleaned}_${suffix}`;
  usedSlugs.add(candidate);
  return candidate;
}

async function saveJson(filePath, value) {
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmpPath, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
  await rename(tmpPath, filePath);
}

function createTextGateway(config) {
  const { textModel, fetchImpl = fetch } = config;
  if (typeof textModel !== 'string' || !textModel.trim()) {
    throw new NodeFailure('CONFIG_INVALID','请设置 ART_ASSET_TEXT_MODEL（或 SCRIPT_MODEL）用于美术设定与空间蓝图规划');
  }
  const textUrl = config.textApiUrl || 'https://newapi.yuaiweiwu.com/v1/chat/completions';
  const endpoint = new URL(textUrl);
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password) {
    throw new Error('规划文本接口需要不含凭据的 HTTPS 地址');
  }
  const apiKey = config.textApiKey;
  if (typeof apiKey !== 'string' || !apiKey.trim()) {
    throw new NodeFailure('CONFIG_INVALID','请设置 ART_ASSET_TEXT_API_KEY（或 SCRIPT_API_KEY）');
  }
  return {
    async complete({ system, input, previous, feedback }) {
      const messages = [
        { role: 'system', content: system },
        { role: 'user', content: JSON.stringify(input) },
      ];
      if (feedback) {
        if (previous) messages.push({ role: 'assistant', content: previous });
        messages.push({ role: 'user', content: '请根据校验反馈重新输出完整合法 JSON。反馈：' + feedback });
      }
      const maxTokens = Number.isInteger(config.textMaxTokens) && config.textMaxTokens > 0
        ? config.textMaxTokens
        : 16384;
      const response = await trackRequest({kind:'text',model:textModel.trim()},()=>fetchImpl(endpoint.href, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(240_000),
        headers: {
          Authorization: `Bearer ${apiKey.trim()}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ model: textModel.trim(), messages, max_tokens: maxTokens }),
      }));
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw Object.assign(new Error(`规划模型 HTTP ${response.status}`),{http_status:response.status});
      }
      const data = await readModelJson(response);
      const choice = data?.choices?.[0];
      if (choice?.finish_reason === 'length') {
        const requestId = response.headers.get('x-request-id');
        throw new PlanningError('ART_PLAN_TRUNCATED',
          `模型输出被截断（finish_reason=length，max_tokens=${maxTokens}${requestId ? `，请求 ID ${requestId}` : ''}）`);
      }
      const text = choice?.message?.content;
      if (typeof text !== 'string') throw new Error('规划模型响应缺少文本内容');
      return text;
    },
  };
}

function plannerVersion(config) {
  const model=config.plannerModel?.model??config.textModel;
  const limit=Number.isInteger(config.textMaxTokens) && config.textMaxTokens>0 ? config.textMaxTokens : 16384;
  return createHash('sha256').update(JSON.stringify([model,limit,config.textApiUrl,plannerSystemPrompt])).digest('hex');
}

function resolvePlannerModel(modelOrConfig) {
  if (modelOrConfig && typeof modelOrConfig.complete === 'function') return modelOrConfig;
  if (modelOrConfig?.plannerModel && typeof modelOrConfig.plannerModel.complete === 'function') {
    return modelOrConfig.plannerModel;
  }
  return createTextGateway(modelOrConfig ?? {});
}

function splitPlanInput(collected) {
  const entries = PLAN_FIELDS.flatMap(field => collected[field].map(asset => ({ field, asset })));
  if (collected.characters.length <= 2 && collected.props.length <= 2) {
    return [entries];
  }
  return PLAN_FIELDS.flatMap(field => {
    const matching = entries.filter(entry => entry.field === field);
    const batches = [];
    for (let index = 0; index < matching.length; index += BATCH_SIZES[field]) {
      batches.push(matching.slice(index, index + BATCH_SIZES[field]));
    }
    return batches;
  });
}

// 一次请求及其业务校验。调度器只能根据返回的校验意见纠错或缩小下一批的范围。
async function planAttempt({entries,compact=false,previous=null,feedback=null}, collected, model, onProgress) {
  const targets = Object.fromEntries(PLAN_FIELDS.map(field => [
    field, entries.filter(entry => entry.field === field).map(entry => entry.asset),
  ]));
  const batch = { ...collected, ...targets };
  const payload = JSON.parse(plannerMessages(batch)[1].content);
  const ids = entries.map(({ asset }) => asset.id);
  const system = compact ? [
    plannerSystemPrompt,
    '本次请用最精简的单行 JSON。每个描述字段只写一句具体且不重复的短句，优先保留已给定的人物和道具特征。',
  ].join('\n\n') : plannerSystemPrompt;
  if (feedback===null) await onProgress({ type: 'art_plan_batch', ids, compact });
  const canSplit = entries.length > 1 || !compact;
  let raw;
  try {
    raw = await model.complete({ system, input: structuredClone(payload), previous, feedback });
  } catch (error) {
    if (error.code !== 'ART_PLAN_TRUNCATED') {
      throw new Error(`美术资产规划调用失败（${ids.join('、')}）：${error.message}`, { cause: error });
    }
    if (canSplit) return {route:'split',issue:error.message};
    throw new Error(`美术资产规划仍被截断（${ids.join('、')}）：${error.message}`, { cause: error });
  }
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(unwrapJsonFence(raw)) : raw;
    validateAssetPlan(parsed, batch);
    return {route:'accept',plan:parsed};
  } catch (error) {
    const syntax = error instanceof SyntaxError;
    const issue = syntax ? '请仅返回完整合法的 JSON，检查字符串、数组和对象是否全部闭合' : error.message;
    if (feedback!==null) {
      if (syntax && canSplit) return {route:'split',issue};
      const position = syntax && error.message.match(/position (\d+)/)?.[1];
      throw new NodeFailure('MODEL_OUTPUT_INVALID',`美术资产规划未通过校验（${ids.join('、')}）：${issue}${position ? `（解析位置 ${position}）` : ''}`);
    }
    recordNodeIssues(import.meta.url, 'planArtAssets', {
      status: 'invalid_output', stage: 'plan',
      issue: `批次 ${ids.join('、')} 第 1 轮未通过校验 · ${issue}`,
    });
    return {route:'correct',request:{entries,compact,feedback:issue,
      previous:syntax ? null : (typeof raw === 'string' ? raw : JSON.stringify(raw))}};
  }
}

async function splitBatch({entries}, issue, onProgress) {
  const ids = entries.map(({asset})=>asset.id);
  recordNodeIssues(import.meta.url, 'planArtAssets', {
    status: 'partial', stage: 'plan', issue: `批次 ${ids.join('、')} 需要重试 · ${issue}`,
  });
  await onProgress({ type: 'art_plan_retry', ids, issue });
  const midpoint = Math.ceil(entries.length / 2);
  const groups = entries.length===1 ? [entries] : [entries.slice(0,midpoint),entries.slice(midpoint)];
  return groups.map(entries=>({entries,compact:true}));
}

// 独立包没有 LangGraph 依赖，工作流通过 artScheduler 注入图调度。
async function standalonePlans({batches,attempt,split}) {
  async function run(request) {
    const step=await attempt(request);
    if(step.route==='accept')return [step.plan];
    if(step.route==='correct')return run(step.request);
    const plans=[];
    for(const child of await split(request,step.issue))plans.push(...await run(child));
    return plans;
  }
  const plans=[];
  for(let index=0;index<batches.length;index+=3){
    const group=batches.slice(index,index+3);
    const settled=await Promise.allSettled(group.map(entries=>run({entries})));
    for(const item of settled){
      if(item.status==='rejected')throw item.reason;
      plans.push(...item.value);
    }
  }
  return plans;
}

export const planArtAssets = withNodeErrorLog(import.meta.url, async function planArtAssets(input, modelOrConfig = {}) {
  const config = typeof modelOrConfig?.complete === 'function' ? {} : (modelOrConfig ?? {});
  const collected = collectAssets(input, config);
  const result = Object.fromEntries(PLAN_FIELDS.map(field => [field, []]));
  if (PLAN_FIELDS.every(field => !collected[field].length)) {
    return validateAssetPlan(result, collected);
  }

  const planner = resolvePlannerModel(modelOrConfig);
  const model = config.guardPlanner?.(planner,plannerVersion(config)) ?? planner;
  const onProgress = config.onProgress ?? (() => {});
  const schedule = config.artScheduler?.plans ?? standalonePlans;
  const plans = await schedule({
    batches: splitPlanInput(collected),
    attempt: request => planAttempt(request,collected,model,onProgress),
    split: (request,issue) => splitBatch(request,issue,onProgress),
  });
  for (const plan of plans) {
    for (const field of PLAN_FIELDS) result[field].push(...plan[field]);
  }
  return validateAssetPlan(result, collected);
});

function defaultSizeFor(config) {
  const model = config.model || 'doubao-seedream-5-0-lite-260128';
  const isSeedream = /seedream/i.test(model);
  if (!isSeedream) return DEFAULT_OPENAI_IMAGE_SIZE;
  return DEFAULT_SEEDREAM_TURNAROUND_SIZE;
}

function imageSettings(config, sizeOverride) {
  return { ...config, size: sizeOverride ?? config.size ?? defaultSizeFor(config) };
}

/**
 * 离线预览节点计划：
 * - 若 input 中未提供 asset_plan，展示整理好的实体汇总与规划提示词（零模型调用）；
 * - 若 input 中已提供 asset_plan，直接预览全部生图请求（人物三视图和独立道具三视图）。
 */
export function previewArtAssets(input, config = {}) {
  const collected = collectAssets(input, config);
  const hasPlan = input?.asset_plan !== undefined && input?.asset_plan !== null;
  const propsToGenerate = collected.props.filter(p => p.needs_reference_image !== false);

  if (!hasPlan) {
    return {
      preview_only: true,
      stage: 'plan',
      visual_style: collected.visual_style,
      source: collected.source,
      summary: {
        characters: collected.characters.length,
        props: collected.props.length,
        props_to_generate: propsToGenerate.length,
        locations: 0,
        planned_api_calls: collected.characters.length + propsToGenerate.length,
        planned_output_images: collected.characters.length + propsToGenerate.length,
      },
      collected_assets: {
        characters: collected.characters.map(({ id, appearance, scene_ids }) => ({ id, appearance, scene_ids })),
        props: collected.props,
        locations: [],
      },
      planner_messages: plannerMessages(collected),
    };
  }

  const assetPlan = validateAssetPlan(input.asset_plan, collected);
  const charCfg = imageSettings(config, config.characterSize);
  const propCfg = imageSettings(config, config.propSize);
  const plannedProps = assetPlan.props.filter(p => p.needs_reference_image !== false);

  return {
    preview_only: true,
    stage: 'generate',
    visual_style: assetPlan.visual_style,
    summary: {
      characters: assetPlan.characters.length,
      props: assetPlan.props.length,
      props_to_generate: plannedProps.length,
      locations: 0,
      planned_api_calls: assetPlan.characters.length + plannedProps.length,
      planned_output_images: assetPlan.characters.length + plannedProps.length,
    },
    characters: assetPlan.characters.map(ch => {
      const plan = buildCharacterTurnaroundPlan(ch, assetPlan.visual_style);
      return {
        id: ch.id,
        scene_ids: ch.scene_ids,
        view_layout: 'front_side_back_white_bg',
        request: previewSeedreamRequest(plan, charCfg, true),
      };
    }),
    props: plannedProps.map(pr => {
      const plan = buildPropTurnaroundPlan(pr, assetPlan.visual_style);
      return {
        id: pr.id,
        name: pr.name,
        placement: pr.placement,
        scene_ids: pr.scene_ids,
        view_layout: 'front_side_back_white_bg',
        request: previewSeedreamRequest(plan, propCfg, true),
      };
    }),
    locations: [],
  };
}

export function artAssetResumeKey(input, config) {
  const apiUrl = config.apiUrl ? new URL(config.apiUrl) : null;
  const settings = [
    config.model, apiUrl?.origin, apiUrl?.pathname, config.size,
    config.characterSize, config.propSize, 'characters-and-props',
  ];
  return createHash('sha256').update(JSON.stringify([input, settings])).digest('hex');
}

function validateSavedPlan(plan, collected) {
  return validateAssetPlan({
    characters: plan.characters.map(({ id, fixed_appearance, side_and_back_details }) =>
      ({ id, fixed_appearance, side_and_back_details })),
    props: plan.props.map(({ id, name, fixed_appearance, view_details }) =>
      ({ id, name, fixed_appearance, view_details })),
  }, collected);
}

async function readArtResume(rootDir, resumeKey, collected, version) {
  try {
    const manifest = JSON.parse(await readFile(join(rootDir, 'art_assets.json'), 'utf8'));
    if (manifest.planner_version && manifest.planner_version!==version) return null;
    if (manifest.resume_key !== resumeKey || !['partial', 'failed'].includes(manifest.status)) return null;
    return { manifest, plan: validateSavedPlan(manifest.asset_plan, collected) };
  } catch (error) {
    if (error.code && error.code !== 'ENOENT') throw error;
    return null;
  }
}

async function usableAssetFile(root, path) {
  if (typeof path !== 'string' || !isAbsolute(path)) return false;
  try {
    const real = await realpath(path);
    const rel = relative(root, real);
    if (!rel || rel === '..' || rel.startsWith('../') || isAbsolute(rel)) return false;
    const info = await stat(real);
    return info.isFile() && info.size > 0;
  } catch {
    return false;
  }
}

async function runImageJobs(jobs, concurrency) {
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, jobs.length) }, async () => {
    while (next < jobs.length) {
      const index = next++;
      const job=jobs[index];
      await job.record(await job.select() ?? await job.generate());
    }
  });
  const settled = await Promise.allSettled(workers);
  const failed = settled.find(worker => worker.status === 'rejected');
  if (failed) throw failed.reason;
}

/** 规划通过后并行生成参考图，透传图集绑定。 */
export const createArtAssets = withNodeErrorLog(import.meta.url, async function createArtAssets(input, config = {}) {
  const {
    outputDir = 'runs/art-assets',
    seedreamFn = generateSeedreamImage,
    imageConcurrency = 3,
    onProgress = () => {},
  } = config;

  let collected;
  try {
    collected = collectAssets(input, config);
  } catch (error) {
    return {
      status: 'invalid_input',
      stage: 'validate',
      issue: error.message,
      visual_style: null,
      asset_plan: null,
      characters: [],
      props: [],
      locations: [],
      downstream_bindings: { character_images: {}, prop_images: {}, scene_views_by_location: {} },
    };
  }

  const rootDir = resolve(outputDir);
  const resumeKey = config.resumePartial && !input?.asset_plan ? artAssetResumeKey(input, config) : null;
  const version=plannerVersion(config);
  const cached = resumeKey && await readArtResume(rootDir, resumeKey, collected, version);
  const checkpoint = config.checkpoint;
  const savedPlan = await checkpoint?.read('art-plan');
  const matches=savedPlan?.resume_key===resumeKey && (!savedPlan.planner_version || savedPlan.planner_version===version);
  let assetPlan;
  try {
    if (config.targetAsset) {
      const {kind,id}=config.targetAsset;
      const plan=validateSavedPlan(config.previousPlan,collected);
      const characters=plan.characters.filter(a=>kind==='character' && a.id===id);
      const props=plan.props.filter(a=>kind==='prop' && a.id===id && a.needs_reference_image!==false);
      if (characters.length+props.length!==1) throw Error('美术设计中没有该项参考图');
      assetPlan={...plan,characters,props};
    } else if (matches && savedPlan.plan) {
      assetPlan = validateSavedPlan(savedPlan.plan, collected);
    } else if (cached) {
      assetPlan = cached.plan;
    } else if (input?.asset_plan) {
      const { characters, props } = input.asset_plan;
      assetPlan = validateAssetPlan({ characters, props }, collected);
    } else {
      assetPlan = await planArtAssets(input, config);
    }
  } catch (error) {
    return {
      status: 'failed',
      stage: 'plan',
      issue: error.message, error: nodeIssue(error),
      visual_style: collected.visual_style,
      asset_plan: null,
      characters: [],
      props: [],
      locations: [],
      downstream_bindings: { character_images: {}, prop_images: {}, scene_views_by_location: {} },
    };
  }
  await checkpoint?.write('art-plan', { resume_key: resumeKey, planner_version:version, plan: assetPlan });

  const charsDir = join(rootDir, 'characters');
  const propsDir = join(rootDir, 'props');
  await mkdir(rootDir, { recursive: true });
  if (assetPlan.characters.length) await mkdir(charsDir, { recursive: true });
  if (assetPlan.props.length) await mkdir(propsDir, { recursive: true });
  await saveJson(join(rootDir, 'asset_plan.json'), assetPlan);
  const cachedByKind = {
    character: new Map((cached?.manifest.characters || []).map(asset => [asset.id, asset])),
    prop: new Map((cached?.manifest.props || []).map(asset => [asset.id, asset])),
  };
  if (cached) await onProgress({ type: 'art_plan_reused' });
  const canonicalRoot = cached || checkpoint ? await realpath(rootDir) : null;
  let reusedImages = 0;
  const assetCheckpointKey = (kind, id) => kind + '-' + createHash('sha256').update(id).digest('hex');
  const reuse = async (kind, id) => {
    const saved = matches ? await checkpoint?.read(assetCheckpointKey(kind, id)) : null;
    const valid=saved && (saved.planner_version ? saved.planner_version===version && saved.resume_key===resumeKey : !savedPlan.planner_version);
    const asset = (valid && saved.asset) || cachedByKind[kind].get(id);
    if (asset?.status !== 'succeeded') return null;
    if (!await usableAssetFile(canonicalRoot, asset.image)) return null;
    reusedImages++;
    await onProgress({ type: 'asset_done', kind, id, status: 'reused' });
    return asset;
  };

  const charCfg = imageSettings(config, config.characterSize);
  const propCfg = imageSettings(config, config.propSize);

  const concurrency = Number.isInteger(imageConcurrency) && imageConcurrency > 0 ? imageConcurrency : 3;
  let totalApiCalls = 0;
  const generate = async (plan, settings, meta) => {
    totalApiCalls++;
    try {
      return await seedreamFn(plan, settings, meta);
    } catch (error) {
      return { status: error.code==='SUBMISSION_UNKNOWN'?'unknown':'failed', stage: 'generate', issue: error.message };
    }
  };

  // 1. 生成人物纯白底三视图（1 张 / 角色）
  const usedCharSlugs = new Set();
  const characterJobs = assetPlan.characters.map(ch => {
    const plan = buildCharacterTurnaroundPlan(ch, assetPlan.visual_style);
    const slug = safeSlug(ch.id, usedCharSlugs);
    return {select:()=>reuse('character',ch.id), generate:async () => {
      await onProgress({ type: 'asset_start', kind: 'character', id: ch.id });
      const res = await generate(
        plan,
        { ...charCfg, outputDir: charsDir },
        {
          dirPrefix: 'char-',
          basename: slug,
          label: `人物三视图（${ch.id}）`,
          apiKeySetting: 'ART_ASSET_API_KEY',
          singleImage: true,
          exactDir: true,
          whiteBackground: true,
        },
      );
      const entry = {
        id: ch.id,
        scene_ids: ch.scene_ids,
        fixed_appearance: ch.fixed_appearance,
        side_and_back_details: ch.side_and_back_details,
        view_layout: 'front_side_back_white_bg',
        status: res.status,
        image: res.status === 'succeeded' ? res.file_path : null,
        ...(res.status !== 'succeeded' ? { stage: res.stage, issue: res.issue } : {}),
        prompt: plan.prompt,
      };
      await onProgress({ type: 'asset_done', kind: 'character', id: ch.id, status: entry.status, image: entry.image });
      return entry;
    }};
  });

  // 2. 生成道具纯白底三视图（仅 needs_reference_image !== false）
  const usedPropSlugs = new Set();
  const propJobs = assetPlan.props.map(pr => {
    if (pr.needs_reference_image === false) {
      return {select:async () => ({
        id: pr.id,
        name: pr.name,
        scene_ids: pr.scene_ids,
        placement: pr.placement,
        location_id: pr.location_id,
        needs_reference_image: false,
        fixed_appearance: pr.fixed_appearance,
        view_details: pr.view_details,
        status: 'skipped',
        image: null,
        issue: 'needs_reference_image=false，跳过独立道具参考图',
      })};
    }
    const plan = buildPropTurnaroundPlan(pr, assetPlan.visual_style);
    const slug = safeSlug(pr.id, usedPropSlugs);
    return {select:()=>reuse('prop',pr.id), generate:async () => {
      await onProgress({ type: 'asset_start', kind: 'prop', id: pr.id, name: pr.name });
      const res = await generate(
        plan,
        { ...propCfg, outputDir: propsDir },
        {
          dirPrefix: 'prop-',
          basename: slug,
          label: `道具三视图（${pr.name}）`,
          apiKeySetting: 'ART_ASSET_API_KEY',
          singleImage: true,
          exactDir: true,
          whiteBackground: true,
        },
      );
      const entry = {
        id: pr.id,
        name: pr.name,
        scene_ids: pr.scene_ids,
        placement: pr.placement,
        location_id: pr.location_id,
        needs_reference_image: true,
        fixed_appearance: pr.fixed_appearance,
        view_details: pr.view_details,
        view_layout: 'front_side_back_white_bg',
        status: res.status,
        image: res.status === 'succeeded' ? res.file_path : null,
        ...(res.status !== 'succeeded' ? { stage: res.stage, issue: res.issue } : {}),
        prompt: plan.prompt,
      };
      await onProgress({ type: 'asset_done', kind: 'prop', id: pr.id, status: entry.status, image: entry.image });
      return entry;
    }};
  });

  const groups = [characterJobs, propJobs];
  const kinds = ['character', 'prop'];
  const resultsByGroup = groups.map(group => new Array(group.length));
  const jobs = [];
  for (let index = 0; index < Math.max(...groups.map(group => group.length)); index++) {
    for (const [groupIndex, group] of groups.entries()) {
      if (group[index]) {
        jobs.push({...group[index], async record(result) {
          if (result.status === 'succeeded') {
            await checkpoint?.write(assetCheckpointKey(kinds[groupIndex], result.id), { asset: result, planner_version:version, resume_key:resumeKey });
          }
          resultsByGroup[groupIndex][index] = result;
        }});
      }
    }
  }
  await (config.artScheduler?.images ?? runImageJobs)(jobs, concurrency);
  const [characterResults, propResults] = resultsByGroup;
  const generatedProps = propResults.filter(prop => prop.needs_reference_image);
  const totalPlannedOutputs = characterResults.length + generatedProps.length;
  const succeeded = results => results.filter(result => result.status === 'succeeded').length;
  const totalSucceededOutputs = succeeded(characterResults) + succeeded(generatedProps);
  const totalFailedOutputs = totalPlannedOutputs - totalSucceededOutputs;

  // 3. 绑定人物、道具及上游图集。
  const character_images = Object.fromEntries(
    characterResults
      .filter(c => c.status === 'succeeded' && c.image)
      .map(c => [c.id, {
        id: c.id,
        appearance: c.fixed_appearance,
        images: [c.image],
      }]),
  );
  const prop_images = Object.fromEntries(
    propResults
      .filter(p => p.status === 'succeeded' && p.image)
      .map(p => [p.id, {
        id: p.id,
        name: p.name,
        image: p.image,
      }]),
  );
  const overallStatus =
    totalFailedOutputs === 0
      ? 'succeeded'
      : totalSucceededOutputs > 0
        ? 'partial'
        : 'failed';

  const manifest = {
    status: overallStatus,
    ...(resumeKey ? { resume_key: resumeKey,planner_version:version } : {}),
    output_dir: rootDir,
    visual_style: assetPlan.visual_style,
    summary: {
      total_api_calls: totalApiCalls,
      ...(reusedImages ? { reused_images: reusedImages } : {}),
      total_planned_images: totalPlannedOutputs,
      succeeded_images: totalSucceededOutputs,
      failed_or_skipped_images: totalFailedOutputs,
      characters: characterResults.length,
      props: propResults.length,
      locations: 0,
    },
    asset_plan: assetPlan,
    characters: characterResults,
    props: propResults,
    locations: [],
    downstream_bindings: {
      character_images,
      prop_images,
      scene_views_by_location: config.sceneViewsByLocation ?? {},
    },
  };

  await saveJson(join(rootDir, 'art_assets.json'), manifest);
  return manifest;
});
