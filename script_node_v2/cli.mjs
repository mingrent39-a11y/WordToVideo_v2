import '../shared/standalone-llm-env.mjs';
import {readFile} from 'node:fs/promises';
import {runScript,saveScript,ensureNew,prepareScriptInput} from './node.mjs';
import {createModel} from './gateway.mjs';

async function main(argv) {
  const index=argv.indexOf('--style-id');
  const options={};
  if (index!==-1) {
    if (!argv[index+1]) throw Error('--style-id 缺少画风 ID');
    options.style_id=argv.splice(index,2)[1];
  }
  const [file,mode,...args]=argv;
  const live = mode==='--live';
  if (!file || !(live ? args.length===1 : mode==='--check' ? !args.length : mode==='--replay' && [1,2].includes(args.length))) {
    throw new Error('用法 node cli.mjs 输入.json (--check | --live 新目录 | --replay 模型输出.json [新目录]) [--style-id 制作画风]');
  }
  const dir = args[live ? 0 : 1];
  if (dir) await ensureNew(dir);
  const input = JSON.parse(await readFile(file,'utf8'));
  if (mode==='--check') {
    console.log(JSON.stringify(prepareScriptInput(input,options),null,2));
    return;
  }
  const model = live ? createModel() : {complete:()=>readFile(args[0],'utf8')};
  const {script,seconds,warnings,outline_review,fidelity_review} = await runScript(input,model,{...options,legacyReplay:!live});
  if (dir) await saveScript(script,dir,outline_review,fidelity_review);
  console.log(JSON.stringify(dir ? {dir,seconds,warnings,usage:model.usage,...(fidelity_review?{fidelity_passed:fidelity_review.passed,repairs:fidelity_review.repairs.length}:{})} : script,null,2));
  if (!dir) for (const w of warnings) console.error(w);
}
main(process.argv.slice(2)).catch(error=>{console.error(error.message);process.exitCode=1;});
