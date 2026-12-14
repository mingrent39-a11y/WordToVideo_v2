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
  assert.deepEqual(delivered.map(r=>r.transition),['continuous',null]);
  const manifest=JSON.parse(await readFile(join(root,'ok/camera_setup.json')));
  assert.deepEqual(Object.keys(manifest),[first,second]);
  assert.equal(join(root,'ok',manifest[first].camera_image),delivered[0].camera_base_image);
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
  const proposals=await run('candidates',()=>candidate,true);
  for(const item of proposals){
    assert.equal(item.status,'needs_input');
    assert.equal(item.match_level,'partial');
    assert.deepEqual(item.unmet_constraints,candidate.unmet_constraints);
    assert.equal(item.camera_base_image,undefined);
    assert.ok((await readFile(item.preview_image)).length>0);
    await assert.rejects(readFile(join(root,'candidates/camera_images/'+item.shot_id+'.png')),{code:'ENOENT'});
  }
  await assert.rejects(readFile(join(root,'candidates/camera_setup.json')),{code:'ENOENT'});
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
