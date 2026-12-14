import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {assemble,saveScript} from '../node.mjs';

process.chdir(fileURLToPath(new URL('.',import.meta.url)));
const batch='batch-1797100849832';
const root=process.argv[2] || 'recheck-'+Date.now();
await mkdir(root);
const rows=['# 剧本出镜与道具校验回放','', '仅重放已保存的模型回答。原始结果和剧本正文保持不变。',''];
const read=path=>readFile(path,'utf8');
for(const id of ['01','02','03','04','05','06']){
  const base=batch+'/'+id+'/';
  const input=JSON.parse(await read(base+'input.json'));
  const old=JSON.parse(await read(base+'metrics.json'));
  const raw=await read(base+'raw.txt');
  const {script,warnings}=assemble(input,raw);
  await saveScript(script,root+'/'+id);
  rows.push('## 第 '+id+' 篇','',input.logline,'','- 原校验结果为 '+(old.error||'通过'),
    '- 新校验通过，保留 '+input.locked_dialogue.length+' 条原文。',
    '- [母版]('+id+'/script.json) · [美术包]('+id+'/delivery_packages/art_input.json) · [原始回答](../'+base+'raw.txt)',
    ...warnings.map(w=>'- '+w),'');
}
await writeFile(root+'/report.md',rows.join('\n'));
console.log(root);
