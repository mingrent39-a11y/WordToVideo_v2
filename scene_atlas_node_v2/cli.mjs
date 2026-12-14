import {readFile} from 'node:fs/promises';
import {runSceneAtlas} from './node.mjs';

const read = async path => JSON.parse(await readFile(path,'utf8'));
try {
  const [file,outputDir,choices,...extra] = process.argv.slice(2);
  if (!file || extra.length) throw Error('用法 node cli.mjs scene_input.json [scene_package [overrides.json]]');
  const result = await runSceneAtlas(await read(file),{outputDir,overrides:choices ? await read(choices) : {}});
  console.log(JSON.stringify(result,null,2));
  if (result.status === 'needs_input') process.exitCode = 2;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
