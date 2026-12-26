// Shared by the outline author, screenwriter, reviewers, scene editor and storyboard.
export const incidentalCastRule='仅为完成本段明确动作的无名群体、职务或局部，可沿用原有称谓和可见范围，无须虚构独立角色。只写局部时保留局部，不补身份、正脸、台词或额外行动。不凭空添加群演或替身。';
export const castRules = [
  '人物出镜规则（适用每一段）',
  '全片 characters 的 on_screen 是可用角色范围。mentioned_only 只可按约定提及，不能现身、发声、发言或以局部、倒影、回忆等方式出镜。始终遵守用户更严格的限制。',
  'entity_ids 表示关联，不强制每个关联人物出镜。核对本段 summary、关联人物、锁定台词和 dialogue_slots。已登记人物只有本段有依据时才能行动或发言。不得因同属一方、服装相似或上段出场，就把无名动作指派给跨段角色。仅提及姓名不等于出镜。',
  '新大纲应登记有独立身份、需要持续辨认或发言的人物，并在有关段落引用其 ID。'+incidentalCastRule
].join('\n');

// Match the longest registered name at each position (e.g. 王老师 vs 老师).
// English name fragments in other words do not count.
export function castMentions(characters) {
  const names=new Map(characters.map(c=>[c.name.toLowerCase(),c]));
  const terms=[...names.keys()].sort((a,b)=>b.length-a.length).map(name=>{
    const escaped=name.replace(/[.*+?^$()|[\]{}\\]/g,'\\$&');
    return /[a-z]/.test(name)?'(?<![a-z])'+escaped+'(?![a-z])':escaped;
  });
  if (!terms.length) return ()=>[];
  const re=new RegExp(terms.join('|'),'gi');
  return text=>Array.from(text.matchAll(re),match=>({
    person:names.get(match[0].toLowerCase()),index:match.index
  }));
}

// ID links are references, not instructions to show a face. A speaker or a
// character explicitly named in an older summary can be missing from the links.
// Never infer identity from a partial name, profession, pronoun or costume.
export function beatCast({characters,story_beats,locked_dialogue=[]}) {
  const visible=characters.filter(c=>c.visibility!=='mentioned_only');
  const lines=new Map(locked_dialogue.map(l=>[l.id,l.speaker]));
  const names=new Map(visible.map(c=>[c.name,c.id]));
  const ids=new Set(visible.map(c=>c.id));
  const mentions=castMentions(characters);
  const result=new Map();
  for (const b of story_beats) {
    const linked=(b.entity_ids??[]).filter(id=>ids.has(id));
    const speakers=[...(b.dialogue_slots??[]).map(s=>s.speaker_id),
      ...(b.line_ids??[]).map(id=>lines.get(id))];
    const supported=new Set(linked);
    for (const speaker of speakers) {
      const id=ids.has(speaker)?speaker:names.get(speaker);
      if (id) supported.add(id);
    }
    for (const {person} of mentions(b.summary)) if (ids.has(person.id)) supported.add(person.id);
    result.set(b.id,{linked,supported,missing:[...supported].filter(id=>!linked.includes(id))});
  }
  return result;
}
