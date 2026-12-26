import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {design,fakeGrid,input} from '../scene_image_node_v1/test-fixture.mjs';
import {directions} from '../scene_image_node_v1/contracts.mjs';
import {SCHEMA_VERSION,loadAtlasIndex} from '../scene_atlas_node_v2/library/node.mjs';
import {validateOutput} from '../scene_atlas_node_v2/node.mjs';
import {runCameraSetup} from '../camera_setup_node_v2/node.mjs';
import {atlasMedia,matchSceneAtlas} from './visual-stages.mjs';
import {createSceneImageModels} from './gateway.mjs';
import {scriptStage,storyboardInput} from './updated-nodes.mjs';
import {adoptSceneImage,listSceneImages,startSceneImage} from './scene-images.mjs';
import {finishAtlas,openScript,changeScript,atlasHistory,saveAtlasCandidate,changeAtlas} from './state/keyframes.mjs';
import {rebuildScript} from './state/scripts.mjs';
import {exportAtlas} from './state/exports.mjs';

const room={id:'room',name:'教室'},field={id:'field',name:'操场'};
async function fixture(t,locations=[input.location]) {
  const parent=await mkdtemp(join(tmpdir(),'scene-images-'));
  t.after(()=>rm(parent,{recursive:true,force:true}));
  const atlasDir=join(parent,'library');
  await mkdir(atlasDir);
  await writeFile(join(atlasDir,'index.json'),JSON.stringify({schema_version:SCHEMA_VERSION,entries:[]}));
  const session_id='outline-aabbccdd';
  const run_dir=join(parent,session_id);
  await mkdir(run_dir);
  const master=JSON.parse(await readFile(new URL('../script_node_v2/examples/result/script.json',import.meta.url)));
  master.locations=locations;
  locations.forEach(({id},i)=>{master['scene_'+String(i+1).padStart(3,'0')]={...master.scene_001,location_id:id};});
  const stage=rebuildScript({node_id:'script_node_v2'},master);
  const ws={session_id,run_dir,session:{session_id,stage:'confirmed'},script_stage:stage};
  const calls={text:0,image:0};
  const create=()=>createSceneImageModels({
    WORKFLOW_API_URL:'https://text.invalid/test',WORKFLOW_API_KEY:'test-text',WORKFLOW_MODEL:'fake-text',
    WORKFLOW_IMAGE_API_URL:'https://image.invalid/test',WORKFLOW_IMAGE_API_KEY:'test-image',WORKFLOW_IMAGE_MODEL:'fake-image',
  },{},async url=>{
    if(String(url)==='https://text.invalid/test') {
      calls.text++;
      return Response.json({choices:[{message:{content:JSON.stringify(design)}}]});
    }
    assert.equal(String(url),'https://image.invalid/test');
    calls.image++;
    return Response.json({data:[{b64_json:(await fakeGrid()).toString('base64')}]});
  });
  async function publish(stage,id) {
    const invalidated=finishAtlas(ws,stage,{},[id]);
    await exportAtlas(run_dir,ws.atlas_stage);
    return {invalidated,atlas_stage:ws.atlas_stage};
  }
  const query=id=>({session_id,location_id:id,style:'auto'});
  async function start(id,brief='',factory=create) {
    const body=query(id);
    const {base_id}=await listSceneImages(ws,body);
    const args={...body,base_id,request_id:randomUUID(),brief};
    const job=await startSceneImage(ws,args,factory);
    assert.equal(job.status,'running');
    return args;
  }
  async function complete(args,expected='needs_review') {
    for(let i=0;i<300;i++) {
      const {candidates}=await listSceneImages(ws,args);
      const record=candidates.find(c=>c.id===args.request_id);
      if(record && record.status!=='running') {
        assert.equal(record.status,expected,record.error);
        return record;
      }
      await delay(75);
    }
    assert.fail('四视图测试超时');
  }
  const adopt=(args,edits={})=>adoptSceneImage(ws,{...args,candidate_id:args.request_id,...edits},{atlasDir,publish});
  return {ws,atlasDir,create,calls,start,complete,query,adopt};
}

