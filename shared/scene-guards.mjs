// These checks cover explicit literal requirements, not visual recognition.
// Render locked dialogue in place before checking order, including repeated lines.
const actionText=a=>a.action.replace(/\[(D\d+)\]/g,(_,id)=>a.dialogues?.find(d=>d.id===id)?.line??'');
const bodyOf=actions=>actions.map(actionText).join('\n');
// A mention inside speech, a negation or an intention is not a performed
// action. The script and action validators share the same literal rule.
export function actionPosition(body,phrase,start=0) {
  let pos=body.indexOf(phrase,start);
  while (pos>=0 && /(?:未曾|没有|没能|从未|并未|不曾|拒绝|不肯|不能|不要|未|没|并不|还不|打算|试图|正要|准备)(?:再|立即|真的|去)?$/.test(body.slice(Math.max(0,pos-8),pos))) {
    pos=body.indexOf(phrase,pos+1);
  }
  return pos;
}
function checkHidden(text,terms,where) {
  for(const term of terms)if(text.includes(term))throw Error(where+'提前出现或包含禁用内容「'+term+'」，请只描述当前允许出现的状态');
}
export function verifyActionContext(context,actions) {
  if(!context)return;
  const body=bodyOf(actions);
  const narration=actions.map(a=>a.action.replace(/\[D\d+\]/g,' ')).join('\n');
  checkHidden(body,[...(context.conceal_terms??[]),...(context.forbidden_terms??[])],'动作');
  let cursor=0;
  for(const phrase of context.action_order??[]){
    const at=actionPosition(narration,phrase,cursor);
    if(at<0)throw Error('动作遗漏或顺序错误，请在实际动作中按原文保留「'+phrase+'」，仅在对白中提及或写成未执行的动作无效');
    cursor=at+phrase.length;
  }
  for(const term of context.reveal_terms??[]) {
    const at=body.indexOf(term);
    if(at<0)throw Error('动作缺少本场应首次出现的「'+term+'」');
    const after=context.reveal_after;
    const position=after && actionPosition(body,after);
    if(after && (position<0 || at<position+after.length))
      throw Error('请先完成「'+after+'」再揭示「'+term+'」');
  }
}

// A locked shot is not the same as a locked camera across the entire work.
// Only an unqualified global instruction can link crops across scene cuts.
export function fixedFraming(context) {
  return context?.constraints?.some(rule=>{
    if (rule.beat_id || rule.required_text || !['style','continuity','content'].includes(rule.kind)) return false;
    const text=rule.text.replace(/\s/g,'');
    if (/为主|尽量|除外|除了|切换|另设|允许|可以|不要固定|不固定|不必|无需/.test(text)) return false;
    return /(?:全程|全片|自始至终|从头到尾)(?:使用|采用|保持)?(?:(?:同一|固定)(?:机位|构图)|固定近景|固定特写|机位(?:固定|不移动|不动|不变))|机位(?:全程|全片|自始至终|从头到尾)(?:固定|不移动|不动|不变)/.test(text)
      && /不变焦|焦距不变|固定焦距|固定近景|固定特写|构图(?:始终)?不变|固定构图|同一构图/.test(text);
  })??false;
}

// Some outlines put visual prohibitions next to the caption plan. Extract
// only complete negative lists of known categories, never dialogue or copy.
const visualText=new Set(['字幕','花字','数字','品牌字样','品牌标识','文字','文字标识','屏幕文字','屏幕文字叠加','印字','logo']);
export function frameTextExclusions(context) {
  const excluded=new Set();
  for(const rule of context?.constraints??[]){
    if(rule.kind!=='text' || rule.required_text || /[“”「」"]|除外|例外|允许|可以|如果|但|除了/.test(rule.text))continue;
    for(const clause of rule.text.split(/[，,。；;]/u)){
      const list=clause.replace(/\s/g,'').match(/^(?:全片|全程|画面中)?(?:不出现|不得出现|禁止出现|不显示|不加|无)(.+)$/u)?.[1];
      if(!list)continue;
      const terms=list.toLowerCase().split(/[、或和]/u).map(s=>s.replace(/^任何/u,''));
      if(terms.every(term=>visualText.has(term)))for(const term of terms)excluded.add(term);
    }
  }
  return [...excluded];
}

export function renderFrameConstraints(shot) {
  const rules=[];
  if(shot.fixed_framing)rules.push('全片同一固定机位与焦距，严格沿用底图的构图、背景位置和比例，不重新裁切或变焦。');
  if(shot.frame_text_exclusions?.length)rules.push('画面中不出现'+shot.frame_text_exclusions.join('、')+'。');
  if(!rules.length)return shot.frame_constraints;
  return {conceal_terms:shot.frame_constraints?.conceal_terms??[],rules:[...(shot.frame_constraints?.rules??[]),...rules]};
}

function frameRule(rule) {
  if(rule.required_text)return false;
  if(['visibility','continuity'].includes(rule.kind))return true;
  // Legacy outlines and preserved user quotes can lack a visual category.
  // Keep short exclusions like “也不要照片” all the way to the image prompt,
  // without passing copy, sound settings or hypothetical prose to the renderer.
  if(rule.kind && rule.kind!=='content')return false;
  return /^(?:请|我|我们|也|还|同时|全片|画面中)*(?:不要|不想用|不想要|不出现|禁止|禁用|不准|不得出现|别用)[\p{Script=Han}a-zA-Z0-9]{1,24}[。！!]?$/u.test(rule.text) &&
    !/声音|音乐|音效|音轨|配乐|旁白|台词|对白|字幕|对话|节奏|时长|语速/.test(rule.text);
}

// The first frame depicts the start of a shot. A reveal performed by its very
// first action is still in the future. Never pass subtitle or narration text.
export function frameConstraints(context,earlier=[]) {
  if(!context)return;
  const hidden=new Set([...(context.conceal_terms??[]),...(context.forbidden_terms??[])]);
  if(context.reveal_after) {
    const past=bodyOf(earlier);
    for(const term of context.reveal_terms??[])if(!past.includes(term))hidden.add(term);
  }
  const rules=(context.constraints??[]).filter(frameRule).map(c=>c.text);
  if(hidden.size || rules.length)return {conceal_terms:[...hidden],rules};
}
export function verifyFirstFrame(context,frame,earlier) {
  if(!context)return;
  const hidden=frameConstraints(context,earlier)?.conceal_terms??[];
  const visible=[frame.content,frame.frame_layout,...frame.characters.flatMap(c=>[c.name,c.pose,c.position]),
    ...frame.props.flatMap(p=>[p.item,p.state])].filter(x=>typeof x==='string');
  checkHidden(visible.join('\n'),hidden,'首帧');
}
export function verifyPerformance(context,direction,action,earlier) {
  if(!context)return;
  const hidden=frameConstraints(context,earlier)?.conceal_terms??[];
  const source=actionText(action);
  checkHidden(direction,hidden.filter(term=>!source.includes(term)),'表演');
}
