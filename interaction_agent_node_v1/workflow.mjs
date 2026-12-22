import {createSession,validateSession,runTurn,inspectReadiness,guidedReply,productionResources} from './node.mjs';
import {ensure} from './contracts.mjs';

// This envelope matches the existing outlineInteraction checkpoint contract.
// It can be persisted by a host without storing a model, key or execution callback.
export function workflowSession(agent=createSession()) {
  const s=structuredClone(validateSession(agent));
  const {stage}=inspectReadiness(s);
  const confirmed=stage==='approved' && s.delivery?.revision===s.revision &&
    s.delivery.turn===s.turn_number && s.messages.at(-1)?.action==='handoff';
  return {session_id:s.session_id,turn_count:s.turn_number,stage:confirmed?'confirmed':stage,
    draft_outline:structuredClone(s.draft.outline),agent:s};
}

export async function runWorkflowTurn(previous,input,model,options={}) {
  const session=previous??workflowSession();
  ensure(session.agent?.session_id===session.session_id && session.agent.turn_number===session.turn_count,
    '工作流会话身份或轮次与交互记录不一致');
  const result=await runTurn(session.agent,input,model,{resources:productionResources,...options});
  const next=workflowSession(result.session);
  return {session:next,assistant_reply:guidedReply(result.reply,result.guidance),guidance:result.guidance,phase:result.phase,
    changes:result.changes,readiness:result.readiness,
    ...(result.workflow_input??{})};
}
