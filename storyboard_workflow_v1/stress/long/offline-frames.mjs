// Offline only. Work on a detached copy of a stopped test project. Never
// acknowledge an unknown bill, rewrite a checkpoint, or resubmit inference.
import {existsSync,mkdirSync,copyFileSync,readFileSync,writeFileSync,mkdtempSync,constants} from 'node:fs';
import {join,resolve,relative,sep} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
import {copyProject} from '../../state/copy-project.mjs';
import {prepareFrames,finishFrames,finishCameras} from '../../state/keyframes.mjs';
import {frameFields} from '../../../keyframe_node_v1/handoff.mjs';
import {here,read,file,currentBench,project,track,log,save,cases} from './run.mjs';
import {out,hash} from './verify-story.mjs';
import {imageInfo} from './preview.mjs';
import {readyBench,inspectCase} from './export-case.mjs';

const notes=read(join(here,'selections.json'));
const two=n=>String(n).padStart(2,'0');
for(const id of process.argv.slice(2)){
  assert(cases.find(c=>c.id===id)&&notes[id]);
  const src=currentBench(id),sid=project(id,src),original=join(src,sid);
  assert(!existsSync(join(readyBench,sid)),'不得覆盖交付副本');
  const orig=read(join(original,'workspace_state.json'));
  assert(![orig.latest_job,orig.art_job,orig.workflow_job].some(j=>['running','queued'].includes(j?.status)));
  assert(orig.camera_fallback_stage.all_ready&&!orig.seedance_stage?.results?.length);
  const shots=orig.storyboard_stage.storyboard_sheet.shots;
  const prev=orig.keyframe_stage.results;
  for(const s of shots){
    const f=prev.find(f=>f.shot_id===s.shot_id);
    assert((f?.status==='succeeded'&&f.freshness==='fresh')||notes[id][s.global_index],'仍有缺口 '+id+'/'+s.global_index);
  }
  const branch=mkdtempSync(join(track,'frames-'+id+'-'));
  const {run_dir:root}=await copyProject(original,branch,{preserveId:true});
  const path=join(root,'workspace_state.json'),w=read(path);
  w.session_id=sid; w.session=read(join(root,'session.json'));
  const fixes=read(join(here,'reframe.json'))[id]??{};
  const changedCameras=[];
  for(const [n,plate] of Object.entries(fixes)){
    const shot=shots[Number(n)-1];
    assert(notes[id][n]);
    assert.equal(prev.find(f=>f.shot_id===shot.shot_id)?.status,'needs_reframe');
    const meta=read(join(out,'plates',plate+'.json'));
    const target=join(root,'05_media','additional-plates',plate+'.png');
    mkdirSync(join(target,'..'),{recursive:true});
    copyFileSync(join(out,meta.image),target,constants.COPYFILE_EXCL);
    assert.equal(hash(readFileSync(target)),meta.sha256);
    const cam=shot.opening_camera,v=w.atlas_stage.view_versions.find(v=>v.location_id+'-'+v.direction===cam.reference_view_id);
    assert.equal(hash(readFileSync(v.image)),v.image_sha);
    assert(meta.name.startsWith(shot.location.name));
    changedCameras.push({shot_id:shot.shot_id,status:'succeeded',camera_base_image:target,camera_image:{file_path:target},
      transition:shot.transition_to_next,meta:{source_image:v.image,reference_view_id:cam.reference_view_id,
        method:'generated_view',target_shot_size:cam.shot_size,target_aspect_ratio:shot.aspect_ratio,derived_plate:plate,
        note:'首帧排布后补充机位，保留人物站立通道。',source_sha:v.image_sha,plate_sha:meta.sha256}});
  }
  if(changedCameras.length){
    const base=prepareFrames(w,{},true);
    const after=finishCameras(w,base,{...w.camera_fallback_stage,model:'local-camera',results:changedCameras,
      shot_attempts:changedCameras},{requestId:'reframe-local-'+id});
    assert(after.all_ready);
    for(const shot of shots){
      const old=orig.camera_fallback_stage.results.find(f=>f.shot_id===shot.shot_id);
      const changed=changedCameras.find(f=>f.shot_id===shot.shot_id);
      const fresh=after.results.find(f=>f.shot_id===shot.shot_id);
      assert.equal(fresh.image_sha,changed?.meta.plate_sha??old.image_sha);
      if(!changed)assert.equal(fresh.revision_id,old.revision_id);
    }
  }
  const prepared=prepareFrames(w,{});
  const replacements=new Map(),records=[];
  const mapPath=value=>typeof value==='string'&&value.startsWith(original+sep)?root+value.slice(original.length):value;
  const db=new DatabaseSync(join(original,'checkpoints.sqlite'),{readOnly:true});
  const folder=join(root,'05_media','supplement');
  mkdirSync(folder,{recursive:true});
  try{
    for(const [index,setting] of Object.entries(notes[id])){
      const n=Number(index),shot=shots[n-1],ref=shot.shot_id;
      assert.equal(shot.global_index,n);
      const prior=prev.find(f=>f.shot_id===ref);
      const [choice,note]=Array.isArray(setting)?setting:[null,setting];
      const source={by:'Codex',purpose:'silent_preview',note};
      assert(note.length>=6);
      let image,frame={};
      if(choice!==null){
        let digest=choice;
        if(typeof choice==='number'){
          assert.equal(id,'03');
          const rec=read(file(id,'retained'))[choice];
          assert.equal(rec.idx,n);
          assert.equal(rec.shot,ref);
          digest=rec.sha;
        }
        assert.match(digest,/^[a-f0-9]{64}$/);
        const record=db.prepare("SELECT body FROM stage_results WHERE key LIKE 'quality-candidate-%' AND json_extract(body,'$.sha')=? AND json_extract(body,'$.frame.shot_id')=?").get(digest,ref);
        assert(record,'缺少落盘候选 '+index);
        frame=JSON.parse(record.body,(_,v)=>mapPath(v)).frame;
        image=frame.first_frame_image;
        assert(!relative(root,image).startsWith('..'));
        assert.equal(hash(readFileSync(image)),digest);
        source.kind='checkpoint';
      }else{
        const base='supplement/'+id+'/'+two(index),meta=read(join(out,base+'.json'));
        assert.equal(meta.case_id,id);
        assert.equal(meta.position,n);
        assert.equal(meta.image,base+'.png');
        assert.equal(meta.source,'built-in image_gen');
        assert(!meta.discarded);
        image=join(folder,two(index)+'.png');
        copyFileSync(join(out,meta.image),image,constants.COPYFILE_EXCL);
        assert.equal(hash(readFileSync(image)),meta.sha256);
        source.kind='imagegen';
        source.prompt=base+'.json';
        source.references=meta.reference_images;
        const bindings=w.art_stage?.downstream_bindings??{};
        const refs=[];
        for(const role of ['character','prop']){
          const bound=bindings[role+'_images']??{};
          for(const subject of Object.values(bound)){
            if(JSON.stringify(shot.first_frame).includes(subject.name)||JSON.stringify(shot.first_frame).includes('"'+subject.id+'"')){
              refs.push({role,id:subject.id,image:subject.image});
            }
          }
        }
        frame={frame_references:refs,prompt_fields:{local_edit:meta.prompt,source_images:meta.reference_images}};
        const pred=shots[n-2];
        if(pred?.transition_to_next==='continuous'){
          const file=replacements.get(pred.shot_id)?.first_frame_image??w.keyframe_stage.results.find(x=>x.shot_id===pred.shot_id)?.first_frame_image;
          assert(file&&existsSync(file));
          Object.assign(frame,{continuity_reference_shot_id:pred.shot_id,continuity_reference_image:file});
          source.continuity='visual_check';
        }
      }
      assert(!frame.revision_id&&!frame.quality_review);
      const data=readFileSync(image),info=imageInfo(data);
      const row={...frame,shot_id:ref,status:'succeeded',...frameFields(image),image_size:info.width+'x'+info.height,
        manual_source:source,camera_source:'camera_fallback'};
      replacements.set(ref,row);
      records.push({idx:n,shot:ref,sha256:hash(data),...source,prior:prior?.image_sha,priorStatus:prior?.status});
    }
  }finally{db.close()}
  const additions=[...replacements.values()];
  const all=prev.map(f=>replacements.get(f.shot_id)??w.keyframe_stage.results.find(r=>r.shot_id===f.shot_id));
  const stage=finishFrames(w,prepared,{...w.keyframe_stage,run_dir:root,model:'local-preview-import',
    results:all,shot_attempts:additions},{requestId:'preview-local-'+id});
  const bad=stage.results.filter(r=>r.status!=='succeeded'||r.freshness!=='fresh');
  assert(stage.all_ready&&!bad.length&&stage.results.length===shots.length,JSON.stringify(bad.map(r=>[r.shot_id,r.status,r.freshness,r.issue])).slice(0,700));
  assert(!Object.keys(stage.pending_reviews??{}).length,'仍有待处理的首帧');
  for(const f of stage.results){
    const record=records.find(q=>q.shot===f.shot_id);
    assert.equal(f.image_sha,record?.sha256??prev.find(x=>x.shot_id===f.shot_id)?.image_sha);
    if(record)assert.equal(f.manual_source.kind,record.kind);
  }
  delete w.session_id;delete w.session;
  writeFileSync(path,JSON.stringify(w,null,2)+'\n');
  const checked=inspectCase(id,branch);
  await copyProject(root,readyBench,{preserveId:true});
  const r=inspectCase(id,readyBench);
  assert.deepEqual(r,checked);
  save(id,'import',{at:new Date().toISOString(),id,records});
  log(id,'local-frames',r.count.selection);
}
