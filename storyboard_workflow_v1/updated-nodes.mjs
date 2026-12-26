import {appendFileSync,mkdirSync} from 'node:fs';
import {restoreMemory} from '../outline_node_v2/context.mjs';
import {randomUUID} from 'node:crypto';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createSession,runTurn} from '../outline_node_v2/node.mjs';
import {creativeNode,creativeStart,creativeTurn} from './creative-outline.mjs';
import {isCreativeInput} from '../script_node_v2/input.mjs';
import {runScript,assemble as validateScriptDraft,restoreSceneLocations} from '../script_node_v2/node.mjs';
import {NodeFailure} from '../shared/node-issue.mjs';
import {prepareActionInput} from '../action_sequence_node_v3/input.mjs';
import {sceneBudgets} from '../action_sequence_node_v3/timing.mjs';
import {runSkillStoryboard} from '../storyboard_node_v2/skills.mjs';
import {runStoryboard} from '../storyboard_node_v2/node.mjs';
import {recoverInference,correctedModel} from './graph-recovery.mjs';
import {cleanIssueMessage} from '../shared/agent-error-log.mjs';
import {sceneBindings,sceneContexts,actionView} from './scene-context.mjs';
import {previewAtlas} from '../scene_atlas_node_v2/node.mjs';

export function newSession({source_text='',session_id='outline-'+randomUUID().slice(0,8),outline_engine}={}) {
  if(outline_engine!==undefined && ![creativeNode,'outline_node_v2'].includes(outline_engine))
    throw Object.assign(Error('未知的大纲节点'),{statusCode:400});
  return {session_id,source_text,turn_count:0,stage:'init',history:[],schema_version:2,
    ...(outline_engine && {outline_engine})};
}

export async function outlineTurn(session,input,models,hooks={}) {
  if(typeof input==='string')input={user_text:input};
  if(creativeStart(session,input)) return creativeTurn(session,input,models,hooks);
  let state=session.node_state ?? {...createSession(input.source_text || session.source_text),session_id:session.session_id};
  state=restoreMemory(state,session.history);
  if(state.stage==='confirmed') {
    if(input.confirm || /^确认(最终)?定稿$/.test(input.user_text?.trim())) throw Error('大纲已定稿');
    state={...state,stage:'ready_to_confirm'};
  }
  const {selected_options=[],user_text='',...rest}=input;
  const selections=Array.isArray(selected_options)
    ? Object.fromEntries(selected_options.map(o=>[o.group_id,Number(o.option_id)])) : selected_options;
  const turn=state.stage==='ready_to_confirm' && /^确认(最终)?定稿$/.test(user_text.trim()) && !Object.keys(selections).length
    ? {...rest,confirm:true} : {...rest,user_text,selected_options:selections};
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
  const location=locations.find(loc=>loc.id===scene.location_id);
  if(!location) throw Error('剧本地点未登记 '+scene.location_id);
  return location;
}

export function scriptViews(master,packages,packet,review,savedBindings) {
  const scene_bindings=sceneBindings(packet,master,review,savedBindings);
  const contexts=sceneContexts(packet,master,scene_bindings);
  const jobs=prepareActionInput(packages.action_input);
  const budgets=sceneBudgets(packet,scene_bindings,jobs);
  const scenes=jobs.map(({sceneKey:id})=>({id,...master[id],location:locationFor(master[id],master.locations),
    characters:master.characters,props:master.props,...(contexts && {scene_context:contexts[id]})}));
  const script={...master,script_outline:master.logline,scenes,packages};
  const action_inputs=jobs.map((job,i)=>({...job,scene:scenes[i],...budgets.get(job.sceneKey),
    ...(contexts && {input:actionView(job,contexts[job.sceneKey],packet)})}));
  return {script,scene_plan:scenes,action_inputs,...(contexts && {scene_bindings,scene_contexts:contexts})};
}

