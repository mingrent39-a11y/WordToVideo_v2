import {mkdir,rename,rm,writeFile} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {NodeFailure} from '../shared/node-issue.mjs';
import {generateSeedreamImage,previewSeedreamRequest} from '../shared/seedream.mjs';
import {designSchema,validateImageInput,parseDesign,assembleScene} from './contracts.mjs';
import {systemPrompt,buildGridPrompt} from './prompt.mjs';
import {checkImageTools,splitGrid} from './grid.mjs';

export {buildSceneImageInput,inputSchema,designSchema} from './contracts.mjs';
export {systemPrompt,buildGridPrompt};

function imageOptions(input,imageConfig) {
  const ratio=input.aspect_ratio;
  return {...imageConfig,aspectRatio:ratio,size:imageConfig.size || (ratio==='1:1'?'2048x2048':'3072x1728')};
}

export function previewSceneImage(input,design,imageConfig={}) {
  const data=validateImageInput(input);
  const plan=parseDesign(design);
  const prompt=buildGridPrompt(data,plan);
  const request=previewSeedreamRequest({prompt},imageOptions(data,imageConfig),true);
  return {request,scene:assembleScene(data,plan)};
}

const save=(dir,name,value)=>writeFile(join(dir,name),JSON.stringify(value,null,2)+'\n',{flag:'wx'});

// 始终只处理一个地点。即使已经有图集也不负责选图、入库或更改项目版本。
export async function runSceneImage(input,{model,imageConfig={},outputDir,onProgress=()=>{}}={}) {
  const data=structuredClone(validateImageInput(input));
  if(typeof outputDir!=='string' || !outputDir.trim()) throw Error('请为场景图指定新输出目录');
  if(typeof model?.complete!=='function' || !imageConfig.apiKey?.trim())
    throw new NodeFailure('CONFIG_INVALID','请同时配置场景图文本模型和生图密钥');
  const config=imageOptions(data,imageConfig);
  previewSeedreamRequest({prompt:'预检'},config,true);
  await checkImageTools();
  const root=resolve(outputDir);
  await mkdir(dirname(root),{recursive:true});
  // 原子占用本次输出目录，禁止重复提交到同一任务或覆盖历史图。
  await mkdir(root);
  await save(root,'input.json',data);
  await onProgress('design');
  const raw=await model.complete({system:systemPrompt,input:data,schema:designSchema});
  const design=parseDesign(raw);
  const {request,scene}=previewSceneImage(data,design,config);
  await save(root,'design.json',design);
  await writeFile(join(root,'prompt.txt'),request.prompt+'\n',{flag:'wx'});
  await onProgress('image');
  // 每次手动生成最多一个生图请求。请求结果不明时交给用户核对，不自动重发。
  const result=await generateSeedreamImage({prompt:request.prompt},{
    ...config,outputDir:root,retryConnections:false,imageRateGate:{acquire:async()=>{},retry:()=>false},
  },{dirPrefix:'scene-grid-',basename:'grid',label:'场景四宫格',apiKeySetting:'WORKFLOW_IMAGE_API_KEY',
    exactDir:true,singleImage:true});
  if(result.status!=='succeeded') {
    if(result.status==='unknown') throw new NodeFailure('SUBMISSION_UNKNOWN',result.issue);
    throw Object.assign(Error(result.issue),{stage:result.stage});
  }
  await onProgress('split');
  // root 已由本次请求独占。Windows 上 mkdtemp 对深层项目目录有额外长度限制。
  const stage=join(root,'.tmp');
  await mkdir(stage);
  const packageDir=join(root,'scene_package');
  try {
    const grid=await splitGrid(result.file_path,stage,data,scene);
    await save(stage,'scene.json',scene);
    await save(root,'grid.json',grid);
    await rename(stage,packageDir);
    return {status:'needs_review',scene,packageDir,grid};
  } finally {
    await rm(stage,{recursive:true,force:true});
  }
}
