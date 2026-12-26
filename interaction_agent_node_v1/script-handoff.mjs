import {isDeepStrictEqual as equal} from 'node:util';
import {object,text,inspectReadiness} from './contracts.mjs';
import {beatText} from './quality.mjs';
import {beatCast} from '../shared/creative-cast.mjs';

// Only load the receiver's input contract. No model, workflow or execution entry point.
async function receiver() {
  try {
    const [{prepareScriptInput},{registry}]=await Promise.all([
      import('../script_node_v2/input.mjs'),import('../outline_node_v2/registry.mjs')
    ]);
    if (typeof prepareScriptInput!=='function') return null;
    return {prepareScriptInput,styles:Object.fromEntries(Object.entries(registry.styles).map(([id,s])=>[id,s.label]))};
  } catch (e) {
    if (['ERR_MODULE_NOT_FOUND','ENOENT'].includes(e.code)) return null;
    throw e;
  }
}

// V1 once allowed cues and durations in summary. Keep the original text and
// expose the same values as the agent's outline view on a private copy.
function scriptDraft(draft,metrics) {
  const copy=structuredClone(draft);
  for (const [i,b] of copy.outline.story_beats.entries()) {
    const duration=metrics.segments[i]?.duration_sec;
    if (b.duration_sec==null && duration!=null) b.duration_sec=duration;
    for (const key of ['subtitle','narration']) {
      const value=beatText(b,key);
      if (value && !b[key]) b[key]=value;
    }
  }
  return copy;
}

function approvalState(s) {
  const audit=inspectReadiness(s);
  const version=s.versions.at(-1);
  const approval=s.messages.findLast(m=>m.action==='approve' && m.revision===s.revision);
  const approved=audit.stage==='approved' && version?.revision===s.revision &&
    equal(version.draft,s.draft) && approval?.turn>version.turn && s.messages[approval.turn-1]===approval;
  return {audit,approval,approved};
}

// 工作流恢复时重建确认包，沿用发布时的审批校验和对白、字幕、时长转换。
export function approvedScriptDraft(session) {
  const {audit,approved}=approvalState(session);
  if (!approved || audit.issues.length) return null;
  return scriptDraft(session.draft,audit.metrics);
}

export async function prepareScriptHandoff(session,settings={}) {
  const s=structuredClone(session);
  object(settings,['style_id'],'剧本制作设置');
  const saved=s.script_delivery?.revision===s.revision?s.script_delivery:null;
  const requested=Object.hasOwn(settings,'style_id')?settings.style_id:saved?.style_id??s.script_style_id;
  if (requested!=null) text(requested,'制作画风 ID',100);

  const {audit,approval,approved}=approvalState(s);
  const issues=[...audit.issues],warnings=[...audit.warnings];
  const api=await receiver();
  const report={schema_version:3,revision:s.revision,turn:saved?.turn??approval?.turn??null,
    approved,available:Boolean(api),ready:false,preflight_ok:false,issues,warnings,styles:api?.styles??{},
    settings:{style_id:requested??null},needs_style:false};
  const pending='请先确认当前版本的大纲';
  if (!approved) issues.push(pending);
  if (!api) {
    issues.push('未找到剧本 Agent 的 V3 输入协议，仍可导出大纲。');
    return {report};
  }
  if (audit.issues.length) return {report};
  if (requested!=null && !Object.hasOwn(api.styles,requested)) {
    report.needs_style=true;
    issues.push('未知的制作画风，请重新选择。');
    return {report};
  }
  const draft=scriptDraft(s.draft,audit.metrics);
  if (draft.brief.dialogue_mode==null)
    warnings.push(draft.locked_dialogue.length?'未指定对白方式，按仅保留原句交付。':'未指定对白方式，按无对白交付。');
  let packet;
  try {
    try {
      packet=api.prepareScriptInput(draft,{style_id:requested??undefined});
    } catch (error) {
      if (!error.message.includes('--style-id')) throw error;
      report.needs_style=true;
      issues.push('请选择制作画风。大纲中的原始画风描述会完整保留。');
      // Check the rest of the schema even if a free-form style needs a choice.
      // This probe can never appear as a selected style or a deliverable.
      packet=api.prepareScriptInput(draft,{style_id:Object.keys(api.styles)[0]});
    }
  } catch (error) {
    issues.push(error.message.includes('dialogue_policy.language')?
      '允许新增对白时，请在创作需求中指定中文、英文或中英双语。':error.message);
    return {report};
  }
  if (!report.needs_style) report.settings.style_id=packet.visual_style.style_id;
  for (const [id,{missing}] of beatCast(packet)) {
    if (missing.length) warnings.push(id+' 摘要或台词涉及未关联的已登记人物 '+missing.join('、')+'，请核对本段人物。');
  }
  const mentioned=[];
  for (const kind of ['characters','locations','props']) for (const asset of packet[kind]) {
    if (asset.visibility!=='mentioned_only') continue;
    mentioned.push(asset.name);
    if (!draft.outline[kind].find(item=>item.id===asset.id)?.visibility)
      warnings.push('根据文字说明将「'+asset.name+'」按仅提及处理，不安排出镜。');
  }
  report.preview={
    requirement_checks:s.versions.at(-1)?.requirement_checks??[],
    production_settings:packet.production_settings??{},
    title:packet.creative_brief.title,logline:packet.logline,beat_count:packet.story_beats.length,
    character_count:packet.characters.length,location_count:packet.locations.length,prop_count:packet.props.length,
    locked_count:packet.locked_dialogue.length,narration_count:packet.story_beats.filter(b=>b.narration).length,
    subtitle_count:packet.story_beats.filter(b=>b.subtitle).length,dialogue_policy:packet.dialogue_policy,mentioned_only:mentioned,
    timing:packet.timing,visual_style:report.needs_style?null:packet.visual_style
  };
  report.preflight_ok=issues.every(issue=>issue===pending);
  if(!report.needs_style) {
    try {
      const {previewAtlas}=await import('../scene_atlas_node_v2/node.mjs');
      report.preview.atlas=await previewAtlas(packet);
    } catch {
      warnings.push('暂时无法预检场景图集，仍可完成大纲和剧本。请在分镜前核对图集。');
    }
  }
  report.ready=approved && report.preflight_ok && !report.needs_style;
  // A preview must never return a consumable package for an unapproved draft.
  return report.ready?{report,script_input:packet}:{report};
}
