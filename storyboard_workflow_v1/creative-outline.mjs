import {isDeepStrictEqual as equal} from 'node:util';
import {createSession,runTurn,productionResources,validateSession,buildScriptInput} from '../interaction_agent_node_v1/node.mjs';
import {check,packages} from '../outline_node_v2/contracts.mjs';
import {prepareScriptInput} from '../script_node_v2/input.mjs';
import {approvedScriptDraft} from '../interaction_agent_node_v1/script-handoff.mjs';

export const creativeNode='interaction_agent_node_v1';
export const isCreative=session=>session?.outline_engine===creativeNode;
export const approvalText=text=>typeof text==='string' && /^确认(?:(?:大纲|最终)?定稿|大纲)[。！!]*$/.test(text.trim());
const invalid=message=>Object.assign(Error(message),{statusCode:400});

// Existing projects keep their authoring engine. The original source_text API
// remains a V2 import path. New conversations can start with just an idea.
export function creativeStart(session,input) {
  if (session.turn_count || session.node_state || session.outline_engine) return isCreative(session);
  return !session.source_text && !input?.source_text;
}

// The storyboard contract has shorter fields than the creative brief. Carry
// global instructions only. A beat-specific rule must not apply to every scene.
function instructions(text) {
  const pieces=[];
  const chars=[...text.trim()];
  while(chars.length) {
    const part=chars.splice(0,120).join('').trim();
    if(part) pieces.push(part);
  }
  return pieces;
}
export function creativeDirection(packet) {
  const camera=packet.creative_brief.camera_feel?.trim() || '按剧情安排';
  const size=[...camera].length;
  const directorial_constraints=[...packet.directorial_constraints,
    ...(size>160?instructions(camera):[]),
    ...(packet.constraints??[]).filter(row=>!row.beat_id).flatMap(row=>instructions(row.text))];
  const direction={camera_feel:{label:size<=40?camera:'按大纲镜头要求',details:size>40 && size<=160?camera:null},
    pacing:null,directorial_constraints:[...new Set(directorial_constraints)]};
  check(packages.direction_spec,direction,'direction_spec');
  return direction;
}

// Read the exact snapshot accepted on approval. Never infer approval from
// an outline preview, a ready-to-confirm flag or a model's reply.
export function creativeBundle(session) {
  const {node_state:s,last_result:last}=session;
  if(session.stage!=='confirmed' || !last?.script_handoff?.ready || last.script_input?.schema_version!==3 ||
    !s?.script_delivery || s.script_delivery.revision!==s.revision || s.approved_revision!==s.revision ||
    last.script_handoff.revision!==s.revision || last.script_handoff.settings?.style_id!==s.script_delivery.style_id)
    throw invalid('请先确认当前版本的大纲');
  validateSession(s);
  const draft=approvedScriptDraft(s);
  if(!draft) throw invalid('请先确认当前版本的大纲');
  const script_input=prepareScriptInput(draft,{style_id:s.script_delivery.style_id});
  if(!equal(script_input,last.script_input)) throw invalid('剧本输入与已确认的大纲不一致，请核对原稿后重新确认');
  const direction_spec=creativeDirection(script_input);
  if(!equal(direction_spec,last.direction_spec)) throw invalid('镜头要求与确认版本不一致');
  return {script_input,direction_spec};
}

function normalizeTurn(session,input) {
  if (!input || typeof input!=='object' || Array.isArray(input)) throw invalid('请提供本轮对话或操作');
  const {source_text,confirm,base_turn,...turn}=input;
  if (base_turn!==undefined && base_turn!==session.turn_count) throw invalid('会话已变化，请重新读取');
  const reference=source_text || (!session.turn_count && session.source_text);
  if (reference) {
    if(session.turn_count || turn.sources) throw invalid('请用材料功能补充参考内容');
    turn.sources=[{kind:'reference',name:'参考材料',text:reference}];
  }
  if ('confirm' in input) {
    if(confirm!==true || 'approve' in turn) throw invalid('确认参数无效');
    turn.approve=true;
  }
  if (approvalText(turn.user_text) && !turn.discuss_only && !turn.sources && !turn.scope_beat) {
    if ('approve' in turn) throw invalid('请单独提交确认');
    delete turn.user_text;
    turn.approve=true;
  }
  if (turn.approve===true && !('script_settings' in turn)) turn.script_settings={};
  if ('script_settings' in turn && !turn.script_settings) throw invalid('制作设置无效');
  if ('confirm_handoff' in turn || 'script_handoff' in turn) throw invalid('请在工作流中确认大纲');
  if (turn.user_text==='') delete turn.user_text;
  return turn;
}

