// Independent V3 regression. Only synthetic prompts or a prior synthetic approved
// packet from this runner. The script never loads a user session or calls a workflow.
import {parseArgs,isDeepStrictEqual as same} from 'node:util';
import {strict as assert} from 'node:assert';
import {join} from 'node:path';
import {rename} from 'node:fs/promises';
import {cases} from '../cases.mjs';
import {verifyReceipt,inspectScenes} from '../verify.mjs';
import {createSession,runTurn,productionResources,buildScriptInput} from '../../node.mjs';
import {exportOutline} from '../../storage.mjs';
import {createModel} from '../../gateway.mjs';
import {runScript,saveScript} from '../../../script_node_v2/node.mjs';
import {liveBatch,read,write,scriptAdapter,root} from './common.mjs';

const {values}=parseArgs({options:{live:{type:'boolean'},case:{type:'string'},repeat:{type:'string'},recheck:{type:'string'},resume:{type:'string'},replayChat:{type:'string'}}});
const ids=values.case==='all'?Object.keys(cases):values.case?.split(',')??[];
if (!values.live || !ids.length || !ids.every(id=>Object.hasOwn(cases,id))) {
  console.log('指定 --live --case all 或逗号分隔的已登记案例名。可加 --repeat live-批次号复用同一合成大纲。');
  process.exit(values.live?2:0);
}
assert.equal(new Set(ids).size,ids.length);
assert([values.repeat,values.recheck,values.resume,values.replayChat].filter(x=>x!==undefined).length<=1);
const priorBatch=values.repeat??values.recheck??values.resume;
if (priorBatch!==undefined) assert(/^live-[a-zA-Z0-9]{6}$/.test(priorBatch));

async function converse(ctx) {
  const {trace,dir,id,transport,log}=ctx;
  const spec=cases[id];
  let session=createSession();
  const model=createModel(undefined,transport('interaction'));
  if (values.replayChat!==undefined) {
    assert(/^live-[a-zA-Z0-9]{6}$/.test(values.replayChat));
    const from=join(root,values.replayChat,id);
    const prior=await read(join(from,'trace.json'));
    assert(prior.id===id && same(prior.spec,spec));
    const live=model.complete.bind(model);
    trace.replayed_answers=[];
    // Simulate the exact original user turns and recorded model replies until
    // reaching a new operation such as a previously blocked outline review.
    model.complete=async args=>{
      const kind=args.input.task??(args.input.correction?'correction':args.input.tool_results?.length?'tool':'chat');
      const i=trace.replayed_answers.length;
      if (prior.calls[i]?.role!=='interaction' || prior.calls[i].kind!==kind) return live(args);
      trace.replayed_answers.push(i+1);
      return read(join(from,'interaction-'+(i+1)+'.json'));
    };
  }
  const send=async (msg)=>{
    const result=await runTurn(session,msg,trace.stage==='chat'?model:undefined,{resources:productionResources});
    session=result.session;
    const latest=session.messages.at(-1);
    trace.turns.push({...latest,phase:result.phase,issues:result.readiness.issues,warnings:result.readiness.warnings});
    if (trace.stage==='chat') assert(!result.script_input && session.approved_revision===null);
    if (result.changes.length) await write(join(dir,'v'+session.revision+'.json'),session.draft);
    if (session.review?.turn===session.turn_number) await write(join(dir,'review-v'+session.revision+'.json'),session.review);
    log(latest.action,'v'+session.revision,result.readiness.issues.join(' / '));
    return result;
  };
  trace.stage='chat';
  let result;
  for (const [i,msg] of spec.turns.entries()) {
    result=await send(msg);
    if (i===0) assert(!session.draft.outline.story_beats.length,'未经要求第一轮就起草');
  }
  assert(result.phase==='drafted','明确要求起稿但未生成大纲');
  trace.preflight=result.script_preflight;
  // Synthetic author turns are explicitly logged. Never waive a finding or
  // change the production agent's approval rules just to complete a test.
  if (id==='repair' && result.readiness.findings.some(f=>f.code==='lost_transition' && f.severity==='error' && f.verb==='剪开' && f.previous_beat_id===session.draft.outline.story_beats[1]?.id)) {
    trace.followup='只改第二段，先保留原来剪开黑伞的动作，再让伞上的三枚铜扣依次落入白瓷碟，第三枚落下立即停手。请同步这一段的关键动作顺序，其余内容不变。';
    result=await send(trace.followup);
  }
  if (result.readiness.findings.some(f=>f.code==='stale_copy' && f.paths.some(p=>['title','logline'].includes(p)))) {
    trace.sync_consent=true;
    result=await send({sync_copies:session.revision});
  }
  trace.stage='preflight';
  assert(result.readiness.can_approve,result.readiness.issues.join(' / '));
  const pre=result.script_preflight;
  assert(pre.available && !pre.ready && !pre.approved && pre.preview,pre.issues.join(' / '));
  const settings=pre.needs_style?{style_id:spec.style}:{};
  trace.style_choice=settings.style_id;
  trace.stage='approve';
  result=await send({base_turn:session.turn_number,base_revision:session.revision,approve:true,script_settings:settings});
  assert(result.script_handoff.ready);
  assert.equal(session.revision,session.approved_revision);
  assert(same(session.draft,session.versions.at(-1).draft));
  const temp=await exportOutline(session,dir,{requireScript:true});
  await rename(temp,join(dir,'approved'));
  const packet=await read(join(dir,'approved/script_input.json'));
  assert(same(packet,result.script_input) && same(packet,await buildScriptInput(session)));
  return {packet,doc:await read(join(dir,'approved/outline.json'))};
}

