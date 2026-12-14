import '../shared/standalone-llm-env.mjs';
import {readFile,writeFile,rename,mkdir} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {runTurn,savePackages} from './node.mjs';
import {createModel} from './gateway.mjs';

const [directory,file,mode]=process.argv.slice(2);
if(!directory || !file) throw new Error('用法：node cli.mjs 会话目录 本轮输入.json [--live]');
const root=resolve(directory);
const path=join(root,'session.json');
const session=await readFile(path,'utf8').then(JSON.parse).catch(e=>{if(e.code!=='ENOENT')throw e;});
const input=JSON.parse(await readFile(file,'utf8'));
const model=mode==='--live'?{async complete(args){
  const gateway=createModel();
  const value=await gateway.complete(args);
  this.usage=gateway.usage;
  return value;
}}:null;
const r=await runTurn(session,input,model);
await mkdir(root,{recursive:true});
const tmp=path+'.'+process.pid;
await writeFile(tmp,JSON.stringify(r.session,null,2),{flag:'wx',mode:0o600});
if(r.packages) await savePackages(r.session,join(root,'packages'));
await rename(tmp,path);
console.log(JSON.stringify({stage:r.session.stage,reply:r.session.assistant_reply,
  changes:r.changes,resource_issues:r.resource_issues,options:r.session.option_groups,draft:r.session.draft,locked_dialogue:r.locked_dialogue,
  unresolved:r.unresolved,narration:r.narration,missing:r.missing,usage:model?.usage},null,2));
