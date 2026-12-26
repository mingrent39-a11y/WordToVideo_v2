// Deterministic checks are recomputed from the current draft, including older saved versions.
import {hasMuteRule,isSilent} from '../shared/creative-fields.mjs';
// Text parsing is a compatibility path for V1 drafts. New turns use explicit beat fields.
const range = /(?:^|[（(：:，,|｜·【\[\s])(\d+(?:\.\d+)?)\s*(?:秒|s)?\s*(?:[-—–~～至到]|->)+\s*(\d+(?:\.\d+)?)\s*(?:秒|s\b)/iu;
const single = /^(?:(?:第[一二三四五六七八九十\d]+段|开头|结尾|开场|收尾)\s*)?[（(【\[]?\s*(\d+(?:\.\d+)?)\s*(?:秒|s\b)(?!\s*(?:后|前|内|钟后|[-—至到]))/iu;
const quotes = /「([^」\n]+)」|“([^”\n]+)”|"([^"\n]+)"|『([^』\n]+)』/gu;

export function quoted(text) {
  return [...text.matchAll(quotes)].map(m=>m.slice(1).find(Boolean));
}

export const hanzi = value => value.match(/\p{Script=Han}/gu)?.length ?? 0;
const count = (value,unit)=>unit === '汉字' ? hanzi(value) :
  [...value.replace(/[\p{P}\p{Z}\s]/gu,'')].length;
const unique = arr=>[...new Set(arr)];
const seconds = x=>Math.round(x*1000)/1000;
const parseIntText = s=>{
  if (/^\d+$/.test(s)) return Number(s);
  const v='零一二三四五六七八九';
  if (s==='两') return 2;
  if (s.includes('十')) {
    const [a,b]=s.split('十');
    return (a?v.indexOf(a):1)*10+(b?v.indexOf(b):0);
  }
  return v.indexOf(s);
};

export function timing(beat) {
  const m = beat.summary.match(range);
  if (m) return {start:+m[1],end:+m[2],duration:seconds(m[2]-m[1])};
  const one = beat.summary.match(single);
  return {duration:one ? Number(one[1]) : beat.duration_sec ?? null};
}

export function beatText(beat,field) {
  if (beat[field]) return beat[field];
  const re = field === 'subtitle'
    ? /(?:^|[\n。；|｜\s])(?:屏幕|画面|片尾)?字幕\s*[：:]\s*([^\n]+)/u
    : /(?:^|[\n。；|｜\s])(?:中文)?(?:旁白|解说词|画外音)\s*[：:]\s*([^\n]+)/u;
  const phrase = beat.summary.match(re)?.[1]?.trim() || '';
  return quoted(phrase)[0] || phrase;
}

export function requiredText(rule) {
  if (rule.required_text) return rule.required_text;
  const literals=quoted(rule.text);
  if (literals.length !== 1) return null;
  const pre=rule.text.split(/[「“"『]/u)[0];
  if (/(?:不得|不用|不要|禁止|避免|取消|不再|不使用|不能|删去|不出现|删除)/u.test(pre)) return null;
  if (/(?:逐字|一字不改|原样|一字不差|完整保留|原封不动|原句照录)/u.test(rule.text) ||
      /(?:广告语|标语|口号|片尾文案|落版文案|slogan)\s*(?:必须|固定|只能|改)?\s*(?:为|是|用|[：:])?\s*$/iu.test(pre)) return literals[0];
  return null;
}

export function targetBeat(rule,beats) {
  if (rule.beat_id) return rule.beat_id;
  if (/结尾|片尾|收尾|最后一段|落版/u.test(rule.text)) return beats.at(-1)?.id;
  if (/开场|开头|片头|第一段/u.test(rule.text)) return beats[0]?.id;
  const n=rule.text.match(/第\s*([一二三四五六七八九十\d]+)\s*段/u);
  return n ? beats[parseIntText(n[1])-1]?.id : null;
}

// Support older text constraints without guessing a number from unrelated prose.
function limits(draft) {
  const {brief,outline} = draft;
  const items = [];
  const add = (field,total,n,unit='汉字')=>{
    if (Number.isSafeInteger(n) && n > 0) items.push({field,total,max:n,unit});
  };
  add('subtitle',false,brief.max_subtitle_hanzi);
  add('narration',true,brief.max_narration_hanzi);
  for (const {text} of outline.constraints) {
    for (const phrase of text.split(/[。；\n]/u)) {
      const match = phrase.match(/(?:不超过|最多|至多|上限(?:为)?|不得超过|≤|限)\s*([〇零一二两三四五六七八九十\d]+)\s*(?:个)?\s*(汉字|字)/u);
      if (!match) continue;
      const kind = phrase.match(/(?:字幕|旁白|解说词)(?!.*(?:字幕|旁白|解说词))/u)?.[0];
      if (!kind) continue;
      const total = /合计|总共|一共|总字数|全片共|共计|全片旁白/.test(phrase);
      add(kind === '字幕'?'subtitle':'narration',total,parseIntText(match[1]),match[2]);
    }
  }
  return items;
}

function exactChecks(draft,report) {
  const {outline:o,locked_dialogue} = draft;
  const spoken = new Map(locked_dialogue.map(l=>[l.id,l.text]));
  const texts = o.story_beats.map(b=>[b.summary,b.subtitle,b.narration,...(b.dialogue_slots??[]).map(s=>s.text),...(b.line_ids??[]).map(id=>spoken.get(id))].filter(Boolean));
  for (const rule of o.constraints) {
    const value = requiredText(rule);
    const field='constraints['+rule.id+']';
    const id=targetBeat(rule,o.story_beats);
    const i=o.story_beats.findIndex(b=>b.id===id);
    if (rule.beat_id && i<0) {
      report('invalid_target',field,'创作限制指向了不存在的段落 '+rule.beat_id);
      continue;
    }
    if (!value) continue;
    const channel=/(?:字幕|屏显文字)[^「“"]{0,15}(?:逐字|原样|必须|出现|为)/.test(rule.text)?'subtitle':
      /(?:旁白|解说词)[^「“"]{0,15}(?:逐字|原样|必须|出现|为)/.test(rule.text)?'narration':null;
    const target=channel?(i<0?o.story_beats:[o.story_beats[i]]).map(b=>beatText(b,channel)):i<0 ? texts.flat() : texts[i];
    if (!target.some(t=>t.includes(value)))
      report('required_text',field,(i<0?'大纲正文':'第 '+(i+1)+' 段')+'缺少要求逐字保留的「'+value+'」');
    if (rule.required_text && quoted(rule.text).length===1 && quoted(rule.text)[0]!==value)
      report('literal_mismatch',field,'限制中的引文与锁定文案不一致，请统一为同一句话');
  }
}

export function auditDraft(draft) {
  const {brief,outline:o,locked_dialogue} = draft;
  const findings = [];
  const report = (code,field,message,severity='error',details={})=>findings.push({code,field,message,severity,...details});
  const beats=o.story_beats;
  if(brief.audio_mode==='auto' && hasMuteRule(draft))
    report('audio_conflict','brief.audio_mode','声音设为自动，但仍有全片静音限制，请同步修改。');
  if(isSilent(draft) && (locked_dialogue.length || (brief.dialogue_mode && brief.dialogue_mode!=='none') ||
      beats.some(b=>beatText(b,'narration') || b.dialogue_slots?.length) || brief.dialogue_count>0))
    report('audio_conflict','brief.audio_mode','全片静音与对白或旁白安排冲突，请核对声音设置。');
  if (!o.logline) report('missing_logline','logline','补充核心梗概');
  if (!beats.length) report('missing_beats','story_beats','补充内容段落');
  for (const row of o.open_questions) report('question','open_questions['+row.id+']',row.text);
  const rules=o.constraints.map(row=>row.text).join('\n');
  if (locked_dialogue.length && (brief.dialogue_mode==='none' || /全片无对白|全程无声|禁止对白|不允许对白/.test(rules)))
    report('dialogue_conflict','locked_dialogue','无对白要求与锁定台词冲突');
  const assigned = new Set(beats.flatMap(b=>b.line_ids ?? []));
  const missing = locked_dialogue.filter(l=>!assigned.has(l.id));
  if (missing.length) report('unassigned_dialogue','locked_dialogue','尚未安排的锁定台词 '+missing.map(l=>l.id).join('、'));
  if (brief.dialogue_mode==='locked_only' && !locked_dialogue.length)
    report('missing_dialogue','locked_dialogue','已选择只保留指定原句，但尚未提供锁定台词');
  if (brief.dialogue_mode!=='locked_only' && !locked_dialogue.length &&
    /(?:仅|只|必须)(?:使用|保留|用|说|照读|逐字保留)[^。；，\n]{0,15}(?:锁定台词|指定台词|锁定的原句)/u.test(rules))
    report('missing_dialogue','locked_dialogue','创作限制仍要求使用锁定台词。请重新指定原文或修改这条限制。');
  exactChecks(draft,report);

  const noNarration = /(?:无声播放|全程无声|全片(?:完全)?静音|禁(?:止)?旁白|无旁白|不(?:要|使用|添加|加入|加|允许|准加|得添加|增加)旁白|取消旁白)/u;
  const noSubtitle = /(?:禁(?:止)?字幕|无字幕|不(?:要|使用|添加|加入|加|允许|准加|增加)字幕|取消字幕)/u;
  function prohibits(pattern,beat) {
    return o.constraints.some(rule=>{
      if (!pattern.test(rule.text)) return false;
      if (rule.beat_id) return rule.beat_id===beat.id;
      if (/全片|全程|整片/.test(rule.text)) return true;
      // A local negative applies only to the named beats, not to the whole film.
      const match=rule.text.match(/第([一二三四五六七八九十\d]+(?:[、和及与]第?[一二三四五六七八九十\d]+)+)段/);
      if (match) return match[1].split(/[、和及与]第?/).some(n=>beats[parseIntText(n)-1]?.id===beat.id);
      const target=targetBeat(rule,beats);
      if (target) return target===beat.id;
      if (/(?:期间|阶段|部分|片段|这一段|此段|该段|时(?:不|禁|无))/u.test(rule.text)) return false;
      return true;
    });
  }
  const segments=[];
  const counts={subtitle:0,narration:0};
  const bounds=limits(draft);
  let cursor=0, timed=0, total=0;
  for (const [i,b] of beats.entries()) {
    const label='第 '+(i+1)+' 段', field='story_beats['+b.id+']';
    const {duration,start,end} = timing(b);
    if (duration!==null) {
      if (duration<=0) report('invalid_duration',field,label+'的时长必须大于零');
      if (b.duration_sec!=null && b.duration_sec!==duration)
        report('duration_mismatch',field,label+'正文与标注时长不一致');
      if (start!==undefined && cursor!==null && start!==cursor)
        report('timeline',field,label+'从 '+start+' 秒开始，应紧接 '+cursor+' 秒，时间轴有'+(start<cursor?'重叠':'空隙'));
      total=seconds(total+duration);
      timed++;
    }
    const segment={id:b.id,duration_sec:duration,start_sec:start??cursor};
    cursor=end??(duration===null||cursor===null?null:seconds(cursor+duration));
    segment.end_sec=cursor;
    for (const kind of ['subtitle','narration']) {
      const value=beatText(b,kind);
      const display=kind==='subtitle'?'字幕':'旁白';
      segment[kind+'_hanzi']=hanzi(value);
      counts[kind]+=hanzi(value);
      if (!value) continue;
      if (kind==='narration'?(prohibits(noNarration,b) || brief.max_narration_hanzi===0):(prohibits(noSubtitle,b) || brief.max_subtitle_hanzi===0))
        report('forbidden_'+kind,field,label+'仍有'+display+'，与创作限制冲突');
      for (const limit of bounds.filter(v=>v.field===kind && !v.total)) {
        for (const line of value.split('\n')) {
          const n=count(line,limit.unit);
          if (n>limit.max) report('text_overflow',field,label+display+'共 '+n+' '+limit.unit+'，上限 '+limit.max,
            'error',{beat_id:b.id,metric:kind,limit:limit.max,unit:limit.unit});
        }
      }
    }
    segments.push(segment);
  }
  for (const limit of bounds.filter(v=>v.total)) {
    const actual=beats.reduce((n,b)=>n+count(beatText(b,limit.field),limit.unit),0);
    if (actual>limit.max) report('total_overflow',limit.field,(limit.field==='subtitle'?'字幕':'旁白')+'合计 '+actual+' '+limit.unit+'，上限 '+limit.max,
      'error',{metric:limit.field,limit:limit.max,unit:limit.unit});
  }
  const target=brief.target_duration_sec;
  const allTimed=timed>0 && timed===beats.length;
  if (allTimed && target && total!==target)
    report('duration_total','brief.target_duration_sec','各段合计 '+total+' 秒，与目标 '+target+' 秒不一致');
  if (timed && !allTimed) report('partial_timing','story_beats','部分段落没有时长，无法核实整片时长',target?'error':'warning');
  if (!timed && target && beats.length) report('no_timing','story_beats','未分配段落时长，无法核实 '+target+' 秒目标','warning');
  const format=brief.format??'';
  const globalSeconds=Array.from(format.matchAll(/(\d+)\s*秒/gu)).filter(m=>{
    const before=format.slice(0,m.index).trimEnd();
    const after=format.slice(m.index+m[0].length);
    return !/(?:每(?:一)?[段集句章节幕场]|单[段集幕场]|各段|各|第[一二三四五六七八九十\d]+[段幕场]|片头|片尾|开头|结尾|开场|收尾)(?:时长|为|约|各|均为|[:：])*\s*$/.test(before)
      && !/^\s*(?:[×x*]|一段|每段|一集|每集)/.test(after);
  });
  const durationClaims = [...globalSeconds,
    ...rules.matchAll(/(?:总时长|总片长|整片时长|全片(?:时长)?|片长)\s*(?:为|是|正好|共计|[：:])?\s*(\d+)\s*秒/gu)];
  for (const m of durationClaims) {
    if (target && +m[1]!==target) report('duration_claim','brief.target_duration_sec','类型或限制还写着 '+m[1]+' 秒，目标为 '+target+' 秒');
  }
  if (beats.length && !brief.goal && !brief.theme)
    report('goal','brief.goal','可以明确观众看完应理解什么，或留下什么感受','warning');
  return {findings,metrics:{segments,total_sec:allTimed?total:null,subtitle_hanzi:counts.subtitle,narration_hanzi:counts.narration},
    issues:unique(findings.filter(f=>f.severity==='error').map(f=>f.message)),
    warnings:unique(findings.filter(f=>f.severity==='warning').map(f=>f.message))};
}
