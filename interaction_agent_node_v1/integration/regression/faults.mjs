// Reuse frozen writing samples, send only reviews and targeted edits to the real gateway.
import {join} from 'node:path';
import {strict as assert} from 'node:assert';
import {runScript} from '../../../script_node_v2/node.mjs';
import {corruptions} from '../controls.mjs';
import {liveBatch,read,write,scriptAdapter} from './common.mjs';

if (process.argv[2]!=='--live') {
  console.log('仅 --live 会将合成反例送入真实模型审阅。');
  process.exit();
}
const records={};
for (const id of ['lesson','radio-strict','repair','ad-sync','science-retry','canal'])
  records[id]=await read(new URL('../evidence/'+id+'.json',import.meta.url));
const faults=corruptions(records);
const ids=process.argv.slice(3).map(Number);
assert(ids.every(i=>Number.isInteger(i)&&i>=4&&i<=12));
await liveBatch('faults',ids.length?ids:[9,10,11,12],async ctx=>{
  const {id,dir,trace}=ctx;
  const {description,received,copy,id:source}=faults[id-1];
  Object.assign(trace,{description,source,stage:'review'});
  const changed=Object.keys(copy).filter(k=>k.startsWith('scene_')&&copy[k].script!==records[source].raw[k].script);
  assert.equal(changed.length,1);
  trace.injected=changed;
  const out=await runScript(received,scriptAdapter(ctx,received,copy));
  const report=out.fidelity_review;
  await write(join(dir,'review.json'),report);
  await write(join(dir,'script.json'),out.script);
  trace.stage='verify';
  const modified=Object.keys(copy).filter(k=>k.startsWith('scene_')&&copy[k].script!==out.script[k].script);
  trace.result={passed:report.passed,modified,repairs:report.repairs.length};
  assert(report.passed && report.repairs.length,'未发现人为注入的偏差');
  assert(modified.includes(changed[0]),'偏差所在场次未得到修正');
  const allowed=new Set(report.repairs.flatMap(r=>r.editable_scene_ids));
  assert(modified.every(k=>allowed.has(k)),'出现未经授权的改动');
});
