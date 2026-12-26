import assert from 'node:assert/strict';
import {join,resolve,relative,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {readFileSync,writeFileSync,mkdirSync,existsSync,copyFileSync,constants} from 'node:fs';
import {cases,read,project} from './run.mjs';
import {out,hash,atlas} from './verify-story.mjs';
import {imageInfo} from './preview.mjs';
import {readyBench} from './export-case.mjs';

// Camera results are keyed by shot id. A single empty crop can legitimately
// serve multiple shots even when every finished first frame is different.
export function exportAngles(){
  const library=read(join(out,'scenes.json')), shots=[];
  const byHash=new Map(library.extra.map(p=>[p.sha256,p.src]));
  const dir=join(out,'cameras');
  mkdirSync(dir,{recursive:true});
  for(const {id,ratio} of cases){
    const row=read(join(out,'cases',id+'.json'));
    const root=join(readyBench,project(id,readyBench));
    const state=read(join(root,'workspace_state.json'));
    const results=state.camera_fallback_stage.results;
    const camera=new Map(results.map(c=>[c.shot_id,c]));
    assert.equal(camera.size,row.timeline.length);
    for(const s of row.timeline){
      const cam=camera.get(s.id);
      assert.equal(cam.status,'succeeded');
      assert.equal(cam.freshness,'fresh');
      assert.equal(cam.image_sha,s.camera_sha256);
      const place=atlas.find(p=>p.name===s.location&&p.style===row.style);
      const standard=place.files.find(p=>p.dir===s.view);
      const source='atlas/'+place.key+'/'+standard.image;
      const {method,crop_box:box,source_image,derived_plate}=cam.meta;
      const file=cam.camera_base_image;
      for(const p of [file,source_image]){
        const rel=relative(root,p);
        assert(rel&&!rel.startsWith('..'+sep)&&rel!=='..'&&!rel.includes(':'));
      }
      assert.equal(hash(readFileSync(source_image)),standard.sha256);
      assert.equal(hash(readFileSync(file)),s.camera_sha256);
      const {format,width,height}=imageInfo(readFileSync(file));
      assert.equal(format,'png');
      const [rw,rh]=ratio.split(':').map(Number);
      assert(Math.abs(width/height*rh/rw-1)<.015);
      if(method==='crop'){
        assert.equal(box.width,width);
        assert.equal(box.height,height);
        assert(Number.isInteger(box.x)&&Number.isInteger(box.y)&&box.x>=0&&box.y>=0);
        assert(box.x+width<=standard.width&&box.y+height<=standard.height);
      }else{
        assert.equal(method,'generated_view');
        assert.equal(derived_plate,s.camera);
        assert(byHash.has(cam.image_sha));
      }
      if(!byHash.has(cam.image_sha)){
        const name='cameras/'+id+'-'+String(s.number).padStart(3,'0')+'.png';
        if(!existsSync(join(out,name)))copyFileSync(file,join(out,name),constants.COPYFILE_EXCL);
        byHash.set(cam.image_sha,name);
      }
      const target=byHash.get(cam.image_sha);
      assert.equal(hash(readFileSync(join(out,target))),cam.image_sha);
      const partial=cam.match_level==='partial';
      assert.equal(partial,!!cam.unmet_constraints?.length);
      shots.push({id,number:s.number,shot:s.id,location:s.location,view:s.view,source,
        source_sha256:standard.sha256,file:target,sha256:cam.image_sha,width,height,
        method,crop:box,partial,constraints:cam.unmet_constraints??[],description:cam.meta.note,
        first_frame:s.file,first_frame_sha256:s.sha256});
    }
  }
  const index={total:shots.length,unique:new Set(shots.map(s=>s.sha256)).size,
    crops:shots.filter(s=>s.method==='crop').length,partial:shots.filter(s=>s.partial).length,
    generated:shots.filter(s=>s.method==='generated_view').length,shots};
  assert.equal(index.generated,library.applications);
  assert.equal(index.crops+index.generated,index.total);
  const raw=JSON.stringify(index,null,2)+'\n';
  assert(!/[A-Z]:\\\\|Bearer |sk-[a-zA-Z0-9]{16}|https?:\/\//.test(raw));
  writeFileSync(join(dir,'index.json'),raw);
  console.log({...index,shots:undefined});
  return index;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))exportAngles();