await liveBatch(values.replayChat?'replay':values.resume?'resume':values.repeat?'repeat':values.recheck?'recheck':'live',ids,async ctx=>{
  const {trace,dir,id}=ctx;
  Object.assign(trace,{spec:cases[id],turns:[],repeat:values.repeat,recheck:values.recheck,resume:values.resume,replayChat:values.replayChat});
  let packet,doc,injected;
  if (!priorBatch) ({packet,doc}=await converse(ctx));
  else {
    const from=join(root,priorBatch,id);
    const prior=await read(join(from,'trace.json'));
    assert(prior.id===id && same(prior.spec,cases[id]) && prior.turns.at(-1).action==='approve');
    doc=await read(join(from,'approved/outline.json'));
    if (values.repeat || values.resume) {
      packet=await read(join(from,'approved/script_input.json'));
      if (values.resume) {
        injected=await read(join(from,'1-write.json'));
        await write(join(dir,'injected.json'),injected);
      }
    }
    else {
      trace.stage='recheck';
      const sources=cases[id].turns.flatMap(t=>t.sources??[]);
      const initial=sources.length?(await runTurn(null,{sources})).session:createSession();
      const outline=Object.fromEntries(Object.entries(doc.outline).map(([k,v])=>[k,Array.isArray(v)?{upsert:v}:v]));
      const {session,script_preflight:pre}=await runTurn(initial,{patch:{brief:doc.brief,outline}});
      assert(same(session.draft,{brief:doc.brief,outline:doc.outline,locked_dialogue:doc.locked_dialogue}));
      trace.preflight=pre;
      const settings=prior.style_choice?{style_id:prior.style_choice}:{};
      const done=await runTurn(session,{approve:true,script_settings:settings});
      packet=done.script_input;
      const temp=await exportOutline(done.session,dir,{requireScript:true});
      await rename(temp,join(dir,'approved'));
      assert.deepEqual(await read(join(dir,'approved/script_input.json')),packet);
    }
  }
  trace.stage='receipt';
  verifyReceipt(doc,packet);
  await write(join(dir,'wire.json'),packet);
  trace.stage='script';
  const out=await runScript(packet,scriptAdapter(ctx,packet,injected));
  trace.stage='verify';
  const review=out.fidelity_review;
  const raw=review.rounds[0].kind==='invalid_write'?await read(join(dir,injected?'1-write.json':'2-write.json')):
    injected??await read(join(dir,'1-write.json'));
  assert(review.passed);
  assert.deepEqual(review.rounds.at(-1).beats.map(b=>b.beat_id),packet.story_beats.map(b=>b.id));
  for (const repair of review.repairs) assert(repair.scene_ids.every(k=>repair.editable_scene_ids.includes(k)));
  const final=structuredClone(raw);
  for (const [k,s] of Object.entries(final)) if (k.startsWith('scene_')) {
    if (s.script!==out.script[k].script) assert(review.repairs.some(r=>r.scene_ids.includes(k)));
    s.script=out.script[k].script;
    assert.equal(s.estimated_duration_sec,out.script[k].estimated_duration_sec);
    assert.equal(s.location_id,out.script[k].location_id);
  }
  const stats=inspectScenes(packet,final);
  assert(Object.values(stats.checks).every(Boolean));
  assert.deepEqual(Object.keys(out.packages).sort(),['action_input','art_input','scene_input']);
  await saveScript(out.script,join(dir,'generated'),out.outline_review,review);
  trace.result={seconds:stats.seconds,scenes:stats.scenes,beats:stats.beats.length,lines:stats.lines,
    checks:stats.checks,repairs:review.repairs.length,warnings:out.warnings};
},3);
