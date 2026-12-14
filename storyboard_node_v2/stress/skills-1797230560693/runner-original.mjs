import '../../shared/project-env.mjs';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {modelInput,assemble,saveStoryboard,schemas,validateDraft} from '../node.mjs';
import {check} from '../../outline_node_v2/contracts.mjs';
import {buildContent,createModel} from '../gateway.mjs';
import {unwrapJsonFence} from '../../shared/unwrap-json-fence.mjs';
const read=p=>fs.readFileSync(p,'utf8'),json=p=>JSON.parse(read(p)),save=(p,x)=>fs.writeFileSync(p,JSON.stringify(x,null,2));
const base='batch-1797219818644',jobs=json(base+'/metrics.json'),root=process.argv[2]||'skills-'+Date.now();
console.log(root);
fs.mkdirSync(root,{recursive:true});
const config={...json(base+'/config.json'),model:process.env.TEST_MODEL||jobs[0].model,base};
const env={...process.env,STORYBOARD_MODEL:config.model,STORYBOARD_MAX_TOKENS:config.max_tokens};
const prompts=['shot-planning','first-frame-prompt','seedance-prompt'].map((name,i)=>{
 const path='../../storyboard-skills/'+name+'/';
 return read(path+'SKILL.md')+'\n格式示例，勿沿用示例剧情：'+read(path+'references/'+['plan','frame','draft'][i]+'.json')+'\n仅输出合法 JSON。'+(i===0?'beats 只写 action_id 和 change，由程序回填其余字段。景别枚举 '+JSON.stringify(schemas.opening_camera.properties.shot_size.enum):'按场批处理，逐镜独立写作。输出以 shot_id 为键的对象，值为对应单镜结果，不嵌套其他字段。使用分镜 V2 草稿。');
});
for(const [name,obj] of Object.entries({config,prompts})){
 const p=root+'/'+name+'.json';if(fs.existsSync(p))assert.deepEqual(json(p),obj);else save(p,obj);
}
async function worker(){
 while(jobs.length){
 const {label,official}=jobs.shift(),dir=root+'/'+label;
 const input=json(base+'/'+label+'/input.json'),req=modelInput(input),views=input.atlas.bindings[input.location_id];
 fs.mkdirSync(dir,{recursive:true});save(dir+'/input.json',input);
 const file=dir+'/metrics.json',m=fs.existsSync(file)?json(file):{label,official,model:config.model,attempts:[],start:Date.now()};
 if(m.status)continue;
 delete m.error;
 async function call(i,data,images,validate){
 const path=dir+'/'+['plan','frames','video'][i]+'.json';
 if(fs.existsSync(path))return validate(json(path));
 const content=await buildContent(data,images);
 let feedback,previous;
 for(let n=0;n<2;n++){
 const a={stage:i,start:Date.now(),feedback};m.attempts.push(a);save(file,m);
 const client=createModel(env,async(url,o)=>{
 o.body=JSON.stringify({...JSON.parse(o.body),reasoning_effort:config.reasoning_effort});
 const r=await fetch(url,o);a.http=r.status;const body=await r.clone().json().catch(()=>null);a.tokens=body?.usage?.total_tokens;
 if(!r.ok)a.message=String(body?.error?.message||'').slice(0,150);return r});
 try{
 previous=await client.complete({system:prompts[i],content,feedback,previous});
 fs.writeFileSync(dir+'/attempt-'+m.attempts.length+'.txt',previous);
 try{const x=validate(JSON.parse(unwrapJsonFence(previous)));a.valid=true;save(path,x);return x}
 catch(e){feedback=a.invalid=e.message.slice(0,400);if(n)throw e}
 }finally{a.ms=Date.now()-a.start;save(file,m);console.log(label,i,a.http,a.message||a.invalid||a.ms)}
 }
 }
 try{
 const plan=await call(0,req,views,p=>{
 assert.equal(p.status,'ready',JSON.stringify(p.issues));let k=0;
 p.shots.forEach((s,i)=>{
 assert.equal(s.shot_id,input.scene_id+'_shot_'+String(i+1).padStart(3,'0'));
 check(schemas.opening_camera,s.opening_camera,'camera');assert(views.some(v=>v.id===s.opening_camera.reference_view_id));
 assert.equal(s.opening_camera.location_id,input.location_id);
 assert.equal(s.transition_to_next==='scene_end',i===p.shots.length-1);
 if(s.transition_to_next==='continuous')assert.equal(s.opening_camera.reference_view_id,p.shots[i+1].opening_camera.reference_view_id);
 assert(s.start_state.visible&&s.end_state.visible&&s.camera_intent&&s.beats.length);
 let t=0;for(const b of s.beats){const orig=req.action_sequence[k++];assert.equal(b.action_id,orig.action_id);assert(b.change);Object.assign(b,orig);t+=orig.duration_sec}assert(t<=15,'超过15秒')});
 assert.equal(k,req.action_sequence.length);return p});
 const shots=plan.shots;
 const frames=await call(1,{characters:req.characters,props:req.props,shots:shots.map(({shot_id,opening_camera,start_state})=>({shot_id,opening_camera,start_state}))},views.filter(v=>shots.some(s=>s.opening_camera.reference_view_id===v.id)),x=>{
 for(const s of shots){const f=x[s.shot_id];check(schemas.first_frame,f,s.shot_id);assert.deepEqual(f.characters.map(c=>c.name).sort(),Object.keys(s.start_state.visible).sort())}return x});
 const draft=x=>({status:'ready',issues:[],shots:shots.map(s=>({opening_camera:s.opening_camera,first_frame:frames[s.shot_id],shot_spec:x[s.shot_id],transition_to_next:s.transition_to_next}))});
 const video=await call(2,{shots,characters:req.characters,first_frames:frames},[],x=>{validateDraft(input,draft(x));for(const s of shots)assert.deepEqual(x[s.shot_id].action_sequence.map(a=>a.action_id),s.beats.map(b=>b.action_id));return x});
 const r=assemble(input,draft(video));await saveStoryboard(r,dir+'/result');
 if(r.status!=='ready'){
 const character_images=Object.fromEntries(req.characters.map(({id})=>[id,{id,appearance:'测试占位 '+id}]));
 const mock=assemble({...input,art_result:{downstream_bindings:{character_images}}},r.draft);
 await saveStoryboard(mock,dir+'/mock-only');m.mock=mock.status}
 Object.assign(m,{status:r.status,issues:r.issues,draft:r.draft.status,shots:shots.length});
 }catch(e){m.error=e.message+' '+(e.cause?.code||'');console.log(label,m.error);process.exitCode=1}
 m.ms=Date.now()-m.start;save(file,m);
 }
}
await Promise.all([worker(),worker(),worker()]);
save(root+'/metrics.json',fs.readdirSync(root).filter(s=>s.startsWith('0')).sort().map(s=>json(root+'/'+s+'/metrics.json')));
