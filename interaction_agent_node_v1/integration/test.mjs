import test from 'node:test';
import {strict as assert} from 'node:assert';
import {readFile,readdir} from 'node:fs/promises';
import {cases} from './cases.mjs';
import {controls} from './controls.mjs';
import {verifyArchivedRecord,verifyRecord,verifyReceipt,inspectScenes} from './verify.mjs';
import {assemble} from '../../script_node_v2/node.mjs';

const groups=['repair','lesson','ad-sync','science-retry','comedy-language','canal','radio-strict','archive-cast'];
const files=new URL('./evidence/',import.meta.url);
const records={};
for (const file of await readdir(files)) {
  if (file.endsWith('.json')) records[file.slice(0,-5)]=JSON.parse(await readFile(new URL(file,files)));
}
const {repeats}=records;
delete records.repeats;

test('相同的八组初始需求，未确认的首轮不会把草稿送到剧本模型',()=>{
  for (const [id,spec] of Object.entries(cases)) {
    const row=records[id];
    assert.deepEqual(row.trace.spec,spec);
    assert.equal(row.trace.turns[0].action,'discuss');
    if (!row.received) assert(!row.trace.calls.some(c=>c.role==='script'));
  }
});

for (const [key,r] of Object.entries(records)) {
  if (!r.received) continue;
  test('导出、请求和剧本原文回放 / '+key,()=>{
    const audit=verifyArchivedRecord(r);
    assert(audit.receipt);
    if (r.trace.error) {
      assert(!r.output_sha256);
      assert.throws(()=>assemble(r.received,r.raw),{message:r.trace.error.message});
    } else {
      assert(audit.accepted);
      assert.equal(r.received.visual_style.style_id,r.trace.spec.style);
      assert.equal(audit.beats.length,r.received.story_beats.length);
    }
  });
}
test('八份最终样本逐段验收，七份定时和一份自由时长',()=>{
  const sums={beats:0,scenes:0,seconds:0,narration:0,subtitle:0,locked:0};
  const expected=[40,24,12,32,30,240,36,null];
  for (const [i,key] of groups.entries()) {
    const r=records[key],p=r.received,a=verifyArchivedRecord(r);
    assert.equal(p.timing.mode,expected[i]?'exact':'flexible');
    if (expected[i]) assert.equal(a.seconds,expected[i]);
    sums.beats+=a.beats.length;
    sums.scenes+=a.scenes;
    sums.seconds+=a.seconds;
    sums.locked+=p.locked_dialogue.length;
    for (const b of p.story_beats) {
      for (const k of ['narration','subtitle']) if (b[k]) sums[k]++;
    }
  }
  assert.deepEqual(sums,{beats:32,scenes:43,seconds:480,narration:7,subtitle:5,locked:6});
});

test('缺少首段、角色描述、原句、创作限制或旁白时，收包审计能发现差异',()=>{
  for (const [key,change] of [
    ['repair',p=>p.story_beats.shift()],['repair',p=>delete p.characters[0].description],
    ['lesson',p=>p.locked_dialogue.pop()],['ad-sync',p=>p.constraints.pop()],
    ['science-retry',p=>delete p.story_beats[0].narration]
  ]) {
    const {doc,received}=records[key],copy=structuredClone(received);
    change(copy);
    assert.throws(()=>verifyReceipt(doc,copy),assert.AssertionError);
  }
});

test('定向修改从原稿出发，语言和出镜权限均只改变指定字段',()=>{
  for (const [first,next] of [['comedy','comedy-language'],['ad','ad-sync'],['radio','radio-strict'],
      ['radio','radio-text'],['archive-retry','archive-cues'],['archive-cues','archive-cast']]) {
    const {draft,doc}=records[first],from=draft??doc;
    assert.deepEqual(records[next].previous,{brief:from.brief,outline:from.outline,locked_dialogue:from.locked_dialogue});
  }
  const changed=structuredClone(records.comedy.draft);
  changed.brief.language='中文';
  const {brief,outline,locked_dialogue}=records['comedy-language'].doc;
  assert.deepEqual(changed,{brief,outline,locked_dialogue});
  const cast=structuredClone(records['archive-cues'].received);
  cast.characters[0].visibility='mentioned_only';
  assert.deepEqual(cast,records['archive-cast'].received);
});

