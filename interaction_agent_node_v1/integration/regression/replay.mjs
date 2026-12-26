// Fully offline. Feed captured answers to the production entry points, never
// substitute a precomputed review for the validators or a canned final script.
import {strict as assert} from 'node:assert';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createSession,runTurn,productionResources} from '../../node.mjs';
import {runScript} from '../../../script_node_v2/node.mjs';
import {cases} from '../cases.mjs';
import {verifyReceipt,inspectScenes} from '../verify.mjs';
import {corruptions} from '../controls.mjs';

export const digest=o=>createHash('sha256').update(JSON.stringify(o)).digest('hex');
const read=async path=>JSON.parse(await readFile(new URL(path,import.meta.url),'utf8'));
export const snapshot=()=>read('./snapshot.json');

// The historical writer still replays its exact recorded packet. New conversations
// also preserve these two previously dropped user quotes, with stable IDs.
export function expectedDelivery(id,row) {
  const {doc,packet}=structuredClone({doc:row.doc,packet:row.packet});
  if(id==='repair') {
    const exclusions=[
      {id:'r1_8bf4017aaf',text:'不要车站',kind:'content'},
      {id:'r1_9034d02f83',text:'也不要照片',kind:'content'}
    ];
    doc.outline.constraints.push(...exclusions);
    packet.constraints.push(...exclusions);
  }
  return {doc,packet};
}

function player(calls,packet) {
  let cursor=0;
  return {
    correctInvalidOutput:true,reviewEdits:true,reviewFidelity:true,
    complete({input}) {
      const call=calls[cursor++];
      const kind=input.task??(packet?'write':input.correction?'correction':input.tool_results?.length?'tool':'chat');
      assert.equal(call?.kind,kind,'录制请求次序不符，第 '+cursor+' 次');
      if (packet) assert.deepEqual(kind==='write'?input:input.outline,packet);
      return structuredClone(call.reply);
    },
    end(){assert.equal(cursor,calls.length,'存在尚未使用的回答');}
  };
}

export async function replayChat(id,row) {
  const model=player(row.interactions);
  let session=createSession();
  const actions=[];
  const post=async input=>{
    const r=await runTurn(session,input,model,{resources:productionResources});
    session=r.session;
    const {action,revision}=session.messages.at(-1);
    actions.push({action,revision});
    if (action!=='approve') assert(!r.script_input && session.approved_revision===null);
    return r;
  };
  let last;
  for (const [i,turn] of cases[id].turns.entries()) {
    last=await post(turn);
    if (!i) assert.equal(session.draft.outline.story_beats.length,0);
  }
  if (row.followup) last=await post(row.followup);
  if (row.sync) last=await post({sync_copies:session.revision});
  assert(last.readiness.can_approve && last.script_preflight.preview && !last.script_preflight.ready);
  assert.equal(!!row.style,last.script_preflight.needs_style);
  const settings=row.style?{style_id:row.style}:{};
  const final=await post({approve:true,script_settings:settings,base_revision:session.revision,base_turn:session.turn_number});
  assert(final.script_handoff.ready);
  model.end();
  assert.deepEqual(actions,row.actions);
  const {doc,packet}=expectedDelivery(id,row);
  assert.deepEqual(session.draft,{brief:doc.brief,outline:doc.outline,locked_dialogue:doc.locked_dialogue});
  assert.deepEqual(final.script_input,packet);
  return session;
}

export async function replayScript(row) {
  const {doc,packet,replies}=row;
  verifyReceipt(doc,packet);
  const model=player(replies,packet);
  const out=await runScript(packet,model);
  model.end();
  const review=out.fidelity_review;
  assert(review.passed && review.repairs.length<=2 && replies.length<=7);
  assert.equal(digest(out.script),row.script_hash);
  assert.equal(digest(review),row.review_hash);
  assert.deepEqual(review.rounds.at(-1).beats.map(b=>b.beat_id),packet.story_beats.map(b=>b.id));
  assert.deepEqual(Object.keys(out.packages).sort(),['action_input','art_input','scene_input']);
  assert.equal(digest(out.outline_review),row.outline_hash);
  for (const [name,packet] of Object.entries(out.packages)) {
    assert.equal(digest(packet),row.package_hashes[name],name+' 与原始交付目录不符');
    assert(!/"(?:beat_id|prop_usage|dialogue_slots|action_order|fidelity_review|outline_review)"\s*:/.test(JSON.stringify(packet)));
  }
  const first=replies.findLast(c=>c.kind==='write').reply;
  const candidate=structuredClone(first);
  const keys=Object.keys(first).filter(k=>k.startsWith('scene_'));
  const changes=keys.filter(k=>first[k].script!==out.script[k].script);
  for (const fix of review.repairs) assert(fix.scene_ids.every(k=>fix.editable_scene_ids.includes(k)));
  for (const k of changes) {
    assert(review.repairs.some(r=>r.scene_ids.includes(k)));
    candidate[k].script=out.script[k].script;
  }
  for (const k of keys) {
    const {beat_id,...raw}=candidate[k];
    assert.deepEqual(raw,out.script[k]);
    assert.equal(out.outline_review.beats.find(b=>b.scene_ids.includes(k)).id,beat_id);
  }
  const stats=inspectScenes(packet,candidate);
  assert(Object.values(stats.checks).every(Boolean));
  for (const key of ['seconds','scenes','lines']) assert.deepEqual(stats[key],row.stats[key]);
  return {out,first,changes,stats};
}

export async function negatives() {
  const originals={};
  for (const id of ['lesson','radio-strict','repair','ad-sync','science-retry','canal'])
    originals[id]=await read('../evidence/'+id+'.json');
  return corruptions(originals);
}

export async function replayFault(fault,row) {
  const {received,copy,description,id}=fault;
  assert.equal(row.source,id);
  assert.equal(row.description,description);
  const model=player([{kind:'write',reply:copy},...row.replies],received);
  const out=await runScript(received,model);
  model.end();
  assert.equal(digest(out.script),row.script_hash);
  assert(out.fidelity_review.passed);
  const changed=Object.keys(copy).filter(k=>k.startsWith('scene_')&&copy[k].script!==out.script[k].script);
  assert.deepEqual(changed,row.modified);
  assert(row.injected.every(k=>changed.includes(k)));
  assert(changed.every(k=>out.fidelity_review.repairs.some(r=>r.editable_scene_ids.includes(k))));
  return out;
}
