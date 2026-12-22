// Two additional draws for each of the two frozen, synthetic radio briefs.
import {strict as assert} from 'node:assert';
import {readFile, mkdir, mkdtemp, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {verifyRecord,inspectScenes} from './verify.mjs';
import {createModel} from '../../script_node_v2/gateway.mjs';
import {runScript} from '../../script_node_v2/node.mjs';

if (process.argv.length!==3 || process.argv[2]!=='--live') {
  console.log('加 --live 用两份固定的双语大纲各追加两次剧本请求。');
  process.exit(0);
}
await import('../../shared/standalone-llm-env.mjs');
const root=fileURLToPath(new URL('../runs/phase4/',import.meta.url));
await mkdir(root,{recursive:true,mode:0o700});
const dir=await mkdtemp(join(root,'repeat-'));
console.log('Results:',dir);

async function repeat(id) {
  const record=JSON.parse(await readFile(new URL('./evidence/'+id+'.json',import.meta.url),'utf8'));
  assert(verifyRecord(record).accepted && record.trace.id==='radio');
  const input=record.received;
  for (const draw of [2,3]) {
    const row={id,draw,export_sha256:record.export_sha256,started:new Date().toISOString()};
    const model=createModel(process.env,async (url,init)=>{
      const body=JSON.parse(init.body);
      row.model=body.model;
      assert.deepEqual(JSON.parse(body.messages.find(m=>m.role==='user').content),input);
      const response=await fetch(url,init);
      row.status=response.status;
      return response;
    });
    const start=Date.now();
    let text;
    try {
      const out=await runScript(input,{async complete(args){
        text=await model.complete(args);
        return text;
      }});
      row.raw=JSON.parse(text);
      row.warnings=out.warnings;
      const stats=inspectScenes(input,row.raw);
      console.log(id,draw,stats.scenes,'scenes',JSON.stringify(stats.lines));
    } catch(e) {
      row.error={code:e.nodeCode,message:e.message};
      row.text=text;
      process.exitCode=1;
      console.log(id,draw,row.error);
    }
    row.ms=Date.now()-start;
    row.tokens=model.usage;
    await writeFile(join(dir,id+'-'+draw+'.json'),JSON.stringify(row,null,2)+'\n',{flag:'wx',mode:0o600});
  }
}
await Promise.all(['radio-text','radio-strict'].map(repeat));
