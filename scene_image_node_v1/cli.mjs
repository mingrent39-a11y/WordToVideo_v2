import {readFile} from 'node:fs/promises';
import {previewSceneImage,runSceneImage} from './node.mjs';

const read=async file=>JSON.parse(await readFile(file,'utf8'));
const [file,mode,target,...extra]=process.argv.slice(2);
try {
  if(!file || !target || !['--live','--preview'].includes(mode) || extra.length)
    throw Error('用法：node cli.mjs <input.json> --preview <design.json> 或 --live <新输出目录>');
  const input=await read(file);
  if(mode==='--preview') {
    console.log(JSON.stringify(previewSceneImage(input,await read(target)),null,2));
  } else {
    const {createSceneImageModels}=await import('../storyboard_workflow_v1/gateway.mjs');
    const result=await runSceneImage(input,{
      ...createSceneImageModels(),outputDir:target,
      onProgress:step=>console.error({design:'正在设计空间…',image:'正在生成四宫格…',split:'正在拆分和校验…'}[step]),
    });
    console.log(JSON.stringify(result,null,2));
  }
} catch(error) {
  console.error(error.message);
  process.exitCode=1;
}
