import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {runCameraSetup} from './node.mjs';
import {compare} from './transition.mjs';
import {createVision,parseDecision} from './vision.mjs';

const shot={ready:true,source:'a',location:'room',box:{x:0,y:0,width:800,height:450}};
const shifted={...shot,box:{...shot.box,x:320}};
assert.equal(compare(shot).transition,null);
assert.equal(compare(shot,shifted).transition,'continuous');
assert.equal(compare({...shot,movement:'固定机位'},shifted).transition,'cut');
assert.equal(compare({...shot,forceCut:true},shot).transition,'cut');
assert.equal(compare(shot,{...shot,source:'b'}).transition,'cut');
for(const box of [{...shot.box,x:321},{...shot.box,x:240,y:135},{x:240,y:135,width:320,height:180}]){
  assert.equal(compare(shot,{...shot,box}).transition,'cut');
}
const good={match_level:'exact',unmet_constraints:[],anchors:[{name:'桌面',bbox:[240,500,700,650]}],crop_box:[100,100,900,900],reason:'保留桌面'};
const size={width:1672,height:941};
assert.equal(parseDecision({...good,crop_box:[0,0,1000,1000]},size).box.width,1664);
for(const crop_box of [[-1,0,900,900],[0,0,300,900],[0,0,0,0]]){
  assert.throws(()=>parseDecision({...good,crop_box},size));
}
const local=p=>fileURLToPath(new URL(p,import.meta.url));
const root=await mkdtemp(join(tmpdir(),'camera-flow-'));
try{
  const sceneFile=local('../scene_atlas_node_v2/examples/scene_package/scene.json');
  const sample=JSON.parse(await readFile(local('../storyboard_node_v2/examples/replay/delivery_packages/opening_camera.json')));
  const [first,second]=Object.keys(sample);
  const cameraFile=join(root,'opening_camera.json');
  await writeFile(cameraFile,JSON.stringify({[second]:sample[second],[first]:sample[first]}));
  const run=(folder,vision,review=false)=>runCameraSetup({sceneFile,cameraFile,vision,review,outputDir:join(root,folder)});
  let calls=0;
  const client=createVision({WORKFLOW_API_KEY:'test',WORKFLOW_API_URL:'https://example.invalid',WORKFLOW_MODEL:'test'},async(_,opts)=>{
    const body=JSON.parse(opts.body);
    assert.match(body.messages[0].content,/视觉取景助手/);
    assert.match(body.messages[1].content[1].image_url.url,/^data:image\/png;base64,/);
    calls++;
    return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(good)}}]})};
  });
  const delivered=await run('ok',client);
  assert.equal(calls,2);
  const openingClient=createVision({WORKFLOW_API_KEY:'test',WORKFLOW_API_URL:'https://example.invalid',WORKFLOW_MODEL:'test'},async(_,opts)=>{
    const {messages}=JSON.parse(opts.body);
    const payload=JSON.parse(messages[1].content[0].text);
    assert.match(messages[0].content,/第 0 秒/);
    assert.equal(messages[1].content.length,3);
    assert.equal(payload.shot_spec,undefined);
    assert.equal(payload.unmet_constraints,undefined);
    assert.equal(payload.first_frame.content,'桌沿遮住小腿');
    assert.equal(payload.opening_camera.composition.reserved_space,'过道');
    return {ok:true,json:async()=>({choices:[{message:{content:'{}'}}]})};
  });
  await openingClient({source:delivered[0].camera_base_image,
    input:{first_frame:{content:'桌沿遮住小腿'},opening_camera:{composition:{reserved_space:'过道'}},
      shot_spec:{camera_movement:'推近后看清脚尖'}},
    review:{path:delivered[0].camera_base_image,box:shot.box,unmet_constraints:['看不清脚尖']}});

  assert.deepEqual(delivered.map(r=>r.transition),['continuous',null]);
  const manifest=JSON.parse(await readFile(join(root,'ok/camera_setup.json')));
  assert.deepEqual(Object.keys(manifest),[first,second]);
  assert.equal(join(root,'ok',manifest[first].camera_image),delivered[0].camera_base_image);
  // 无中间文件、无日志时，消费者仍能拿到完整机位元数据。
  const memory=await runCameraSetup({
    scene:JSON.parse(await readFile(sceneFile)),sceneRoot:join(sceneFile,'..'),
    cameras:{[first]:sample[first]},frames:{[first]:{content:'桌边'}},specs:{[first]:{camera_movement:'固定'}},
    diagnostics:false,outputDir:join(root,'memory'),
    vision:({input})=>{
      assert.equal(input.first_frame.content,'桌边');
      assert.equal(input.shot_spec.camera_movement,'固定');
      return good;
    }
  });
  assert.equal(memory[0].status,'succeeded',memory[0].issue);
  assert.deepEqual(memory[0].meta,delivered[0].meta);
  assert.deepEqual(await readFile(memory[0].camera_base_image),await readFile(delivered[0].camera_base_image));
  await assert.rejects(readFile(join(root,'memory/crop-log.json')),{code:'ENOENT'});
  const partial=await run('partial',({input,feedback})=>input.shot_id===first
    ? feedback?good:'invalid'
    : {match_level:'impossible',unmet_constraints:['遮挡'],anchors:[],crop_box:null,reason:'遮挡'});
  assert.deepEqual(partial.map(r=>r.status),['succeeded','needs_input']);
  await assert.rejects(readFile(join(root,'partial/camera_setup.json')),{code:'ENOENT'});
  const candidate={...good,match_level:'partial',unmet_constraints:['斜视，不能俯拍']};
  for(const invalid of [{...candidate,unmet_constraints:[]},{...candidate,crop_box:null},
    {...good,unmet_constraints:['桌面不可见']},{...candidate,match_level:'impossible'}]){
    assert.throws(()=>parseDecision(invalid,size));
  }
  for(const [folder,verdict,pattern] of [
    ['accepted',{accepted:true,reason:'动作可见'},/部分匹配/],
    ['advisory',{accepted:false,reason:'过道被挡'},/复核意见：过道被挡/],
    ['malformed',{},/复核未完成/],
    ['offline',new Error('网络超时'),/复核未完成：网络超时/],
  ]){
    let requests=0;
    const proposals=await run(folder,({review})=>{
      requests++;
      if(!review)return candidate;
      assert.deepEqual(review.unmet_constraints,candidate.unmet_constraints);
      if(verdict instanceof Error)throw verdict;
      return verdict;
    },folder==='malformed');
    assert.equal(requests,4);
    const published=JSON.parse(await readFile(join(root,folder,'camera_setup.json')));
    for(const item of proposals){
      assert.equal(item.status,'succeeded');
      assert.equal(item.match_level,'partial');
      assert.match(item.warning,pattern);
      assert.match(item.warning,/斜视/);
      assert.deepEqual(item.unmet_constraints,candidate.unmet_constraints);
      assert.equal(join(root,folder,published[item.shot_id].camera_image),item.camera_base_image);
      assert.ok((await readFile(item.camera_base_image)).length>0);
    }
  }
  const invalidFrames=await run('invalid-partial',()=>({...candidate,crop_box:[-1,0,800,800]}));
  assert.ok(invalidFrames.every(item=>item.status==='failed'&&item.error.code==='MODEL_OUTPUT_INVALID'&&!item.camera_base_image));
  await assert.rejects(readFile(join(root,'invalid-partial/camera_setup.json')),{code:'ENOENT'});
  const cache=new Map();
  const checkpoint={read:key=>cache.get(key),write:(key,value)=>cache.set(key,value)};
  const resume=(name,vision,frames)=>runCameraSetup({sceneFile,cameraFile,vision,frames,checkpoint,outputDir:join(root,name)});
  const initial=await resume('initial',({input,review})=>review?{accepted:true,reason:'站位足够'}:
    input.shot_id===first?candidate:{match_level:'impossible',anchors:[],crop_box:null,unmet_constraints:['遮挡'],reason:'遮挡'});
  assert.equal(cache.size,1);
  const requested=[];
  const resumed=await resume('resumed',({input})=>{requested.push(input.shot_id);return good});
  assert.deepEqual(requested,[second]);
  assert.equal(resumed[0].warning,initial[0].warning);
  assert.notEqual(resumed[0].camera_base_image,initial[0].camera_base_image);
  assert.deepEqual(await readFile(resumed[0].camera_base_image),await readFile(initial[0].camera_base_image));
  assert.ok(await readFile(join(root,'resumed/camera_setup.json')));
  await resume('changed',({input})=>{requested.push(input.shot_id);return good},{[first]:{content:'换站位'}});
  assert.deepEqual(requested,[second,first]);
  let reviews=0;
  const checked=await run('review',({input,review})=>{
    if(!review)return good;
    reviews++;
    return {accepted:input.shot_id===first,reason:'复核'};
  },true);
  assert.equal(reviews,3);
  assert.deepEqual(checked.map(r=>r.status),['succeeded','needs_input']);
  await assert.rejects(readFile(join(root,'review/camera_images/'+second+'.png')),{code:'ENOENT'});
  console.log('视觉请求、坐标校验、衔接阈值、重试、复核与整场交付通过');
}finally{await rm(root,{recursive:true,force:true})}
