import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual as equal} from 'node:util';
import {existsSync,readFileSync,readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {read,here,currentBench,sourceBench,track,cases,project,file} from './run.mjs';

export const out=resolve(here,'../../../outputs/long26');
export const atlas=read(join(out,'atlas','manifest.json'));
export const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
export const stateFor=id=>read(join(currentBench(id),project(id,currentBench(id)),'workspace_state.json'));
const sum=(arr,fn)=>arr.reduce((n,x)=>n+fn(x),0);
const sequences={'05':[0,0,0,1,1,1,0],'06':[0,1,0,1,0,1,0,1,0,1],'09':[0,1,2,3,4,5,1,3,5,0]};

export function checkStory(c,w){
  const {id,places,ratio,beats,each,target}=c;
  const spec=w.script_stage.script_input, scenes=w.script_stage.script.scenes;
  const issues=[], checks={};
  function check(key,pass,note) {
    if(!pass)issues.push(note);
    checks[key]=!!pass;
  }
  const expected=sequences[id]?.map(i=>places[i])??Array(beats).fill(places[0]);
  const sequence=scenes.map(x=>x.location.name);
  const body=w.action_stage.action_results;
  const mats=w.atlas_stage.matched;
  check('timing',spec.timing.mode==='exact'&&spec.timing.target_duration_sec===target&&spec.story_beats.length===beats&&
    spec.story_beats.every(x=>x.duration_sec===each)&&each*beats===target&&target>=300&&target<=600,'大纲时长不符');
  check('format',spec.production_settings.aspect_ratio===ratio&&spec.visual_style.style_id===c.style,'画幅或风格不符');
  check('script',scenes.length===beats&&scenes.every((s,i)=>s.estimated_duration_sec===each&&
    equal(w.script_stage.scene_bindings[i],{beat_id:spec.story_beats[i].id,scene_ids:[s.id]})),'段落和剧本场次未对齐');
  check('locations',equal(sequence,expected)&&equal(w.script_stage.scene_plan.map(s=>s.location.name),expected),'场景顺序偏离预设');
  check('atlas',w.atlas_stage.all_ready&&equal(mats.map(m=>m.name).sort(),[...places].sort())&&
    mats.every(m=>m.requested_style===c.style&&m.atlas_id===atlas.find(p=>p.name===m.name)?.atlas_id)
    &&scenes.every(s=>mats.some(m=>m.location_id===s.location_id&&m.name===s.location.name)),'图集名称、风格、位置或版本不匹配');
  check('action',w.action_stage.all_ready&&body.length===beats&&body.every((a,i)=>a.status==='ready'&&a.scene_id===scenes[i].id&&
    a.action_sequence.every(x=>x.duration_sec>0)&&sum(a.action_sequence,x=>x.duration_sec)===each),'动作时长或顺序错误');
  const lines=body.map(a=>a.action_sequence.flatMap(act=>act.dialogues??[]).map(d=>d.speaker+': '+d.line));
  const scriptLines=scenes.map(s=>s.script.split(/\r?\n/).filter(x=>/^[^\s:：]{1,15}[:：] /.test(x)));
  check('scriptToAction',equal(lines,scriptLines),'剧本与动作中的说话人、台词或顺序不一致');
  if(id==='02'){
    const source=read(join(here,id+'.json')).sources[0].text.split(/\r?\n/);
    const locked=spec.locked_dialogue.map(d=>spec.characters.find(p=>p.id===d.speaker)?.name+': '+d.text);
    check('locked',source.length===16&&source[0]===source[8]&&equal(locked,source)&&equal(lines.flat(),source)&&
      equal(spec.story_beats.flatMap(b=>b.line_ids),spec.locked_dialogue.map(d=>d.id)),'16 句英文与源文逐字核验失败');
  }
  if(id==='03')check('silent',!spec.characters.length&&!lines.flat().length&&spec.production_settings.audio_mode==='silent','静音片带入人物或对白');
  if(id==='04')check('captions',spec.story_beats.every(b=>b.narration&&b.subtitle&&Array.from(b.subtitle).length<=8),'旁白或字幕排期不合规');
  if(id==='01'||id==='10'){
    const props=spec.props.map(x=>x.name).join(' ');
    const other=id==='01'?/蓝色?圆筒|银色?贝壳/:/红色?圆筒|金色?海星/;
    const own=id==='01'?['红色圆筒','金色海星']:['蓝色圆筒','银色贝壳'];
    check('props',own.every(word=>props.includes(word))&&!other.test(props+scenes.map(s=>s.script).join(' ')),'同名项目的道具串用');
  }
  const board=w.storyboard_stage;
  const shots=board?.all_ready?board.storyboard_sheet.shots:[];
  const result={id,title:c.title,variant:c.variant,ratio,target,style:c.style,sequence,checks,issues,lines:lines.flat(),
    duration:{outline:sum(spec.story_beats,b=>b.duration_sec),script:sum(scenes,s=>s.estimated_duration_sec),
      actions:sum(body,a=>sum(a.action_sequence,x=>x.duration_sec)),shots:sum(shots,s=>s.duration_seconds)},
    count:{beats:spec.story_beats.length,scenes:scenes.length,actions:sum(body,a=>a.action_sequence.length),shots:shots.length},
    scenes:spec.story_beats.map((b,i)=>({id:scenes[i]?.id,start:i*each,end:(i+1)*each,location:sequence[i],
      summary:b.summary,subtitle:b.subtitle||undefined,narration:b.narration||undefined,dialogue:lines[i]}))};
  if(!shots.length)return result;
  check('shotOrder',new Set(shots.map(x=>x.shot_id)).size===shots.length&&shots.every((s,i)=>s.global_index===i+1)
    &&equal([...new Set(shots.map(x=>x.scene_id))],scenes.map(x=>x.id)),'重号或漏场，或镜号顺序错误');
  check('shotTiming',shots.every(s=>s.duration_seconds>0&&s.duration_seconds<=15&&s.duration_seconds===s.video_spec?.duration_sec&&
    s.aspect_ratio===ratio&&s.action_sequence[0]?.start_seconds===0&&s.action_sequence.at(-1)?.end_seconds===s.duration_seconds&&s.action_sequence.every((a,i,arr)=>
    a.end_seconds>a.start_seconds&&(!i||arr[i-1].end_seconds===a.start_seconds)))&&result.duration.shots===target,'分镜时长、动作时间轴、画幅或视频规格不符');
  check('views',shots.every(s=>s.location.id===s.opening_camera?.location_id&&s.location.name===scenes.find(x=>x.id===s.scene_id)?.location.name&&
    ['front','back','left','right'].some(dir=>s.opening_camera?.reference_view_id===s.location.id+'-'+dir)),'机位没有对应到本场景的四视图');
  const coverage=[],dialogue=[],timeline=[];
  let t=0;
  for(const [i,sc] of scenes.entries()){
    const acts=body[i].action_sequence;
    const group=shots.filter(s=>s.scene_id===sc.id);
    const indices=group.flatMap(s=>s.source_action_indices);
    const complete=equal(indices,acts.map((_,index)=>index+1))&&sum(group,s=>s.duration_seconds)===each;
    if(!complete)coverage.push(sc.id);
    result.scenes[i].shots=group.length;
    for(const s of group){
      const src=s.source_action_indices.map(idx=>acts[idx-1]);
      const video=s.video_spec?.action_sequence??[];
      if(src.length!==s.action_sequence.length||video.length!==src.length||src.some((a,j)=>
        a?.duration_sec!==s.action_sequence[j].end_seconds-s.action_sequence[j].start_seconds||
        a?.action_id!==video[j]?.action_id||video[j]?.start_sec!==s.action_sequence[j].start_seconds||
        video[j]?.end_sec!==s.action_sequence[j].end_seconds))coverage.push(s.shot_id);
      if(src.some((a,j)=>!equal(a?.dialogues??[],video[j]?.dialogues??[])))dialogue.push(s.shot_id);
      const quotes=[];
      for(const [j,a] of src.entries())for(const d of a?.dialogues??[]){
        const text=s.action_sequence[j]?.action??'';
        if(!text.includes(d.line))dialogue.push(s.shot_id+' '+d.id);
        quotes.push(d.speaker+': '+d.line);
      }
      timeline.push({id:s.shot_id,scene:s.scene_id,number:s.global_index,location:s.location.name,view:s.opening_camera.reference_view_id.split('-').at(-1),
        size:s.opening_camera.shot_size,start:t,end:t+=s.duration_seconds,seconds:s.duration_seconds,
        opening:s.first_frame?.content,action:src.map(a=>a?.action).join(' '),dialogue:quotes});
    }
  }
  check('coverage',!coverage.length,'动作可能漏用、重复、乱序或时长变化 '+coverage.join('、'));
  check('dialogue',!dialogue.length,'分镜动作与源台词不一致 '+dialogue.join('、'));
  if(id==='03')check('noActors',shots.every(s=>!s.first_frame?.characters?.length&&!s.video_spec?.characters?.length),'静音空景分镜出现演员');
  if(id==='01'||id==='10'){
    const other=id==='01'?/蓝色?圆筒|银色?贝壳/:/红色?圆筒|金色?海星/;
    check('shotProps',shots.every(s=>!other.test(JSON.stringify([s.first_frame,s.action_sequence]))),'另一版本的道具出现在分镜中');
  }
  result.timeline=timeline;
  return result;
}

export function comparePublished(row,w,root=currentBench(row.id)){
  const dir=join(root,project(row.id,root));
  const files=[];
  for(const m of w.atlas_stage.matched){
    const place=atlas.find(p=>p.atlas_id===m.atlas_id);
    if(!place)continue;
    for(const f of place.files){
      const path=join(dir,'01_scene_atlas/current',m.location_id,f.image);
      files.push(existsSync(path)&&hash(readFileSync(path))===f.sha256);
    }
  }
  row.count.views=files.filter(Boolean).length;
  row.checks.published=files.length===w.atlas_stage.matched.length*4&&files.every(Boolean);
  if(!row.checks.published)row.issues.push('发布到项目的场景图片与图集文件不同');
  if(!row.timeline)return;
  const prior=readdirSync(track).filter(f=>f.startsWith(row.id+'-before-job-storyboard-')&&f.endsWith('.json'));
  row.recovered=[];
  if(existsSync(file(row.id,'offline'))){
    const saved=read(file(row.id,'offline'));
    if(saved.node==='storyboard'||saved.saved?.[0]?.shots){
      const branches=readdirSync(track).filter(name=>name.startsWith('branch-'+row.id+'-'))
        .map(name=>join(track,name,saved.sid,'workspace_state.json')).filter(p=>existsSync(p))
        .map(p=>read(p).storyboard_stage.storyboard_results);
      row.restored=saved.saved.map(record=>{
        const scene=w.storyboard_stage.storyboard_results.find(s=>s.scene_id===record.scene);
        const source=branches.flatMap(items=>items).find(s=>s.scene_id===record.scene&&s.shots&&hash(JSON.stringify(s.shots))===record.sha256);
        return {scene:record.scene,source:record.source,shots:record.shots,
          sameEncoding:!!scene&&hash(JSON.stringify(scene.shots))===record.sha256,
          identical:!!scene&&!!source&&record.shots===scene.shots.length&&equal(source.shots,scene.shots)};
      });
      row.checks.drafts=row.restored.every(r=>r.identical);
      if(!row.checks.drafts)row.issues.push('离线分镜与最终分镜不一致');
    }
  }
  if(!prior.length)return;
  const dbs=[...new Set([sourceBench,currentBench(row.id)])].map(b=>join(b,project(row.id,b),'checkpoints.sqlite'))
    .filter(p=>existsSync(p)).map(p=>new DatabaseSync(p,{readOnly:true,timeout:3000}));
  try{
    for(const file of prior){
      const rec=read(join(track,file));
      if(!rec.ready?.length)continue;
      const prev={job:rec.latest_job.job_id,scenes:rec.ready.length,found:0,shots:0,identical:0};
      for(const {key} of rec.ready){
        const body=dbs.map(db=>db.prepare('SELECT body FROM stage_results WHERE thread=? AND key=?').get('job/'+rec.latest_job.checkpoint_id,key)?.body).find(Boolean);
        const b=body&&JSON.parse(body),current=w.storyboard_stage.storyboard_results.find(s=>s.scene_id===b?.scene_id);
        if(b){prev.found++;prev.shots+=b.shots.length;if(equal(b.shots,current?.shots))prev.identical+=b.shots.length}
      }
      row.recovered.push(prev);
    }
  } finally {for(const db of dbs)db.close()}
  row.checks.recovery=row.recovered.every(r=>r.found===r.scenes&&r.shots>0&&r.identical===r.shots);
  if(!row.checks.recovery)row.issues.push('恢复前后部分分镜有变化');
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  for(const c of cases){
    const w=stateFor(c.id),r=checkStory(c,w);
    comparePublished(r,w);
    console.log(c.id, Object.values(r.duration).join('/'),r.count.shots,'镜',r.count.views,'图',r.lines.length,'句',r.recovered?.map(g=>g.identical+'/'+g.shots).join(' ')||'',r.issues.join(' / ')||(r.timeline?'OK':'分镜未完成'));
    if(r.issues.length)process.exitCode=1;
  }
}
