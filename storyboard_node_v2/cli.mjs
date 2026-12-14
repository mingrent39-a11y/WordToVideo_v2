import {readFile} from 'node:fs/promises';
import {resolve,dirname} from 'node:path';
import {prepareInput,assemble,runStoryboard,ensureNew,saveStoryboard} from './node.mjs';
import {createModel} from './gateway.mjs';

const json=async path=>JSON.parse(await readFile(path,'utf8'));
async function main([file,mode,...args]) {
  const live=mode==='--live'||mode==='--skills';
  if (!file || !(live ? args.length===1 : mode==='--replay' && [1,2].includes(args.length)))
    throw Error('用法 node cli.mjs 输入.json (--skills 新目录 | --live 新目录 | --replay 模型输出.json [新目录])');
  const dir=args[live?0:1];
  if (dir) await ensureNew(dir);
  const source=await json(file);
  for (const key of ['action_output','art_input','art_result','atlas','direction_spec']) {
    if (typeof source[key]==='string') source[key]=await json(resolve(dirname(file),source[key]));
  }
  const input=await prepareInput(source);
  let result;
  if (live) {
    await import('../shared/project-env.mjs');
    const run=mode==='--skills'?(await import('./skills.mjs')).runSkillStoryboard:runStoryboard;
    result=await run(input,createModel());
  } else result=assemble(input,await readFile(args[0],'utf8'));
  if (dir) await saveStoryboard(result,dir);
  console.log(JSON.stringify(dir?{dir,status:result.status,issues:result.issues,shots:result.storyboard?.shots.length,
    attempts:result.attempts}:result.storyboard??result,null,2));
  if (result.status!=='ready') process.exitCode=2;
}
main(process.argv.slice(2)).catch(e=>{console.error(e.message);process.exitCode=1;});
