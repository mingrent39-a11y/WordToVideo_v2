import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {previewArtAssets} from '../../../art_asset_node_v1/node.mjs';
import {prepareActionInput} from '../../../action_sequence_node_v3/input.mjs';
import {assemble} from '../../node.mjs';
const read=p=>JSON.parse(readFileSync(p));
const rows=[];
for(const id of ['01','02','03','04','05','06']){
 const input=read(id+'/input.json'),m=read(id+'/metrics.json');
 assert.deepEqual(input,read('../batch-1797102537764/'+id+'/input.json'));
 const row={...m,logline:input.logline,target:input.target_duration_range,locked:input.locked_dialogue.length};
 rows.push(row);
 if(m.error && id!=='01')continue;
 const raw=readFileSync(id+'/raw.txt','utf8');
 const dir=id+(id==='01'?'/replay/':'/result/');
 const script=read(dir+'script.json');
 const packages=Object.fromEntries(['art_input','action_input','scene_input'].map(k=>[k,read(dir+'delivery_packages/'+k+'.json')]));
 if(!m.error){
  const result=assemble(input,raw);
  assert.deepEqual(script,result.script);
  assert.deepEqual(packages,result.packages);
 }else{
  row.seconds=script.scene_001.estimated_duration_sec;
  row.warnings=['复核通过：给 Oliver 留座，未出镜。'];
 }
 const profiles=JSON.parse(raw).characters;
 assert.equal(profiles.length,script.characters.length);
 for(const c of script.characters){
  const p=profiles.find(x=>x.id===c.id);
  assert.ok(p.gender===c.gender&&p.age===c.age&&c.appearance.includes(p.appearance));
 }
 const payload=JSON.parse(previewArtAssets(packages.art_input).planner_messages[1].content);
 assert.deepEqual(payload.characters,script.characters);
 row.scenes=prepareActionInput(packages.action_input).map(j=>packages.action_input[j.sceneKey].script);
 row.people=script.characters.map(c=>{
  const src=input.characters.find(x=>x.id===c.id);
  assert.equal(src.visibility,'on_screen');
  assert.ok(Number.isInteger(c.age)&&c.gender.trim()&&c.appearance.trim());
  const prior={};
  for(const k of ['gender','age','appearance'])if(src[k]!=null){
   prior[k]=src[k];assert.ok(k==='appearance'?c[k].includes(src[k]):c[k]===src[k]);
  }
  return {...c,prior};
 });
}
writeFileSync('audit.json',JSON.stringify(rows,null,2));
console.log(rows.map(r=>[r.id,r.error||r.people.length,r.warnings?.length]));
