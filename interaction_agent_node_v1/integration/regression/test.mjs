import test from 'node:test';
import {strict as assert} from 'node:assert';
import {runScript} from '../../../script_node_v2/node.mjs';
import {requestGuard} from './common.mjs';
import {cases} from '../cases.mjs';
import {snapshot,negatives,replayChat,replayScript,replayFault} from './replay.mjs';

const {samples,batches,faults}=await snapshot();
const negative=await negatives();

test('每一轮保留全部案例的实际结果，复测不替换首轮结果',()=>{
  assert.deepEqual(Object.keys(samples),Object.keys(cases));
  for (const b of batches.filter(b=>b.type==='rounds')) {
    assert.deepEqual(b.records.map(r=>r.id).sort(),Object.keys(cases).sort());
    for (const row of b.records) {
      assert.equal(row.pass,!row.reason);
      assert(row.requests.includes('chat'));
      if (row.pass) assert(row.requests.includes('write') && row.requests.includes('review_script'));
    }
  }
  assert.equal(faults.length,9);
});

for (const [id,row] of Object.entries(samples)) {
  test(cases[id].label+' · 重放真实交互，核对逐字段交付和完整剧本',async()=>{
    const session=await replayChat(id,row);
    assert.equal(session.revision,row.doc.revision);
    const {out,stats}=await replayScript(row);
    assert(out.fidelity_review.passed);
    assert.equal(out.outline_review.beats.length,row.packet.story_beats.length);
    const beats=stats.beats;
    if (id==='repair') {
      assert.match(beats[1].text,/三枚铜扣[\s\S]*白瓷碟[\s\S]*第三枚[\s\S]*停手/);
      assert(!beats.slice(0,-1).some(b=>b.text.includes('星图')));
      assert(beats.at(-1).text.includes('星图'));
    }
    if (id==='lesson') {
      assert.deepEqual(stats.lines,cases.lesson.turns[1].sources[0].text.split('\n'));
      assert.match(beats[2].text,/摆动[\s\S]*笑[\s\S]*Nora: What's in the box\?/);
    }
    if (id==='ad') {
      assert(!JSON.stringify(row.packet).includes('山折，让书站住'));
      assert.deepEqual(row.packet.story_beats.map(b=>b.subtitle??null),[null,null,'山折，给书一座山。']);
      assert(!beats.some(b=>b.text.includes('山折，给书一座山。')));
    }
    if (id==='science') {
      const cues=out.outline_review.beats;
      const n=v=>(v.match(/\p{Script=Han}/gu)??[]).length;
      assert.equal(cues.length,4);
      assert(cues.every(b=>b.narration && b.subtitle && n(b.subtitle)<=8));
      assert(n(cues.map(b=>b.narration).join(''))<=64);
    }
    if (id==='comedy') {
      assert.equal(stats.lines.length,3);
      assert.match(stats.lines.at(-1),/^老周: /);
      assert.match(beats.at(-1).text,/掰开[\s\S]*(?:空|馅)/);
    }
    if (id==='canal') {
      assert.equal(stats.seconds,240);
      for (const i of [1,5]) assert(beats[i].places.length>=2);
      assert.match(beats[4].text,/竹篓/);
      assert.match(beats[5].text,/红绳/);
    }
    if (id==='radio') {
      assert.equal(stats.lines.length,3);
      assert.equal(stats.lines[0],'夏安: Can you hear it?');
      assert.match(stats.lines[1],/^夏安: .*\p{Script=Han}/u);
      assert.equal(stats.lines[2],'阿岚: Now I can.');
    }
    if (id==='archive') {
      const narrations=out.outline_review.beats.map(b=>b.narration??'');
      assert.equal(narrations.join('').split('陆芷').length,2);
      assert(narrations.at(-1).includes('陆芷'));
      assert(!beats.some(b=>b.text.includes('陆芷')));
      assert.equal(row.packet.timing.mode,'flexible');
    }
  });
}

for (const [index,fault] of negative.entries()) {
  test('偏差对照 '+(index+1)+' · '+fault.description,async()=>{
    if (index<3) {
      let calls=0;
      const model={reviewFidelity:true,complete(){calls++;return structuredClone(fault.copy);}};
      await assert.rejects(runScript(fault.received,model),e=>e.fidelity_review?.passed===false && e.fidelity_review.repairs.length===0);
      assert.equal(calls,1);
    } else {
      const row=faults.find(r=>r.number===index+1);
      const out=await replayFault(fault,row);
      assert(out.fidelity_review.repairs.length>=1);
    }
  });
}

test('跨地点复审收到逐场的道具使用索引，提示核对用途，未提全名不自动要求补拍',async()=>{
  const row=samples.canal,raw=row.replies.findLast(c=>c.kind==='write').reply;
  const requests=[];
  const model={reviewFidelity:true,complete({input}){
    requests.push(input);
    const answer=row.replies[requests.length-1];
    assert.equal(input.task??'write',answer.kind);
    return structuredClone(answer.reply);
  }};
  const output=await runScript(row.packet,model);
  const review=requests.find(q=>q.task==='review_script');
  const rope=review.prop_usage.find(p=>p.name.includes('红绳'));
  assert(rope.purpose.includes('水位'));
  for (const i of [1,5]) {
    const id=row.packet.story_beats[i].id;
    const scenes=rope.occurrences.find(b=>b.beat_id===id).scenes;
    assert(new Set(scenes.map(s=>s.location_id)).size>=2);
    for (const s of scenes) {
      assert.equal(raw[s.scene_id].beat_id,id);
      assert.equal(s.named,review.candidate[s.scene_id].script.includes(rope.name));
    }
  }
  assert(output.warnings.some(w=>w.includes('b2') && w.includes('红绳') && w.includes('上游闸口')));
  assert(!output.warnings.some(w=>w.includes('b5') && w.includes('多地操作')));
  assert(!JSON.stringify(output.packages).includes('prop_usage'));
});

test('真实回归的并发任务共用一个上限，权限、额度或限流拒绝时停止新请求',()=>{
  assert.throws(()=>requestGuard('0'),/正整数/);
  const guard=requestGuard('2');
  guard.begin();guard.begin();
  assert.throws(()=>guard.begin(),/上限/);
  for (const code of [401,402,403,429]) {
    const g=requestGuard();
    g.begin(); g.status(code);
    assert.throws(()=>g.begin(),new RegExp(String(code)));
  }
});