test('工作台只投影指定出镜地点的定稿要求和道具，查询、选库以及缺图不会偷偷生图',async t=>{
  const {ws,query,calls,atlasDir}=await fixture(t);
  ws.script_stage.script_input={locations:[{...input.location,time_of_day:'清晨',description:'白色金属舱室',requirements:['正面舷窗']},
    {id:'other',description:'别处信息'}],constraints:[{entity_ids:['tide_station'],kind:'style',text:'哑光金属'},
    {entity_ids:['other'],kind:'style',text:'其他场次色彩'}],production_settings:{aspect_ratio:'9:16'}};
  ws.atlas_stage=await matchSceneAtlas({sceneInput:ws.script_stage.packages.scene_input},{atlasDir,runDir:ws.run_dir});
  assert.equal(ws.atlas_stage.status,'needs_input');
  const body=query('tide_station');
  const result=await listSceneImages(ws,body);
  assert.equal(result.input.aspect_ratio,'9:16');
  assert.deepEqual(result.input.requirements,['白色金属舱室','清晨','正面舷窗','哑光金属']);
  assert.deepEqual(result.input.excluded_props,['项目记录本']);
  assert.deepEqual(result.candidates,[]);
  assert.doesNotMatch(JSON.stringify(result),/别处信息|其他场次色彩|John|Mike/);
  ws.script_stage.script_input.locations[0].name='旧地点';
  assert.deepEqual((await listSceneImages(ws,body)).input.requirements,[]);
  assert.equal((await listSceneImages(ws,{...body,style:'flat_vector'})).input.visual_style.style_id,'flat_vector');
  await assert.rejects(listSceneImages(ws,query('other')),e=>e.statusCode===400);
  await assert.rejects(listSceneImages(ws,{...body,style:'foo'}),/未知/);
  assert.deepEqual(calls,{text:0,image:0});
});

test('V3 竖版水彩剧本中四场戏共用一个地点，只生成一次，向每场分镜交付相同版本和方向',async t=>{
  const {ws,start,complete,adopt,create,calls}=await fixture(t);
  const example=async name=>JSON.parse(await readFile(new URL('../script_node_v2/examples/creative/'+name+'.json',import.meta.url)));
  const script_input=await example('script_input');
  const master=await example('model_output');
  script_input.production_settings={aspect_ratio:'9:16'};
  ws.script_stage=await scriptStage({script_input},{complete:async({input})=>{
    if(input.task==='review_script')return {beats:script_input.story_beats.map(b=>({
      beat_id:b.id,evidence:Object.values(master).find(s=>s.beat_id===b.id).script.slice(0,10),issues:[],
    }))};
    assert.equal(input.task,undefined);
    return structuredClone(master);
  }},{});
  const {script}=ws.script_stage;
  assert.equal(script.scenes.length,4);
  const body=await start('beach','',()=>{
    const models=create();
    models.model.complete=async({input})=>{
      calls.text++;
      assert.equal(input.aspect_ratio,'9:16');
      assert.equal(input.visual_style.style_id,'watercolor_picture_book');
      assert.deepEqual(input.requirements,[script_input.locations[0].description]);
      assert.doesNotMatch(JSON.stringify(input),/小满|台词|beat_id/);
      return {description:'水彩绘本风的礁石沙滩',center:'大片平整的湿沙',lighting:'阳光从海面照入',
        views:{front:'正面为海面和水线',back:'反面为生有海草的沙丘',left:'左边是一块深色礁石',right:'右边是远处的海岬'}};
    };
    models.imageConfig.fetchImpl=async(_url,options)=>{
      calls.image++;
      assert.equal(JSON.parse(options.body).size,'1728x3072');
      return Response.json({data:[{b64_json:(await fakeGrid({width:576,height:1024})).toString('base64')}]});
    };
    return models;
  });
  await complete(body);
  const {atlas_stage:stage}=await adopt(body);
  assert.equal(stage.scene.locations.length,1);
  const media=atlasMedia(stage);
  for(const scene of script.scenes) {
    const packet=storyboardInput(scene,script,{action_sequence:[]},undefined,media);
    assert.equal(packet.location_id,'beach');
    assert.deepEqual(packet.atlas.image_hashes,media.scene_hashes_by_location.beach);
    assert.deepEqual(packet.atlas.bindings.beach.map(v=>v.id),directions.map(d=>'beach-'+d));
    assert.match(packet.atlas.bindings.beach.find(v=>v.id==='beach-left').angle,/礁石/);
  }
  assert.deepEqual(calls,{text:1,image:1});
});

