// Run one isolated Shot 1 -> Shot 2 trial. No writes to the saved project.
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {createKeyframeConfig} from './gateway.mjs';
import {runKeyframeStage} from './visual-stages.mjs';
import {previewKeyframe,createKeyframe} from '../keyframe_node_v1/node.mjs';
const [source,variant,destination,mode]=process.argv.slice(2);
if(!['D1','D2'].includes(variant)||!['--live','--preview'].includes(mode)||!destination)
  throw Error('用法：node --env-file=.env storyboard_workflow_v1/dual-trial.mjs 项目路径 D1或D2 独立输出目录 --live或--preview');
const runDir=resolve(destination);
const read=async name=>JSON.parse(await readFile(join(source,name),'utf8'));
const {shots:[first,next]}=await read('05_final_storyboard_sheet.json');
const load=(shot,type)=>read('05_media/keyframe/'+shot.shot_id+'_'+type+'.json');
const [a,b,prior]=await Promise.all([load(first,'input'),load(next,'input'),load(first,'result')]);
const keyframeConfig=createKeyframeConfig();
await mkdir(runDir);
const result=await runKeyframeStage([first,next],b.art_assets,{results:[a.camera_setup,b.camera_setup]},{
  keyframeConfig,async keyframeFn(input,config){
    const preview=previewKeyframe(input,config);
    if(preview.writer_messages[1].content.filter(v=>v.type==='image_url').length!==2)throw Error('双图输入缺失');
    if(mode==='--preview')return {status:'succeeded',preview};
    return createKeyframe(input,config);
  }
},{runDir,onlyShotId:next.shot_id,previous:{results:[prior]},keyframeRoutes:{[next.shot_id]:variant}});
const {status,stage,issue,used_route,first_frame_image,placement_plan,prompt_fields}=result.shot_attempt;
const summary={variant,status,stage,issue,used_route,first_frame_image,placement_plan,prompt_fields,
  vision:keyframeConfig.visionModel||keyframeConfig.textModel,image:keyframeConfig.model,duration_ms:result.duration_ms};
await writeFile(join(runDir,'trial.json'),JSON.stringify(summary,null,2));
console.log(runDir,status,stage,issue?.slice(0,180),first_frame_image);
if(status!=='succeeded')process.exitCode=1;
