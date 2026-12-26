import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,readFile,rm,readdir,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createSceneImageModels} from '../storyboard_workflow_v1/gateway.mjs';
import {validateOutput,runSceneAtlas} from '../scene_atlas_node_v2/node.mjs';
import {importLocalAtlas} from '../scene_atlas_node_v2/library/local-atlas.mjs';
import {SCHEMA_VERSION} from '../scene_atlas_node_v2/library/node.mjs';
import {buildSceneImageInput,previewSceneImage,runSceneImage,systemPrompt} from './node.mjs';
import {parseDesign,directions} from './contracts.mjs';
import {gridBoxes} from './grid.mjs';
import {input,design,fakeGrid} from './test-fixture.mjs';

const env={WORKFLOW_API_URL:'https://llm.invalid/chat',WORKFLOW_API_KEY:'fake-text-secret',WORKFLOW_MODEL:'fake-text',
  WORKFLOW_IMAGE_API_URL:'https://image.invalid/images/generations',WORKFLOW_IMAGE_API_KEY:'fake-image-secret',
  WORKFLOW_IMAGE_MODEL:'gpt-image-2.6-sunburst'};
const packet={locations:[input.location],visual_style:input.visual_style};
async function folder(t) {
  const root=await mkdtemp(join(tmpdir(),'scene-image-test-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  return root;
}

test('沿用剧本 scene_input，按 ID 选取单个地点，不修改原输入',()=>{
  const source={...packet,locations:[{id:'library',name:'图书馆'},input.location]};
  const result=buildSceneImageInput(source,input.location.id,{style:'watercolor_picture_book',aspectRatio:'9:16'});
  assert.deepEqual(result.location,input.location);
  assert.equal(result.visual_style.style_id,'watercolor_picture_book');
  assert.equal(result.visual_style.details,null);
  assert.equal(source.visual_style.style_id,'3d_animation');
  assert.throws(()=>buildSceneImageInput(source,'other'),/出镜地点/);
  assert.throws(()=>buildSceneImageInput(source,'library',{style:['auto']}),/画风/);
  const {request,scene}=previewSceneImage({location:input.location,visual_style:input.visual_style},design);
  assert.match(request.prompt,/16:9/);
  assert.equal(scene.locations[0].id,input.location.id);
  assert.throws(()=>buildSceneImageInput({...packet,locations:[input.location,input.location]},'other'),/重复地点/);
  assert.throws(()=>buildSceneImageInput(source,'library',{brief:'雨'.repeat(801)}),/brief/);
  for(const field of [{aspect_ratio:'2:1'},{location:{id:'../escape',name:'其他'}},{apiKey:'secret'}])
    assert.throws(()=>previewSceneImage({...input,...field},design));
});

test('空间设计明确四个方向，拒绝缺失、重复、路径和不规范的模型响应',()=>{
  assert.match(systemPrompt,/无人/);
  assert.deepEqual(parseDesign('\x60\x60\x60json\n'+JSON.stringify(design)+'\n\x60\x60\x60'),design);
  for(const bad of ['not JSON',null,{...design,views:{}},{...design,id:'spoof'},
    {...design,views:{...design.views,left:design.views.front}},
    {...design,views:{...design.views,back:'书架\n第二行'}},{...design,center:'  '},{...design,lighting:'\x01'},
    {...design,views:{...design.views,right:{image:'outside.png'}}}])
    assert.throws(()=>parseDesign(bad),e=>e.code==='MODEL_OUTPUT_INVALID');
  for(const aspect_ratio of ['16:9','9:16','1:1']) {
    const {request,scene}=previewSceneImage({...input,aspect_ratio},design,{model:env.WORKFLOW_IMAGE_MODEL});
    assert.equal(request.size,{'16:9':'3072x1728','9:16':'1728x3072','1:1':'2048x2048'}[aspect_ratio]);
    assert.ok(request.prompt.includes(input.excluded_props[0]));
    assert.ok(request.prompt.includes(input.visual_style.details));
    assert.match(request.prompt,/左上格.*舷窗[\s\S]+右上格.*梯[\s\S]+左下格.*防水门[\s\S]+右下格.*仪表柜/);
    validateOutput(packet,scene);
  }
  assert.throws(()=>gridBoxes(300,200,'16:9'),/画幅|分辨率/);
  assert.throws(()=>gridBoxes(576,1024,'16:9'),/画幅/);
  assert.throws(()=>gridBoxes(2048,20000,'9:16'),/尺寸/);
  const {front,right}=gridBoxes(1025,577,'16:9');
  assert.equal(front.width*9,front.height*16);
  assert.ok(front.x+front.width<512 && right.x>512 && right.y>288);
});

test('真实双网关协议与 FFmpeg 拆分，验收后可经原图集装配，不写内置库',async t=>{
  const root=await folder(t);
  const calls=[],steps=[];
  const models=createSceneImageModels(env,{},async(url,options)=>{
    const data=JSON.parse(options.body);
    calls.push(String(url));
    if(String(url)===env.WORKFLOW_API_URL) {
      assert.equal(options.headers.authorization,'Bearer '+env.WORKFLOW_API_KEY);
      assert.equal(data.messages[0].content,systemPrompt);
      assert.deepEqual(JSON.parse(data.messages[1].content),input);
      assert.equal(data.response_format.type,'json_object');
      return Response.json({choices:[{message:{content:JSON.stringify(design)}}]});
    }
    assert.equal(options.headers.Authorization,'Bearer '+env.WORKFLOW_IMAGE_API_KEY);
    assert.equal(data.model,env.WORKFLOW_IMAGE_MODEL);
    assert.equal(data.size,'3072x1728');
    assert.equal(data.image,undefined);
    return Response.json({data:[{b64_json:(await fakeGrid()).toString('base64')}]});
  });
  const outputDir=join(root,'任务 01');
  const result=await runSceneImage(input,{...models,outputDir,onProgress:s=>steps.push(s)});
  assert.deepEqual(steps,['design','image','split']);
  assert.equal(result.status,'needs_review');
  const scene=JSON.parse(await readFile(join(result.packageDir,'scene.json'),'utf8'));
  assert.deepEqual(scene,result.scene);
  const [place]=scene.locations;
  const views={};
  for(const direction of directions) {
    const view=place.views[direction];
    const file=join(result.packageDir,view.image);
    const bytes=await readFile(file);
    assert.equal(bytes.readUInt32BE(16)*9,bytes.readUInt32BE(20)*16);
    const rgb=execFileSync('ffmpeg',['-v','error','-i',file,'-vf','scale=1:1','-frames:v','1',
      '-f','rawvideo','-pix_fmt','rgb24','pipe:1'],{windowsHide:true});
    assert.deepEqual([...rgb].map(x=>Number(x>90)),{front:[1,0,0],back:[0,1,0],left:[0,0,1],right:[1,1,0]}[direction]);
    views[direction]={...view,image:bytes};
  }
  await assert.rejects(runSceneImage(input,{...models,outputDir}),e=>e.code==='EEXIST');
  assert.deepEqual(calls,[env.WORKFLOW_API_URL,env.WORKFLOW_IMAGE_API_URL]);
  for(const name of ['input.json','design.json','prompt.txt','grid.json'])
    assert.doesNotMatch(await readFile(join(outputDir,name),'utf8'),/secret|\.invalid/);
  await writeFile(join(root,'index.json'),JSON.stringify({schema_version:SCHEMA_VERSION,entries:[]}));
  assert.equal((await runSceneAtlas(packet,{atlasDir:root})).status,'needs_input');
  const entry=await importLocalAtlas({...place,style:input.visual_style.style_id,views},{atlasDir:root});
  const selected=await runSceneAtlas(packet,{atlasDir:root,overrides:{[place.id]:entry.atlas_id},outputDir:join(root,'published')});
  assert.deepEqual(selected.scene,scene);
});

test('竖版 JPEG 与方形 PNG 均按原始方向导出四张独立 PNG',async t=>{
  const root=await folder(t);
  for(const [ratio,width,height,codec] of [['9:16',576,1024,'mjpeg'],['1:1',640,640,'png']]) {
    const model={complete:async()=>design};
    const imageConfig={apiKey:'mock',model:'seedream',fetchImpl:async(_url,options)=>{
      assert.equal(JSON.parse(options.body).sequential_image_generation,'disabled');
      return Response.json({data:[{b64_json:(await fakeGrid({width,height,codec})).toString('base64')}]});
    }};
    const {scene,packageDir}=await runSceneImage({...input,aspect_ratio:ratio},{model,imageConfig,outputDir:join(root,codec)});
    for(const view of Object.values(scene.locations[0].views)) {
      const png=await readFile(join(packageDir,view.image));
      assert.equal(png.toString('ascii',1,4),'PNG');
      assert.equal(png.readUInt32BE(16)*height,png.readUInt32BE(20)*width);
    }
  }
});

test('模型失败时不发布半套图，不重试限流或回执不明的生图请求',async t=>{
  const root=await folder(t);
  assert.throws(()=>createSceneImageModels({...env,WORKFLOW_IMAGE_API_KEY:''}),/生图密钥/);
  assert.throws(()=>createSceneImageModels(env,{api_url:'https://other.invalid'}),/API Key/);
  assert.throws(()=>createSceneImageModels(env,{image_api_url:'https://other.invalid'}),/API Key/);
  assert.throws(()=>createSceneImageModels({...env,ART_ASSET_API_KEY:'art',KEYFRAME_API_KEY:'frame',
    ART_ASSET_API_URL:'https://other.invalid/a',KEYFRAME_API_URL:'https://other.invalid/b'},
    {image_api_url:'https://other.invalid/scenes'}),/API Key/);
  for(const mode of ['bad-design','duplicate','unknown','rejected','garbage','disconnected']) {
    let count=0;
    const model={complete:async()=>mode==='bad-design'?'invalid':design};
    const imageConfig={apiKey:'mock',fetchImpl:async()=>{
      count++;
      if(mode==='disconnected')throw Object.assign(Error('no connection'),{code:'ECONNREFUSED'});
      if(mode==='unknown')throw Error('socket closed');
      if(mode==='rejected')return Response.json({error:{message:'rate limit'}},{status:429,headers:{'retry-after':'1'}});
      const bytes=mode==='garbage'?Buffer.from('bad'):await fakeGrid({duplicate:true});
      return Response.json({data:[{b64_json:bytes.toString('base64')}]});
    }};
    const outputDir=join(root,mode);
    await assert.rejects(runSceneImage(input,{model,imageConfig,outputDir}),
      {'bad-design':/未通过校验/,duplicate:/重复/,unknown:/先核对/,rejected:/429/,garbage:/图片格式/,disconnected:/未重试/}[mode]);
    assert.equal(count,mode==='bad-design'?0:1);
    assert.ok(!(await readdir(outputDir)).some(f=>f==='scene_package'||f.startsWith('.scene-')));
  }
});
