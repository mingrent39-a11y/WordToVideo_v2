import {isSilent,productionSize,ratioUnits} from '../shared/creative-fields.mjs';

// Effective settings must be identical in preview, submission, recovery and cache checks.
// Never mutate shared runtime options or return credentials in a review.
export function productionVideoConfig(config,packet) {
  if(packet?.schema_version!==3)return config;
  const ratio=packet.production_settings?.aspect_ratio;
  const silent=isSilent(packet);
  if(!ratio && !silent)return config;
  if(ratio)ratioUnits(ratio);
  return {...config,...(silent && {generate_audio:false}),...(ratio && {ratio}),
    ...(ratio && config?.transcode_delivery && {
      delivery_pixel_resolution:productionSize(config.delivery_pixel_resolution??'1920x1080',ratio)
    })};
}

const seconds=v=>Math.round(v*1000)/1000;
const valid=v=>Number.isFinite(v) && v>0;

// Calculate each beat once, in scene order. An unbound or partially missing beat
// has no reliable time range. A caption is not a line of dialogue or a drawn prop.
export function productionReview(stage,sheet,plan,config,{measured=false}={}) {
  const packet=stage?.script_input;
  if(packet?.schema_version!==3)return;
  const shots=sheet?.shots??[];
  const byId=new Map((plan?.shots??[]).map(e=>[e.shot_id,e]));
  const warnings=[],overrides=[],totals=new Map();
  const target=packet.timing?.target_duration_sec;
  let total=0,complete=shots.length>0;
  for(const shot of shots) {
    const id=shot.shot_id, entry=byId.get(id);
    const d=entry?.duration_seconds;
    if(!valid(d) || entry.blocked)complete=false;
    else {
      total+=d;
      totals.set(shot.scene_id,(totals.get(shot.scene_id)??0)+d);
    }
    if(!measured && entry) {
      const fields=[];
      if(entry.prompt_source==='override')fields.push('提示词');
      if(entry.duration_source==='override')fields.push('时长');
      if(entry.mode_source==='override')fields.push('转场');
      if(fields.length)overrides.push({shot_id:id,fields});
      const original=shot.video_spec?.duration_sec??shot.duration_seconds;
      if(valid(d) && valid(original) && original!==d)
        warnings.push(id+' 的分镜为 '+original+' 秒，视频请求为 '+d+' 秒。');
    }
  }
  if(overrides.length)warnings.push('请按定稿复核手工修改的'+overrides.map(o=>o.shot_id+' '+o.fields.join('、')).join('，')+'。');
  const bindings=stage.scene_bindings;
  // A repeated scene after a different scene breaks contiguous cue timing.
  const scenes=shots.map(s=>s.scene_id).filter((id,i,all)=>i===0 || id!==all[i-1]);
  const ids=bindings?.flatMap(b=>b.scene_ids);
  const mapped=bindings?.length===packet.story_beats.length && ids?.length===scenes.length &&
    ids.every((id,i)=>id===scenes[i]) && bindings.every((b,i)=>b.beat_id===packet.story_beats[i].id && b.scene_ids?.length);
  if(!mapped)warnings.push('段落与场次关联缺失或已变化，需复核段落时长及文案归属。');
  if(!complete)warnings.push('全片镜头尚未齐备，暂不能核准总时长和文案起止时间。');
  const timing=measured?'实测':'预计';
  if(complete && target && seconds(total)!==target)warnings.push('全片目标 '+target+' 秒，'+timing+' '+seconds(total)+' 秒。');
  let start=0;
  const beats=packet.story_beats.map((b,i)=>{
    const scene_ids=mapped?bindings[i].scene_ids:[];
    const row={beat_id:b.id,scene_ids,...(b.duration_sec && {target_sec:b.duration_sec}),
      ...(b.narration && {narration:b.narration}),...(b.subtitle && {subtitle:b.subtitle})};
    if(mapped && complete) {
      const duration=scene_ids.reduce((sum,id)=>sum+totals.get(id),0);
      Object.assign(row,{start_sec:seconds(start),end_sec:seconds(start+duration),duration_sec:seconds(duration)});
      if(b.duration_sec && b.duration_sec!==row.duration_sec)
        warnings.push('第 '+(i+1)+' 段目标 '+b.duration_sec+' 秒，'+timing+' '+row.duration_sec+' 秒。');
      start+=duration;
    }
    return row;
  });
  if(beats.some(b=>b.subtitle||b.narration))warnings.push('字幕、旁白仅列为分段文案，需另行制作。');
  return {basis:measured?'clips':'requests',complete,mapped,beats,overrides,warnings,
    ...(target && {target_duration_sec:target}),...(complete && {duration_sec:seconds(total)}),
    aspect_ratio:packet.production_settings?.aspect_ratio??config?.ratio??null,
    audio_mode:isSilent(packet)?'silent':'auto',generate_audio:config?.generate_audio??null};
}
