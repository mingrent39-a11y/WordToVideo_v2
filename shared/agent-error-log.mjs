import { appendFileSync } from 'node:fs';

const problemStatuses = new Set([
  'failed', 'invalid_input', 'invalid_output', 'needs_input', 'needs_reframe',
  'partial', 'timeout', 'cancelled', 'blocked', 'needs_review', 'interrupted', 'skipped', 'unknown',
]);
const workflowNodes = {
  outline: 'outline_node_v2',
  script: 'script_node_v2',
  action: 'action_sequence_node_v3',
  action_sequence: 'action_sequence_node_v3',
  storyboard: 'storyboard_node_v2',
  art: 'art_asset_node_v1',
  scene_layout: 'scene_layout_node_v1',
  scene_atlas: 'scene_atlas_node_v2',
  camera_fallback: 'camera_setup_node_v2/fallback',
  keyframe: 'keyframe_node_v1',
  seedance: 'seedance生成节点/seedance-node-v1',
};
const localTime = new Intl.DateTimeFormat('sv-SE', {
  dateStyle: 'short', timeStyle: 'medium', timeZone: 'Asia/Shanghai',
});
const list = value => Array.isArray(value) ? value : [];

function clean(value) {
  let text = typeof value === 'string' ? value : '';
  for (const [key, secret] of Object.entries(process.env)) {
    if (/(?:KEY|TOKEN|SECRET|PASSWORD)(?:_|$)/i.test(key) && secret?.length >= 8) {
      text = text.replaceAll(secret, '[已隐藏]');
    }
  }
  return text
    .replace(/(?:https?:\/\/|data:)[^\s<>"']+/gi, '[地址已隐藏]')
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [已隐藏]')
    .replace(/\b(?:api[_ -]?key|token|secret|password)\s*[:=]\s*["']?[^\s"',;]+/gi, '[凭据已隐藏]')
    .replace(/[\x00-\x1f\x7f]+/g, ' ')
    .replace(/[<>`]/g, '')
    .trim().slice(0, 600);
}

function reasons(result) {
  const details = [result.issue, result.error?.message ?? result.error, result.message];
  for (const field of ['issues', 'errors']) {
    if (Array.isArray(result[field])) details.push(...result[field].map(item => item?.message ?? item));
  }
  return [...new Set(details.map(clean).filter(Boolean))];
}

function collectProblems(result) {
  const problems = [];
  const add = (label, details) => {
    if (details.length) problems.push(`- ${label} · ${details.join('；')}`);
  };
  for (const attempt of list(result.attempts)) {
    for (const change of list(attempt.timing_adjustments)) {
      add(`第 ${attempt.attempt} 轮 · 动作 ${change.action_index} 时段已调整`, [
        `${change.original_start_seconds}–${change.original_end_seconds} 秒 → ${change.start_seconds}–${change.end_seconds} 秒`,
      ]);
    }
    if (!problemStatuses.has(attempt.status)) continue;
    const details = reasons(attempt);
    if (details.length === 0) details.push('调用未提供错误详情');
    if (attempt.finish_reason) details.push(`结束原因 ${clean(attempt.finish_reason)}`);
    if (Number.isInteger(attempt.completion_tokens)) details.push(`输出 token ${attempt.completion_tokens}`);
    if (Number.isInteger(attempt.parse_position)) details.push(`字符位置 ${attempt.parse_position}`);
    add(`第 ${attempt.attempt} 轮 · ${attempt.status}`, details);
  }
  const reported = reasons(result);
  const finalDetails = reported.filter(detail => !list(result.attempts).some(attempt =>
    list(attempt.issues).some(issue => clean(issue) === detail)));
  add('调用结果', finalDetails);
  add('提示', list(result.warnings).map(clean).filter(Boolean));
  for (const group of ['characters', 'props', 'locations']) {
    for (const item of list(result[group])) {
      if (!item || !problemStatuses.has(item.status) || item.status === 'skipped') continue;
      const details = reasons(item);
      add([group, clean(item.id), clean(item.stage), item.status].filter(Boolean).join(' · '),
        details.length ? details : ['调用未提供错误详情']);
    }
  }
  for (const item of list(result.unmatched)) {
    add(`地点 ${clean(item.location_id) || '未提供 ID'}`, [clean(item.reason) || '未找到可用图集']);
  }
  if (!problems.length && problemStatuses.has(result.status)) {
    add('调用结果', ['调用未提供错误详情']);
  }
  return problems;
}

export function recordNodeIssues(moduleUrl, operation, result, input) {
  if (!result || process.env.AGENT_NODE_LOG_DISABLE === '1' || process.env.NODE_TEST_CONTEXT) return;
  try {
    const problems = collectProblems(result);
    if (!problems.length) return;
    const context = [
      result.scene_id ?? input?.scene_id ?? input?.scene?.id ?? input?.current_plan?.id,
      result.shot_id ?? input?.shot_id ?? input?.shot_spec?.shot?.shot_id ?? input?.storyboard_shot?.shot_id,
      result.session_id ?? input?.session_id,
      result.job_id ?? input?.job_id,
      result.task_id,
    ].map(clean).filter(Boolean);
    const heading = [localTime.format(new Date()), operation, clean(result.status), ...new Set(context)]
      .filter(Boolean).join(' · ');
    const stage = [clean(result.stage ?? result.error?.stage), clean(result.code ?? result.error?.code)]
      .filter(Boolean).join(' · ');
    appendFileSync(new URL('./agent.md', moduleUrl),
      `\n### ${heading}\n\n${stage ? `- 阶段与错误代码 · ${stage}\n` : ''}${problems.join('\n')}\n`,
      { encoding: 'utf8', mode: 0o600 });
  } catch (error) {
    console.warn(`[agent.md] ${operation} 写入失败（${error.code || error.name}）`);
  }
}

export function recordWorkflowNodeIssues(node, operation, result, context) {
  if (!Object.hasOwn(workflowNodes, node)) {
    console.warn(`[agent.md] 未登记的工作流节点「${node ?? ''}」，失败未写入：${operation}`);
    return;
  }
  recordNodeIssues(new URL(`../${workflowNodes[node]}/node.mjs`, import.meta.url), operation, result, context);
}

// Preserve synchronous node APIs while also logging async results and thrown errors.
export function withNodeErrorLog(moduleUrl, run) {
  return function (...args) {
    const complete = result => {
      recordNodeIssues(moduleUrl, run.name, result, args[0]);
      return result;
    };
    const failed = error => {
      recordNodeIssues(moduleUrl, run.name, {
        status: 'failed', message: error?.message ?? String(error), code: error?.code, stage: error?.stage,
      }, args[0]);
      throw error;
    };
    let result;
    try {
      result = run.apply(this, args);
    } catch (error) {
      return failed(error);
    }
    return typeof result?.then === 'function' ? result.then(complete, failed) : complete(result);
  };
}

export { clean as cleanIssueMessage };
