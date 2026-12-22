import {readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {check,packages} from '../contracts.mjs';
import {buildDownstreamPackages,assetInputs} from '../node.mjs';
import {strict as assert} from 'node:assert';
import {fileURLToPath} from 'node:url';
process.chdir(fileURLToPath(new URL('.',import.meta.url)));
const read=p=>JSON.parse(readFileSync(p,'utf8'));
const atlas=read('../../scene_atlas_node_v2/library/index.json').entries;
const rows=[];
for(const id of ['01','02','03','04','05','06']){
 const dir='results/'+id+'/';
 const source=readFileSync('inputs/'+id+'.txt','utf8').trimEnd();
 const session=read(dir+'session.json');
 assert.equal(session.source_text,source);
 const data=buildDownstreamPackages(session);
 const {script_input:s,direction_spec:d}=data;
 assert.deepEqual(Object.keys(data).sort(),['direction_spec','script_input']);
 for(const k in packages){
   check(packages[k],data[k]);
   assert.ok(!/"(story_beats|personality|visual_action|script_outline)"\s*:/.test(JSON.stringify(data[k])));
 }
 // 旧四包存档与新两包均可回放。旧包中的同一资产按 ID 对照。
 const saved=k=>read(dir+'packages/'+k+'.json');
 const prev=saved('direction_spec'), old=saved('script_input');
 assert.deepEqual(d,{pacing:null,directorial_constraints:[],...prev,camera_feel:{details:null,...prev.camera_feel}});
 assert.deepEqual(s.locked_dialogue,old.locked_dialogue);
 assert.equal(s.logline,old.logline);
 assert.deepEqual(s.target_duration_range,old.target_duration_range);
 assert.deepEqual(s.directorial_constraints,d.directorial_constraints);
 const {art_input,scene_atlas_input}=assetInputs(s);
 if(!old.visual_style){
   const art=saved('art_input'),atlasPacket=saved('scene_atlas_input');
   assert.equal(s.visual_style.style_id,atlasPacket.style_id);
   assert.equal(s.visual_style.label,art.visual_style.label);
   assert.deepEqual(art_input.characters.map(c=>c.id),art.characters.map(c=>c.id));
   assert.deepEqual(scene_atlas_input.locations.map(l=>l.type),atlasPacket.locations.map(l=>l.type));
 }
 for(const key of ['characters','locations','props']){
   for(const item of old[key]??[]){
     const next=s[key].find(c=>c.id===item.id);
     for(const [k,v] of Object.entries(item))if(k!=='relationships')assert.deepEqual(next[k],v);
   }
 }
 const expected=source.split('\n');
 assert.equal(s.locked_dialogue.length,expected.length);
 const cast=new Map(s.characters.map(c=>[c.id,c.name]));
 assert.deepEqual(s.locked_dialogue.map(l=>cast.get(l.speaker)+': '+l.text),expected);
 assert.deepEqual([...cast.values()].sort(),[...new Set(expected.map(l=>l.split(':')[0]))].sort());
 assert.ok(!('target_duration_range' in d));
 for(const l of scene_atlas_input.locations)assert.ok(atlas.some(e=>e.scene_type===l.type&&e.style===s.visual_style.style_id&&e.status==='ready'),l.type);
 const logs=readdirSync(dir).filter(f=>/^\d+\.json$/.test(f)).sort().map(f=>read(dir+f));
 assert.equal(logs.at(-1).stage,'confirmed');
 assert.ok(!logs.at(-1).called);
 const live=logs.filter(l=>l.called);
 const sum=k=>live.reduce((n,l)=>n+l.usage[k],0);
 rows.push({id,title:session.draft.title,lines:expected.length,calls:live.length,fail:live.filter(l=>l.error).length,input:sum('input'),output:sum('output'),ms:live.reduce((n,l)=>n+l.ms,0),first:live[0].usage.output});
}
console.table(rows);
const total=Object.fromEntries(Object.keys(rows[0]).slice(2).map(k=>[k,rows.reduce((n,r)=>n+r[k],0)]));
console.log(total);
if(process.argv.includes('--write-metrics')) writeFileSync('metrics.json',JSON.stringify({rows,total},null,2));
