// Recognize only a full, isolated cue or a plain display label ending in the
// exact approved wording. Do not remove fragments from narrative or dialogue.
export function withoutCue(script,beat,characters) {
  const cues=[beat?.narration,beat?.subtitle].filter(Boolean);
  if (!cues.length) return;
  const label=/^(?:(?:画面|屏幕)?(?:末段|片尾|结尾|中央|末尾|上|中|最后)?|(?:画面|屏幕))(?:(?:同时|缓缓|逐渐|淡入|渐渐|随即)?(?:出现|显示|显出|浮现|打出|呈现|写出))?(?:片尾字幕|字幕|旁白|解说词|文案|字样)?(?:显示|出现|写着|为|是|浮现)?\s*[：:]?\s*$/;
  let body=script;
  for (const cue of cues) {
    const idx=body.lastIndexOf(cue);
    if (idx<0 || !/^[」”』"】]?[。.!！?？]?\s*$/.test(body.slice(idx+cue.length))) continue;
    const left=body.slice(0,idx).replace(/[「“『"【]$/,'').trimEnd();
    const start=Math.max(...['。','！','？','\n'].map(c=>left.lastIndexOf(c)))+1;
    const prefix=left.slice(start).trim();
    const line=body.slice(body.lastIndexOf('\n',idx)+1,idx);
    if (characters.some(c=>line.trimStart().startsWith(c.name+': '))) continue;
    if (!label.test(prefix)) {
      // An action can precede a labelled cue in the same sentence. Keep the
      // action intact and turn only its separating comma into a full stop.
      const pos=Math.max(...['，',',','；',';'].map(c=>left.lastIndexOf(c)));
      const tail=left.slice(pos+1).trim();
      if (pos<=start || !/字幕|旁白|解说词|文案|字样/.test(tail) || !label.test(tail)) continue;
      body=left.slice(0,pos).trimEnd()+'。';
      continue;
    }
    // A bare cue in an action sentence is not the same as a standalone line.
    if (!prefix && body.slice(0,idx).split('\n').at(-1).trim()) continue;
    body=body.slice(0,start).trimEnd();
  }
  const lines=body.split(/\r?\n/);
  const keep=lines.filter(line=>!cues.includes(line.trim()) || characters.some(c=>line.startsWith(c.name+': ')));
  if (lines.length!==keep.length) body=keep.join('\n');
  if (body.trim() && body!==script) return body;
}

// A visible, registered name after a sentence boundary can be a dialogue line
// with its newline missing. Never guess at quotations, unknown names, embedded
// colons, or text that is already part of an approved line.
export function checkDialogueBreaks(input,scenes) {
  const cast=input.characters.filter(c=>c.visibility==='on_screen');
  if (!cast.length) return;
  const spoken=line=>cast.find(c=>line.startsWith(c.name+': '));
  const locked=new Set(input.locked_dialogue.map(r=>cast.find(c=>c.id===r.speaker)?.name+': '+r.text));
  const candidates=new Map();
  for (const [key,{script,beat_id}] of Object.entries(scenes)) {
    const beat=input.story_beats.find(b=>b.id===beat_id);
    if (!beat) continue;
    const next=script.replace(/[^\r\n]+/g,line=>{
      const actor=spoken(line);
      if (locked.has(line) || (actor && beat.dialogue_slots?.some(s=>s.speaker_id===actor.id && s.text===line.slice(actor.name.length+2)))) return line;
      return line.replace(/[。！？](?=\S)/g,(stop,pos)=>spoken(line.slice(pos+1))?stop+'\n':stop);
    });
    if (script!==next) candidates.set(key,next);
  }
  if (!candidates.size) return;
  const keys=[...candidates.keys()];
  const failure=Error(keys.join('、')+' 请将对白独立成行，不得夹在叙述中');
  failure.scene_ids=keys;
  // Only reformat when the exact result is authorized by the per-beat plan.
  for (const id of new Set(keys.map(k=>scenes[k].beat_id))) {
    const slots=input.story_beats.find(b=>b.id===id)?.dialogue_slots;
    const lines=Object.entries(scenes).filter(([,s])=>s.beat_id===id)
      .flatMap(([k,s])=>(candidates.get(k)??s.script).split(/\r?\n/)).filter(spoken);
    if (!slots?.length || lines.length!==slots.length || lines.some((l,i)=>{
      const actor=spoken(l),s=slots[i],text=l.slice(actor.name.length+2);
      return s.speaker_id!==actor.id || !text.trim() || (s.text!=null ? s.text!==text : /[。！？.!?]\s*[^。！？.!?\s]/.test(text)) || /[:：]/.test(text);
    })) throw failure;
  }
  failure.dialogue_breaks=keys.map(scene_id=>({scene_id,script:candidates.get(scene_id)}));
  throw failure;
}
