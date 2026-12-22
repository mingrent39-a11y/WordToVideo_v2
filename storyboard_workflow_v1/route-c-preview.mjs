// Replay each edge independently against saved frames. No model calls or project writes.
import {mkdtemp,readFile,writeFile,copyFile,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {runKeyframeStage} from './visual-stages.mjs';
import {previewKeyframe} from '../keyframe_node_v1/node.mjs';
import {deliveredFrame} from '../keyframe_node_v1/handoff.mjs';

const read=async path=>JSON.parse(await readFile(path,'utf8'));
const root=resolve(process.argv[2]);
const output=await mkdtemp(join(process.cwd(),'route-c-preview-'));
const {shots}=await read(join(root,'05_final_storyboard_sheet.json'));
const folder=join(root,'05_media/keyframe');
const results=[];
for(let i=1;i<shots.length;i++){
  const from=shots[i-1],to=shots[i];
  if(from.scene_id!==to.scene_id)continue;
  const ids=[from.shot_id,to.shot_id];
  if(ids.some(id=>!/^[\w-]+$/.test(id)))throw Error('无效镜号');
  const [a,b]=await Promise.all(ids.map(id=>read(join(folder,id+'_input.json'))));
  const prior=await read(join(folder,from.shot_id+'_result.json'));
  const runDir=await mkdtemp(join(tmpdir(),'route-c-'));
  try{
    const stage=await runKeyframeStage([from,to],b.art_assets,{results:[a.camera_setup,b.camera_setup]},{
      keyframeFn:async input=>{
        const preview=previewKeyframe(input);
        if(input.edit_reference.route_c && preview.image_bindings[0].role!=='previous_frame')
          throw Error('裁切图没有作为编辑底图');
        return {status:'succeeded',first_frame_image:deliveredFrame(prior,from.shot_id)};
      }
    },{runDir,routeC:true,onlyShotId:to.shot_id,previous:{results:[prior]},videoModes:{[from.shot_id]:'continuous'}});
    const attempt=stage.shot_attempt;
    if(attempt.status!=='succeeded')throw Error(attempt.issue);
    const info=attempt.route_c??{reason:'沿用既有编辑模式'};
    if(info.path){
      const name=to.shot_id+'.png';
      await copyFile(info.path,join(output,name));
      info.path=name;
    }
    results.push({from:from.shot_id,to:to.shot_id,...info});
  }finally{await rm(runDir,{recursive:true,force:true})}
}
await writeFile(join(output,'preview.json'),JSON.stringify(results,null,2));
console.log(output);
for(const item of results)console.log(item.to,item.box??item.reason);
