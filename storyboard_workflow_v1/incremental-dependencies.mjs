import {boardAtlasChange} from './state/atlas.mjs';
import {sameActionBudget} from '../action_sequence_node_v3/timing.mjs';
import {isDeepStrictEqual as equal} from 'node:util';
import {needsScript} from './state/outlines.mjs';
import {keyframeRepairRevisions,keyframePlacementRevisions} from './visual-stages.mjs';

// 三个入口的参数命名不同。V2 图集只消费有效画风和按地点指定的图集，省略时沿用项目选择。
function atlasOptions(ws,settings) {
  const saved=ws.atlas_stage?.input;
  const {scene_atlas:atlas,atlas_media:media}=settings.options??{};
  return {
    style:media?.scene_atlas_style ?? atlas?.scene_atlas_style ?? atlas?.style ?? saved?.style ?? 'auto',
    atlasByLocation:media?.scene_atlas_by_location ?? atlas?.scene_atlas_by_location ??
      atlas?.atlas_by_location ?? saved?.atlasByLocation ?? {},
  };
}

function atlasDecision(ws,settings) {
  const input=ws.script_stage?.script?.packages?.scene_input;
  const stage=ws.atlas_stage,prior=stage?.input;
  const atlas=atlasOptions(ws,settings);
  if(!input || !prior) return {reuse:!!stage?.all_ready && !input,target:{atlas}};
  const style=atlas.style==='auto'?input.visual_style.style_id:atlas.style;
  const styleChanged=style!==prior.visual_style?.style_id;
  const locations=index(prior.locations,'id');
  const dirty=new Set(stage.unmatched?.map(row=>row.location_id));
  for(const view of stage.view_versions??[]) if(view.status!=='succeeded') dirty.add(view.location_id);
  let field;
  for(const place of input.locations) {
    const {id}=place;
    if(styleChanged) field='scene_atlas.style';
    else if(!equal(locations.get(id),place)) field='scene_input.locations';
    else if(atlas.atlasByLocation[id]!==prior.atlasByLocation?.[id]) field='scene_atlas.atlas_by_location';
    else continue;
    dirty.add(id);
  }
  if(locations.size!==input.locations.length) field??='scene_input.locations';
  const reuse=!!stage.all_ready && !field && !dirty.size;
  const target={atlas,...(dirty.size && {location_ids:[...dirty]})};
  return {reuse,field,target};
}

function directionChanged(ws) {
  const result=ws.session?.last_result;
  return !!(ws.script_stage?.script?.packages && ws.session?.stage==='confirmed' && result?.script_input &&
    !equal(result.direction_spec??null,ws.script_stage.direction_spec??null));
}

const names=assets=>assets?.map(({id,name})=>[id,name]);

// 与 V2 分镜 modelInput 对齐。外观和对白的局部同步由版本层完成，比较同步后的输入。
// 旧版导入的分镜未保存导演要求时，以当时采用的剧本元数据为准。
function boardChange(ws,scene,input,action) {
  const script=ws.script_stage;
  if(!script.script.packages) return;
  if(!input) return 'storyboard_inputs';
  const id=scene.id,location=scene.location.id;
  const direction=directionChanged(ws)?ws.session.last_result.direction_spec:script.direction_spec;
  const previous=Object.hasOwn(input,'direction_spec')?input.direction_spec:script.direction_spec;
  if(!equal(previous??null,direction??null)) return 'direction_spec';
  if(!equal(input.scene_context,scene.scene_context)) return 'scene_context';
  if(input.location_id!==location) return 'location_id';
  if(!equal(input.action_output?.[id]?.action_sequence,action?.action_sequence)) return 'action_sequence';
  for(const group of ['characters','props']) {
    if(!equal(names(input.art_input?.[group]),names(script.script.packages.art_input[group]))) return 'art_input.'+group;
  }
  return boardAtlasChange(input,ws.atlas_stage);
}

const index=(rows,key)=>new Map(rows?.map(row=>[row[key],row]));

// 预览与 LangGraph select 共用。相机、首帧和美术的文件、内容和历史版本已由快照逐项复核。
export function stageDecision(ws,name,settings) {
  const stage=ws[(name==='camera'?'camera_fallback':name)+'_stage'];
  const fields=new Map();
  if(name==='script') {
    const reuse=!!stage && !needsScript(ws);
    return {reuse,target:{},sync:reuse && directionChanged(ws)?'direction_spec':null};
  }
  if(name==='atlas') return atlasDecision(ws,settings);
  const decision=(key,ids)=>({reuse:!!stage?.all_ready && !ids.length,target:{[key]:ids},fields});
  if(name==='action' || name==='storyboard') {
    const scenes=ws.script_stage?.script?.scenes??[];
    const rows=index(stage?.[name+'_results'],'scene_id');
    const inputs=index(stage?.[name+'_inputs'],name==='action'?'sceneKey':'scene_id');
    const actions=index(ws.action_stage?.action_results,'scene_id');
    const jobs=index(ws.script_stage?.action_inputs,'sceneKey');
    const usesAtlas=settings.visual || !!ws.script_stage?.script?.packages;
    const scene_ids=[];
    for(const scene of scenes) {
      const {id}=scene,row=rows.get(id),input=inputs.get(id),job=jobs.get(id);
      let field;
      if(name==='storyboard') {
        if(stage && Boolean(stage.uses_atlas)!==usesAtlas) field='uses_atlas';
        else if(row) field=boardChange(ws,scene,input,actions.get(id));
      } else if(job?.sceneKey && row && (!sameActionBudget(input,job) || !equal(input?.input,job.input) || !equal(input?.lines,job.lines))) {
        field='action_input';
      }
      if(field) fields.set(id,field);
      if(field || row?.status!=='ready') scene_ids.push(id);
    }
    return decision('scene_ids',scene_ids);
  } else if(name==='art') {
    const assets=[...(stage?.characters??[]),...(stage?.props??[]).filter(a=>a.needs_reference_image!==false)];
    return decision('asset_ids',assets.filter(a=>a.status!=='succeeded').map(a=>a.id));
  } else {
    const shots=ws.storyboard_stage?.storyboard_sheet?.shots??[];
    const rows=index(stage?.results,'shot_id');
    const frames=name==='keyframe';
    const repairs=frames && keyframeRepairRevisions(settings.placement,shots);
    const placements=frames && keyframePlacementRevisions(settings.placement,shots);
    const shot_ids=[];
    for(const {shot_id:id} of shots) {
      const row=rows.get(id);
      if(frames && row) {
        if((row.requested_route??'auto')!==(ws.storyboard_stage.keyframe_routes?.[id]??'auto')) fields.set(id,'requested_route');
        else if(repairs[id] && repairs[id]!==row.repair_revision) fields.set(id,'repair_revision');
        else if(placements[id]!==row.placement_revision) fields.set(id,'placement');
      }
      if(row?.status!=='pending_validation' && (fields.has(id) || row?.status!=='succeeded')) shot_ids.push(id);
    }
    return decision('shot_ids',shot_ids);
  }
}
