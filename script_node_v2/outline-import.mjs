import {defaults,normalizeName,validateScriptInput as checkLegacy} from '../outline_node_v2/contracts.mjs';
import {registry} from '../outline_node_v2/registry.mjs';
import {dialogueLanguage} from './creative-input.mjs';

// 只读取独立导出的大纲。这里不依赖交互节点、会话记录或 workflow。
function fields(value,keys,label) {
  if (!value || Object.getPrototypeOf(value)!==Object.prototype) throw Error(label+' 应为对象');
  for (const key of Object.keys(value)) if (!keys.includes(key)) throw Error(label+' 禁止字段 '+key);
}

function styleFor(value,styleId) {
  if (value!=null && typeof value!=='string') throw Error('outline.visual_style 应为文字');
  const token=value?.trim().toLowerCase()??'';
  const aliases={
    '3d_animation':['3d动漫','3d动画'],watercolor_picture_book:['水彩绘本'],
    flat_vector:['扁平矢量插画','扁平矢量风'],minimal_soft:['极简自然光']
  };
  const compact=token.normalize('NFKC').replace(/\s+/g,'');
  const matches=Object.entries(registry.styles).filter(([id,{label}])=>
    token===id || [label.toLowerCase().normalize('NFKC'),...(aliases[id]??[])].some(word=>compact.includes(word)));
  // Multiple styles, negation, a comparison or a speculative proposal need an explicit choice.
  const ambiguous=/(?:待定|备选|或者|二选一|混搭|或是|还是|择一)/.test(compact) ||
    matches.some(([id,{label}])=>[label.toLowerCase().normalize('NFKC'),...(aliases[id]??[])].some(word=>{
      const pos=compact.indexOf(word);
      if (pos<0) return false;
      const prefix=compact.slice(0,pos).split(/[。，,;；]/).at(-1);
      return /(?:不(?:要|用|是|采用|使用|做|含)|避免|区别于|拒绝|排除|无须|禁止|远离|舍弃|改掉|放弃|别用|不要用)[^。]{0,16}$/.test(prefix)
        || /^(?:风格?|质感)?(?:除外|不要|不合适|不用|改为|之外)/.test(compact.slice(pos+word.length));
    }));
  const style_id=styleId??(matches.length===1 && !ambiguous ? matches[0][0] : undefined);
  if (!Object.hasOwn(registry.styles,style_id))
    throw Error('请用 --style-id 明确制作画风，可选 '+Object.keys(registry.styles).join('、'));
  const {label}=registry.styles[style_id];
  // 过长的创作说明完整保留在 creative_brief 中，不截断成制作参数。
  const details=value && [...value].length<=160 && token!==style_id && token!==label.toLowerCase()?value:null;
  return {style_id,label,details};
}

function mentionedOnly(row,constraints) {
  // Interpret only clear, whole-work restrictions on this specific subject.
  // "不出现其他人" and "第三段不出现" are not a ban on the subject.
  const clauses=(row.description??'');
  const negative=/^(?:本人|角色|人物|本品|实物|该物品)?(?:全程|始终|绝对|绝|全片|本人|仅)?(?:不(?:得|会|可|能|允许|用|可实际|实际|直接|在画面中|在片中)?(?:出镜|出现|登场|露面)|禁止出镜)(?=$|[，。；、,;！]|也不|且不|并不|和发声|或发声|也未|只在|仅在)/;
  const reference=/^(?:仅|只)(?:作|为|被|在[^。；]{0,30}?)?(?:提及|提到|被提及|被提到|出现于旁白)/;
  const denied=clause=>negative.test(clause)||reference.test(clause);
  if (typeof clauses==='string' && clauses.split(/[，。；、,;]/).some(fragment=>{
    const part=fragment.trim();
    return denied(part.startsWith(row.name)?part.slice(row.name.length).trim():part);
  })) return true;
  if (!Array.isArray(constraints)) return false;
  return constraints.some(rule=>!rule?.beat_id && typeof rule?.text==='string' &&
    rule.text.split(/[。；;]/).some(sentence=>{
      if (/第.{1,8}段|阶段|期间|开头|片头|结尾|片尾|前.{1,5}段/.test(sentence)) return false;
      const part=sentence.trim().replace(/^(?:全程|全片|整片)/,'');
      return part.startsWith(row.name) && denied(part.slice(row.name.length).trim());
    }));
}

function assets(rows,key,legacy,constraints) {
  if (!Array.isArray(rows)) throw Error('outline.'+key+' 应为数组');
  if (legacy && rows.length!==legacy[key].length) throw Error('大纲与附带的旧包资产数量不一致 '+key);
  return rows.map(row=>{
    fields(row,['id','name','description','visibility'],'outline.'+key);
    const {id,name,description,visibility}=row;
    if (typeof name!=='string') throw Error(id+' 缺少名称');
    const prior=legacy?.[key].find(x=>x.id===id);
    if (legacy && (!prior || prior.name!==name || (visibility && prior.visibility!==visibility)))
      throw Error('大纲与附带的旧包资产不一致 '+id);
    // Only unambiguous subject-level negatives may supply missing visibility.
    // Existing V2 assets have explicit permissions and are never reinterpreted.
    const mention=!legacy && mentionedOnly(row,constraints);
    if (mention && visibility==='on_screen') throw Error(name+' 的出镜权限与「仅提及」说明冲突，请核对出镜状态');
    const asset={...structuredClone(prior??defaults[key]),id,name,visibility:visibility??prior?.visibility??(mention?'mentioned_only':'on_screen')};
    if (description!=null) {
      if (typeof description!=='string') throw Error(id+' description 应为文字');
      asset.description=description;
      const size=[...description].length;
      if (key==='characters' && size<=40) asset.role??=description;
      if (key==='props' && size<=100) asset.story_function??=description;
    }
    return asset;
  });
}

