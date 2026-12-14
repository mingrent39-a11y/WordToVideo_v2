import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {runCameraSetup,validateBox} from './node.mjs';
import {normalizeKeyframeInput} from '../keyframe_node_v1/handoff.mjs';
const local=name=>fileURLToPath(new URL(name,import.meta.url));
const root=await mkdtemp(join(tmpdir(),'camera-v2-'));
const raw=file=>execFileSync('ffmpeg',['-v','error','-i',file,'-pix_fmt','rgba','-f','rawvideo','-'],{maxBuffer:16000000});
try {
  const input={sceneFile:local('../scene_atlas_node_v2/examples/scene_package/scene.json'),
    cameraFile:local('../storyboard_node_v2/examples/replay/delivery_packages/opening_camera.json')};
  const boxes=JSON.parse(await readFile(local('boxes.example.json')));
  const results=await runCameraSetup({...input,boxes,outputDir:join(root,'delivery')});
  assert.equal(results.length,6);
  const source=raw(local('../scene_atlas_node_v2/examples/scene_package/classroom/back.png'));
  const handoff=camera=>normalizeKeyframeInput({camera_setup:camera,storyboard_shot:{shot_id:camera.shot_id},
    art_assets:{status:'succeeded',downstream_bindings:{character_images:{},prop_images:{}}}});
  for (const camera of results) {
    const path=handoff(camera).camera_base_image;
    assert.equal(path,camera.camera_base_image);
    const {x,y,width,height}=boxes[camera.shot_id];
    const image=raw(path);
    assert.equal(image.length,width*height*4);
    for (let row=0;row<height;row++) {
      const start=((row+y)*1672+x)*4;
      assert.ok(image.subarray(row*width*4,(row+1)*width*4).equals(source.subarray(start,start+width*4)));
    }
  }
  const drafts=await runCameraSetup({...input,outputDir:join(root,'drafts')});
  for (const draft of drafts) assert.throws(()=>handoff(draft),/无人底图/);
  assert.throws(()=>validateBox({x:1,y:0,width:160,height:90},{width:160,height:90}),/裁剪框/);
  console.log('6 镜逐像素、首帧交接、预览隔离、越界检查通过');
} finally {await rm(root,{recursive:true,force:true});}
