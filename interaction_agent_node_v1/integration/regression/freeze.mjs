// Rebuild the offline evidence for this benchmark from locally archived,
// synthetic-only runs. No user session paths, HTTP headers or environment data.
import {readdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {strict as assert} from 'node:assert';
import {cases} from '../cases.mjs';
import {root,read} from './common.mjs';
import {digest} from './replay.mjs';

const config=await read(new URL('./batches.json',import.meta.url));
const ids=Object.keys(cases);
const rows=new Map();
const files=p=>readdir(p);
async function batch(name,type) {
  assert(/^(live|resume|recheck|repeat|replay|faults)-[a-zA-Z0-9]{6}$/.test(name));
  const dir=join(root,name);
  const records=[];
  for (const id of (await files(dir)).sort()) {
    const loc=join(dir,id),t=await read(join(loc,'trace.json'));
    assert.equal(String(t.id),id);
    if (type==='faults') assert(/^(?:[4-9]|1[0-2])$/.test(id));
    else {
      assert(Object.hasOwn(cases,id));
      assert.deepEqual(t.spec,cases[id]);
    }
    assert(t.finished && (t.error || t.result));
    const record={id,pass:!t.error,stage:t.stage,reason:t.error?.message.replace(/\s+/g,' ').slice(0,300),
      model:t.calls[0]?.returned_model??t.calls[0]?.model,ms:Date.parse(t.finished)-Date.parse(t.started),
      started:t.started,requests:t.calls.map(c=>c.kind),successful:t.calls.filter(c=>c.status===200).length,
      tokens:{input:t.calls.reduce((n,c)=>n+(c.tokens?.in??0),0),output:t.calls.reduce((n,c)=>n+(c.tokens?.out??0),0)},
      failure:t.calls.find(c=>c.failure)?.failure,repairs:t.result?.repairs,followup:t.followup,style:t.style_choice,sync:t.sync_consent};
    records.push(record);
    rows.set(name+'/'+id,{dir:loc,t,record});
  }
  if (type==='rounds') assert.deepEqual(records.map(r=>r.id),ids.toSorted());
  return {name,type,records};
}

const batches=[];
for (const type of ['rounds','followups','faults']) {
  for (const name of config[type]) batches.push(await batch(name,type));
}
async function answers(dir,t) {
  const names=(await files(dir)).filter(n=>/^\d+-(write|review_script|repair_script)\.json$/.test(n))
    .sort((a,b)=>parseInt(a)-parseInt(b));
  const kinds=t.calls.filter(c=>c.role==='script').map(c=>c.kind);
  assert.deepEqual(names.map(n=>n.split('-')[1].split('.')[0]),kinds);
  return Promise.all(names.map(async (n,i)=>({kind:kinds[i],reply:await read(join(dir,n))})));
}
const samples={},faults=[];
for (const id of ids) {
  const name=config.selected?.[id]??config.rounds.at(-1);
  const {dir,t}=rows.get(name+'/'+id);
  assert(t.result && !t.error,'未通过的样本不能作为通过证据 '+id);
  const {dir:source,t:chat}=rows.get((t.resume??t.repeat??name)+'/'+id);
  assert.equal(chat.turns.at(-1).action,'approve');
  const doc=await read(join(source,'approved/outline.json'));
  const packet=await read(join(dir,'wire.json'));
  assert.deepEqual(await read(join(source,'approved/script_input.json')),packet);
  const replies=await answers(dir,t);
  if (t.resume) {
    const first=await read(join(dir,'injected.json'));
    assert.deepEqual(first,await read(join(source,'1-write.json')));
    replies.unshift({kind:'write',reply:first});
  }
  const script=await read(join(dir,'generated/script.json'));
  const report=await read(join(dir,'generated/fidelity_review.json'));
  const outlineReview=await read(join(dir,'generated/outline_review.json'));
  const delivered=join(dir,'generated/delivery_packages');
  assert.deepEqual((await files(delivered)).sort(),['action_input.json','art_input.json','scene_input.json']);
  const package_hashes={};
  for (const file of await files(delivered)) package_hashes[file.slice(0,-5)]=digest(await read(join(delivered,file)));
  const interactions=[];
  for (const [i,c] of chat.calls.entries()) if (c.role==='interaction') {
    interactions.push({kind:c.kind,reply:await read(join(source,'interaction-'+(i+1)+'.json'))});
  }
  samples[id]={name,source:t.resume??t.repeat,doc,packet,interactions,replies,
    actions:chat.turns.map(({action,revision})=>({action,revision})),
    followup:chat.followup,sync:chat.sync_consent,style:chat.style_choice,
    script_hash:digest(script),review_hash:digest(report),outline_hash:digest(outlineReview),package_hashes,stats:t.result};
}
for (let i=4;i<=12;i++) {
  const name=config.faults.find(b=>rows.has(b+'/'+i));
  const {dir,t}=rows.get(name+'/'+i);
  assert(t.result?.passed && !t.error);
  faults.push({name,number:i,source:t.source,description:t.description,injected:t.injected,modified:t.result.modified,
    replies:await answers(dir,t),script_hash:digest(await read(join(dir,'script.json')))});
}
await writeFile(new URL('./snapshot.json',import.meta.url),JSON.stringify({batches,samples,faults},null,2)+'\n');
console.log('已归档',ids.length,'个完整案例、',faults.length,'个定向修复案例及全部批次摘要。');
