import '../shared/project-env.mjs';
import {runCameraSetup} from './node.mjs';
import {createVision} from './vision.mjs';
import {normalizeKeyframeInput} from '../keyframe_node_v1/handoff.mjs';
import fs from 'node:fs';
import {resolve,join} from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const mode=process.argv[2],out=resolve(process.argv[3]),batch=resolve('storyboard_node_v2/stress/skills-1797230560693');
assert.ok(['pilot','full','replay','retry02'].includes(mode));
assert.equal(process.env.WORKFLOW_API_URL,'https://newapi.yuaiweiwu.com/v1/chat/completions');
assert.equal(process.env.WORKFLOW_MODEL,'gpt-6-3-astra');
const read=p=>JSON.parse(fs.readFileSync(p)),save=(p,x)=>fs.writeFileSync(p,JSON.stringify(x,null,2));
const cache=join(out,'responses');
fs.mkdirSync(cache,{recursive:true});
const root=join(out,mode+'-'+Date.now());fs.mkdirSync(root);console.log(root);
const labels=fs.readdirSync(batch).filter(s=>/^0[1-6]-scene_00[12]$/.test(s)).sort();
assert.equal(labels.length,7);
labels.push(...labels.splice(labels.indexOf('03-scene_002'),1));
const records=[];
async function scene(label){
 const src=join(batch,label),dir=join(root,label),plan=read(join(src,'plan.json')).shots;
 const {atlas,location_id:id}=read(join(src,'input.json'));
 const pkg=[src,join(batch,'supplement',label)].map(d=>join(d,'mock-only/delivery_packages')).find(p=>fs.existsSync(join(p,'opening_camera.json')));
 const cameras=Object.fromEntries(plan.map(s=>[s.shot_id,s.opening_camera]));
 if(pkg)assert.deepEqual(read(join(pkg,'opening_camera.json')),cameras);
 const frames=read(pkg?join(pkg,'first_frame.json'):join(src,'frames.json'));
 const specs=pkg?read(join(pkg,'shot_spec.json')):Object.fromEntries(plan.map(s=>[s.shot_id,{camera_movement:s.camera_intent,action_sequence:s.beats}]));
 const order=plan.map(x=>x.shot_id).filter(k=>mode!=='pilot'||/00[23]$/.test(k));
 fs.mkdirSync(dir);
 const cameraFile=join(dir,'opening_camera.json'),sceneFile=join(dir,'scene.json');
 save(cameraFile,Object.fromEntries(order.map(k=>[k,cameras[k]])));
 const views={};
 for(const v of atlas.bindings[id]){
   if(!order.some(k=>cameras[k].reference_view_id===v.id))continue;
   const key=v.id.slice(id.length+1);
   views[key]={image:key+'.png',description:v.angle};
   fs.copyFileSync(v.image,join(dir,key+'.png'));
 }
 save(sceneFile,{locations:[{id,views}]});
 const vision=createVision(process.env,async(url,opts)=>{
   const hash=createHash('sha256').update(label).update(opts.body).digest('hex');
   const file=join(cache,hash+'.json');
   if(fs.existsSync(file))return {ok:true,json:async()=>read(file).body};
   if(mode==='replay'){
     // The original 45-shot run used a binary feasibility prompt.
     const old=JSON.parse(opts.body);
     old.messages[0].content=fs.readFileSync(new URL('prompts/baseline.txt',import.meta.url),'utf8');
     const legacy=createHash('sha256').update(label).update(JSON.stringify(old)).digest('hex');
     const body=read(join(cache,legacy+'.json')).body;
     const msg=body.choices[0].message;
     const {feasible,...decision}=JSON.parse(msg.content);
     msg.content=JSON.stringify({...decision,match_level:feasible?'exact':'impossible',
       unmet_constraints:feasible?[]:[decision.reason]});
     return {ok:true,json:async()=>body};
   }
   const shot=JSON.parse(JSON.parse(opts.body).messages[1].content[0].text).shot_id;
   const start=Date.now();
   try{
     const res=await fetch(url,opts);
     if(!res.ok)throw Error('HTTP '+res.status);
     const {choices,usage,model}=await res.json();
     const body={choices,usage,model};
     save(file,{label,shot,start,ms:Date.now()-start,body});
     console.log(label,shot,Date.now()-start,usage?.total_tokens);
     return {ok:true,json:async()=>body};
   }catch(e){console.log(label,shot,e.cause?.code||e.message);throw e}
 });
 const results=await runCameraSetup({sceneFile,cameraFile,frames,specs,vision,order,concurrency:2,outputDir:join(dir,'output')});
 for(const r of results){
   if(r.status==='succeeded')normalizeKeyframeInput({camera_setup:r,storyboard_shot:{shot_id:r.shot_id,first_frame:frames[r.shot_id]},art_assets:{status:'succeeded',downstream_bindings:{character_images:{},prop_images:{}}}});
   records.push({label,...r});
 }
 console.log(label,results.map(r=>r.status).join(','));
}
if(mode==='retry02')await scene('02-scene_001');
else if(mode==='pilot')await scene('03-scene_002');
else await Promise.all([0,1,2].map(async n=>{for(let i=n;i<labels.length;i+=3)await scene(labels[i])}));
save(join(root,'results.json'),records);
console.log(records.length,'success',records.filter(r=>r.status==='succeeded').length);
