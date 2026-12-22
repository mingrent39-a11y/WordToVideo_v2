import {strict as assert} from 'node:assert';
import {readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {runTurn,assetInputs} from '../../node.mjs';
import {packages,check} from '../../contracts.mjs';
process.chdir(fileURLToPath(new URL('.',import.meta.url)));
const read=p=>JSON.parse(readFileSync(p,'utf8'));
const rows=[],calls=[];
const cast=[['Miss White','Mike','Zhang Peng'],['Binbin','Sarah','Oliver'],['Miss White','John','Mike'],['Chen Jie','Mike'],['Grandpa','John'],['Miss White','Zhang Peng','Sarah','Chen Jie']];
const expected=['classroom','classroom','corridor','classroom','living_room','classroom'];
for(let i=0;i<6;i++){
 const id='0'+(i+1),dir='results/'+id+'/';
 const logs=readdirSync(dir).filter(f=>/^\d+\.json$/.test(f)).sort().map(f=>read(dir+f));
 const live=logs.filter(l=>l.called);
 assert.ok(logs.every(l=>!l.error));
 assert.ok(live.every(l=>l.model==='qwen4-max' && l.usage && l.raw));
 const src=readFileSync('../inputs/'+id+'.txt','utf8').trimEnd();
 const session=read(dir+'session.json');
 assert.equal(src,session.source_text);
 assert.equal(session.stage,'confirmed');
 assert.deepEqual(readdirSync(dir+'packages').sort(),['direction_spec.json','script_input.json']);
 const p={};
 for(const k of Object.keys(packages)){
   p[k]=read(dir+'packages/'+k+'.json');
   check(packages[k],p[k]);
 }
 let prev;
 for(const [index,l] of logs.entries()){
   let count=0;
   const r=await runTurn(prev,l.input,{complete(){count++;return l.raw}});
   assert.equal(count,Number(!!l.called));
   assert.equal(r.session.stage,l.stage);
   if(index===0&&id==='02')assert.ok(r.session.draft.characters.every(c=>c.role===null));
   if(index===1&&id==='02')assert.deepEqual(r.session.draft.characters.map(c=>c.role),['学生','学生','学生']);
   if(index===1&&id==='06')assert.deepEqual(r.changes.map(c=>c.field),['logline']);
   if(l.input.confirm){assert.deepEqual(r.packages,p);assert.ok(!l.called)}
   else assert.equal(r.packages,null);
   prev=r.session;
 }
 assert.deepEqual(prev.draft,session.draft);
 const {script_input:s,direction_spec:d}=p;
 assert.ok(!('target_duration_range' in d));
 const who=new Map(s.characters.map(c=>[c.id,c.name]));
 assert.deepEqual(s.locked_dialogue.map(l=>who.get(l.speaker)+': '+l.text),src.split('\n'));
 const {art_input:a,scene_atlas_input:g}=assetInputs(s);
 assert.deepEqual(a.characters.map(c=>c.name).sort(),cast[i].sort());
 assert.deepEqual(a.props,[]);
 assert.deepEqual(g.locations.map(l=>l.type),[expected[i]]);
 assert.equal(g.style_id,'3d_animation');
 assert.ok(read('../../../scene_atlas_node_v2/library/index.json').entries.some(e=>e.style===g.style_id && e.scene_type===expected[i] && e.status==='ready'));
 assert.ok(!/"(story_beats|visual_action|personality|script_outline)":/.test(JSON.stringify(p)));
 calls.push(...live);
 rows.push({id,title:session.draft.title,lines:s.locked_dialogue.length,visible:a.characters.length,mentioned:[...s.characters,...s.props,...s.locations].filter(x=>x.visibility==='mentioned_only').map(x=>x.name),location:g.locations[0].name,style:g.style_id,turns:logs.length,calls:live.length,input:live.reduce((n,l)=>n+l.usage.input,0),output:live.reduce((n,l)=>n+l.usage.output,0),first:live[0].usage.output,ms:live.reduce((n,l)=>n+l.ms,0)});
}
const sum=k=>rows.reduce((n,r)=>n+r[k],0);
const total=Object.fromEntries(['lines','turns','calls','input','output','first','ms'].map(k=>[k,sum(k)]));
total.peak=Math.max(...calls.map(x=>calls.filter(y=>Date.parse(y.time)<=Date.parse(x.time)&&Date.parse(y.time)+y.ms>Date.parse(x.time)).length));
console.table(rows.map(({id,output,input,first,ms,mentioned})=>({id,output,input,first,ms,mentioned:mentioned.join('、')})));
console.log(total);
writeFileSync('metrics.json',JSON.stringify({rows,total},null,2));
