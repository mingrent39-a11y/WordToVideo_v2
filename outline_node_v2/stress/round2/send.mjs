import {readFileSync as read,readdirSync as ls,existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
process.chdir(fileURLToPath(new URL('.',import.meta.url)));
const json=p=>JSON.parse(read(p,'utf8'));
const jobs=JSON.parse(process.argv[2]);
for(let i=0;i<jobs.length;i+=3)await Promise.all(jobs.slice(i,i+3).map(async([id,input])=>{
 if(input==='first'){
   if(existsSync('results/'+id))throw Error('已执行');
   const root='../results/'+id+'/';
   input=json(root+ls(root).filter(x=>/^\d+\.json$/.test(x)).sort()[0]).input;
   if(input.source_text!==read('../inputs/'+id+'.txt','utf8').trimEnd())throw Error('原文不一致');
 }
 const r=await fetch('http://127.0.0.1:3794/turn/'+id,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(input)});
 const {error,session:s,usage,ms,missing}=await r.json();
 console.log(id,error||s.stage,ms,usage,missing,s?.assistant_reply,JSON.stringify(s?.option_groups.map(g=>[g.field,...g.options.map(o=>o.label)])));
}));
