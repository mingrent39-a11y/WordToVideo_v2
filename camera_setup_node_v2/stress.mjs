import {runCameraSetup} from './node.mjs';
import {normalizeKeyframeInput} from '../keyframe_node_v1/handoff.mjs';
import {resolveAtlasPath} from '../scene_atlas_node_v2/library/node.mjs';
import {mkdirSync,readFileSync,writeFileSync,copyFileSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const mock=process.argv.includes('--mock');
const batch=resolve('storyboard_node_v2/stress/skills-1797230560693'),out=resolve((mock?'runs/camera-mock-':'runs/camera-stress-')+Date.now());
mkdirSync(out,{recursive:true});console.log(out);
const read=p=>JSON.parse(readFileSync(p)),save=(p,v)=>writeFileSync(p,JSON.stringify(v,null,2));
const records=[];
for(const label of ['01-scene_001','02-scene_001','03-scene_001','03-scene_002','04-scene_001','05-scene_001','06-scene_001']){
 const src=join(batch,label),dir=join(out,label),plan=read(join(src,'plan.json')).shots;
 const input=read(join(src,'input.json')),id=input.location_id;
 mkdirSync(dir);
 const pkg=[src,join(batch,'supplement',label)].map(d=>join(d,'mock-only/delivery_packages/opening_camera.json')).find(existsSync);
 const cameras=Object.fromEntries(plan.map(s=>[s.shot_id,s.opening_camera]));
 if(pkg)assert.deepEqual(read(pkg),cameras);
 assert.equal(plan.length,Object.keys(cameras).length);
 const cameraFile=pkg||join(dir,'opening_camera.json');
 if(!pkg)save(cameraFile,cameras);
 const views={};
 for(const v of input.atlas.bindings[id]){
 const key=v.id.slice(id.length+1);views[key]={image:key+'.png',description:v.angle};
 // 历史样例带有采集机器的绝对路径，统一从随项目交付的图集中取图。
 const relative=v.image.match(/(?:^|\/)(images\/[^/]+\/[^/]+)$/)?.[1];
 assert.ok(relative,'样例缺少图集相对路径 '+label+' '+key);
 copyFileSync(resolveAtlasPath(relative),join(dir,key+'.png'));
 }
 const sceneFile=join(dir,'scene.json');
 save(sceneFile,{locations:[{id,views}]});
 const start=performance.now();
 const frames=pkg?undefined:read(join(src,'frames.json'));
 const specs=pkg?undefined:Object.fromEntries(plan.map(s=>[s.shot_id,{camera_movement:s.camera_intent,action_sequence:s.beats}]));
 const vision=mock?async ({input})=>{
   assert.ok(input.first_frame&&input.shot_spec.action_sequence.length);
   const margin=Number(input.shot_id.slice(-1))%3*100;
   return {match_level:'exact',unmet_constraints:[],reason:'离线模拟，未进行视觉判断',anchors:[],crop_box:[margin,margin,1000-margin,1000-margin]};
 }:undefined;
 const results=await runCameraSetup({sceneFile,cameraFile,frames,specs,vision,outputDir:join(dir,'output')});
 if(mock){
   const manifest=read(join(dir,'output/camera_setup.json'));
   assert.equal(Object.keys(manifest).length,plan.length);
   assert.equal(results.at(-1).transition,null);
   assert.ok(results.slice(0,-1).every(r=>['continuous','cut'].includes(r.transition)));
 }
 const ms=Math.round(performance.now()-start);
 const jobs=read(join(dir,'output/crop-log.json'));
 for(const item of results){
 const shot=item.shot_id,path=item.preview_image??item.camera_base_image;
 const job=jobs.find(j=>j.id===shot);
 let accepted=false;
 try{normalizeKeyframeInput({camera_setup:item,storyboard_shot:{shot_id:shot},art_assets:{status:'succeeded',downstream_bindings:{character_images:{},prop_images:{}}}});accepted=true}
 catch(e){if(!e.message.includes('无人底图'))throw e}
 assert.equal(accepted,mock);
 const data=readFileSync(path);
 records.push({label,ms,source:pkg||join(src,'plan.json'),...item,accepted,camera:cameras[shot],job,bytes:data.length,hash:createHash('sha256').update(data).digest('hex')});
 }
 console.log(label,ms,results.length);save(join(out,'results.json'),records);
}

assert.equal(records.length,45);
console.log('45 shots checked, accepted:',records.filter(r=>r.accepted).length);
