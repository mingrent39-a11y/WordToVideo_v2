// Create an offline camera branch without replaying vision calls. Original
// source images and camera history stay available. Explicit boxes use the
// project's normal renderer. The three additional tabletop plates are new
// images derived from the corresponding atlas views, never claimed as crops.
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve,delimiter} from 'node:path';
import assert from 'node:assert/strict';
import {copyProject} from '../../state/copy-project.mjs';
import {prepareFrames,finishCameras} from '../../state/keyframes.mjs';
import {runCameraFallbackStage} from '../../visual-stages.mjs';
import {stageDecision} from '../../incremental-dependencies.mjs';
import {read,here,currentBench,project,fixedBench,save,file,track,log,cases} from './run.mjs';
import {out,hash,checkStory} from './verify-story.mjs';
process.env.PATH=resolve(here,'../../../tools/ffmpeg/bin')+delimiter+process.env.PATH;
const boxes={
  '01':{'4-2':[4,3,1664,936],'4-3':[504,214,656,369]},
  '04':{'2-5':[566,12,582,582]},
  '05':{'1-5':[236,120,1200,675],'1-6':[236,120,1200,675]},
  '10':{'1-5':[574,7,522,928]}
};
const overhead={
  'kite-table':['1-2','1-3','1-5','3-1','3-2','4-4','4-5','6-2','6-4','6-5','6-7','7-1','7-2'],
  'kite-bamboo':['2-2','2-3','2-4','2-6'],
  'kite-back':['8-3','8-4'],
};
const short=shot=>shot.shot_id.replace(/^scene_0*(\d+)_shot_0*(\d+)$/,'$1-$2');
for(const id of process.argv.slice(2)){
  assert(Object.hasOwn(boxes,id));
  const source=currentBench(id),sid=project(id,source),src=join(source,sid);
  assert(!existsSync(file(id,'offline'))&&!existsSync(join(fixedBench,sid)));
  const orig=read(join(src,'workspace_state.json')),job=orig.latest_job;
  assert.equal(job.node,'camera_fallback');
  assert.equal(job.status,'failed');
  assert.equal(orig.workflow_job.status,'failed');
  assert(job.errors.every(e=>['SUBMISSION_UNKNOWN','USER_INPUT_REQUIRED'].includes(e.code)));
  assert(!orig.seedance_stage?.results?.length&&!orig.keyframe_stage?.results?.length);
  const temporary=mkdtempSync(join(track,'camera-'+id+'-'));
  const {run_dir:root}=await copyProject(src,temporary,{preserveId:true});
  const path=join(root,'workspace_state.json'),w=read(path);
  w.session_id=sid;
  w.session=read(join(root,'session.json'));
  const prepared=prepareFrames(w,{},true);
  const shots=w.storyboard_stage.storyboard_sheet.shots;
  const prev=w.camera_fallback_stage.results;
  const chosen=shots.filter(s=>boxes[id][short(s)]);
  assert.equal(chosen.length,Object.keys(boxes[id]).length);
  const manual=chosen.map(s=>{
    const [x,y,width,height]=boxes[id][short(s)];
    return {...s,opening_camera:{...s.opening_camera,crop_box:{x,y,width,height}}};
  });
  const cut=await runCameraFallbackStage(manual,w.atlas_stage,{
    runDir:root,managedFrames:true,
    vision:()=>{throw Error('禁止重发机位请求')},cameraDiagnostics:true
  });
  assert(cut.all_ready,JSON.stringify(cut.failed_shots).slice(0,370));
  const plateDir=join(root,'05_media','additional-plates');
  const extra=[];
  if(id==='04'||id==='10'){
    mkdirSync(plateDir,{recursive:true});
    for(const [name,ids] of Object.entries(id==='04'?overhead:{'post-window':['2-1']})){
      const meta=read(join(out,'plates',name+'.json')),path=join(plateDir,name+'.png');
      copyFileSync(join(out,meta.image),path);
      assert.equal(hash(readFileSync(path)),meta.sha256);
      const selected=shots.filter(s=>ids.includes(short(s)));
      assert.equal(selected.length,ids.length);
      for(const s of selected){
        const cam=s.opening_camera;
        const view=w.atlas_stage.view_versions.find(v=>v.location_id+'-'+v.direction===cam.reference_view_id);
        assert(meta.reference_images.includes('atlas/'+(id==='04'?'kite':'post')+'/'+view.direction+'.png'));
        assert.equal(hash(readFileSync(view.image)),view.image_sha);
        extra.push({shot_id:s.shot_id,status:'succeeded',camera_base_image:path,camera_image:{file_path:path},
          transition:s.transition_to_next,meta:{source_image:view.image,reference_view_id:cam.reference_view_id,
            method:'generated_view',target_shot_size:cam.shot_size,target_aspect_ratio:s.aspect_ratio,derived_plate:name,
            note:'依据原图另生成所需机位。'+meta.name,source_sha:view.image_sha,plate_sha:meta.sha256}});
      }
    }
  }
  const changes=[...cut.results,...extra],applied=new Set(changes.map(c=>c.shot_id));
  assert.equal(changes.length,applied.size);
  for(const f of prev)assert(f.status==='succeeded'||applied.has(f.shot_id),'遗漏机位 '+f.shot_id);
  const stage=finishCameras(w,prepared,{...cut,results:changes,model:'local-camera',run_dir:root},
    {requestId:'camera-local-'+id});
  assert(stage.all_ready&&stage.results.length===shots.length);
  const saved=stage.results.map(f=>{
    assert.equal(f.status,'succeeded');
    assert.equal(f.freshness,'fresh');
    assert.equal(hash(readFileSync(f.camera_base_image)),f.image_sha);
    const before=prev.find(p=>p.shot_id===f.shot_id);
    if(!applied.has(f.shot_id))assert.equal(before.image_sha,f.image_sha);
    return {scene:f.shot_id,sha256:f.image_sha,source:applied.has(f.shot_id)?f.meta.derived_plate??'local_crop':'checkpoint'};
  });
  assert(stageDecision(w,'camera',{visual:true}).reuse);
  assert.deepEqual(checkStory(cases.find(c=>c.id===id),w).issues,[]);
  delete w.session_id;delete w.session;
  writeFileSync(path,JSON.stringify(w,null,2)+'\n');
  const {run_dir}=await copyProject(root,fixedBench,{preserveId:true});
  const copy=read(join(run_dir,'workspace_state.json'));
  assert(stageDecision(copy,'camera',{visual:true}).reuse);
  const data={id,sid,at:new Date().toISOString(),node:'camera',original:job.checkpoint_id,blocked:orig.workflow_job.job_id,
    saved,unknown:job.errors.filter(e=>e.code==='SUBMISSION_UNKNOWN').map(e=>e.shot_id),local_crops:cut.results.length,new_views:extra.length};
  save(id,'before-'+orig.workflow_job.job_id,orig.workflow_job);
  save(id,'offline',data);
  log(id,'local-camera',{retained:saved.length-changes.length,crops:cut.results.length,new_views:extra.length});
}
