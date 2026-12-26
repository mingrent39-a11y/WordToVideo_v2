import assert from 'node:assert/strict';
import {join,resolve,relative,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {existsSync,mkdirSync,readFileSync,writeFileSync,copyFileSync,constants} from 'node:fs';
import {copyProject} from '../../state/copy-project.mjs';
import {sourceBench,here,currentBench,cases,track,project,read,file,save,log} from './run.mjs';
import {out,stateFor,hash,checkStory,comparePublished} from './verify-story.mjs';
import {imageInfo,exportPreview} from './preview.mjs';

export const readyBench=sourceBench+'-verified';
export const delivered=id=>join(readyBench,project(id,currentBench(id)));
const pathFile=(id,n)=>'frames/'+id+'/'+String(n).padStart(3,'0');
const CSVQuote=value=>'"'+String(value??'').replace(/^([=+@-])/,"'$1").replaceAll('"','""')+'"';
const csv=rows=>'\ufeff'+rows.map(row=>row.map(CSVQuote).join(',')).join('\r\n')+'\r\n';
const json=obj=>JSON.stringify(obj,null,2)+'\n';
function exactCopy(src,dest){
  const digest=hash(readFileSync(src));
  if(!existsSync(dest))copyFileSync(src,dest,constants.COPYFILE_EXCL);
  assert.equal(hash(readFileSync(dest)),digest,'文件已存在但内容不同 '+dest);
}
function inside(dir,path){
  const name=relative(dir,path);
  assert(!name.startsWith('..'+sep)&&!name.includes(':')&&name!==''&&name!=='..');
  return path;
}
export function inspectCase(id,root=readyBench,output=false){
  const c=cases.find(c=>c.id===id);
  const dir=join(root,project(id,root));
  const w=read(join(dir,'workspace_state.json'));
  assert(![w.latest_job,w.workflow_job,w.art_job].some(j=>j?.status==='running'));
  assert(w.storyboard_stage?.all_ready&&w.camera_fallback_stage?.all_ready&&w.keyframe_stage?.all_ready);
  assert(!w.seedance_stage?.results?.length);
  const row=checkStory(c,w);
  comparePublished(row,w,root);
  assert.deepEqual(row.issues,[]);
  const frames=w.keyframe_stage.results,cameras=w.camera_fallback_stage.results;
  const brief=readFileSync(join(track,'run.jsonl'),'utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line))
    .filter(x=>x.id===id&&x.step==='visual-select');
  const prior=existsSync(file(id,'offline'))?read(file(id,'offline')):null;
  const reframed=read(join(here,'reframe.json'))[id]??{};
  if(output)for(const dest of ['frames/'+id,'cases','inputs'])mkdirSync(join(out,dest),{recursive:true});
  assert.equal(cameras.length,row.timeline.length);
  assert.equal(frames.length,row.timeline.length);
  const unique=new Set();
  const scopes={auto:0,review:0,checkpoint:0,imagegen:0};
  for(const shot of row.timeline){
    const f=frames.find(x=>x.shot_id===shot.id),cam=cameras.find(x=>x.shot_id===shot.id);
    assert(f?.status==='succeeded'&&cam?.status==='succeeded',id+' '+shot.number);
    assert.equal(f.freshness,'fresh');
    assert.equal(cam.freshness,'fresh');
    const src=inside(dir,f.first_frame_image);
    const bytes=readFileSync(src),info=imageInfo(bytes);
    assert.equal(hash(bytes),f.image_sha);
    assert.equal(hash(readFileSync(inside(dir,cam.camera_base_image))),cam.image_sha);
    assert(!unique.has(f.image_sha),'重复帧 '+shot.number);
    unique.add(f.image_sha);
    const [rx,ry]=c.ratio.split(':').map(Number);
    assert(Math.abs((info.width/info.height)/(rx/ry)-1)<0.015,'画幅偏差 '+shot.number);
    const path=pathFile(id,shot.number)+'.'+info.format;
    const note=brief.find(x=>x.shot===shot.id&&x.sha256===f.image_sha&&x.idx===shot.number);
    const qa=f.quality_review;
    const mode=f.manual_source?.kind??(qa?.status==='pass'?'auto':qa?.status==='manual_pass'?'review':null);
    assert(Object.hasOwn(scopes,mode),'缺少选用依据 '+id+'/'+shot.number+' '+qa?.status);
    if(mode==='review')assert(note?.note,'缺少人工核看记录 '+shot.number);
    scopes[mode]++;
    const camera=prior?.node==='camera'?prior.saved.find(x=>x.scene===shot.id):null;
    const override=reframed[shot.number];
    if(override){
      assert.equal(read(join(out,'plates',override+'.json')).sha256,cam.image_sha);
      assert.equal(cam.meta.derived_plate,override);
    }else if(camera)assert.equal(camera.sha256,cam.image_sha);
    Object.assign(shot,{file:path,width:info.width,height:info.height,sha256:f.image_sha,
      camera:override??camera?.source??'pipeline',camera_sha256:cam.image_sha,
      review:{mode,score:qa?.score,attempts:qa?.attempts?.length,note:f.manual_source?.note??note?.note,
        prompt:f.manual_source?.prompt}});
    if(output)exactCopy(src,join(out,path));
  }
  Object.assign(row.checks,{frames:true,cameras:true,distinct:unique.size===row.timeline.length});
  Object.assign(row.count,{frames:frames.length,cameras:cameras.length,selection:scopes});
  row.source='inputs/'+id+'.json';
  row.preview='previews/'+id+'.mp4';
  row.preview_type='silent_timed_first_frames';
  if(output){
    const serialized=json(row);
    assert(!/[A-Z]:\\\\|Bearer |sk-[a-zA-Z0-9]{16}/.test(serialized));
    exactCopy(join(here,id+'.json'),join(out,row.source));
    writeFileSync(join(out,'cases',id+'.json'),serialized);
    const columns=['序号','镜头','起始秒','结束秒','时长秒','地点','方向','景别','开场','动作','对白','选用依据','得分','说明','图片','SHA256'];
    const rows=row.timeline.map(s=>[s.number,s.id,s.start,s.end,s.seconds,s.location,s.view,s.size,s.opening,s.action,
      s.dialogue.join(' / '),s.review.mode,s.review.score,s.review.note,s.file,s.sha256]);
    writeFileSync(join(out,'cases',id+'.csv'),csv([columns,...rows]));
  }
  return row;
}
export async function ship(id){
  assert(cases.some(c=>c.id===id));
  const root=currentBench(id),dest=delivered(id);
  if(!existsSync(dest)){
    assert(stateFor(id).keyframe_stage?.all_ready,'首帧未齐 '+id);
    inspectCase(id,root);
    await copyProject(join(root,project(id,root)),readyBench,{preserveId:true});
  }
  const row=inspectCase(id,readyBench,true);
  const stamp={id,at:new Date().toISOString(),counts:row.count,frameHashes:row.timeline.map(s=>s.sha256)};
  if(!existsSync(file(id,'delivered'))){save(id,'delivered',stamp);log(id,'export',row.count)}
  else assert.deepEqual(read(file(id,'delivered')).frameHashes,stamp.frameHashes);
  return row;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  for(const id of process.argv.slice(2).filter(x=>x!=='--preview')){
    const r=await ship(id);
    console.log(id,r.duration,r.count.selection);
    if(process.argv.includes('--preview'))console.log(exportPreview(id));
  }
}
