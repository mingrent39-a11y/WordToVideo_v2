import {copyFile,mkdir,rename,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {masterOf} from './scripts.mjs';
import {VIEW_DIRECTIONS} from '../../scene_atlas_node_v2/library/types.mjs';

export async function saveJson(filePath, value) {
  const tmpPath = `${filePath}.${randomUUID()}.tmp`;
  await writeFile(tmpPath, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
  await rename(tmpPath, filePath);
}

export async function exportScript(directory,stage) {
  if(!stage?.script_scope || !stage.revision_id) return;
  const folder=join(directory,'02_script');
  await mkdir(join(folder,'delivery_packages'),{recursive:true});
  if(stage.script_input) await saveJson(join(directory,'01_script_input.json'),stage.script_input);
  if(stage.direction_spec) await saveJson(join(directory,'01_direction_spec.json'),stage.direction_spec);
  await saveJson(join(folder,'script.json'),masterOf(stage));
  if(stage.script_input?.schema_version===3) for(const key of ['outline_review','fidelity_review']) {
    const file=join(folder,key+'.json');
    if(stage[key]) await saveJson(file,stage[key]);
    else await rm(file,{force:true});
  }
  for(const [key,packet] of Object.entries(stage.packages))
    await saveJson(join(folder,'delivery_packages',key+'.json'),packet);
}
export async function exportActions(directory,stage) {
  if(!stage?.revision_id) return;
  const folder=join(directory,'03_actions');
  await mkdir(folder,{recursive:true});
  for(const [i,result] of stage.action_results.entries()) {
    const number=String(i+1).padStart(3,'0');
    await saveJson(join(folder,number+'_input.json'),stage.action_inputs[i]);
    await saveJson(join(folder,number+'_result.json'),result);
  }
}
export async function exportBoard(directory,stage) {
  if(!stage?.board_scope || !stage.revision_id) return;
  const folder=join(directory,'04_storyboard');
  await mkdir(folder,{recursive:true});
  for(const [i,result] of stage.storyboard_results.entries()) {
    const number=String(i+1).padStart(3,'0');
    if(stage.storyboard_inputs?.[i]) await saveJson(join(folder,number+'_input.json'),stage.storyboard_inputs[i]);
    await saveJson(join(folder,number+'_result.json'),result);
  }
  await saveJson(join(directory,'05_final_storyboard_sheet.json'),stage.storyboard_sheet);
  const file=join(directory,'05_final_storyboard_sheet.md');
  const tmp=file+'.'+randomUUID()+'.tmp';
  await writeFile(tmp,stage.storyboard_markdown,'utf8');
  await rename(tmp,file);
}

export async function exportAtlas(directory,stage) {
  if(!stage?.manifest_id) return;
  const folder=join(directory,'01_scene_atlas');
  await mkdir(folder,{recursive:true});
  if(stage.scene && stage.all_ready) {
    for(const view of stage.view_versions) {
      if(!/^[a-z][a-z0-9_]*$/.test(view.location_id) || !VIEW_DIRECTIONS.includes(view.direction))
        throw Error('无效的场景包路径');
      const dir=join(folder,'current',view.location_id);
      await mkdir(dir,{recursive:true});
      const target=join(dir,view.direction+'.png');
      const tmp=target+'.'+randomUUID()+'.tmp';
      await copyFile(view.image,tmp);
      await rename(tmp,target);
    }
    await saveJson(stage.sceneFile,stage.scene);
  }
  await saveJson(join(folder,'atlas_resolution.json'),stage);
}

export async function exportArt(directory,stage) {
  if (!stage?.publication_id || !stage.asset_plan) return;
  const folder=join(directory,'05_media','art');
  await mkdir(folder,{recursive:true});
  await saveJson(join(folder,'asset_plan.json'),stage.asset_plan);
  await saveJson(join(folder,'art_assets.json'),stage);
}

export async function exportCameras(directory,stage) {
  if (!stage?.publication_id) return;
  const folder=join(directory,'05_media','camera_fallback');
  await mkdir(folder,{recursive:true});
  for (const camera of stage.results) {
    if (/^[\w.-]+$/.test(camera.shot_id)) await saveJson(join(folder,camera.shot_id+'_result.json'),camera);
  }
}

export async function exportFrames(directory, stage) {
  const media = join(directory, '05_media');
  await mkdir(join(media, 'keyframe'), { recursive: true });
  for (const frame of stage.results) {
    if (/^[\w.-]+$/.test(frame.shot_id)) {
      await saveJson(join(media, 'keyframe', frame.shot_id + '_result.json'), frame);
    }
  }
  await saveJson(join(media, 'storyboard_with_frames.json'), stage.storyboard_sheet);
}

export async function exportVideos(directory,stage) {
  if (!stage?.publication_id) return;
  await mkdir(join(directory,'06_video'), {recursive:true});
  await saveJson(join(directory,'06_video','results.json'),stage);
}
