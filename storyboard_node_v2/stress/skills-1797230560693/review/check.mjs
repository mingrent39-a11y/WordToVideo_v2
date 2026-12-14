import {assemble} from '../../../node.mjs';
import {prepareKeyframe,previewFields} from '../../../../keyframe_node_v1/prompt.mjs';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const read=p=>JSON.parse(fs.readFileSync(p)),rows=[];
for(const d of fs.readdirSync('.').filter(d=>/^0\d-scene/.test(d)).sort()){
 const src=read(d+'/input.json');
 const paths=[d+'/result','supplement/'+d+'/result',d.startsWith('02')?'review/normalized-02':'review/normalized-'+d.replace('-scene_00','-')];
 const p=paths.find(p=>fs.existsSync(p+'/model_output.json'));
 if(!p)continue;
 const draft=read(p+'/model_output.json');
 const character_images=Object.fromEntries(src.art_input.characters.map(({id})=>[id,{id,appearance:'测试占位 '+id}]));
 const r=assemble({...src,art_result:{downstream_bindings:{character_images}}},draft);
 assert.equal(r.status,'ready');
 let count=0,lines=0,multi=0,seconds=0,unmarked=[];
 for(const s of r.storyboard.shots){
 for(const k of ['opening_camera','first_frame','shot_spec'])assert.deepEqual(s[k],r.packages[k][s.shot_id]);
 const preview=previewFields(prepareKeyframe({storyboard_shot:s,visual_style:{...src.art_input.visual_style,details:src.art_input.visual_style.details??''},camera_base_image:'fixture.png',character_images:Object.fromEntries(src.art_input.characters.map(c=>[c.id,c.id+'.png']))}));
 assert.deepEqual(preview.characters,s.first_frame.characters);
 assert.equal(preview.content,s.first_frame.content);
 assert.deepEqual(preview.props,s.first_frame.props.map(p=>({appearance:'',...p})));
 let t=0;
 for(const a of s.shot_spec.action_sequence){
 const b=src.action_output[src.scene_id].action_sequence[count++];
 assert.equal(a.action,b.action);assert.deepEqual(a.dialogues,b.dialogues);assert.equal(t,a.start_sec);t+=b.duration_sec;assert.equal(t,a.end_sec);
 lines+=a.dialogues.length;multi+=Number(a.dialogues.length>1);
 for(const l of a.dialogues)if(!a.performance_direction.includes('['+l.id+']'))unmarked.push(l.id);
 }
 assert.equal(t,s.shot_spec.duration_sec);seconds+=t;
 }
 assert.equal(count,src.action_output[src.scene_id].action_sequence.length);
 rows.push({d,p,shots:draft.shots.length,count,lines,multi,seconds,unmarked});
}
console.log(rows);fs.writeFileSync('review/check.json',JSON.stringify(rows,null,2));
