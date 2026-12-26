import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,readdirSync,realpathSync} from 'node:fs';
import {join,resolve,relative,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {read,here,cases,track,file,project} from './run.mjs';
import {out,hash,stateFor,atlas} from './verify-story.mjs';
import {readyBench,inspectCase} from './export-case.mjs';
import {probe,imageInfo} from './preview.mjs';
import {renderCaptions,cuesFrom} from './site-data.mjs';
import {runSceneAtlas} from '../../../scene_atlas_node_v2/node.mjs';

const sum=(xs,f)=>xs.reduce((n,x)=>n+f(x),0);
const counts=(xs,f)=>Object.fromEntries(Object.entries(Object.groupBy(xs,f)).map(([key,v])=>[key,v.length]));
const root=realpathSync(out);
const load=path=>read(join(root,path));
const bytes=(path,expected)=>{
  assert.match(path,/^[\w/-]+\.[a-z0-9.]+$/);
  const p=realpathSync(join(root,path)),local=relative(root,p);
  assert(local&&local!=='..'&&!local.startsWith('..'+sep)&&!local.includes(':'));
  const data=readFileSync(p);
  if(expected)assert.equal(hash(data),expected,path);
  return data;
};
const img=(file,r)=>{
  const b=bytes(file,r.sha256),s=imageInfo(b);
  if(r.width){assert.equal(s.width,r.width);assert.equal(s.height,r.height)}
  return s;
};
const setProof=key=>{
  const reg=readFileSync(join(track,'regression-'+key+'.txt'),'utf8');
  const stats=Object.fromEntries([...reg.matchAll(/ℹ (tests|pass|fail|cancelled|skipped|todo|duration_ms) ([\d.]+)/g)].map(m=>[m[1],Number(m[2])]));
  assert(stats.tests>0&&stats.pass===stats.tests&&!stats.fail&&!stats.cancelled&&!stats.skipped);
  return stats;
};
const stages=['outline','script','actions','shots'];
export async function audit(){
  const history=readFileSync(join(track,'run.jsonl'),'utf8').trim().split(/\r?\n/).map(l=>JSON.parse(l));
  const library=load('library.json'),locations=load('scenes.json'),cam=load('cameras/index.json'),bench=read(join(track,'bench-check.json'));
  assert.deepEqual(bench.scope,cases.map(c=>c.id));
  assert.equal(bench.projects.length,cases.length);
  assert.deepEqual(locations.locations,atlas);
  assert.equal(library.total,new Set(library.images.map(x=>x.sha256)).size);
  assert.equal(library.total,library.standard+library.plates+library.variants);
  const status=[];
  for(const p of library.images){
    img(p.file,p);
    const t=load(p.prompt);
    assert(t.prompt.length>50);
    if(p.category==='standard'){
      assert.equal(p.dir,t.dir);
      for(const ref of t.refs??[])img('atlas/'+p.key+'/'+ref,{});
    }else{
      assert.equal(t.source,'built-in image_gen');assert.equal(t.sha256,p.sha256);
      for(const ref of t.reference_images)img(ref,library.images.find(m=>m.file===ref));
    }
    if(p.category==='variant'){
      const old=cam.shots.find(x=>x.id===p.id&&x.shot===p.shot);
      assert(old.partial&&!p.applied);
      assert.equal(old.sha256,p.previous_sha256);
    }
  }
  for(const p of atlas){
    const check=await runSceneAtlas({visual_style:{style_id:p.style,label:p.style==='minimal_soft'?'自然光':'3D 动漫风',details:null},
      locations:[{id:'l1',name:p.name}]});
    assert.equal(check.status,'ready');
    const m=check.selections[0];
    assert.equal(m.atlas_id,p.atlas_id);
    assert.equal(m.manual,false);
    assert.equal(p.files.length,4);
    status.push({key:p.key,name:p.name,style:p.style,fresh_lookup_auto:true,views:p.files.length});
  }
  const combos=[],copies=[],recovered=[],drafts=[],frames=[],allTracks=[],art=[],open=[],rate=new Set(),credits=[],supp=[],partial=[],exceptions=[];
  let countRefs=0;
  const exclusive=new Set();
  const slots=history.filter(x=>x.step==='selected').map(x=>{
    const prior=read(file(x.id,'prior-'+x.request_id));
    for(const f of prior.frames??[])if(/rate limit reached/i.test(f.issue))rate.add(x.id+'/'+f.shot_id);
    return {id:x.id,frames:prior.frames??[],body:prior.body};
  });
  const legacy=slots.find(s=>s.id==='03');
  const badValue=legacy.frames.filter(f=>f.status==='failed'&&/HTTP 400/.test(f.issue)&&/\[object Object\]/.test(f.issue)).length;
  for(const c of cases){
    const {id}=c;
    const row=load('cases/'+id+'.json'),meta=load('previews/'+id+'.play.json'),v=load('previews/'+id+'.json');
    const w=read(join(readyBench,project(id,readyBench),'workspace_state.json'));
    const original=stateFor(id);
    assert(!w.seedance_stage?.results?.length&&!original.seedance_stage?.results?.length);
    assert.deepEqual(row,JSON.parse(JSON.stringify(inspectCase(id))));
    assert.equal(row.target,c.target);
    assert(stages.every(key=>row.duration[key]===v.seconds));
    assert(v.seconds>=300&&v.seconds<=600&&row.target===v.seconds);
    assert(!row.issues.length&&Object.values(row.checks).every(Boolean));
    assert.equal(row.count.actions,w.action_stage.action_results.flatMap(x=>x.action_sequence).length);
    assert(bytes(row.source).equals(readFileSync(join(here,id+'.json'))));
    assert(bytes('cases/'+id+'.csv').length>100);
    const trackInfo=cuesFrom(row,w.storyboard_stage.storyboard_sheet.shots);
    assert.equal(trackInfo.length,meta.tracks.length);
    for(const [i,t] of meta.tracks.entries()){
      const {vtt,srt,...body}=t;
      assert.deepEqual(body,trackInfo[i]);
      for(const type of ['vtt','srt'])assert.equal(bytes(t[type]).toString('utf8'),renderCaptions(t.cues,type==='vtt'));
      allTracks.push(t);
    }
    for(const a of meta.art){img(a.file,a);art.push(a)}
    assert.equal(meta.thumbs.length,row.count.shots);
    const list=cam.shots.filter(s=>s.id===id);
    assert.equal(list.length,row.count.shots);
    for(const [i,s] of row.timeline.entries()){
      const camera=list[i],thumb=meta.thumbs[i];
      assert.equal(s.id,camera.shot);
      assert.equal(s.number,camera.number);
      assert.equal(s.sha256,camera.first_frame_sha256);
      assert.equal(s.camera_sha256,camera.sha256);
      assert.equal(s.number,i+1);
      assert.equal(s.start,i===0?0:row.timeline[i-1].end);
      assert.equal(s.end,s.start+s.seconds);
      assert(!exclusive.has(s.sha256));
      exclusive.add(s.sha256);
      img(s.file,s);
      img(thumb.file,thumb);
      img(camera.file,camera);
      const base=img(camera.source,{sha256:camera.source_sha256});
      if(camera.method==='crop'){
        const b=camera.crop;
        assert(b.x>=0&&b.y>=0&&b.x+b.width<=base.width&&b.y+b.height<=base.height);
        assert(b.width===camera.width&&b.height===camera.height);
      }else{
        const p=locations.extra.find(x=>x.key===s.camera);
        assert.equal(p.sha256,camera.sha256);
        assert(p.shots.some(q=>q.id===id&&q.number===i+1&&q.shot===s.id));
      }
      if(camera.partial)partial.push(camera);
      if(s.review.mode!=='auto')assert(s.review.note);
      if(s.review.mode==='imagegen'){
        const a=load(s.review.prompt);
        assert.equal(a.case_id,id);assert.equal(a.position,s.number);assert.equal(a.source,'built-in image_gen');
        assert(a.prompt.length>50&&a.reference_images.length);
        assert.equal(a.sha256,s.sha256);
        img(a.image,a);
        for(const ref of a.reference_images){img(ref,{});countRefs++}
        supp.push(a);
      }
      const prior=original.keyframe_stage.results.find(f=>f.shot_id===s.id);
      const exhausted=prior?.status==='failed'&&/no credits remaining/i.test(prior.issue);
      if(exhausted||prior?.status==='blocked'){
        assert.equal(s.review.mode,'imagegen');
        if(exhausted)credits.push({id,number:s.number});
        else exceptions.push({id,number:s.number});
      }
      frames.push(s);
    }
    assert.equal(row.timeline.at(-1).end,v.seconds);
    assert.equal(v.sources,hash(JSON.stringify(row.timeline.map(s=>[s.sha256,s.start,s.end]))));
    const video=bytes(row.preview,v.sha256);
    assert.equal(v.bytes,video.length);
    assert(v.decoded&&!v.audio&&v.maxMeanError<6&&v.frames===24*c.target);
    assert.equal(v.checkedFrames,2*row.count.shots);
    const parsed=probe(join(out,row.preview));
    assert.equal(Number(parsed.format.duration),v.seconds);
    assert.equal(parsed.streams.filter(s=>s.codec_type==='audio').length,0);
    const videos=parsed.streams.filter(s=>s.codec_type==='video');
    assert.equal(videos.length,1);
    const stream=videos[0];
    assert.deepEqual([stream.width,stream.height,stream.codec_name,stream.pix_fmt,stream.avg_frame_rate,Number(stream.nb_frames)],
      [v.width,v.height,'h264','yuv420p','24/1',v.frames]);
    assert.deepEqual(parsed.chapters.map(a=>[+a.start_time,+a.end_time]),row.scenes.map(a=>[a.start,a.end]));
    assert.equal(bench.projects.find(p=>p.id===id&&p.all_ready)?.media,row.count.shots);
    for(const x of read(file(id,'disconnect')).waiting){
      assert.equal(JSON.parse(x.body).status,'sending');
      open.push({id,stage:x.key.split('/')[1]});
      if(id==='03'){
        const shot=row.timeline.find(s=>x.key==='image/keyframe/'+hash(JSON.stringify([s.id,'keyframe-','first_frame'])));
        assert(shot&&!legacy.body.shot_ids.includes(shot.id));
        open.at(-1).number=shot.number;
      }
    }
    const prep=read(file(id,'turn-1')).readiness.can_approve;
    for(const x of row.recovered){assert.equal(x.identical,x.shots);recovered.push({id,scenes:x.scenes,shots:x.shots})}
    for(const d of row.restored??[]){assert(d.identical);drafts.push({id,scene:d.scene,source:d.source,shots:d.shots})}
    for(const use of w.atlas_stage.matched)copies.push({id,location:use.name,manual:use.manual});
    const selection=row.count.selection;
    assert.equal(Object.values(selection).reduce((a,b)=>a+b),row.count.shots);
    const {bytes:videoBytes,frames:encodedFrames,maxMeanError,sha256,width,height,checkedFrames}=v;
    combos.push({id,title:row.title+(row.variant?' · '+row.variant:''),focus:c.focus,ratio:c.ratio,seconds:v.seconds,stages:row.duration,
      scenes:row.count.scenes,actions:row.count.actions,shots:row.count.shots,locations:row.count.views/4,automatic_first_outline:prep,
      dialogue_lines:row.lines.length,selection,partial_cameras:list.filter(s=>s.partial).length,applied_plates:list.filter(s=>s.method==='generated_view').length,
      credits_exhausted:credits.filter(x=>x.id===id).length,
      checks:row.checks,video:{videoBytes,encodedFrames,maxMeanError,sha256,width,height,checkedFrames}});
  }
  assert.equal(cam.unique,new Set(cam.shots.map(s=>s.sha256)).size);
  assert.equal(cam.total,frames.length);assert.equal(cam.partial,partial.length);
  const used=counts(frames,s=>s.review.mode);
  assert.equal(used.imagegen,supp.length);
  assert.equal(used.auto,frames.filter(s=>s.review.mode==='auto'&&s.review.attempts>0).length);
  assert.deepEqual(bench.load.map(s=>s.concurrency),[1,2,4,10]);
  assert(bench.load.every(s=>!s.errors&&s.passed===30));
  assert.equal(copies.filter(s=>s.manual).length,1);
  assert.equal(copies.find(s=>s.manual).id,'08');
  const confirm08=readdirSync(track).filter(f=>f.startsWith('08-before-workflow-')&&f.endsWith('.json'))
    .some(f=>read(join(track,f)).waiting?.items?.some(x=>x.kind==='select_atlas'));
  assert(confirm08);
  const ratios=counts(combos,c=>c.ratio);
  const results={
    scope:'silent_timed_first_frames',started:history[0].at,last_case_published:history.filter(x=>x.step==='export').at(-1).at,
    cases:combos,totals:{cases:combos.length,seconds:sum(combos,c=>c.seconds),scenes:sum(combos,c=>c.scenes),
      actions:sum(combos,c=>c.actions),shots:frames.length,unique_first_frames:exclusive.size,
      shot_seconds:[Math.min(...frames.map(x=>x.seconds)),Math.max(...frames.map(x=>x.seconds))],ratios,
      characters:art.filter(x=>x.kind==='character').length,props:art.filter(x=>x.kind==='prop').length,
      dialogue_lines:sum(combos,c=>c.dialogue_lines),tracks:allTracks.length,
      cues:Object.fromEntries(Object.entries(Object.groupBy(allTracks,t=>t.kind)).map(([k,t])=>[k,sum(t,x=>x.cues.length)])),
      selection:used,auto_by_attempts:counts(frames.filter(s=>s.review.mode==='auto'),s=>s.review.attempts),
      imagegen_refs:countRefs,first_turn_ready:combos.filter(c=>c.automatic_first_outline).length},
    scenes:{total:library.total,views:library.standard,plates:library.plates,extra_options:library.variants,
      applied_plate_shots:library.applied_shots,locations:status,bindings:copies,published_views:copies.length*4,paused_08:confirm08},
    camera:{records:cam.total,distinct:cam.unique,cropped:cam.crops,generated:cam.generated,partial:cam.partial,
      partial_by_location:counts(partial,s=>s.location),partial_by_direction:counts(partial,s=>s.location+' / '+s.view)},
    previews:{codec:'h264',fps:24,pixel_format:'yuv420p',audio:false,seedance_submissions:0,fully_decoded:combos.length,
      encoded_frames:sum(combos,c=>c.video.encodedFrames),bytes:sum(combos,c=>c.video.videoBytes),
      boundaries_checked:sum(combos,c=>c.video.checkedFrames),worst_mean_abs_error:Math.max(...combos.map(c=>c.video.maxMeanError))},
    workbench:{at:bench.at,media:sum(bench.projects,p=>p.media),bytes:sum(bench.projects,p=>p.bytes),load:bench.load,
      requests:sum(bench.load,p=>p.passed+p.errors),errors:sum(bench.load,p=>p.errors)},
    disruption:{unconfirmed:open,by_stage:counts(open,s=>s.stage),case_03_explicit_new_shots:legacy.body.shot_ids.length,
      legacy_http400:badValue,legacy_blocked:legacy.frames.filter(f=>f.status==='blocked').length,
      observed_rate_limited_distinct_shots:rate.size,credits_exhausted:credits,blocked_at_handoff:exceptions,billable_total:null,
      restored_drafts:drafts,prior_rechecks:recovered},
    regression:{initial:setProof('initial'),final:setProof('final')}
  };
  const raw=JSON.stringify(results,null,2)+'\n';
  assert(!/[A-Z]:\\\\|Bearer |sk-[a-zA-Z0-9]{16}|https?:\/\/|req_[a-z0-9]{16,}/.test(raw));
  writeFileSync(join(out,'audit.json'),raw);
  console.log(results.totals,results.previews,results.disruption.by_stage,rate.size,credits.length);
  return results;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))await audit();