test('生成可找回的项目候选，重放不扣费，审阅后调换两图并修订说明，再交给分镜和机位',async t=>{
  const {ws,start,create,complete,calls,adopt,atlasDir}=await fixture(t);
  const body=await start(input.location.id,'中央留白');
  await assert.rejects(startSceneImage(ws,{...body,request_id:randomUUID()},create),e=>e.statusCode===409);
  await assert.rejects(adopt(body),/等待/);
  const job=await complete(body);
  assert.equal(job.brief,'中央留白');
  assert.equal(ws.atlas_stage,undefined);
  assert.deepEqual(await readdir(atlasDir),['index.json']);
  const restored=await listSceneImages(JSON.parse(JSON.stringify(ws)),body);
  assert.deepEqual(restored.candidates[0],job);
  assert.equal((await startSceneImage(ws,body,create)).id,job.id);
  await assert.rejects(startSceneImage(ws,{...body,brief:'其他'},create),/请求编号/);
  assert.deepEqual(calls,{text:1,image:1});
  const views=Object.fromEntries(directions.map(d=>[d,{source:d,description:job.views[d].description}]));
  await assert.rejects(adopt(body,{views:{...views,front:{...views.front,image:'../other.png'}}}),/只能指定/);
  views.left.source='right';
  await assert.rejects(adopt(body,{views}),/不同/);
  views.right.source='left';
  views.left.description='核实后的左视图';
  await assert.rejects(adopt(body,{views,description:' '}),/空间说明/);
  assert.deepEqual(await readdir(atlasDir),['index.json']);
  const {atlas_id,atlas_stage:stage}=await adopt(body,{views,description:'核实后的整体说明'});
  assert.equal(stage.status,'ready');
  assert.equal(stage.input.atlasByLocation.tide_station,atlas_id);
  assert.equal(stage.scene.locations[0].description,'核实后的整体说明');
  assert.equal(stage.scene.locations[0].views.left.description,'核实后的左视图');
  const media=atlasMedia(stage);
  assert.ok(media.scene_layout_by_location.tide_station.includes('核实后的左视图'));
  assert.equal(media.scene_views_by_location.tide_station.length,4);
  const scene=JSON.parse(await readFile(stage.sceneFile,'utf8'));
  validateOutput(ws.script_stage.packages.scene_input,scene);
  assert.deepEqual(await readFile(join(stage.sceneRoot,scene.locations[0].views.left.image)),await readFile(job.views.right.image));
  const cameras=Object.fromEntries(directions.map(d=>[d,{location_id:input.location.id,
    reference_view_id:input.location.id+'-'+d,crop_box:{x:16,y:9,width:320,height:180}}]));
  const shots=await runCameraSetup({sceneFile:stage.sceneFile,outputDir:join(ws.run_dir,'crops'),cameras,live:false});
  assert.equal(shots.length,4);
  for(const shot of shots) {
    assert.equal(shot.status,'succeeded',shot.issue);
    const bytes=await readFile(shot.camera_base_image);
    assert.deepEqual([bytes.readUInt32BE(16),bytes.readUInt32BE(20)],[320,180]);
  }
  const reopened=(await listSceneImages(ws,body)).candidates[0];
  assert.equal(reopened.current,true);
  assert.equal(reopened.views.left.source,'right');
  assert.equal(reopened.views.left.description,'核实后的左视图');
  assert.equal(reopened.description,'核实后的整体说明');
  await assert.rejects(adopt(body),/图集已更新/);
  assert.equal((await loadAtlasIndex({atlasDir})).entries.length,1);
  assert.deepEqual(calls,{text:1,image:1});
});

