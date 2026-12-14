import '../shared/standalone-llm-env.mjs';
import {readFile} from 'node:fs/promises';
import {runScript,saveScript,ensureNew} from './node.mjs';
import {createModel} from './gateway.mjs';

async function main([file,mode,...args]) {
  const live = mode==='--live';
  if (!file || !(live ? args.length===1 : mode==='--replay' && [1,2].includes(args.length))) {
    throw new Error('用法 node cli.mjs 输入.json (--live 新目录 | --replay 模型输出.json [新目录])');
  }
  const dir = args[live ? 0 : 1];
  if (dir) await ensureNew(dir);
  const input = JSON.parse(await readFile(file,'utf8'));
  const model = live ? createModel() : {complete:()=>readFile(args[0],'utf8')};
  const {script,seconds,warnings} = await runScript(input,model);
  if (dir) await saveScript(script,dir);
  console.log(JSON.stringify(dir ? {dir,seconds,warnings,usage:model.usage} : script,null,2));
  if (!dir) for (const w of warnings) console.error(w);
}
main(process.argv.slice(2)).catch(error=>{console.error(error.message);process.exitCode=1;});