test('广告改稿的旧文案流向可复现，补改后从大纲、母版和三个包同时消失',()=>{
  const old='山折，让书站住。',update='山折，给书一座山。';
  for (const key of ['ad','ad-sync']) {
    const {received,raw}=records[key],out=assemble(received,raw);
    assert.equal(out.outline_review.beats.at(-1).subtitle,update);
    assert.equal(out.packages.action_input.logline.includes(old),key==='ad');
    if (key==='ad-sync') assert(!JSON.stringify({received,out}).includes(old));
  }
});

test('相同 V3 原文下，六次双语输出含四份成稿和两份被拦截的重复原句',()=>{
  assert.equal(repeats.length,4);
  for (const item of ['radio-text','radio-strict']) {
    const base=records[item];
    const rows=repeats.filter(r=>r.id===item);
    assert.deepEqual(rows.map(row=>row.draw),[2,3]);
    const first=verifyArchivedRecord(base);
    assert.equal(first.lines.length,item==='radio-text'?5:3);
    for (const r of rows) {
      assert.equal(r.export_sha256,base.export_sha256);
      const raw=r.raw??JSON.parse(r.text);
      const a=inspectScenes(base.received,raw);
      if (item==='radio-strict') {
        assert.deepEqual(a.lines,first.lines);
        assert.deepEqual(a.beats.map(b=>b.lines.length),[1,1,1]);
        assert.equal(assemble(base.received,raw).seconds,36);
      } else {
        assert(!a.checks.locked);
        assert.throws(()=>assemble(base.received,raw),{message:r.error.message});
      }
    }
  }
});

test('离线反例不会更改真实证据，六类硬性错误必须被拦下',t=>{
  const before=JSON.stringify(records);
  const results=controls(records);
  assert.equal(before,JSON.stringify(records));
  assert.equal(results.length,12);
  for (const c of results.slice(0,6)) assert(!c.accepted,c.description);
  for (const c of results.slice(6)) t.diagnostic(c.description+' → '+(c.accepted?'当前未拦截':'已拦截'));
});

test('离线报告中八个可下载样本与原始请求及重放母版、审阅文件完全一致',async()=>{
  const html=await readFile(new URL('./report.html',import.meta.url),'utf8');
  const data=JSON.parse(html.match(/<script id="data" type="application\/json">([\s\S]*?)<\/script>/)[1]);
  assert.deepEqual(data.results.map(c=>c.id),groups.map(id=>records[id].trace.id));
  for (const [i,item] of data.results.entries()) {
    const {raw,received,trace}=records[groups[i]];
    const out=assemble(received,raw);
    assert.deepEqual(item.input,received);
    assert.deepEqual(item.script,out.script);
    assert.deepEqual(item.review,out.outline_review);
    assert.deepEqual(item.warnings,trace.result.warnings);
  }
  assert.equal(data.controls.length,12);
  assert.equal(data.repeats.length,6);
  for (const r of data.repeats) {
    const row=r.n===1?records[r.id]:repeats.find(t=>t.id===r.id&&t.draw===r.n);
    assert.deepEqual(r.lines,inspectScenes(records[r.id].received,row.raw??JSON.parse(row.text)).lines);
  }
});

test('实测请求数量与各阶段分母分开计算，通信失败不计入送达',()=>{
  const rows=Object.values(records);
  const calls=rows.flatMap(r=>r.trace.calls);
  assert.equal(calls.filter(c=>c.role==='interaction').length,37);
  assert.equal(calls.filter(c=>c.role==='script').length+repeats.length,15);
  assert([...calls,...repeats].every(c=>c.status===200&&c.model==='gpt-6-3-astra'));
  assert.equal(Object.keys(cases).filter(k=>records[k].trace.result).length,4);
  assert.equal(rows.filter(r=>r.trace.result).length+repeats.filter(r=>!r.error).length,12);
  const failed=structuredClone(records['archive-cues']);
  failed.trace.calls.find(c=>c.role==='script').status=503;
  assert.equal(verifyRecord(failed).receipt,false);
});

test('展馆初次生成包含三处旁白重复，最终原文逐场没有重复',()=>{
  const cues=records['archive-cues'],cast=records['archive-cast'];
  const duplicated=row=>row.received.story_beats.filter(b=>b.narration&&Object.keys(row.raw)
    .some(k=>row.raw[k].beat_id===b.id&&row.raw[k].script.includes(b.narration))).map(b=>b.id);
  assert.deepEqual(duplicated(cues),['b1','b2','b5']);
  assert.deepEqual(duplicated(cast),[]);
});