export function localOutlineAction(input) {
  return input && (['approve','confirm','patch','restore','sync_copies','acknowledge_review','source_edit','forget_preference']
    .some(k=>Object.hasOwn(input,k)) || (!input.user_text?.trim() && (input.sources?.length || input.source_text)) ||
    (approvalText(input.user_text) && !input.sources && !input.discuss_only && !input.scope_beat));
}

export async function creativeTurn(session,input,models,hooks={}) {
  const turn=normalizeTurn(session,input);
  const state=session.node_state ?? {...createSession(),session_id:session.session_id};
  const chat=models?.interactionModel ?? models?.outlineUpdaterModel ?? models?.updaterModel ?? models;
  const model={correctInvalidOutput:true,reviewEdits:true,complete:args=>chat.complete({...args,jsonMode:chat.jsonMode!==false})};
  let result=hooks.savedState;
  if (!result) {
    let called=false;
    try {
      result=await runTurn(state,turn,{...model,complete:args=>{called=true;return model.complete(args);}},
        {resources:productionResources});
    } catch(error) {
      if (!called && !error.statusCode) error.statusCode=400;
      throw error;
    }
  }
  const {session:node,reply,changes,phase,guidance,readiness,script_preflight}=result;
  validateSession(node);
  if (node.session_id!==session.session_id || node.turn_number!==state.turn_number+1)
    throw invalid('交互会话轮次不匹配');
  const message=node.messages.at(-1);
  if (message.action==='approve' && !turn.approve) throw invalid('需要用户确认大纲');
  let {script_input,script_handoff}=result;
  // Discussing a confirmed outline without editing it keeps its delivery.
  if (readiness.stage==='approved' && !script_input) {
    script_input=await buildScriptInput(node);
    script_handoff=session.last_result?.script_handoff;
    if(!script_handoff?.ready || !equal(script_input,session.last_result.script_input)) throw invalid('请核对已确认的创作大纲');
  }
  const approved=!!script_input && !!script_handoff?.ready;
  const stage=approved?'confirmed':readiness.can_approve && script_preflight?.preview?'ready_to_confirm':
    phase==='drafted'?'drafting':'collecting';
  const {brief,outline,locked_dialogue}=node.draft;
  const draft_outline={...outline,brief,locked_dialogue,revision:node.revision};
  const changed_fields=changes.map(c=>c.field);
  const missing_items=phase==='drafted'?(script_preflight?.issues??readiness.issues).filter(s=>s!=='请先确认当前版本的大纲'):
    (guidance?.missing??[]).map(item=>item.label);
  const turn_number=session.turn_count+1;
  const view={turn_number,stage,phase,assistant_reply:reply,draft_outline,changed_fields,
    change_summary:changed_fields.join('、'),missing_items,
    guardrail_notes:script_preflight?.warnings??script_handoff?.warnings??readiness.warnings,option_groups:[],
    guidance,readiness,script_preflight,
    ...(approved && {script_input,script_handoff,direction_spec:creativeDirection(script_input)})};
  const history=[...session.history,{role:'user',turn:turn_number,user_text:message.user,selected_options:[]},
    {role:'assistant',turn:turn_number,assistant_reply:reply,change_summary:view.change_summary,
      ...(message.follow_up && {follow_up:message.follow_up}),
      ...(message.offered?.length && {offered:message.offered})}];
  const next={...session,outline_engine:creativeNode,node_state:node,stage,history,turn_count:turn_number,
    draft_outline,last_result:view};
  if(approved) creativeBundle(next);
  await hooks.onStateUpdated?.(result);
  return {...view,session:next};
}
