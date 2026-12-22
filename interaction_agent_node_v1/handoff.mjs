// Explicit legacy V2 workflow export only. Standalone delivery to the script
// agent uses script-handoff.mjs, without these atlas or flattened-text rules.
import {ensure,object,text,inspectReadiness} from './contracts.mjs';
import {beatText,timing} from './quality.mjs';
import {isDeepStrictEqual as equal} from 'node:util';

const size = value=>[...value].length;
const unique = xs=>[...new Set(xs)];
const norm = value=>value.trim().toLowerCase().replace(/\s+/g,'');
const fit = (value,n,label,issues)=>{
  if (value && size(value)>n) issues.push(label+'有 '+size(value)+' 字符，请缩至 '+n+' 字符以内');
  return value||null;
};
async function contracts() {
  try {
    const [schema,assets]=await Promise.all([import('../outline_node_v2/contracts.mjs'),import('../outline_node_v2/registry.mjs')]);
    return {...schema,...assets};
  } catch (e) {
    if (!['ERR_MODULE_NOT_FOUND','ENOENT'].includes(e.code)) throw e;
    return null;
  }
}

export async function productionResources() {
  const api=await contracts();
  if (!api) return {available:false};
  const {scenes,styles}=api.registry;
  return {available:true,scenes:structuredClone(scenes),styles:structuredClone(styles)};
}

