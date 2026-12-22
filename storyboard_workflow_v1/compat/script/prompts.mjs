import { readFile } from 'node:fs/promises';

export const [planPrompt, expandPrompt] = await Promise.all([
  readFile(new URL('./prompts/plan_scenes.txt', import.meta.url), 'utf8'),
  readFile(new URL('./prompts/expand_scene.txt', import.meta.url), 'utf8'),
]);
