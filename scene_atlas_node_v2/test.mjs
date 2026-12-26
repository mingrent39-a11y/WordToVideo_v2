import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtemp,readFile,readdir,writeFile,rm,cp} from 'node:fs/promises';
import {ATLAS_DIR,loadAtlasIndex} from './library/node.mjs';
import {runSceneAtlas,validateOutput} from './node.mjs';

const read = async path => JSON.parse(await readFile(path,'utf8'));
const local = path => read(new URL(path,import.meta.url));
const input = await local('../script_node_v2/examples/result/delivery_packages/scene_input.json');
const {entries} = await loadAtlasIndex();
const ready = entries.filter(e=>e.status==='ready');
const two = {...input,locations:[...input.locations,{id:'school_library',name:'学校图书馆'}]};
async function temp(t) {
  const root = await mkdtemp(join(tmpdir(),'scene-test-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  return root;
}

test('输入协议和剧本交付包一致，自动选默认版',async()=>{
  assert.deepEqual(await local('schemas/scene_input.schema.json'),await local('../script_node_v2/schemas/scene_input.schema.json'));
  const result = await runSceneAtlas(input);
  assert.equal(result.status,'ready');
  assert.equal(result.selections[0].atlas_id,'classroom@3d_animation/教室+3d动漫风');
  assert.deepEqual(result.scene,await local('examples/scene_package/scene.json'));
});

test('同一片海的五个地点按剧本名称自动命中，旧炮位和今日遗址分开绑定',async()=>{
  const names=['虎门销烟池与海滩','虎门炮台炮位','南京江面英舰舱内','虎门外的海面','今日虎门炮台遗址'];
  const locations=names.map((name,i)=>({id:'l'+(i+1),name}));
  const result=await runSceneAtlas({visual_style:input.visual_style,locations});
  assert.equal(result.status,'ready');
  assert.deepEqual(result.selections.map(s=>s.atlas_id.split('@')[0]),[
    'humen_destruction_pool','humen_battery','nanjing_treaty_cabin','humen_estuary','humen_battery_site'
  ]);
  assert.ok(result.selections.every(s=>!s.manual && s.candidates.length===1));
  assert.deepEqual(result.scene.locations.map(({id,name})=>({id,name})),locations);
});

test('逐组导出全部 ready 图集，校验原图字节及描述',async t=>{
  const root = await temp(t);
  for (const [i,e] of ready.entries()) {
    const outputDir = join(root,String(i));
    const result = await runSceneAtlas(input,{outputDir,overrides:{classroom:e.atlas_id}});
    assert.equal(result.status,'published');
    const scene = await read(join(outputDir,'scene.json'));
    const [asset] = (await read(join(ATLAS_DIR,e.scene_json))).locations;
    assert.equal(scene.locations[0].description,asset.description);
    for (const [d,v] of Object.entries(scene.locations[0].views)) {
      assert.equal(v.description,asset.views[d].description);
      assert.ok((await readFile(join(outputDir,v.image))).equals(await readFile(join(ATLAS_DIR,e.views[d].image))));
    }
  }
});

test('多地点、别名、手动替换、同一图集用于不同地点，禁止覆盖',async t=>{
  const outputDir = join(await temp(t),'scene_package');
  const overrides = await local('examples/overrides.json');
  const data = {...two,locations:[...two.locations,{id:'other_library',name:'阅览室'}]};
  const result = await runSceneAtlas(data,{outputDir,overrides});
  assert.equal(result.selections[0].atlas_id,overrides.classroom);
  assert.deepEqual(result.scene.locations.map(({id,name})=>({id,name})),data.locations);
  assert.equal(result.selections[1].atlas_id,result.selections[2].atlas_id);
  assert.equal(result.scene.locations[1].views.front.image,'school_library/front.png');
  await assert.rejects(runSceneAtlas(input,{outputDir}),/已存在/);
  assert.deepEqual(await read(join(outputDir,'scene.json')),result.scene);
});

test('不自动跨风格，未知地点等待人工补选，不写半包',async t=>{
  const root = await temp(t);
  const outputDir = join(root,'pkg');
  const unknown = {...input,locations:[...input.locations,{id:'hall',name:'活动大厅'}]};
  const other = {...input,visual_style:{...input.visual_style,style_id:'flat_vector'}};
  for (const data of [unknown,other]) {
    const r = await runSceneAtlas(data,{outputDir});
    assert.equal(r.status,'needs_input');
    assert.ok(r.available.length);
    assert.deepEqual(await readdir(root),[]);
  }
  const manual = await runSceneAtlas(unknown,{outputDir,overrides:{hall:ready.find(e=>e.scene_type==='stage').atlas_id}});
  assert.equal(manual.status,'published');
});

test('拒绝非法地点、字段及错误补选',async()=>{
  for (const locations of [[],[...input.locations,...input.locations],[{id:'../x',name:'教室'}],[{id:'x',name:' '}], [{id:'x',name:'教室',extra:1}]]) {
    await assert.rejects(runSceneAtlas({...input,locations}));
  }
  for (const overrides of [{x:'invalid'},{classroom:'invalid'},null]) await assert.rejects(runSceneAtlas(input,{overrides}));
  const {scene} = await runSceneAtlas(two);
  scene.locations[0].views.front.image = 'school_library/front.png';
  assert.throws(()=>validateOutput(two,scene),/图片路径/);
});

test('第二个地点原图缺失、截断或描述缺失时清理暂存目录',async t=>{
  const root = await temp(t);
  const outputDir = join(root,'pkg');
  const copy = await read(join(ATLAS_DIR,'index.json'));
  copy.entries = copy.entries.filter(e=>e.style==='3d_animation' && e.default && ['library','classroom'].includes(e.scene_type));
  for (const e of copy.entries) {
    const dir = e.scene_json.split('/').slice(0,-1).join('/');
    await cp(join(ATLAS_DIR,dir),join(root,dir),{recursive:true});
  }
  await writeFile(join(root,'index.json'),JSON.stringify(copy));
  const lib = copy.entries.find(e=>e.scene_type==='library');
  const file = join(root,lib.views.right.image);
  const manifest = join(root,lib.scene_json);
  const asset = await read(manifest);
  delete asset.locations[0].views.right.description;
  await writeFile(manifest,JSON.stringify(asset));
  const run = ()=>runSceneAtlas(two,{atlasDir:root,outputDir});
  await assert.rejects(run,/description/);
  await writeFile(file,'broken');
  await assert.rejects(run,/PNG/);
  await rm(file);
  await assert.rejects(run,/ENOENT/);
  assert.deepEqual((await readdir(root)).sort(),['images','index.json']);
});
