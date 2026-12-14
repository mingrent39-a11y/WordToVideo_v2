import {readFileSync,readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {runTurn} from '../../node.mjs';
import assert from 'node:assert/strict';
process.chdir(fileURLToPath(new URL('.',import.meta.url)));
const read=p=>JSON.parse(readFileSync(p,'utf8'));
const ids=['01','02','03','04','05','06'];
const sessions=new Set();
const cases=ids.map(id=>{
 const d='results/'+id+'/';
 const logs=readdirSync(d).filter(f=>/^\d+\.json$/.test(f)).sort().map(f=>read(d+f));
 return {logs,expected:{script_input:read(d+'packages/script_input.json'),direction_spec:read(d+'packages/direction_spec.json')}};
});
await Promise.all(Array.from({length:60},async(_,n)=>{
 const {logs,expected}=cases[n%6];let s;
 for(const l of logs){
  const r=await runTurn(s,l.input,{complete:async()=>{await new Promise(resolve=>setImmediate(resolve));return l.raw}});
  s=r.session;
  if(l.input.confirm)assert.deepEqual(r.packages,expected);
 }
 sessions.add(s.session_id);
}));
assert.equal(sessions.size,60);
console.log('60 concurrent offline replay sessions, 190 turns OK');
