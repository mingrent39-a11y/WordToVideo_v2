import { readFile } from 'node:fs/promises';

export const [stateUpdaterPrompt, directorGuidePrompt] = await Promise.all([
  readFile(new URL('./prompts/state_updater.txt', import.meta.url), 'utf8'),
  readFile(new URL('./prompts/director_guide.txt', import.meta.url), 'utf8'),
]);
