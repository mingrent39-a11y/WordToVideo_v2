import {nodeIssue,annotateError} from '../shared/node-issue.mjs';
import {withoutCue} from './cue-lines.mjs';
import {readFile} from 'node:fs/promises';
import {validate} from './contracts.mjs';
import {actionIssues,readDialogue} from './story-rules.mjs';
import {castRules} from '../shared/creative-cast.mjs';

const reviewSystem=await readFile(new URL('./prompts/fidelity.txt',import.meta.url),'utf8')+'\n'+castRules;
const repairSystem=await readFile(new URL('./prompts/repair-creative.txt',import.meta.url),'utf8')+'\n'+castRules;
const MAX_SCENE_REPAIRS=2, MAX_MODEL_REPAIRS=4, MAX_LOCAL_REPAIRS=2;
const parse=value=>typeof value==='string'?JSON.parse(value):structuredClone(value);
const ensure=(ok,msg)=>{if(!ok) throw Error(msg);};
const fields=(row,keys)=>row && typeof row==='object' && !Array.isArray(row) &&
  Object.keys(row).length===keys.length && keys.every(k=>Object.hasOwn(row,k));
const text=(value,limit)=>typeof value==='string' && value.trim() && value.length<=limit;

function uniqueIssues(issues) {
  const seen=new Set();
  return issues.filter(issue=>{
    const key=JSON.stringify([issue.problem,...issue.scene_ids.toSorted()]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function verifyReview(outline,candidate,keys,raw) {
  const review=parse(raw);
  ensure(fields(review,['beats']) && Array.isArray(review.beats) &&
    review.beats.length===outline.story_beats.length,'忠实度审阅必须覆盖全部段落');
  for (const [i,b] of review.beats.entries()) {
    const id=outline.story_beats[i].id;
    ensure(fields(b,['beat_id','evidence','issues']) && b.beat_id===id && Array.isArray(b.issues) &&
      b.issues.length<=20,'忠实度审阅段落或问题列表无效 '+id);
    const group=keys.filter(k=>candidate[k].beat_id===id);
    ensure(text(b.evidence,500) && group.some(k=>candidate[k].script.includes(b.evidence) &&
      b.evidence.trim().length>=Math.min(3,candidate[k].script.trim().length)),id+' 的审阅引文必须逐字来自该段剧本');
    for (const issue of b.issues) {
      ensure(fields(issue,['scene_ids','problem','fix']) && text(issue.problem,1000) && text(issue.fix,1000)
        && Array.isArray(issue.scene_ids) && issue.scene_ids.length && issue.scene_ids.every(k=>group.includes(k))
        && new Set(issue.scene_ids).size===issue.scene_ids.length,id+' 的问题描述或待改场号无效');
      const beat=outline.story_beats[i];
      for (const cue of [beat.narration,beat.subtitle].filter(Boolean)) {
        if (issue.fix.includes(cue) && /缺少|缺失|未出现|遗漏|漏掉/.test(issue.problem) && /加入|补写|添加|增加|补充|补入/.test(issue.fix))
          throw Error(id+' 旁白或字幕已由程序保留，禁止要求在场次正文中重复。');
      }
    }
  }
  return review.beats;
}

// Structural defects must never give a text editor permission to rewrite a
// whole script. Only an identified body or a misplaced locked line is editable.
function hardIssue(outline,candidate,keys,error) {
  const message=error.message;
  const targets=new Set((error.scene_ids??[]).filter(k=>keys.includes(k)));
  if (/原文台词|锁定台词|只允许锁定台词/.test(message)) {
    const locked=new Map(outline.locked_dialogue.map(row=>[row.id,row]));
    const texts=new Set(outline.locked_dialogue.map(row=>row.text));
    for (const b of outline.story_beats) {
      const group=keys.filter(k=>candidate[k].beat_id===b.id);
      const lines=group.flatMap(k=>readDialogue(outline,k,candidate[k]))
        .filter(l=>outline.dialogue_policy.mode==='locked_only' || texts.has(l.text));
      const expected=(b.line_ids??[]).map(id=>locked.get(id));
      let cursor=0;
      const mismatched=[];
      for (const line of lines) {
        const row=expected[cursor];
        if (row && row.text===line.text && row.speaker===line.speaker_id) cursor++;
        else mismatched.push(line.key);
      }
      // An extra line can be located even when its beat spans many scenes.
      // Missing lines with no identifiable source can only be placed by beat.
      const affected=cursor===expected.length || lines.length===expected.length ? mismatched:group;
      for (const k of affected) targets.add(k);
    }
  }
  const scene=keys.find(k=>message.startsWith(k+' '));
  if (!targets.size && scene && !/location_id|段落|估时|出镜地点/.test(message)) targets.add(scene);
  const beat=outline.story_beats.find(b=>message.startsWith(b.id+' 缺少约束 '));
  if (beat) for (const k of keys) if (candidate[k].beat_id===beat.id) targets.add(k);
  if (!targets.size) return null;
  return {scene_ids:[...targets],problem:message,fix:'按确认稿修正此处的正文，保留其他已满足的要求。'};
}

// Only strip a complete, standalone cue that is already preserved verbatim in
// the same approved beat. Never cut a fragment, a spoken line or the last line.
function duplicateCuePatch(outline,candidate,allowed,issues) {
  if (!issues.some(i=>/旁白或字幕重复写入剧情|只能在旁白中提及|请将对白独立成行|旁白和字幕不能/.test(i.problem))) return;
  const edits=[];
  for (const scene_id of allowed) {
    const scene=candidate[scene_id];
    const beat=outline.story_beats.find(b=>b.id===scene.beat_id);
    if (!beat) return;
    const script=withoutCue(scene.script,beat,outline.characters);
    if (!script) return;
    edits.push({scene_id,script});
  }
  return {edits};
}

function patch(candidate,allowed,raw) {
  const change=parse(raw);
  ensure(fields(change,['edits']) && Array.isArray(change.edits) && change.edits.length &&
    change.edits.length<=allowed.length,'修订必须返回非空、限定范围的 edits');
  const seen=new Set(),changed=new Set(),next=structuredClone(candidate);
  for (const edit of change.edits) {
    ensure(fields(edit,['scene_id','script']) && allowed.includes(edit.scene_id) &&
      !seen.has(edit.scene_id) && text(edit.script,60000),'修订越权、场号重复或正文无效');
    const key=edit.scene_id;
    seen.add(key);
    if (candidate[key].script===edit.script) continue;
    next[key].script=edit.script;
    changed.add(key);
  }
  ensure(changed.size,'修订没有改变正文');
  return {next,scene_ids:[...changed]};
}

// Give the reviewer a location-by-location index of recurring props. A name
// hit is a navigation aid, never proof of use or a reason to reject a pronoun.
function propUsage(outline,candidate,keys) {
  const places=new Set(outline.locations.filter(p=>p.visibility==='on_screen').map(p=>p.id));
  const rows=[];
  for (const prop of outline.props) {
    if (prop.visibility!=='on_screen') continue;
    const beats=outline.story_beats.filter(b=>b.entity_ids?.includes(prop.id) &&
      b.entity_ids.filter(id=>places.has(id)).length>1);
    if (!beats.length) continue;
    const occurrences=beats.map(b=>({beat_id:b.id,scenes:keys.filter(k=>candidate[k].beat_id===b.id)
      .map(k=>({scene_id:k,location_id:candidate[k].location_id,named:candidate[k].script.includes(prop.name)}))}));
    rows.push({prop_id:prop.id,name:prop.name,purpose:prop.story_function,occurrences});
  }
  return rows;
}

// A correction has to pass the entire deterministic validator AND an independent
// full review. Only the final pass can be returned to a caller for publication.
export async function runFidelity(outline,raw,model,assemble,writerSystem) {
  const report={passed:false,rounds:[],repairs:[]};
  const attempts=new Map();
  let modelRepairs=0,localRepairs=0,pending=[];
  try {
    // An unavailable reviewer is not a failed content check. Preserve the
    // original transport classification and stop without publishing a script.
    const request=async args=>{
      try {return await model.complete(args);}
      catch (cause) {
        const {code}=nodeIssue(cause);
        throw annotateError(cause,{nodeCode:code==='NODE_FAILED'?'SERVICE_ERROR':code});
      }
    };
    let candidate,retry=true;
    try { candidate=parse(raw); }
    catch (error) {
      // A syntactically broken reply has no editable scene boundaries. Never
      // splice its fragments or infer missing content. Reuse the one format retry.
      if (!(error instanceof SyntaxError)) throw error;
      report.rounds.push({kind:'invalid_write',problem:'首次剧本不是完整 JSON'});
      retry=false;
      candidate=parse(await request({
        system:writerSystem+'\n上次未返回完整 JSON。请从同一大纲独立生成一次，核对每段所有地点均已拆场、总时长无误、最后用两个右花括号闭合。',
        input:structuredClone(outline)
      }));
    }
    const keys=validate('creative_model_output',candidate);
    const ask=(system,task,extra)=>request({system,input:structuredClone({task,outline,candidate,...extra})});
    for (;;) {
      let output,issues,breaks;
      const cast=[];
      try { output=assemble(candidate,cast); }
      catch (error) {
        const issue=hardIssue(outline,candidate,keys,error);
        issues=error.issues??(issue?[issue]:[]);
        if (error.dialogue_breaks) breaks={edits:error.dialogue_breaks};
        if (!breaks && issue && /请将对白独立成行/.test(error.message)) {
          issues.push(...actionIssues(outline,candidate,keys));
        }
        report.rounds.push({kind:'validation',problem:error.message,scene_ids:[...new Set(issues.flatMap(i=>i.scene_ids))],
          ...(error.issues || issues.length>1?{issues}:{})});
        if (!issue) throw error;
      }
      if (output) {
        // A partial patch cannot make an untouched issue disappear simply
        // because a later reviewer overlooked it. Recheck the whole draft.
        const outstanding=uniqueIssues([...pending,...cast]);
        const delivered_cues=output.outline_review.beats.filter(b=>b.narration || b.subtitle)
          .map(({id,scene_ids,narration,subtitle})=>({beat_id:id,scene_ids,narration,subtitle}));
        const prop_usage=propUsage(outline,candidate,keys);
        let beats,correction;
        while (!beats) {
          const response=await ask(reviewSystem,'review_script',{delivered_cues,
            ...(outstanding.length?{pending_issues:outstanding}:{}),
            ...(prop_usage.length?{prop_usage}:{}),...(correction?{correction}:{})});
          try { beats=verifyReview(outline,candidate,keys,response); }
          catch (error) {
            report.rounds.push({kind:'invalid_review',problem:error.message});
            if (!retry) throw error;
            retry=false;
            correction='上次审阅结果无法核验，请重新审阅每段并返回完整 JSON。'+error.message;
          }
        }
        const reported=uniqueIssues(beats.flatMap(b=>b.issues));
        issues=uniqueIssues([...reported,...outstanding]);
        const retained=issues.slice(reported.length);
        report.rounds.push({kind:'review',beats,...(retained.length?{retained}: {})});
        if (!issues.length) return {...output,fidelity_review:{...report,passed:true}};
      }
      const targets=[...new Set(issues.flatMap(i=>i.scene_ids))];
      const local=breaks || !output && duplicateCuePatch(outline,candidate,targets,issues);
      const editable_scene_ids=local?targets:targets.filter(k=>(attempts.get(k)??0)<MAX_SCENE_REPAIRS);
      const exhausted=issues.filter(i=>!i.scene_ids.some(k=>editable_scene_ids.includes(k)));
      const describe=rows=>rows.map(i=>i.scene_ids.join('、')+' '+i.problem).join(' / ');
      ensure(!exhausted.length,'同一场次两轮定向修订后仍有偏差，停止交付。'+describe(exhausted));
      ensure(local?localRepairs<MAX_LOCAL_REPAIRS:modelRepairs<MAX_MODEL_REPAIRS,
        (local?'本地格式修订':'全片模型修订')+'达到上限，停止交付。'+describe(issues));
      const preserve=editable_scene_ids.map(k=>{
        const scene=candidate[k],b=outline.story_beats.find(b=>b.id===scene.beat_id);
        const phrases=[...(b?.action_order??[]),...(b?.reveal_terms??[])].filter(s=>scene.script.includes(s));
        return {scene_id:k,phrases};
      });
      const response=local || await ask(repairSystem,'repair_script',{editable_scene_ids,issues,preserve});
      const {next,scene_ids}=patch(candidate,editable_scene_ids,response);
      if (local) localRepairs++;
      else {
        modelRepairs++;
        for (const k of scene_ids) attempts.set(k,(attempts.get(k)??0)+1);
      }
      // Hard validation can interrupt semantic review. Keep earlier pending
      // findings until at least one of their target scenes actually changed.
      pending=(output?issues:pending).filter(i=>!i.scene_ids.some(k=>scene_ids.includes(k)));
      report.repairs.push({editable_scene_ids,scene_ids,...(local?{method:breaks?'insert_dialogue_break':'remove_duplicate_cue'}:{})});
      candidate=next;
    }
  } catch (error) {
    throw Object.assign(error,{fidelity_review:report});
  }
}
