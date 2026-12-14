// 两个逐篇审阅修订，保留未经改动的首轮数据。只针对本次样本。
import {assemble,saveScript} from '../../node.mjs';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
process.chdir(fileURLToPath(new URL('.',import.meta.url)));
const {pairs}=JSON.parse(await readFile('metrics.json','utf8'));
for (const [index,from,to] of [
  [0,'好让 Oliver 第一天来就有人挨着他坐','打算在 Oliver 入学第一天坐在他身旁'],
  [1,'\n\nGreat! Can you make robots,Sarah?', '\n\nBinbin: Great! Can you make robots,Sarah?']
]){
  const {id,input,runs}=pairs[index];
  const o=JSON.parse(await readFile(runs[1].dir+'/raw.txt','utf8'));
  assert.equal(o.scene_001.script.split(from).length,2);
  o.scene_001.script=o.scene_001.script.replace(from,to);
  const {script,warnings}=assemble(input,o);
  const dir='reviewed/'+id;
  await mkdir(dir,{recursive:true});
  await saveScript(script,dir+'/result');
  await writeFile(dir+'/review.json',JSON.stringify({from,to,warnings},null,2));
  console.log(id,warnings);
}
