// Read-only. Check any new live batch against its files, or replay this study offline.
import {readdir,readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {strict as assert} from 'node:assert';
import {loadRun,verifyRecord,verifyArchivedRecord,inspectScenes} from './verify.mjs';
import {controls} from './controls.mjs';
import {assemble} from '../../script_node_v2/node.mjs';

const batch=process.argv[2];
const records={};
if (batch) {
  assert(/^live-[A-Za-z0-9]{6}$/.test(batch),'请传入 live- 开头的批次目录名');
  const url=new URL('../runs/phase4/'+batch+'/',import.meta.url);
  for (const item of await readdir(url,{withFileTypes:true})) {
    if (!item.isDirectory() || !/^[a-z]+$/.test(item.name)) continue;
    records[item.name]=await loadRun(fileURLToPath(new URL(item.name+'/',url)));
  }
  assert(Object.keys(records).length,'找不到本批次的测试目录');
} else {
  const root=new URL('./evidence/',import.meta.url);
  for (const file of await readdir(root)) {
    if (file.endsWith('.json') && file!=='repeats.json') records[file.slice(0,-5)]=JSON.parse(await readFile(new URL(file,root)));
  }
}
let sent=0,ok=0;
for (const [label,record] of Object.entries(records)) {
  const a=batch?verifyRecord(record):verifyArchivedRecord(record);
  if (a.receipt) sent++;
  if (a.accepted) ok++;
  else if (batch) process.exitCode=1;
  console.log(label,a.receipt?'V3 一致':'未确认送达',
    a.accepted?[a.beats.length+'段',a.scenes+'场',a.seconds+'秒',a.lines.length+'行对白'].join(' / '):a.error?.message);
}
console.log('各次联调及修订共送达 '+sent+' 次，验收 '+ok+' 次。');
if (!batch) {
  const repeats=JSON.parse(await readFile(new URL('./evidence/repeats.json',import.meta.url)));
  for (const extra of repeats) {
    const base=records[extra.id];
    assert.equal(extra.export_sha256,base.export_sha256);
    const raw=extra.raw??JSON.parse(extra.text);
    const stats=inspectScenes(base.received,raw);
    let verdict='通过';
    try { assemble(base.received,raw); }
    catch(e) { verdict=e.message; }
    console.log('同包复测',extra.id,extra.draw,stats.lines.length+'行对白',verdict);
  }
  for (const c of controls(records))
    console.log('离线改动',c.id,c.description,c.accepted?'未拦截':'拦截 '+c.reason);
}