function choose(value,map) {
  const keys=Object.keys(map);
  const token=norm(value||'');
  const matches=keys.filter(k=>{
    const label=norm(map[k].label??map[k]);
    return k===token || label===token ||
      (map[k].label && token.startsWith(label) && /^[，,。；;、（(]/.test(token.slice(label.length)));
  });
  return matches.length===1 ? matches[0] : null;
}

function makeStory(draft,issues,warnings) {
  const {outline:o,locked_dialogue}=draft;
  const lines=new Map(locked_dialogue.map((l,i)=>[l.id,i+1]));
  // The legacy V2 package has only a short logline for the story.
  // Never silently truncate beats or smuggle the story into camera instructions.
  const allSame=o.story_beats.length>1 && o.story_beats[0].duration_sec &&
    o.story_beats.every(b=>b.duration_sec===o.story_beats[0].duration_sec);
  const onePerBeat=locked_dialogue.length===o.story_beats.length && locked_dialogue.length>1 &&
    o.story_beats.every((b,i)=>b.line_ids?.length===1 && b.line_ids[0]===locked_dialogue[i].id);
  const common=[allSame?'每段'+o.story_beats[0].duration_sec+'秒':'',onePerBeat?'依次每段一句原文':''].filter(Boolean).join('，');
  const beats=(common?common+'。\n':'')+o.story_beats.map(b=>{
    const {duration}=timing(b);
    const when=!allSame && b.duration_sec!=null && !/^\s*\d+秒/.test(b.summary) ? duration+'秒':'';
    const spoken=(b.line_ids||[]).map(key=>lines.get(key));
    const range=spoken.length && !onePerBeat ? '原句'+spoken[0]+(spoken.length>1?'–'+spoken.at(-1):''):'';
    const prefix=[when,range].filter(Boolean).join('，');
    return (prefix?'【'+prefix+'】':'')+b.summary;
  }).join('\n');
  const summary=o.logline||'';
  if (!beats) return summary;
  if (size(beats)>150) {
    issues.push('完整有序段落需 '+size(beats)+' 字符，旧版工作流接口上限为 150。请精简段落后复核，长版仍可单独导出。');
    return beats;
  }
  if (!summary || beats.includes(summary)) return beats;
  const full=summary+'\n'+beats;
  if (size(full)<=150) return full;
  warnings.push('剧本梗概采用全部有序段落。原稿总述另存于大纲，交付前请核对下方实际文本。');
  return beats;
}

function checkCapabilities(draft,issues,warnings) {
  const {outline:o,brief}=draft;
  const cast=o.characters.filter(c=>c.visibility!=='mentioned_only');
  if (!cast.length) issues.push('旧版工作流至少需要一名出镜人物。无人物作品可独立导出大纲。');
  if (!o.locations.some(l=>l.visibility!=='mentioned_only')) issues.push('需要一个有可用图集的出镜地点');
  if (o.story_beats.some(b=>beatText(b,'narration'))) issues.push('旧版工作流协议无法逐句传递旁白，请保留独立创作稿。');
  if (o.story_beats.some(b=>beatText(b,'subtitle'))) issues.push('旧版工作流协议无法逐段传递字幕，请保留独立创作稿。');
  if (brief.dialogue_mode==='allowed' && brief.language && !/^(?:英语|英文|English|en(?:-\w+)?)$/i.test(brief.language.trim()))
    issues.push('旧版工作流只允许新增英文对白。其他语言请提供逐字锁定的台词，或继续独立创作。');
  if (brief.dialogue_mode==null && !draft.locked_dialogue.length) issues.push('请明确对白方式，选择无对白、可创作对白或仅用锁定台词。');
  if (brief.dialogue_mode==='none' || brief.dialogue_mode==='locked_only')
    warnings.push('对白限制会传入剧本要求。旧版工作流仍可能新增英文对白，生成后需要核对。');
  if (brief.dialogue_mode==='allowed' && !brief.language) warnings.push('旧版工作流新增对白只能使用英文。');
}

// Remember accepted mappings only while the underlying creative choices are unchanged.
// A renamed place, altered style or retimed draft must be resolved anew.
function priorSettings(s) {
  const delivery=s.delivery;
  if (!delivery) return {};
  const previous=s.versions?.[delivery.revision-1]?.draft;
  if (!previous) return {};
  const last=delivery.settings, old=previous.outline, current=s.draft.outline;
  const result={scene_types:{}};
  if (old.visual_style===current.visual_style) {
    for (const key of ['style_id','style_details']) if (Object.hasOwn(last,key)) result[key]=last[key];
  }
  if (old.camera_feel===current.camera_feel && last.camera_feel) result.camera_feel=last.camera_feel;
  if (previous.brief.target_duration_sec===s.draft.brief.target_duration_sec &&
      equal(old.story_beats.map(b=>timing(b).duration),current.story_beats.map(b=>timing(b).duration)) && last.duration_sec)
    result.duration_sec=last.duration_sec;
  for (const loc of current.locations) {
    if (equal(loc,old.locations.find(row=>row.id===loc.id)) && last.scene_types?.[loc.id])
      result.scene_types[loc.id]=last.scene_types[loc.id];
  }
  return result;
}

function settingsFor(s,settings,api,issues,warnings,metrics) {
  const prior=priorSettings(s);
  settings={...prior,...settings,scene_types:{...prior.scene_types,...settings.scene_types}};
  const {brief,outline:o}=s.draft;
  const {styles,scenes}=api.registry;
  const style_id=settings.style_id??choose(o.visual_style,styles);
  const selected=Object.hasOwn(styles,style_id)?styles[style_id]:null;
  if (!selected) issues.push('请选择已有图集的制作画风');
  const originalStyle=choose(o.visual_style,styles);
  const hasDescription=o.visual_style && (!originalStyle ||
    (norm(o.visual_style)!==norm(styles[originalStyle].label) && norm(o.visual_style)!==originalStyle));
  const style_details=Object.hasOwn(settings,'style_details') ? settings.style_details : hasDescription?o.visual_style:null;
  if (selected && o.visual_style && originalStyle!==style_id)
    warnings.push('制作画风将使用「'+selected.label+'」。请核对补充描述是否适合所选画风。');
  if (hasDescription && !style_details) warnings.push('原稿美术描述仅保留在创作大纲中。');
  if (style_details) fit(style_details,160,'画风补充描述',issues);
  const camera_feel=settings.camera_feel??o.camera_feel;
  if (!camera_feel) issues.push('请补充镜头气质，例如平稳自然');
  if (camera_feel) fit(camera_feel,160,'镜头气质',issues);
  const duration_sec=brief.target_duration_sec??settings.duration_sec??metrics.total_sec;
  if (!Number.isSafeInteger(duration_sec)||duration_sec<1||duration_sec>=Number.MAX_SAFE_INTEGER)
    issues.push('请给出正整数目标秒数');
  if (brief.target_duration_sec && settings.duration_sec && settings.duration_sec!==brief.target_duration_sec)
    issues.push('目标秒数已写入大纲，请先在创作稿中修改时长');
  if (!brief.target_duration_sec && metrics.total_sec!=null && metrics.total_sec!==duration_sec)
    issues.push('段落时长合计 '+metrics.total_sec+' 秒，与制作设置不一致');
  const scene_types={};
  for (const loc of o.locations) {
    if (loc.visibility==='mentioned_only') continue;
    const type=settings.scene_types?.[loc.id]??choose(loc.name,scenes);
    if (!Object.hasOwn(scenes,type)) issues.push('请为「'+loc.name+'」指定有效的出镜地点类型');
    else if (selected && !selected.scenes.includes(type)) issues.push('「'+selected.label+'」没有「'+scenes[type]+'」的就绪图集');
    scene_types[loc.id]=type;
  }
  return {style_id,style_details,scene_types,camera_feel,duration_sec};
}

function entities(draft,api,settings,issues) {
  const o=draft.outline;
  const parsed={};
  for (const k of ['characters','locations','props']) {
    parsed[k]=o[k].map(r=>{
      const x={...structuredClone(api.defaults[k]),id:r.id,name:fit(r.name,60,'名称「'+r.name+'」',issues),
        visibility:r.visibility||'on_screen'};
      const desc=r.description;
      if (k==='characters') x.role=fit(desc,40,r.name+'的人物说明',issues);
      if (k==='locations') {
        x.type=settings.scene_types[r.id]??null;
        x.requirements=desc?[fit(desc,80,r.name+'的地点说明',issues)]:[];
      }
      if (k==='props') x.story_function=fit(desc,100,r.name+'的道具说明',issues);
      return x;
    });
  }
  const locked=draft.locked_dialogue.map((line,i)=>{
    const people=parsed.characters.filter(c=>api.normalizeName(c.name)===api.normalizeName(line.speaker));
    if (people.length!==1 || people[0].visibility!=='on_screen')
      issues.push('锁定台词说话人「'+line.speaker+'」必须唯一对应同名出镜人物');
    return {id:'L'+String(i+1).padStart(2,'0'),speaker:people[0]?.id,text:line.text};
  });
  return {...parsed,locked};
}

function checkSettings(s,settings) {
  object(settings,['style_id','style_details','camera_feel','scene_types','duration_sec'],'制作设置');
  if (settings.style_id!=null) text(settings.style_id,'画风',100);
  if (settings.style_details!=null) text(settings.style_details,'画风补充描述');
  if (settings.camera_feel!=null) text(settings.camera_feel,'镜头气质',500);
  if (settings.duration_sec!=null) ensure(Number.isSafeInteger(settings.duration_sec),'时长格式错误');
  if (settings.scene_types!=null) {
    object(settings.scene_types,s.draft.outline.locations.map(l=>l.id),'地点映射');
    for (const v of Object.values(settings.scene_types)) if (v!=null) text(v,'地点类型',100);
  }
}

async function prepare(s,settings) {
  checkSettings(s,settings);
  const api=await contracts();
  const audit=inspectReadiness(s);
  const approved=audit.stage==='approved';
  const issues=[...audit.issues],warnings=[...audit.warnings];
  const info={revision:s.revision,available:Boolean(api),approved,ready:false,issues,warnings};
  if (!api) {
    issues.push('独立环境未找到现有工作流的交付协议或场景资源，仍可导出创作稿。');
    return {info};
  }
  const {brief,outline:o}=s.draft;
  checkCapabilities(s.draft,issues,warnings);
  const config=settingsFor(s,settings,api,issues,warnings,audit.metrics);
  const {style_id,scene_types,camera_feel:camera,duration_sec:n}=config;
  const {locked,...assets}=entities(s.draft,api,config,issues);
  const logline=makeStory(s.draft,issues,warnings);
  const constraints=o.constraints.map(r=>r.text);
  if (n) constraints.push('目标全片 '+n+' 秒。');
  if (brief.dialogue_mode==='none') constraints.push('全片无对白，不增加任何人物台词。');
  if (brief.dialogue_mode==='locked_only') constraints.push('只用给定原句，不得增加新的台词。');
  if (brief.max_narration_hanzi===0) constraints.push('不添加旁白。');
  if (brief.max_subtitle_hanzi===0) constraints.push('不添加字幕。');
  for (const rule of constraints) fit(rule,120,'创作限制「'+rule.slice(0,12)+'…」',issues);
  const selected=api.registry.styles[style_id];
  const projected={
    ...assets,logline,relationships:[],
    visual_style:{style_id,label:selected?.label,details:config.style_details??null},
    camera_feel:{label:camera && size(camera)>40?'按原稿镜头要求':camera,details:camera && size(camera)>40?camera:null},
    pacing:null,target_duration_range:{min_sec:Math.max(1,n-1),max_sec:n+1},
    directorial_constraints:unique(constraints)
  };
  info.settings=config;
  info.preview={logline,length:size(logline),constraints:projected.directorial_constraints,locked_dialogue:locked,
    duration_range:n?projected.target_duration_range:null,scene_types,characters:assets.characters,locations:assets.locations,props:assets.props};
  let packages;
  if (!issues.length) {
    try {
      packages=api.project(projected,locked);
      issues.push(...api.resourceIssues(projected));
    } catch (e) { issues.push('现有工作流校验未通过 · '+e.message); }
  }
  if (!approved) issues.push('请先在创作页确认当前版本的大纲');
  else if (!equal(s.versions?.at(-1)?.draft,s.draft) ||
    !s.messages?.some(m=>m.action==='approve' && m.revision===s.revision)) {
    issues.push('当前稿缺少对应的确认记录，或内容与确认版本不一致');
  }
  info.issues=unique(issues);
  info.ready=info.issues.length===0 && Boolean(packages);
  return {info,packages};
}

export async function inspectHandoff(s,settings={}) {
  return structuredClone((await prepare(structuredClone(s),structuredClone(settings))).info);
}

export async function buildDownstreamPackages(s,settings={}) {
  const {info,packages}=await prepare(structuredClone(s),structuredClone(settings));
  ensure(info.ready,info.issues.join('；'));
  return packages;
}

export async function buildWorkflowInput(s,settings={}) {
  s=structuredClone(s);
  const packages=await buildDownstreamPackages(s,settings);
  const {brief,outline,locked_dialogue}=structuredClone(s.draft);
  return {outline:{...outline,brief,locked_dialogue,revision:s.revision},...packages};
}

// Pass-through for callers that already hold the two published legacy packages.
// Reject divergence between the duplicated production constraints at the boundary.
export async function validateWorkflowInput(input) {
  const value=structuredClone(input);
  const api=await contracts();
  ensure(api,'缺少现有工作流的交付协议');
  const {script_input:script,direction_spec:direction}=value;
  api.validateScriptInput(script);
  api.check(api.packages.direction_spec,direction,'direction_spec');
  ensure(equal(script.directorial_constraints,direction.directorial_constraints),'剧本和导演要求不一致');
  const issues=api.resourceIssues(script);
  ensure(!issues.length,issues.join('；'));
  return value;
}

// A host may call this on the script it receives. This module does not run
// a script model, and never modifies the returned scene text or audio behavior.
export function inspectReturnedScript(input,script) {
  const expected=input.script_input;
  const mode=input.outline?.brief?.dialogue_mode;
  ensure(expected && ['none','locked_only','allowed',null].includes(mode),'请使用本节点的完整交付输入');
  const names=new Map(expected.characters.map(c=>[c.id,c.name]));
  const lines=expected.locked_dialogue.map(l=>names.get(l.speaker)+': '+l.text);
  const issues=[];
  const keys=Object.keys(script).filter(k=>/^scene_[0-9]+$/.test(k)).sort((a,b)=>Number(a.slice(6))-Number(b.slice(6)));
  if (!keys.length) issues.push('返回剧本没有有效场次');
  let index=0,total_sec=0;
  for (const [i,key] of keys.entries()) {
    const scene=script[key];
    if (Number(key.slice(6))!==i+1 || !scene?.script?.trim() || !Number.isSafeInteger(scene.estimated_duration_sec) || scene.estimated_duration_sec<1) {
      issues.push(key+' 场次或时长无效');
      continue;
    }
    total_sec+=scene.estimated_duration_sec;
    for (const line of scene.script.split(/\r?\n/)) {
      if (!/^\s*[^:：。！？\n]{1,100}[:：]/.test(line)) continue;
      if (mode==='none') issues.push(key+' 在无对白项目中新增了对白');
      else if (line===lines[index]) index++;
      else if (mode==='locked_only' || lines.includes(line)) issues.push(key+' 存在额外、重排或未原样保留的对白');
    }
  }
  if (index!==lines.length) issues.push('锁定台词未全部按原文、顺序和说话人出现');
  const {min_sec,max_sec}=expected.target_duration_range;
  if (total_sec<min_sec || total_sec>max_sec) issues.push('剧本时长 '+total_sec+' 秒，超出交付范围 '+min_sec+'–'+max_sec+' 秒');
  return {ok:!issues.length,issues:unique(issues),total_sec,matched_lines:index};
}
