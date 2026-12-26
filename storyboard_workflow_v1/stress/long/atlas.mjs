// Re-import original four-view PNGs through the same contract as the workbench.
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {ATLAS_DIR} from '../../../scene_atlas_node_v2/library/node.mjs';
import {importLocalAtlas} from '../../../scene_atlas_node_v2/library/local-atlas.mjs';
import {runSceneAtlas} from '../../../scene_atlas_node_v2/node.mjs';
import {here,read} from './run.mjs';

const artifacts=resolve(here,'../../../outputs/long26/atlas');
const localFfmpeg=resolve(here,'../../../tools/ffmpeg/bin/ffmpeg.exe');
const manifest=read(join(here,'places.json'));
const ids=process.argv.slice(2).filter(x=>!x.startsWith('--'));
const persist=process.argv.includes('--install');
const views=['front','back','left','right'];
const unique=new Set();
for(const key of ids.length?ids:Object.keys(manifest)){
  assert(/^[a-z]+$/.test(key)&&Object.hasOwn(manifest,key));
  const {name,style,description,angles}=manifest[key];
  const folder=join(artifacts,key);
  const packet={name,style,description,views:{}};
  const hashes={},files=[];
  for(const [i,d] of views.entries()){
    const src=join(folder,d+'.png');
    const data=readFileSync(src);
    const result=spawnSync(existsSync(localFfmpeg)?localFfmpeg:'ffmpeg',
      ['-nostdin','-v','error','-xerror','-i',src,'-f','null','-'],{windowsHide:true});
    assert.equal(result.status,0,src+': '+(result.error||result.stderr));
    const width=data.readUInt32BE(16),height=data.readUInt32BE(20);
    assert(width>=1200&&height>=675&&Math.abs(width/height-16/9)<0.06,'需要宽屏底图 '+src);
    const digest=createHash('sha256').update(data).digest('hex');
    assert(!unique.has(digest),'重复图片 '+src);
    unique.add(digest);
    hashes[d]=digest;
    const prompt=read(join(folder,d+'.prompt.json'));
    assert(prompt.prompt.length>50&&prompt.dir===d&&prompt.name===key);
    files.push({dir:d,image:d+'.png',width,height,bytes:data.length,sha256:digest,description:angles[i],prompt:d+'.prompt.json'});
    packet.views[d]={description:angles[i],image:data};
  }
  const input={visual_style:{style_id:style,label:style==='minimal_soft'?'自然光':'3d动漫风',details:null},locations:[{id:'l1',name}]};
  const candidate=await importLocalAtlas(packet,{atlasDir:ATLAS_DIR,dryRun:true});
  const pre=await runSceneAtlas(input);
  if(pre.status==='ready')assert.equal(pre.selections[0].atlas_id,candidate.atlas_id,'已有不同的同名素材');
  else assert.equal(pre.selections[0].reason,'unknown_location','检查同名图集');
  if(persist){
    const entry=await importLocalAtlas(packet,{atlasDir:ATLAS_DIR});
    assert.equal(entry.atlas_id,candidate.atlas_id);
    const after=await runSceneAtlas(input);
    assert.equal(after.status,'ready');
    assert.equal(after.selections[0].atlas_id,entry.atlas_id);
    assert.equal(after.selections[0].manual,false);
    for(const dir of views){
      const bytes=readFileSync(join(ATLAS_DIR,entry.views[dir].image));
      assert.equal(createHash('sha256').update(bytes).digest('hex'),hashes[dir]);
    }
    const record=join(folder,'manifest.json');
    const prior=existsSync(record)?read(record):null;
    if(prior)assert.equal(prior.atlas_id,entry.atlas_id);
    writeFileSync(record,JSON.stringify({name,style,description,atlas_id:entry.atlas_id,initial_status:prior?.initial_status??pre.status,
      selected:after.status,manual:false,files},null,2)+'\n');
  }
  console.log(key,name,files.map(f=>f.width+'x'+f.height).join(' '),pre.status,'->',persist?'ready':'validated');
}