test('拒绝陈旧版本、跨地点和任意路径，候选被改写时不入库',async t=>{
  const {ws,start,create,complete,adopt,atlasDir,query}=await fixture(t,[room,field]);
  const body=await start(room.id);
  const job=await complete(body);
  await assert.rejects(startSceneImage(ws,{...body,request_id:'../other'},create),/编号/);
  await assert.rejects(adopt(body,{candidate_id:'../../.env'}),/编号/);
  const other=await listSceneImages(ws,query(field.id));
  await assert.rejects(adopt(body,{location_id:field.id,base_id:other.base_id}),/不符/);
  ws.script_stage.script.packages.scene_input.locations[0].name='新教室';
  await assert.rejects(adopt(body),/更新/);
  const next=await listSceneImages(ws,body);
  assert.equal(next.candidates.length,0);
  await assert.rejects(adopt(body,{base_id:next.base_id}),/不符/);
  ws.script_stage.script.packages.scene_input.locations[0].name=room.name;
  await writeFile(job.views.front.image,await readFile(job.views.back.image));
  await assert.rejects(adopt(body),/已变化/);
  assert.deepEqual(await readdir(atlasDir),['index.json']);
  assert.equal(ws.atlas_stage,undefined);
});

test('失败、回执不明或服务重启只读取原记录，绝不重发或修改已绑定图集',async t=>{
  const {ws,start,complete,create,adopt,calls,atlasDir}=await fixture(t);
  const body=await start(input.location.id);
  await complete(body);
  await adopt(body);
  const before=structuredClone(ws.atlas_stage);
  const failed=await start(input.location.id,'坏设计',()=>{
    const models=create();
    models.model.complete=async()=>{calls.text++;return 'bad';};
    return models;
  });
  const issue=await complete(failed,'failed');
  assert.match(issue.error,/未通过校验/);
  assert.equal(calls.image,1);
  const timeout=await start(input.location.id,'文字超时',()=>{
    const models=create();
    models.model.complete=async()=>{calls.text++;throw Error('超时',{cause:new DOMException('timeout','TimeoutError')});};
    return models;
  });
  await complete(timeout,'unknown');
  assert.equal((await startSceneImage(ws,timeout,create)).status,'unknown');
  assert.equal(calls.image,1);
  const lost=await start(input.location.id,'断线',()=>{
    const models=create();
    models.imageConfig.fetchImpl=async()=>{calls.image++;throw Error('socket closed');};
    return models;
  });
  await complete(lost,'unknown');
  await assert.rejects(adopt(lost),/等待/);
  const file=join(ws.run_dir,'scene_image_candidates',input.location.id,lost.request_id,'job.json');
  const interrupted={...JSON.parse(await readFile(file,'utf8')),status:'running',step:'image'};
  await writeFile(file,JSON.stringify(interrupted));
  assert.match((await complete(lost,'unknown')).error,/中断/);
  assert.equal((await startSceneImage(ws,lost,create)).status,'unknown');
  assert.equal((await startSceneImage(ws,failed,create)).status,'failed');
  assert.deepEqual(calls,{text:4,image:2});
  assert.deepEqual(ws.atlas_stage,before);
  assert.equal((await loadAtlasIndex({atlasDir})).entries.length,1);
});

