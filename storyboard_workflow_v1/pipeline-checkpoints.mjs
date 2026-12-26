import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {publishFile} from '../shared/atomic-json.mjs';

// 版本、输入和模型选择共同隔离批次。参数仅参与摘要计算，不把网关配置写到状态文件。
export function pipelineFingerprint(input, models, options) {
  const modelIds = ['scriptModel', 'actionModel', 'storyboardModel'].map(key => (models[key] ?? models).model);
  return createHash('sha256').update(JSON.stringify([
    (input?.script_input??input)?.schema_version===3?'downstream-v3-context-1':'downstream-v1', input, options.directionSpec, options.shotConstraints, options.media, options.maxAttempts,
    modelIds, models.cameraModel, models.artConfig, models.keyframeConfig, models.imageConfig,
    ...(options.autoRepair===false ? ['no-repair'] : []),
  ])).digest('hex');
}

export function fileCheckpoint(dir, canResume = true) {
  return {
    async read(key) {
      if (!canResume) return null;
      try {
        return JSON.parse(await readFile(join(dir, key + '.json'), 'utf8'));
      } catch (error) {
        if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
        throw error;
      }
    },
    async write(key, value) {
      await mkdir(dir, { recursive: true });
      const path = join(dir, key + '.json');
      const tmp = path + '.' + randomUUID() + '.tmp';
      await writeFile(tmp, JSON.stringify(value) + '\n', { flag: 'wx', mode: 0o600 });
      await publishFile(tmp, path);
    },
  };
}
