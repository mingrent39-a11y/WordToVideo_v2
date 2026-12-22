#!/usr/bin/env node
import '../../shared/project-env.mjs';
import { readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { configFromEnv, NodeError } from '../seedance-node-v1/core.mjs';
import { buildRequest, createNode, validateInput } from './node.mjs';

const json = async path => JSON.parse(await readFile(path, 'utf8'));
async function main([command, value, configPath]) {
  if (!['validate','preview','run','resume'].includes(command) || !value)
    throw new NodeError('USAGE', '用法：node cli.mjs validate|preview|run INPUT.json [CONFIG.json] 或 resume TASK_ID [CONFIG.json]', 'cli');
  const input = command === 'resume' ? null : await json(value);
  if (command === 'validate') {
    const report = validateInput(input);
    if (!report.valid) process.exitCode = 1;
    return report;
  }
  const config = configFromEnv(process.env, configPath ? await json(configPath) : {});
  if (command === 'preview') {
    const request = buildRequest(input, config);
    return { model: request.model, duration: request.duration, prompt: request.content[0].text,
      roles: request.content.slice(1).map(item => item.role) };
  }
  const outputDir = join(resolve(config.output_dir ?? 'runs'), randomUUID());
  const node = await createNode(config, { inputDir: dirname(resolve(value)), outputDir });
  const result = command === 'resume' ? await node.resume(value) : await node.run(input);
  if (result.status !== 'succeeded') process.exitCode = 1;
  console.log(JSON.stringify(result, null, 2));
  await writeFile(join(outputDir, 'result.json'), JSON.stringify(result, null, 2) + '\n');
}
try {
  const result = await main(process.argv.slice(2));
  if (result) console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(error instanceof NodeError ? error.code + ' ' + error.message : '请检查命令参数、JSON 文件和运行目录');
  process.exitCode = 1;
}
