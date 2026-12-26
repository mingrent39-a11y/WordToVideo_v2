import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createSession,runTurn,productionResources,validateSession} from '../../interaction_agent_node_v1/node.mjs';
import {turnMode} from '../../interaction_agent_node_v1/conversation.mjs';
import {updateRequirements} from '../../interaction_agent_node_v1/requirements.mjs';
import {createModel} from '../../interaction_agent_node_v1/gateway.mjs';
import {createWorkflowModels} from '../gateway.mjs';
import {previewAtlas} from '../../scene_atlas_node_v2/node.mjs';

const read=name=>JSON.parse(readFileSync(new URL(name+'.json',import.meta.url),'utf8'));
const answer=id=>read('outline-responses/'+id);
const lengths=[30,48,12,48,40,72,36,30,600,30];
const completeOnce=response=>{
  let count=0;
  return {correctInvalidOutput:true,reviewEdits:true,complete:async()=>{
    assert.equal(++count,1,'首轮不能触发补问或纠错');
    return JSON.stringify(response);
  }};
};
const start=id=>runTurn(createSession(),id==='09'?answer(id):read(id),completeOnce(answer(id)),{resources:productionResources});

for (const [index,duration] of lengths.entries()) {
  const id=String(index+1).padStart(2,'0');
  test('压测 '+id+(id==='09'?' 恢复稿':' 原始回复')+' 可定稿交接，保留画幅和图集边界',async()=>{
    const {session,readiness}=await start(id);
    validateSession(session);
    assert.equal(readiness.can_approve,true,JSON.stringify(readiness.issues));
    assert.deepEqual(session.requirement_checks.filter(c=>c.status!=='mapped'),[]);
    assert.equal(session.approved_revision,null);
    const {script_input:p,session:approved}=await runTurn(session,{approve:true,
      script_settings:{style_id:id==='08'?'minimal_soft':'3d_animation'}});
    validateSession(approved);
    assert.equal(p.timing.target_duration_sec,duration);
    assert.equal(p.story_beats.reduce((n,b)=>n+b.duration_sec,0),duration);
    assert.equal(p.production_settings.aspect_ratio,['03','10'].includes(id)?'9:16':id==='04'?'1:1':'16:9');
    const report=await previewAtlas(p);
    assert.equal(report.status,id==='08'?'needs_input':'ready',JSON.stringify(report));
    if (id==='08') assert.deepEqual(report.selections.filter(row=>!row.atlas_id).map(row=>row.name),['临时培训室']);
    if (id==='02') {
      assert.equal(p.locked_dialogue.length,8);
      assert.deepEqual(p.story_beats.flatMap(b=>b.line_ids),Array.from({length:8},(_,i)=>'s1_l'+(i+1)));
      assert.deepEqual(p.locked_dialogue.map(l=>p.characters.find(c=>c.id===l.speaker).name+': '+l.text),read(id).sources[0].text.split('\n'));
      assert.equal(session.requirement_checks.some(c=>c.targets.includes('outline.story_beats[b8]')),true);
    }
    if (['01','10','07','08'].includes(id)) {
      const slots=p.story_beats.flatMap(b=>b.dialogue_slots??[]);
      assert.equal(p.locked_dialogue.length,0);
      assert.equal(p.dialogue_policy.exact_lines,slots.length);
      assert.ok(slots.every(slot=>read(id).user_text.includes('「'+slot.text+'」')));
      if (id==='01'||id==='10') {
        assert.deepEqual(slots.map(s=>p.characters.find(c=>c.id===s.speaker_id).name),
          id==='01'?['林乔','陈越','陈越']:['陈越','林乔','林乔']);
        assert.ok(slots[2].after_action);
      }
    }
  });
}
test('压测 03 分散保存的形式和禁令逐项核对，缺词、局部限制或正向要求不能充数',async()=>{
  const {session}=await start('03');
  const row=(s,topic)=>s.requirement_checks.find(c=>c.topic===topic);
  assert.deepEqual(row(session,'形式').targets,['brief.format','brief.target_duration_sec','brief.aspect_ratio']);
  assert.deepEqual(row(session,'画面禁忌').targets,['outline.constraints[k1]','outline.constraints[k3]']);
  for(const topic of ['形式','画面禁忌'])assert.equal(row(session,topic).status,'mapped');
  for(const change of [
    b=>b.aspect_ratio='16:9',b=>b.target_duration_sec=13,b=>b.format='竖屏短视频故事'
  ]){
    const draft=structuredClone(session);
    change(draft.draft.brief);
    updateRequirements(draft);
    assert.equal(row(draft,'形式').status,'unmapped');
  }
  for(const change of [
    c=>c[0].text=c[0].text.replace('、倒影',''),c=>c[0].beat_id='b1',
    c=>c[2].text=c[2].text.replace('不出现','出现'),c=>c[2].text+='但允许数字。'
  ]){
    const draft=structuredClone(session);
    change(draft.draft.outline.constraints);
    updateRequirements(draft);
    assert.equal(row(draft,'画面禁忌').status,'unmapped');
  }
});
test('压测 06 内容禁令不阻止明确起稿，推迟或只讨论仍然有效',()=>{
  const content=read('06').user_text.replace('敲击动作只发生在走廊，音箱重放和对应的敲击算同一个事件。','每次敲击只算一次动作，别把声音重放写成新动作。');
  assert.equal(turnMode(createSession(),content).mode,'compose');
  for (const suffix of ['先别写。','别把它写成大纲。','只讨论。','不要把故事写成初稿。'])
    assert.equal(turnMode(createSession(),content+suffix).mode,'clarify');
});
test('压测 01 有明确原句约束时不采纳改过的标点，纠错最多一次',async()=>{
  const bad=answer('01');
  bad.patch.outline.story_beats.upsert[0].dialogue_slots[0].text='是你写的吗';
  let n=0;
  const initial=createSession();
  await assert.rejects(runTurn(initial,read('01'),{correctInvalidOutput:true,complete(){n++;return bad;}}),/指定对白/);
  assert.equal(n,2);
  assert.equal(initial.revision,0);
});
test('明确的听者不能被归为说话人，用户没有要求逐字保留时不替用户改稿',async()=>{
  const bad=answer('10');
  const beats=bad.patch.outline.story_beats.upsert;
  beats[0].dialogue_slots[0].speaker_id='c1';
  const corrections=[];
  const {session}=await runTurn(null,read('10'),{correctInvalidOutput:true,complete:({input})=>{
    if (input.correction) {
      corrections.push(input.correction.error);
      return answer('10');
    }
    return bad;
  }});
  assert.equal(corrections.length,1);
  assert.match(corrections[0],/林乔是听者/);
  assert.deepEqual(session.draft.outline.story_beats.map(b=>b.dialogue_slots[0].speaker_id),['c2','c1','c1']);
  const {alignQuotedDialogue}=await import('../../interaction_agent_node_v1/quoted-dialogue.mjs');
  const draft=structuredClone(session.draft);
  draft.outline.story_beats[2].dialogue_slots[0].speaker_id='c2';
  const before=structuredClone(draft);
  for(const user of ['林乔说「生日快乐！」，这只是举例，可以改写。','墙上写着「生日快乐！」，原文逐字保留，无其他对白。',
    '林乔说「生日快乐！」，可以增写其他对白。']) {
    alignQuotedDialogue(draft,user);
    assert.deepEqual(draft,before);
  }
});
test('压测 02 旧要求重绑保留来源，后续改稿不能用整组路径替代稳定 ID',async()=>{
  const {session}=await start('02');
  const c=session.requirement_checks.find(c=>c.quote==='分八段，每段 6 秒');
  const link={id:c.id,targets:['outline.story_beats[b1]']};
  const edit={intent:'edit',reply:'维持原要求。',patch:{outline:{logline:session.draft.outline.logline+' 两人一起读书。'}},
    notes:answer('02').notes.filter(n=>n.quote===c.quote).map(n=>({...n,targets:link.targets})),requirement_links:[link]};
  const next=await runTurn(session,'把「'+c.quote+'」重新关联到首段。',{complete:()=>edit});
  assert.deepEqual(next.session.requirement_checks.find(k=>k.id===c.id).targets,link.targets);
  const invalid=structuredClone(edit);
  invalid.notes[0].targets=['outline.story_beats'];
  await assert.rejects(runTurn(session,'更新大纲',{complete:()=>invalid,correctInvalidOutput:true}),/稳定 ID/);
  invalid.notes=[];
  invalid.requirement_links[0].id='missing';
  await assert.rejects(runTurn(session,'请省略 notes，重绑要求。',{complete:()=>invalid}),/要求编号/);
});
test('压测 09 长大纲独立超时和流式传输，兼容 JSON，响应中断不能重发',async()=>{
  const env={WORKFLOW_API_KEY:'test-key',WORKFLOW_MODEL:'test-only',WORKFLOW_API_URL:'https://example.invalid/fixture'};
  const models=createWorkflowModels(env);
  assert.equal(models.interactionModel.timeoutMs,600000);
  assert.equal(models.interactionModel.stream,true);
  assert.equal(models.scriptModel.timeoutMs,180000);
  assert.equal(createWorkflowModels({...env,INTERACTION_TIMEOUT_MS:'-8'}).interactionModel.timeoutMs,600000);
  const response=data=>new Response(data,{headers:{'content-type':'text/event-stream'}});
  const sse='data: '+JSON.stringify({choices:[{delta:{content:'长稿'}}]})+'\n\n';
  const m=createModel(env,async(_,opts)=>{
    assert.equal(JSON.parse(opts.body).stream,true);
    return response(sse+'data: [DONE]\n\n');
  });
  assert.equal(await m.complete({}),'长稿');
  const jsonOnly=createModel({...env,INTERACTION_TIMEOUT_MS:'251000',INTERACTION_STREAM:'off'},async(_,opts)=>{
    assert.equal(JSON.parse(opts.body).stream,undefined);
    return Response.json({choices:[{message:{content:'完整'}}]});
  });
  assert.equal(jsonOnly.timeoutMs,251000);
  assert.equal(await jsonOnly.complete({}),'完整');
  let calls=0;
  await assert.rejects(runTurn(null,read('09'),createModel(env,async()=>{calls++;return response(sse);})),/提前中断/);
  assert.equal(calls,1);
});
