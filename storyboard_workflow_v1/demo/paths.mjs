import {mkdir,readFile,readdir,realpath,writeFile} from 'node:fs/promises';
import {basename,join,resolve,relative,isAbsolute,sep} from 'node:path';

export const defaultDemoRoot=resolve(import.meta.dirname,'../runs/studio');
export const demoRoot=()=>resolve(process.env.WTV_DEMO_DIR||defaultDemoRoot);
export function demoPort() {
  const port=process.env.WTV_DEMO_PORT||'3793';
  if (!/^\d+$/.test(port) || Number(port)>65535) throw Error('WTV_DEMO_PORT 应为 0 至 65535 的整数');
  return Number(port);
}

// 只接受空目录和已初始化的离线目录。防止演示误用已有生产数据。
export async function prepareDemoRoot(root=demoRoot()) {
  const production=resolve(import.meta.dirname,'../workflow-data');
  const real=async p=>realpath(p).catch(e=>{if(e.code==='ENOENT')return resolve(p);throw e;});
  const normalized=await real(root);
  const rel=relative(await real(production),normalized);
  if ((!isAbsolute(rel) && rel!=='..' && !rel.startsWith('..'+sep)) || basename(normalized).startsWith('workflow-run-'))
    throw Error('请将离线演示保存到独立目录，不可指向正式项目。');
  const tag=join(root,'.wordtovideo-replay');
  const version='WordToVideo offline replay v1\n';
  await mkdir(root,{recursive:true});
  const files=await readdir(root);
  if (files.includes(basename(tag))) {
    if (await readFile(tag,'utf8')!==version) throw Error('演示目录标记无法识别，请检查 WTV_DEMO_DIR。');
  } else {
    if (files.length) throw Error('演示目录非空，未写入。请使用空目录。');
    await writeFile(tag,version,{flag:'wx'});
  }
  return root;
}
