import { nodeIssue, NodeFailure } from '../shared/node-issue.mjs';
import {readFile} from 'node:fs/promises';
import {unwrapJsonFence} from '../shared/unwrap-json-fence.mjs';

const system = await readFile(new URL('./prompts/system.txt', import.meta.url), 'utf8');

// Keep dialogue ownership local, as in stress/report.py.
export function assemble({lines}, raw) {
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
    const speech = dialogues.reduce((n,{line}) => n + (line.match(/[一-鿿]/g)?.length || 0)/4
      + (line.match(/[a-z]+(?:['’][a-z]+)*/gi)?.length || 0)/2, 0);
    if (speech > duration_sec) throw Error('动作 '+(index+1)+' 口播至少需要 '+speech+' 秒');
    return {action_id:'action_'+String(index+1).padStart(3,'0'),duration_sec,action,dialogues};
  });
  if (cursor !== lines.length) throw Error('缺少原文对白 '+lines[cursor].id);
  return {action_sequence:actions};
}

export async function runAction(job, model, {maxAttempts=2}={}) {
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) throw new NodeFailure('INVALID_INPUT', 'maxAttempts 必须是正整数');
  let feedback;
  for (let i=0; i<maxAttempts; i++) {
    const raw = await model.complete({system:feedback ? system+'\n上次校验错误：'+feedback+'。请重新输出完整数组。' : system,input:job.input});
    try {
      return {status:'ready',scene_id:job.sceneKey,...assemble(job,raw),issues:[]};
    } catch (error) { feedback=error.message; }
  }
  return {status:'failed',scene_id:job.sceneKey,issues:[feedback],
    error:nodeIssue(feedback,{code:'MODEL_OUTPUT_INVALID',scene_id:job.sceneKey})};
}
