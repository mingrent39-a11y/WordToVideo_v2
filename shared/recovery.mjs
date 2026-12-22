import {nodeIssue} from './node-issue.mjs';
import {cleanIssueMessage} from './agent-error-log.mjs';

const categories = {
  RATE_LIMITED:'TRANSIENT', SERVICE_UNAVAILABLE:'TRANSIENT',
  MODEL_OUTPUT_INVALID:'INVALID_OUTPUT', INVALID_INPUT:'MISSING_INPUT',
  USER_INPUT_REQUIRED:'MISSING_INPUT', UPSTREAM_MISSING:'UPSTREAM_CONFLICT',
  CANCELLED:'CANCELLED', SUBMISSION_UNKNOWN:'SUBMISSION_UNKNOWN',
};

export function diagnose(error, category) {
  const issue = nodeIssue(error);
  return {category:category ?? categories[issue.code] ?? 'SYSTEM_ERROR', code:issue.code, message:issue.message};
}

// A single budget per node invocation, shared by all batches and transport retries.
// Decisions are synchronous so two concurrent attempts cannot reserve the same call.
export function createRecovery({node, scene_id, maxExtraCalls=6, onEvent}={}) {
  if (!Number.isSafeInteger(maxExtraCalls) || maxExtraCalls<0) throw Error('Invalid recovery budget');
  const events=[];
  let used=0;
  function record(context, outcome, details={}) {
    const event={node,scene_id,...context,...details,outcome,extra_calls:used,limit:maxExtraCalls};
    if(event.message)event.message=cleanIssueMessage(event.message);
    events.push(event);
    onEvent?.(event);
  }
  function scope(context) {
    const tried=new Set();
    const controller={
      get lastEvent(){return events.at(-1);},
      record:(outcome,details)=>record(context,outcome,details),
      reserve(diagnostic,strategy,shot_ids=[],evidence={}) {
        const key=JSON.stringify([strategy,...shot_ids.slice().sort()]);
        const unsafe=!['TRANSIENT','INVALID_OUTPUT','CONSTRAINT_VIOLATION','SEMANTIC_CONFLICT'].includes(diagnostic.category)
          || ['SUBMISSION_UNKNOWN','CANCELLED','AUTH_FAILED'].includes(diagnostic.code);
        const reason=unsafe||!strategy?'no_safe_strategy':tried.has(key)?'repeated_strategy':
          used>=maxExtraCalls?'budget_exhausted':null;
        if(!reason){ used++; tried.add(key); }
        record(context,reason?'stopped':'attempt',{...diagnostic,strategy,shot_ids,...evidence,...(reason&&{reason})});
        return !reason;
      },
      // Each strategy proposes one bounded change, then independently validates it.
      // Callers commit only the winning candidate, never speculative changes.
      async repair({diagnostic,strategies,shot_ids,evidence,propose,verify}) {
        let message=diagnostic.message;
        for(const strategy of strategies){
          if(!controller.reserve({...diagnostic,message},strategy,shot_ids,evidence))return;
          try {
            const candidate=await propose(strategy,message);
            if(candidate.status==='needs_input'){
              message=candidate.reason;
              controller.record('rejected',{strategy,message,shot_ids});
              continue;
            }
            if(!controller.reserve(diagnostic,'verify_'+strategy,shot_ids))return;
            const result=await verify(candidate);
            if(result.status==='needs_input'){
              message=result.issues.join('；');
              controller.record('rejected',{strategy,message,shot_ids});
              if(result.terminal)break;
              continue;
            }
            if(result.status!=='ready')throw Error('Recovery verification did not return ready');
            controller.record('validated',{strategy,shot_ids,message:candidate.reason});
            return {candidate,result};
          }catch(error){
            controller.record('failed',{...diagnose(error),strategy,shot_ids});
            throw error;
          }
        }
        controller.record('stopped',{reason:'unresolved',message,shot_ids});
      }
    };
    return controller;
  }
  return {events,scope};
}
