import {isSilent} from '../shared/creative-fields.mjs';

// The reviewed beat → scene relation is authoritative. Do not infer it from
// array positions, names, script text or the order of storyboard shots.
export function sceneBindings(packet,master,review,saved) {
  if(packet?.schema_version!==3)return;
  const keys=Object.keys(master).filter(k=>/^scene_\d+$/.test(k)).sort((a,b)=>Number(a.slice(6))-Number(b.slice(6)));
  const rows=review?.beats?.map(({id,scene_ids})=>({beat_id:id,scene_ids}))??saved;
  if(!rows)return;
  const ids=rows.flatMap(row=>row.scene_ids);
  if(rows.length!==packet.story_beats.length || rows.some((row,i)=>row.beat_id!==packet.story_beats[i].id ||
      !Array.isArray(row.scene_ids) || !row.scene_ids.length) ||
      ids.length!==keys.length || ids.some((id,i)=>id!==keys[i]))return;
  return structuredClone(rows);
}

function relevantRule(rule,beat,body) {
  if(rule.beat_id && rule.beat_id!==beat?.id)return false;
  // Captions and narration are separate tracks, not directions to draw or
  // repeat text in every scene. Forward a scripted text cue only where spoken/shown.
  if(rule.required_text && !body.includes(rule.required_text))return false;
  return true;
}

// Older screenplays sometimes embedded an approved caption or narration verbatim.
// Remove only a labelled cue or a complete standalone cue from the action copy.
// Never edit the master, a speaker line, or a phrase inside a visual description.
export function visualScript(script,beat) {
  if(!beat?.subtitle && !beat?.narration)return script;
  const cues=[beat.subtitle,beat.narration].filter(Boolean);
  const stripped=script.split('\n').map(line=>{
    if(/^\[D\d+\]/.test(line))return line;
    if(cues.includes(line.trim()))return '';
    for(const cue of cues) {
      const pos=line.indexOf(cue);
      if(pos<0)continue;
      const leading=line.slice(0,pos);
      const prefix=leading.match(/[，,；;]?(?:出现|显示|叠加|打出)?(?:字幕|旁白)(?:为|说|响起)?[：:]?\s*[「“"]?$/u);
      if(!prefix)continue;
      line=leading.slice(0,prefix.index)+line.slice(pos+cue.length).replace(/^[」”"]?/, '');
    }
    return line;
  }).filter(line=>line.trim()).join('\n').trim();
  return stripped || '保持当前画面。';
}

export function actionView(job,context,packet) {
  const id=job.sceneKey,scene=job.input[id];
  const beat=packet.story_beats.find(b=>b.id===context.beat_id);
  return {...job.input,[id]:{...scene,script:visualScript(scene.script,beat)},scene_context:structuredClone(context)};
}

export function sceneContexts(packet,master,bindings) {
  if(packet?.schema_version!==3)return;
  const {format,goal,audience,tone}=packet.creative_brief;
  const common={format,goal,audience,tone,dialogue_mode:packet.dialogue_policy.mode,
    ...(packet.production_settings??{}),...(isSilent(packet) && {audio_mode:'silent'})};
  const active=Object.fromEntries(Object.entries(common).filter(([,v])=>v!=null));
  const rules=packet.constraints??[];
  const result={};
  const rows=bindings??[{scene_ids:Object.keys(master).filter(k=>/^scene_\d+$/.test(k))}];
  const ordered=rows.flatMap(row=>row.scene_ids);
  // Determine the reveal's actual scene within a multi-scene beat. Prior scenes
  // must conceal it even when a prop reference sheet contains the answer.
  const reveals=[];
  if(bindings)for(const [i,row] of rows.entries()) {
    const b=packet.story_beats[i];
    for(const term of b.reveal_terms??[]) {
      const key=row.scene_ids.find(id=>visualScript(master[id].script,b).includes(term));
      // A term reserved for an external caption or narration never authorizes
      // a visual reveal. Keep it hidden through the end of that beat.
      if(key)reveals.push({term,at:ordered.indexOf(key)});
      else reveals.push({term,at:ordered.indexOf(row.scene_ids.at(-1))+0.5});
    }
  }
  for(const [i,row] of rows.entries()) {
    const beat=bindings?packet.story_beats[i]:null;
    for(const [j,id] of row.scene_ids.entries()) {
      const body=visualScript(master[id].script,beat);
      const scene={...active,scene_id:id};
      if(beat) {
        Object.assign(scene,{beat_id:beat.id,beat_index:i+1,scene_in_beat:j+1,scenes_in_beat:row.scene_ids.length});
        if(beat.purpose)scene.purpose=beat.purpose;
        if(beat.entity_ids?.length)scene.entity_ids=beat.entity_ids;
        const order=beat.action_order?.filter(phrase=>body.includes(phrase));
        if(order?.length)scene.action_order=order;
        if(beat.forbidden_terms?.length)scene.forbidden_terms=beat.forbidden_terms;
        const index=ordered.indexOf(id);
        const hide=reveals.filter(r=>r.at>index).map(r=>r.term);
        const show=reveals.filter(r=>r.at===index).map(r=>r.term);
        if(hide.length)scene.conceal_terms=hide;
        if(show.length) {
          scene.reveal_terms=show;
          if(beat.reveal_after && body.includes(beat.reveal_after))scene.reveal_after=beat.reveal_after;
        }
        if(beat.narration||beat.subtitle)scene.external_cues={
          narration:!!beat.narration,subtitle:!!beat.subtitle,scope:'beat'
        };
      }
      // A structural manual edit may invalidate the mapping. Keep global
      // constraints only and expose the missing binding to the workbench.
      scene.constraints=rules.filter(rule=>relevantRule(rule,beat,body));
      result[id]=structuredClone(scene);
    }
  }
  return result;
}
