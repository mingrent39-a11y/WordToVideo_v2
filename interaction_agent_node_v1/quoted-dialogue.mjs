import {ensure} from './contracts.mjs';

// Chat is not an uploaded dialogue source. For an explicitly closed set of
// verbatim lines the V3 contract can enforce the text, order and total through
// slots without fabricating line_ids or changing an existing source.
export function alignQuotedDialogue(draft,user) {
  const {brief,outline,locked_dialogue}=draft;
  if (locked_dialogue.length) return;
  const speech=[];
  const narration=user.replace(/「([^「」\n]+)」|“([^“”\n]+)”|"([^"\n]+)"/gu,(match,a,b,c,offset)=>{
    const clause=user.slice(Math.max(0,offset-140),offset).split(/[，,。！!？?；;」”"\n]/u).at(-1).trim();
    // A name following 问 is the listener. Do not infer the speaker from
    // proximity, the subject of an earlier action, or a pronoun.
    const tagText=clause.replace(/[:：]\s*$/u,'').trim();
    const listeners=outline.characters.filter(row=>tagText.endsWith('问'+row.name) || tagText.endsWith('对'+row.name+'说'));
    if ((/(?:说道?|问道?|回答|答道|喊道?)$/u.test(tagText) || listeners.length) &&
        !/不(?:要|许|能)?(?:说|问)|别(?:说|问)|如果|假如|例如|举例|假设/.test(tagText)) {
      const speakers=outline.characters.filter(row=>{
        if (!clause.startsWith(row.name)) return false;
        const tag=clause.slice(row.name.length).trim();
        return /^(?:笑着|轻声|低声|大声|小声|高兴地|平静地|突然|接着|又)?(?:说道?|问道?|回答|答道|喊道?)\s*[:：]?\s*$/u.test(tag) ||
          outline.characters.some(other=>other!==row && ['问'+other.name,'对'+other.name+'说'].includes(tag.replace(/[:：]$/u,'')));
      });
      speech.push({text:a??b??c,speaker:speakers.length===1?speakers[0].id:null,
        listener:listeners.length===1?listeners[0]:null});
    }
    return '…';
  });
  if (!speech.length || /如果|假如|比如|举例|假设|可以改写|不用逐字|无需逐字|不必逐字/.test(narration)) return;
  const closed=/(?:不加|不增加|不新增|不要|无|没有)[^，。；！？\n]{0,20}其他(?:台词|对白)|只保留(?:以上|这)[一二三四五六七八九十两\d]+句/.test(narration);
  if (!closed || !/逐字保留|原话|原句|原文|只保留(?:以上|这)[一二三四五六七八九十两\d]+句/.test(narration)) return;
  const slots=outline.story_beats.flatMap(b=>b.dialogue_slots??[]);
  // If other dialogue may have been quoted without a speech verb, retain
  // normal readiness checks. Never guess the missing roles or drop a line.
  const declared=narration.match(/([一二三四五六七八九十两\d]+)句(?:中文|英文|对白|台词|原话|原句)/u)?.[1];
  if (!declared) return;
  const count=declared==='两'?2:/^\d+$/u.test(declared)?Number(declared):'〇一二三四五六七八九十'.indexOf(declared);
  if (count!==speech.length) return;
  ensure(brief.dialogue_mode!=='none','用户已指定逐字保留的对白，不能把本片设为无对白');
  ensure(slots.length===count,'请把用户要求逐字保留的 '+count+' 句对白按顺序逐句填入 dialogue_slots，不要遗漏或增加台词');
  for (const [i,line] of speech.entries()) {
    const slot=slots[i];
    ensure(slot.text===line.text,'第 '+(i+1)+' 句指定对白缺失或与用户原话不符，请保留原文和标点并按顺序安排');
    if (line.speaker) slot.speaker_id=line.speaker;
    if (line.listener) ensure(slot.speaker_id!==line.listener.id,'第 '+(i+1)+' 句中的'+line.listener.name+'是听者，请按用户原文重新核对说话人');
  }
  ensure(brief.dialogue_count==null || brief.dialogue_count===count,'指定原句数量与对白总行数不符');
  brief.dialogue_count=count;
  brief.dialogue_mode='allowed';
}
