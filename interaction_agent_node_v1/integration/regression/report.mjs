// Render only verified replays. The static viewer below the data block is
// hand-authored. No JS or HTML from a recorded conversation is evaluated.
import {readFile,writeFile} from 'node:fs/promises';
import {cases} from '../cases.mjs';
import {runScript} from '../../../script_node_v2/node.mjs';
import {snapshot,replayChat,replayScript,negatives,replayFault} from './replay.mjs';

const {batches,samples,faults}=await snapshot();
const casesView=[];
for (const [id,row] of Object.entries(samples)) {
  const session=await replayChat(id,row);
  const {out,first,changes,stats}=await replayScript(row);
  const {creative_brief:brief,story_beats:beats,visual_style,characters}=row.packet;
  const {constraints}=session.draft.outline;
  const review=out.fidelity_review;
  casesView.push({
    id,name:row.name,source:row.source,label:cases[id].label,watch:cases[id].watch,title:brief.title,goal:brief.goal,
    style:visual_style.label,styleChoice:row.style,lines:stats.lines.length,seconds:stats.seconds,scenes:stats.scenes,
    warnings:out.warnings,recordedWarnings:row.stats.warnings,revision:row.doc.revision,changes,
    turns:session.messages.map(({user,reply,action,revision})=>({user,reply,action,revision})),
    constraints:constraints?.map(r=>r.text)??[],cast:characters.map(c=>c.name+(c.visibility==='mentioned_only'?'（仅提及）':'')),
    beats:beats.map((b,i)=>({
      id:b.id,summary:b.summary,narration:b.narration,subtitle:b.subtitle,actions:b.action_order,reveal:b.reveal_terms,
      seconds:stats.beats[i].seconds,quote:review.rounds.at(-1).beats[i].evidence,
      slots:b.dialogue_slots?.map(s=>characters.find(c=>c.id===s.speaker_id)?.name+(s.text?' · '+s.text:'')),
      scenes:stats.beats[i].keys.map(k=>({key:k,body:out.script[k].script,
        before:changes.includes(k)?first[k].script:undefined,seconds:first[k].estimated_duration_sec,
        place:out.script.locations.find(p=>p.id===first[k].location_id)?.name}))
    }))
  });
}
const tested=await negatives(),checks=[];
for (const [i,f] of tested.entries()) {
  if (i<3) {
    try {await runScript(f.received,{reviewFidelity:true,complete:()=>f.copy});}
    catch (e) {
      if (!e.fidelity_review || e.fidelity_review.repairs.length) throw e;
      checks.push({n:i+1,description:f.description,reason:e.message});
      continue;
    }
    throw Error('结构错误未被拦下');
  }
  const row=faults.find(r=>r.number===i+1);
  const out=await replayFault(f,row);
  const k=row.injected[0];
  checks.push({n:i+1,description:f.description,k,modified:row.modified,before:f.copy[k].script,after:out.script[k].script,
    rounds:out.fidelity_review.repairs.length,reasons:out.fidelity_review.rounds.flatMap(r=>r.kind==='validation'?[r.problem]:
      (r.beats??[]).flatMap(b=>b.issues.filter(i=>i.scene_ids.includes(k)).map(i=>i.problem)))});
}
const file=new URL('./report.html',import.meta.url);
const old=await readFile(file,'utf8');
const data=JSON.stringify({batches,casesView,checks}).replaceAll('<','\\u003c');
const placeholder=/(<script type="application\/json" id="record">)[\s\S]*?(<\/script>)/;
if (!placeholder.test(old)) throw Error('缺少数据容器');
const next=old.replace(placeholder,(_,a,b)=>a+data+b);
if (process.argv.includes('--check')) {
  if (old!==next) throw Error('请重新生成报告');
} else await writeFile(file,next);
console.log('逐段对照和反例记录已核对。');