function lockLines(rows,characters) {
  if (!Array.isArray(rows)) throw Error('locked_dialogue 应为数组');
  return rows.map(row=>{
    fields(row,['id','speaker','text','source_id','line'],'locked_dialogue');
    const {id,speaker,text}=row;
    if (typeof speaker!=='string') throw Error(id+' 缺少说话人');
    const matches=characters.filter(c=>normalizeName(c.name)===normalizeName(speaker) || c.id===speaker);
    if (matches.length!==1) throw Error(id+' 无法唯一确定说话人 '+speaker);
    return {id,speaker:matches[0].id,text};
  });
}

export function readOutlineDocument(source,{style_id}={}) {
  const o=source.outline;
  const legacy=source.script_input;
  if (legacy) {
    // 旧版独立导出 workflow_input.json 的完整段落在 outline 内，不能使用旧包拼接的 logline。
    fields(source,['outline','script_input','direction_spec'],'大纲导出文件');
    checkLegacy(legacy);
    if (style_id && style_id!==legacy.visual_style.style_id) throw Error('制作画风与附带的旧包冲突');
  } else {
    fields(source,['schema_version','revision','stage','issues','warnings','metrics','brief','outline','locked_dialogue'],'大纲文件');
    if (source.schema_version!=null && source.schema_version!==1) throw Error('不支持的大纲文件版本');
    if (source.issues?.length) throw Error('大纲仍有待处理问题 '+source.issues.join('、'));
  }
  fields(o,['title','logline','visual_style','camera_feel','story_beats','characters','locations','props',
    'constraints','open_questions','suggestions',...(legacy?['brief','locked_dialogue','revision']:[])],'outline');
  if (o.open_questions?.length) throw Error('大纲有未解决的问题 '+o.open_questions.map(q=>q.text).join('、'));
  const {brief,locked_dialogue}=legacy?o:source;
  fields(brief,['theme','goal','audience','format','tone','language','target_duration_sec','dialogue_mode',
    'max_narration_hanzi','max_subtitle_hanzi','dialogue_count','aspect_ratio','audio_mode'],'brief');
  const {target_duration_sec:target,dialogue_mode,dialogue_count,max_narration_hanzi,max_subtitle_hanzi,
    aspect_ratio,audio_mode,...creative_brief}=brief;
  const settings={...(aspect_ratio!=null && {aspect_ratio}),...(audio_mode!=null && {audio_mode})};
  const {title,logline,visual_style,camera_feel,story_beats,constraints=[]}=o;
  if (!Array.isArray(story_beats) || !story_beats.every(b=>b && typeof b==='object'))
    throw Error('outline.story_beats 应为段落对象数组');
  const characters=assets(o.characters,'characters',legacy,constraints);
  const lines=lockLines(locked_dialogue,characters);
  if (legacy && (lines.length!==legacy.locked_dialogue.length || lines.some(({speaker,text},i)=>
    speaker!==legacy.locked_dialogue[i].speaker || text!==legacy.locked_dialogue[i].text)))
    throw Error('大纲与附带的旧包锁定台词不一致');
  const policy={
    mode:dialogue_mode??(lines.length?'locked_only':'none'),
    language:dialogueLanguage(brief.language)??brief.language??null,
    allow_narration:story_beats.some(b=>b.narration) && max_narration_hanzi!==0,
    allow_subtitles:story_beats.some(b=>b.subtitle) && max_subtitle_hanzi!==0
  };
  if (dialogue_count!=null) policy.exact_lines=dialogue_count;
  if (max_narration_hanzi!=null) policy.max_narration_hanzi=max_narration_hanzi;
  if (max_subtitle_hanzi!=null) policy.max_subtitle_hanzi=max_subtitle_hanzi;
  return {
    schema_version:3, logline, characters,relationships:legacy?.relationships??[],
    locations:assets(o.locations,'locations',legacy,constraints),props:assets(o.props,'props',legacy,constraints),
    visual_style:legacy?.visual_style??styleFor(visual_style,style_id),
    locked_dialogue:lines,directorial_constraints:legacy?.directorial_constraints??[],
    ...(legacy?{target_duration_range:legacy.target_duration_range}:{}),
    creative_brief:{...creative_brief,title:title??null,visual_style:visual_style??null,camera_feel:camera_feel??null},
    story_beats,constraints,dialogue_policy:policy,
    ...(Object.keys(settings).length && {production_settings:settings}),
    timing:target!=null?{mode:'exact',target_duration_sec:target}:{mode:legacy?'range':'flexible'}
  };
}
