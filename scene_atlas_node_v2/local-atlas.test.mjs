import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtemp,readFile,writeFile,rm,readdir} from 'node:fs/promises';
import {ATLAS_DIR,loadAtlasIndex,SCHEMA_VERSION} from './library/node.mjs';
import {importLocalAtlas} from './library/local-atlas.mjs';
import {previewAtlas,runSceneAtlas} from './node.mjs';

const packet=(name,style_id='3d_animation',id='shop')=>({
  visual_style:{style_id,label:'制作画风',details:null},locations:[{id,name}]
});
async function fixture(t) {
  const atlasDir=await mkdtemp(join(tmpdir(),'atlas-import-'));
  t.after(()=>rm(atlasDir,{recursive:true,force:true}));
  const base=JSON.stringify({schema_version:SCHEMA_VERSION,entries:[]});
  await writeFile(join(atlasDir,'index.json'),base);
  const source=(await loadAtlasIndex()).entries.find(e=>e.status==='ready' && !e.custom_name);
  const views={};
  for(const [d,v] of Object.entries(source.views)){
    const image=await readFile(join(ATLAS_DIR,v.image));
    views[d]={image:d==='front'?'data:image/png;base64,'+image.toString('base64'):image,description:d+' 视角'};
  }
  const input={name:'修伞铺 A',style:'3d_animation',description:'柜台正对木门',views};
  return {atlasDir,base,input};
}

test('同名地点和制作画风精确匹配，四视图重复导入不改原索引，场景包按剧本 ID 落盘',async t=>{
  const {atlasDir,input,base}=await fixture(t);
  const request=packet('修伞铺　ａ');
  const before=await previewAtlas(request,{atlasDir});
  assert.equal(before.selections[0].reason,'unknown_location');
  assert.equal((await previewAtlas({...request,locations:[{id:'none',name:'照片',visibility:'mentioned_only'}]},{atlasDir})).status,'pending_script');
  const dry=await importLocalAtlas(input,{atlasDir,dryRun:true});
  assert.deepEqual(await readdir(atlasDir),['index.json']);
  const [first,again]=await Promise.all([1,2].map(()=>importLocalAtlas(input,{atlasDir})));
  assert.deepEqual(first,again);
  assert.deepEqual(first,dry);
  assert.equal((await loadAtlasIndex({atlasDir})).entries.length,1);
  assert.equal(await readFile(join(atlasDir,'index.json'),'utf8'),base);
  assert.equal((await previewAtlas(request,{atlasDir})).status,'ready');
  const {selections:[different]}=await previewAtlas(packet(input.name,'flat_vector'),{atlasDir});
  assert.equal(different.reason,'style_unavailable');
  assert.equal(different.alternatives[0].difference,'style');
  const outputDir=join(atlasDir,'result');
  const result=await runSceneAtlas(request,{atlasDir,outputDir});
  assert.equal(result.status,'published');
  assert.equal(result.scene.locations[0].name,request.locations[0].name);
  assert.equal(result.scene.locations[0].views.right.description,'right 视角');
  assert.deepEqual(await readFile(join(outputDir,'shop','right.png')),input.views.right.image);
  const other=await importLocalAtlas({...input,description:'另一套四视图'},{atlasDir});
  const unresolved=await runSceneAtlas(request,{atlasDir});
  assert.equal(unresolved.selections[0].reason,'ambiguous');
  assert.equal(unresolved.selections[0].candidates.length,2);
  const chosen=await runSceneAtlas(request,{atlasDir,overrides:{shop:other.atlas_id}});
  assert.equal(chosen.scene.locations[0].description,'另一套四视图');
  assert.equal(chosen.selections[0].manual,true);
});

test('名称变更时旧地点 ID 只能给出候选，英文别名和缺失素材分类可复核',async t=>{
  const unknown=await previewAtlas(packet('太空修理站','3d_animation','classroom'));
  assert.equal(unknown.status,'needs_input');
  assert.equal(unknown.selections[0].reason,'unknown_location');
  assert.equal(unknown.selections[0].alternatives[0].difference,'location');
  assert.equal((await previewAtlas(packet('  ＬｉＢＲＡＲＹ '))).status,'ready');
  const {atlasDir}=await fixture(t);
  assert.equal((await previewAtlas(packet('图书馆'),{atlasDir})).selections[0].reason,'missing_views');
});

test('已登记的四视图缺文件时，定稿预检提示补选',async t=>{
  const {atlasDir,input}=await fixture(t);
  const entry=await importLocalAtlas(input,{atlasDir});
  await rm(join(atlasDir,entry.views.back.image));
  const report=await previewAtlas(packet(input.name),{atlasDir});
  assert.equal(report.status,'needs_input');
  assert.equal(report.selections[0].reason,'missing_views');
  assert.equal(report.selections[0].atlas_id,null);
});

test('拒绝损坏、重复、路径代替图片以及不完整导入，原有目录不变',async t=>{
  const {atlasDir,input}=await fixture(t);
  const {views}=input;
  const bad=Buffer.from(views.right.image);
  bad[24]^=1;
  for(const data of [null,{...input,style:'constructor'},{...input,views:{}},
    ...[null,{image:'file:///abc'},views.left,{image:bad},{image:bad.subarray(0,20)}]
      .map(right=>({...input,views:{...views,right}}))]){
    await assert.rejects(importLocalAtlas(data,{atlasDir}),e=>e.statusCode===400);
  }
  assert.deepEqual(await readdir(atlasDir),['index.json']);
});
