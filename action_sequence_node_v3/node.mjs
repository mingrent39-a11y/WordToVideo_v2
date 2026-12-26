import { nodeIssue, NodeFailure } from '../shared/node-issue.mjs';
import {readFile} from 'node:fs/promises';
import {unwrapJsonFence} from '../shared/unwrap-json-fence.mjs';
import {verifyActionContext} from '../shared/scene-guards.mjs';
import {speechSeconds,sceneMinimum,fitActionTiming} from './timing.mjs';

const system = await readFile(new URL('./prompts/system.txt', import.meta.url), 'utf8');

// Keep dialogue ownership local, as in stress/report.py.
export function assemble({lines,input}, raw) {
  const rows = typeof raw === 'string' ? JSON.parse(unwrapJsonFence(raw)) : raw;
  if (!Array.isArray(rows) || !rows.length) throw Error('动作必须为非空数组');
  let cursor = 0;
  const actions = rows.map((row, index) => {
    const {action, duration_sec} = row;
    if (Object.keys(row).length !== 2 || typeof action !== 'string' || !action.trim()
      || !Number.isInteger(duration_sec) || duration_sec < 2 || duration_sec > 15)
      throw Error('动作字段无效，时长须为 2–15 整秒');
    const dialogues = Array.from(action.matchAll(/\[(D\d+)\]/g), ([,id]) => {
      const line = lines[cursor++];
      if (line?.id !== id) throw Error('对白编号重复、未知或乱序 '+id);
      return line;
    });
    const speech = speechSeconds(dialogues);
    if (speech > duration_sec) throw Error('动作 '+(index+1)+' 口播至少需要 '+speech+' 秒');
    return {action_id:'action_'+String(index+1).padStart(3,'0'),duration_sec,action,dialogues};
  });
  if (cursor !== lines.length) throw Error('缺少原文对白 '+lines[cursor].id);
  verifyActionContext(input?.scene_context,actions);
  return {action_sequence:actions};
}

export async function runAction(job, model, {maxAttempts=2}={}) {
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) throw new NodeFailure('INVALID_INPUT', 'maxAttempts 必须是正整数');
  const target=job.target_duration_sec;
  const minimum=target!=null && !job.timing_issue?sceneMinimum(job.lines):null;
  const issue=job.timing_issue || minimum?.issue || (target!=null &&
    (!Number.isSafeInteger(target) || target<2?'动作场次目标必须为至少 2 秒的整数':
      target<minimum.seconds?'本场对白至少需要 '+minimum.seconds+' 秒，定稿只有 '+target+' 秒':''));
  if(issue) {
    return {status:'failed',scene_id:job.sceneKey,issues:[issue],
      error:nodeIssue(issue,{code:'INVALID_INPUT',scene_id:job.sceneKey})};
  }
  const instructions=target==null?system:system+'\n本场已定稿为 '+target+' 秒。所有动作合计必须恰好为 '+target+
    ' 秒，拆为 '+Math.ceil(target/15)+' 至 '+Math.floor(target/2)+' 个动作。按原文节奏调整，口播时间不能缩短。';
  let feedback;
  for (let i=0; i<maxAttempts; i++) {
    const raw = await model.complete({system:feedback ? instructions+'\n上次校验错误：'+feedback+'。请重新输出完整数组。' : instructions,input:job.input});
    try {
      return {status:'ready',scene_id:job.sceneKey,...fitActionTiming(job,assemble(job,raw)),issues:[]};
    } catch (error) { feedback=error.message; }
  }
  return {status:'failed',scene_id:job.sceneKey,issues:[feedback],
    error:nodeIssue(feedback,{code:'MODEL_OUTPUT_INVALID',scene_id:job.sceneKey})};
}
