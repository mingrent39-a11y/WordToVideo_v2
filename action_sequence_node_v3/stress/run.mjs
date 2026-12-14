import {createModel} from '../../script_node_v2/gateway.mjs';
import {prepareActionInput} from '../input.mjs';
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

process.chdir(fileURLToPath(new URL('.',import.meta.url)));
const [mode,batch='batch-1797102537764'] = process.argv.slice(2);
if (!['--live','--check'].includes(mode) || !/^batch-\d+$/.test(batch)) {
  throw Error('用法：node stress/run.mjs --check|--live [batch-编号]');
}
const read = path=>JSON.parse(readFileSync(path,'utf8'));
const save = (path,x)=>writeFileSync(path,JSON.stringify(x,null,2)+'\n');

// 先校验整个批次。缺包或字段错误时不发请求，也不从模型草稿拼包。
const cases = ['01','02','03','04','05','06'].map(id=>{
  const src = '../../script_node_v2/stress/'+batch+'/'+id+'/';
  try {
    const packet = read(src+'result/delivery_packages/action_input.json');
    return {id,src,packet,scenes:prepareActionInput(packet)};
  } catch (error) {
    throw Error(batch+'/'+id+'/action_input.json 无法交付：'+error.message,{cause:error});
  }
});
console.log(batch,cases.length+' 篇',cases.flatMap(c=>c.scenes).length+' 场');
if (mode==='--check') process.exit(0);

await import('../../shared/project-env.mjs');
const root='batch-'+Date.now(),env=process.env;
mkdirSync(root);
console.log(root);
const system=readFileSync('../prompts/system.txt','utf8');
writeFileSync(root+'/system.txt',system);
const jobs=[];
for (const {id,src,packet,scenes} of cases) {
  const dir=root+'/'+id;
  mkdirSync(dir);
  save(dir+'/action_input.json',packet);
  const upstream=existsSync(src+'metrics.json') ? read(src+'metrics.json') : {};
  save(dir+'/source.json',{official:true,batch,upstream});
  for (const {sceneKey,input,lines} of scenes) {
    const p=dir+'/'+sceneKey;
    save(p+'.input.json',input);
    save(p+'.lines.json',lines);
    jobs.push({input,p});
  }
}
const start=Date.now();
async function worker(){
  while(jobs.length){
    const {input,p}=jobs.shift(),model=createModel({SCRIPT_MODEL:env.WORKFLOW_MODEL,SCRIPT_API_URL:env.WORKFLOW_API_URL,SCRIPT_API_KEY:env.WORKFLOW_API_KEY});
    const t=Date.now(),info={model:env.WORKFLOW_MODEL,start:t-start};
    try{writeFileSync(p+'.raw.txt',await model.complete({system,input}));}catch(e){info.error=[e.message,e.cause?.code].join(' ');process.exitCode=1}
    Object.assign(info,{ms:Date.now()-t,usage:model.usage});save(p+'.metrics.json',info);console.log(p,info);
  }
}
await Promise.all([worker(),worker(),worker()]);
