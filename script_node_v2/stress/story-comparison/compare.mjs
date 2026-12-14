import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {assemble} from '../../node.mjs';
process.chdir(fileURLToPath(new URL('.',import.meta.url)));

const batches=['batch-1797100849832','batch-1797101867520'];
const read=f=>readFileSync(f,'utf8');
const json=f=>JSON.parse(read(f));
const titles=['新同学 Oliver','科技艺术节','项目分歧 · 走廊','项目分歧 · 教室','最喜欢的日子','周末活动'];
function inspect(dir,input){
  const m=json(dir+'/metrics.json');
  const raw=existsSync(dir+'/raw.txt')?read(dir+'/raw.txt'):'{}';
  let warnings=[],error=null;
  try { warnings=assemble(input,raw).warnings; }
  catch(e) {error=m.usage?e.message:m.error||e.message}
  const model=JSON.parse(raw);
  const scenes=Object.entries(model).filter(([k])=>/^scene_\d+$/.test(k)).sort().map(([k,s])=>s);
  const expected=input.locked_dialogue.map(l=>input.characters.find(c=>c.id===l.speaker).name+': '+l.text);
  let matched=0,added=0,cursor=0;
  const missing=[];
  const paragraphs=scenes.map(s=>s.script.split(/\r?\n/).filter(Boolean).map(text=>{
    let kind='story';
    const index=expected.indexOf(text,cursor);
    if(index>=0){
      missing.push(...expected.slice(cursor,index));
      cursor=index+1;
      matched++;kind='original';
    }
    else if(input.locked_dialogue.some(l=>l.text===text)){kind='unlabelled'}
    else if(input.characters.some(c=>text.startsWith(c.name+': '))){added++;kind='added'}
    return {text,kind};
  }));
  const sec=scenes.reduce((sum,s)=>sum+s.estimated_duration_sec,0);
  const {min_sec,max_sec}=input.target_duration_range;
  missing.push(...expected.slice(cursor));
  return {dir,missing,matched,added,sec,timed:sec>=min_sec&&sec<=max_sec,scenes:scenes.length,props:model.props?.map(p=>p.name),warnings,error,ms:m.ms,start:m.start,usage:m.usage,model:m.model,paragraphs};
}
const pairs=titles.map((title,i)=>{
  const id=String(i+1).padStart(2,'0');
  const dirs=batches.map(batch=>'../'+batch+'/'+id);
  const input=json(dirs[0]+'/input.json');
  assert.deepEqual(json(dirs[1]+'/input.json'),input);
  const runs=dirs.map(d=>inspect(d,input));
  assert.equal(runs[0].model,runs[1].model);
  return {id,title,input,runs};
});
const total=batches.map((batch,i)=>{
  const runs=pairs.map(p=>p.runs[i]);
  const sum=f=>runs.reduce((n,r)=>n+f(r),0);
  return {batch,success:sum(r=>!r.error),matched:sum(r=>r.matched),added:sum(r=>r.added),timed:sum(r=>r.timed),scenes:sum(r=>r.scenes),input:sum(r=>r.usage?.input||0),output:sum(r=>r.usage?.output||0),avg:sum(r=>r.ms)/6000,wall:Math.max(...runs.map(r=>r.ms+r.start))/1000};
});
console.table(total);
console.table(pairs.map(({id,runs:[a,b]})=>({id,matched:b.matched,added:b.added,sec:b.sec,error:b.error,warnings:b.warnings.join(),props:b.props?.join()})));
writeFileSync('metrics.json',JSON.stringify({total,pairs},null,2)+'\n');