test('新项目有两个缺图地点，首套保留人工说明，第二套采用后再导出，并且未采用的相同图片不标记为当前',async t=>{
  const {ws,start,complete,adopt}=await fixture(t,[room,field]);
  const first=await start(room.id);
  await complete(first);
  const {atlas_stage:partial,atlas_id}=await adopt(first,{description:'第一处布景'});
  assert.equal(partial.status,'needs_input');
  assert.equal(partial.input.atlasByLocation[room.id],atlas_id);
  assert.equal((await listSceneImages(ws,first)).candidates[0].current,true);
  const second=await start(field.id);
  await complete(second);
  const {atlas_stage:stage}=await adopt(second);
  assert.equal(stage.all_ready,true);
  assert.equal(stage.scene.locations[0].description,'第一处布景');
  validateOutput(ws.script_stage.packages.scene_input,JSON.parse(await readFile(stage.sceneFile,'utf8')));
  const again=await start(room.id,'只预览');
  const preview=await complete(again);
  assert.ok(!preview.current);
  const old=(await listSceneImages(ws,first)).candidates.find(c=>c.id===first.request_id);
  assert.equal(old.current,true);
  assert.equal(old.description,'第一处布景');
});

test('已有图集时采用单地点候选，保留另一地点此前人工替换的单张视角和版本',async t=>{
  const {ws,start,adopt,complete}=await fixture(t,[room,field]);
  const matched=await matchSceneAtlas({sceneInput:ws.script_stage.packages.scene_input},{runDir:ws.run_dir});
  finishAtlas(ws,matched);
  const old=atlasHistory(ws,room.id,'left');
  const entry=(await loadAtlasIndex()).entries.find(e=>e.scene_type==='classroom' && !e.default && e.status==='ready');
  const base={base_id:old.base_id,location_id:room.id,direction:'left',request_id:randomUUID()};
  const {revision_id:revision}=saveAtlasCandidate(ws,{...base,atlas_id:entry.atlas_id});
  changeAtlas(ws,{...base,request_id:randomUUID(),revision_id:revision},false);
  const before=structuredClone(ws.atlas_stage);
  const body=await start(field.id);
  await complete(body);
  assert.deepEqual(ws.atlas_stage,before);
  const {atlas_stage:stage}=await adopt(body);
  const roomViews=s=>s.view_versions.filter(v=>v.location_id===room.id);
  assert.deepEqual(roomViews(stage),roomViews(before));
  assert.equal(roomViews(stage).find(v=>v.direction==='left').revision_id,revision);
  assert.equal(stage.scene.locations[1].id,field.id);
  assert.equal(atlasHistory(ws,field.id,'front').revisions.length,2);
});

test('剧本同时更换两个地点后逐个补图，最后一套就绪才交付整包',async t=>{
  const {ws,start,adopt,complete}=await fixture(t,[room,field]);
  ws.atlas_stage=await matchSceneAtlas({sceneInput:ws.script_stage.packages.scene_input},{runDir:ws.run_dir});
  const {base_id}=openScript(ws);
  changeScript(ws,{operation:'edit',request_id:randomUUID(),base_id,patch:{locations:[
    {...room,name:'潮汐观测站'},{...field,name:'气象测量塔'},
  ]}},false);
  assert.equal(ws.atlas_stage.unmatched.length,2);
  const first=await start(room.id);
  await complete(first);
  const {atlas_stage:partial}=await adopt(first);
  assert.equal(partial.all_ready,false);
  assert.equal(partial.unmatched.length,1);
  assert.equal(partial.view_versions.length,4);
  const second=await start(field.id);
  await complete(second);
  const {atlas_stage:stage}=await adopt(second);
  assert.equal(stage.all_ready,true);
  assert.deepEqual(stage.view_versions.slice(0,4),partial.view_versions);
  validateOutput(ws.script_stage.packages.scene_input,JSON.parse(await readFile(stage.sceneFile,'utf8')));
});
