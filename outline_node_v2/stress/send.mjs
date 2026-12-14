import {readFile} from 'node:fs/promises';
const [id,json]=process.argv.slice(2);
const data=JSON.parse(json);
if(data.first){delete data.first;data.source_text=(await readFile(new URL('./inputs/'+id+'.txt',import.meta.url),'utf8')).trimEnd()}
const r=await fetch('http://127.0.0.1:3792/turn/'+id,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)});
const {error,session:s,usage,ms}=await r.json();
console.log(id,error||s.stage,ms,usage,s?.assistant_reply,JSON.stringify(s?.option_groups.map(g=>[g.field,...g.options.map(o=>o.label)])));
if(error)process.exitCode=1;
