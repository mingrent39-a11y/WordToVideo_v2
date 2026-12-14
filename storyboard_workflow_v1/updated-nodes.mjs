import {randomUUID} from 'node:crypto';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createSession,runTurn} from '../outline_node_v2/node.mjs';
import {runScript} from '../script_node_v2/node.mjs';
import {prepareActionInput} from '../action_sequence_node_v3/input.mjs';
import {runSkillStoryboard} from '../storyboard_node_v2/skills.mjs';
import {runStoryboard} from '../storyboard_node_v2/node.mjs';

export function newSession({source_text='',session_id='outline-'+randomUUID().slice(0,8)}={}) {
  return {session_id,source_text,turn_count:0,stage:'init',history:[],schema_version:2};
}

export async function outlineTurn(session,input,models,hooks) {
  const state=session.node_state ?? {...createSession(input.source_text || session.source_text),session_id:session.session_id};
  const {selected_options=[],user_text='',...rest}=input;
  const selections=Array.isArray(selected_options)
    ? Object.fromEntries(selected_options.map(o=>[o.group_id,Number(o.option_id)])) : selected_options;
  const turn=state.stage==='ready_to_confirm' && /^确认(最终)?定稿$/.test(user_text.trim()) && !Object.keys(selections).length
    ? {confirm:true} : {...rest,user_text,selected_options:selections};
  const result=hooks.savedState?.session?.schema_version===2 ? hooks.savedState :
    await runTurn(state,turn,models.outlineUpdaterModel ?? models.updaterModel ?? models);
  await hooks.onStateUpdated?.(result);
  const {session:node,packages,changes=[]}=result;
  const {turn_number,stage,assistant_reply,draft}=node;
  const changed_fields=changes.map(c=>c.field);
  const view={turn_number,stage,assistant_reply,draft_outline:draft,changed_fields,
    change_summary:changed_fields.join('、'),missing_items:result.missing,guardrail_notes:result.resource_issues,
    option_groups:node.option_groups.map(g=>({...g,group_id:g.field,selection_mode:'single',
      options:g.options.map((o,i)=>({...o,option_id:String(i),description:o.description ?? ''}))})),
    ...packages};
  const history=[...session.history,{role:'user',turn:turn_number,source_text:input.source_text,user_text,
    selected_options:Array.isArray(selected_options)?selected_options:[]},
    {role:'assistant',turn:turn_number,assistant_reply,change_summary:view.change_summary}];
  return {...view,session:{...session,source_text:node.source_text,node_state:node,stage,history,
    turn_count:turn_number,draft_outline:draft,last_result:view}};
}

function locationFor(scene,locations) {
  if(locations.length===1) return locations[0];
  const matches=locations.filter(loc=>scene.script.includes(loc.name));
  if(matches.length!==1) throw Error('无法确定本场唯一地点，请在剧本中明确写出出镜地点名称');
  return matches[0];
}

export async function scriptStage(input,model,{runDir,onEvent=()=>{}}) {
  const start=Date.now();
  await onEvent({type:'stage_start',stage:'script',label:'剧本 V2'});
  const result=await runScript(input.script_input,model);
  const {script:master,packages}=result;
  const jobs=prepareActionInput(packages.action_input);
  const scenes=jobs.map(({sceneKey:id})=>({id,...master[id],location:locationFor(master[id],master.locations),
    characters:master.characters,props:master.props}));
  const script={...master,script_outline:master.logline,scenes,packages};
  const action_inputs=jobs.map((job,i)=>({...job,scene:scenes[i]}));
  if(runDir){
    const dir=join(runDir,'02_script','delivery_packages');
    await mkdir(dir,{recursive:true});
    const save=(path,value)=>writeFile(path,JSON.stringify(value,null,2)+'\n');
    await save(join(runDir,'01_script_input.json'),input.script_input);
    if(input.direction_spec) await save(join(runDir,'01_direction_spec.json'),input.direction_spec);
    await save(join(runDir,'02_script','script.json'),master);
    for(const [key,packet] of Object.entries(packages)) await save(join(dir,key+'.json'),packet);
  }
  await onEvent({type:'stage_done',stage:'script',total_scenes:scenes.length});
  return {...result,script,script_input:input.script_input,direction_spec:input.direction_spec,
    scene_plan:scenes,action_inputs,duration_ms:Date.now()-start};
}

export function storyboardInput(scene,script,action,direction_spec,media) {
  return {scene_id:scene.id,location_id:scene.location.id,art_input:script.packages.art_input,
    action_output:{[scene.id]:{action_sequence:action.action_sequence}},
    atlas:{bindings:media.scene_views_by_location},direction_spec:direction_spec ?? undefined};
}

export async function storyboardStage(input,model,maxAttempts) {
  const result=model.mode==='single' ? await runStoryboard(input,model,{maxAttempts})
    : await runSkillStoryboard(input,model);
  return {...result,shots:result.storyboard?.shots ?? []};
}