export async function scriptStage(input,model,{runDir,checkpoint,onEvent=()=>{},autoRepair=true,maxAttempts=2}) {
  const start=Date.now();
  await onEvent({type:'stage_start',stage:'script',label:'剧本 V2'});
  const saved=await checkpoint?.read('master');
  const creative=isCreativeInput(input.script_input);
  // V3 owns its review and bounded repairs. Retry only a rejected transport
  // request, never the entire writer when a later review fails.
  const mayRepair=autoRepair && maxAttempts>1;
  const writer={async complete(args) {
    const task=args.input.task;
    if(!mayRepair && (task==='repair_script' || args.input.correction))
      throw new NodeFailure('MODEL_OUTPUT_INVALID','剧本偏离大纲或审阅格式有误，自动修订已关闭');
    if(task) await onEvent({type:'script_review',stage:'script',task,scene_ids:args.input.editable_scene_ids});
    const raw=await recoverInference({node:'script',onEvent,execute:()=>model.complete({...args,jsonMode:model.jsonMode!==false})});
    // The agent also has deterministic local repairs. With repairs disabled,
    // reject an invalid first draft before those edits or a format retry.
    if(!mayRepair && !task) {
      try {validateScriptDraft(input.script_input,raw);}
      catch(error) {throw new NodeFailure('MODEL_OUTPUT_INVALID',error.message+'，自动修订已关闭');}
    }
    return raw;
  }};
  const result=saved ?? (creative ? await runScript(input.script_input,writer,{fidelity:true}) :
    await recoverInference({node:'script',onEvent,corrections:autoRepair && maxAttempts>1 ? 1 : 0,
      execute:feedback=>runScript(input.script_input,correctedModel(model,feedback))}));
  if(creative && (!result.fidelity_review?.passed || !result.outline_review))
    throw Error('剧本尚未通过大纲忠实度审阅，请重新生成');
  const {script:master,packages}=result;
  if(saved) restoreSceneLocations(master);
  const views=scriptViews(master,packages,input.script_input,result.outline_review);
  if(creative && !views.scene_bindings)throw Error('大纲与场次映射缺失或乱序，请重新核对剧本');
  if(creative) {
    try {views.atlas_preview=await previewAtlas(packages.scene_input);}
    catch {views.atlas_preview={status:'unavailable',selections:[]};}
  }
  if(runDir){
    const dir=join(runDir,'02_script','delivery_packages');
    await mkdir(dir,{recursive:true});
    const save=(path,value)=>writeFile(path,JSON.stringify(value,null,2)+'\n');
    await save(join(runDir,'01_script_input.json'),input.script_input);
    if(input.direction_spec) await save(join(runDir,'01_direction_spec.json'),input.direction_spec);
    await save(join(runDir,'02_script','script.json'),master);
    if(views.scene_contexts)await save(join(runDir,'02_script','scene_contexts.json'),views.scene_contexts);
    for (const key of ['outline_review','fidelity_review']) if(result[key])
      await save(join(runDir,'02_script',key+'.json'),result[key]);
    for(const [key,packet] of Object.entries(packages)) await save(join(dir,key+'.json'),packet);
  }
  if(!saved) await checkpoint?.write('master',result);
  await onEvent({type:'stage_done',stage:'script',total_scenes:views.scene_plan.length,reused:Boolean(saved)});
  return {...result,...views,script_input:input.script_input,direction_spec:input.direction_spec,
    duration_ms:Date.now()-start};
}

export function storyboardInput(scene,script,action,direction_spec,media) {
  const images=media.scene_hashes_by_location?.[scene.location.id];
  return {scene_id:scene.id,location_id:scene.location.id,art_input:script.packages.art_input,
    ...(scene.scene_context && {scene_context:structuredClone(scene.scene_context)}),
    action_output:{[scene.id]:{action_sequence:action.action_sequence}},
    atlas:{bindings:media.scene_views_by_location,...(images && {image_hashes:images})},direction_spec:direction_spec ?? undefined};
}

export async function storyboardStage(input,model,maxAttempts,traceDir,onEvent) {
  const retryCall=(execute,reserve)=>recoverInference({node:'storyboard',scene_id:input.scene_id,onEvent,execute,reserve});
  const result=model.mode==='single' ? await runStoryboard(input,{complete:async args=>{
    if(args.feedback)await onEvent?.({type:'graph_correction',stage:'storyboard',node:'storyboard',
      scene_id:input.scene_id,timestamp:new Date().toISOString(),reason:cleanIssueMessage(args.feedback)});
    return retryCall(()=>model.complete(args));
  }},{maxAttempts})
    : await runSkillStoryboard(input,model,{
      retryCall,
      onRecovery:event=>{
        if(traceDir){
          mkdirSync(traceDir,{recursive:true});
          appendFileSync(join(traceDir,'recovery.jsonl'),JSON.stringify(event)+'\n',{mode:0o600});
        }
        if(event.outcome==='attempt' && event.strategy!=='retry_transport')
          onEvent?.({type:'graph_correction',stage:'storyboard',node:'storyboard',scene_id:input.scene_id,
            timestamp:new Date().toISOString(),strategy:event.strategy,reason:cleanIssueMessage(event.message),shot_ids:event.shot_ids});
      },
      onRaw:traceDir ? async ({attempt,stage,kind,raw})=>{
        await mkdir(traceDir,{recursive:true});
        const name=attempt+'-'+(kind??['plan','frames','video'][stage])+'.txt';
        await writeFile(join(traceDir,name),typeof raw==='string'?raw:JSON.stringify(raw),{mode:0o600});
      } : undefined
    });
  return {...result,shots:result.storyboard?.shots ?? []};
}
