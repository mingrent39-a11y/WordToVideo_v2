import '../../shared/project-env.mjs';
import {createModel} from '../gateway.mjs';
import {runScript,saveScript,system} from '../node.mjs';
import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
process.chdir(fileURLToPath(new URL('.',import.meta.url)));
if(process.argv[2]!=='--live') throw Error('需要 --live');
const env=process.env;
const config={SCRIPT_API_URL:env.WORKFLOW_API_URL,SCRIPT_API_KEY:env.WORKFLOW_API_KEY,SCRIPT_MODEL:env.WORKFLOW_MODEL};
const root='batch-'+Date.now();
mkdirSync(root);
console.log(root);
writeFileSync(root+'/system.txt',system);
const queue=['01','02','03','04','05','06'];
const start=Date.now();
async function worker(){
 while(queue.length){
  const id=queue.shift(),dir=root+'/'+id;
  mkdirSync(dir);
  const save=(file,data)=>writeFileSync(dir+'/'+file,JSON.stringify(data,null,2)+'\n');
  const input=JSON.parse(readFileSync('../../outline_node_v2/stress/round2/results/'+id+'/packages/script_input.json'));
  save('input.json',input);
  const gateway=createModel(config);
  const t=Date.now(),info={id,model:config.SCRIPT_MODEL,start:t-start};
  try{
   const result=await runScript(input,{async complete(args){
    const raw=await gateway.complete(args);
    writeFileSync(dir+'/raw.txt',raw);
    return raw;
   }});
   await saveScript(result.script,dir+'/result');
   Object.assign(info,{seconds:result.seconds,warnings:result.warnings});
  }catch(e){info.error=[e.message,e.cause?.code].filter(Boolean).join(' ')}
  Object.assign(info,{ms:Date.now()-t,usage:gateway.usage});
  save('metrics.json',info);
  console.log(JSON.stringify(info));
 }
}
await Promise.all([worker(),worker(),worker()]);
console.log('elapsed',Date.now()-start);
