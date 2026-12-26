import { isDeepStrictEqual as equal } from 'node:util';
import { buildPackages, checkCreativeEdit, restoreSceneLocations } from '../../script_node_v2/node.mjs';
import { scriptViews } from '../updated-nodes.mjs';
import {sameActionBudget} from '../../action_sequence_node_v3/timing.mjs';
import { conflict, hash } from './manager.mjs';
import { actionDiff, actionManifest, resolveActions, syncActionShots, validateActions } from './actions.mjs';
import { artSlot } from './art.mjs';
import { atlasManifest, atlasSlot } from './atlas.mjs';
import { boardManifest, resolveBoard, splitBoard } from './storyboards.mjs';

export const scriptSlot=ws=>'script/'+ws.script_stage.script_scope+'/master';
const digest=value=>hash(JSON.stringify(value));
const fail=message=>{throw conflict(message);};
const byId=(list,id)=>list.find(x=>x.id===id);
const groups=['characters','props','locations'];
export function masterOf(stage) {
  const {scenes,packages,script_outline,...master}=stage.script;
  return restoreSceneLocations(structuredClone(master));
}

// 母版是唯一可编辑的数据。派发包、场次、对白索引都由它重新生成。
export function rebuildScript(stage,master,{validateEdit=true}={}) {
  try {
    const packages=buildPackages(master);
    const ids=new Set();
    for(const group of groups) {
      const names=new Set();
      for(const {id,name} of master[group]) {
        if(ids.has(id) || names.has(name)) fail('重复的资产 ID 或名称 '+id);
        ids.add(id);
        names.add(name);
      }
    }
    const views=scriptViews(master,packages,stage.script_input,stage.outline_review,stage.scene_bindings);
    const speakers=new Set(master.characters.map(c=>c.name));
    for(const {id,script} of views.scene_plan) {
      for(const row of script.split(/\r?\n/)) {
        if(!/^[^:：。！？]+[:：]/.test(row)) continue;
        const match=row.match(/^([^:：。！？]+): (.+)$/);
        if(!match || !speakers.has(match[1]) || !match[2].trim())
          fail(id+' 未知说话人或对白格式错误，请使用「角色名: 台词」');
      }
    }
    const seconds=views.scene_plan.reduce((n,s)=>n+s.estimated_duration_sec,0);
    const range=stage.script_input?.target_duration_range;
    let warnings=range && (seconds<range.min_sec || seconds>range.max_sec)
      ? ['预计 '+seconds+' 秒，目标 '+range.min_sec+'–'+range.max_sec+' 秒'] : [];
    const result={...stage,...views,packages,seconds,warnings};
    if(stage.script_input?.schema_version===3) {
      if(!views.scene_bindings)warnings.push('场次结构已变，段落关联待复核。当前只应用全片限制，请重新从大纲生成分场以恢复关联。');
      // 新进程恢复时 stage 只有 scope 和元数据。审核记录由 resolveScript 从所选版本读取。
      if(stage.script && equal(masterOf(stage),master)) result.warnings=stage.warnings??warnings;
      else {
        if(validateEdit && stage.script && views.scene_bindings)
          warnings.push(...checkCreativeEdit(stage.script_input,master,views.scene_bindings,stage.visibility_changes));
        if(stage.script && !equal(stage.packages?.scene_input,packages.scene_input))delete result.atlas_preview;
        delete result.fidelity_review;
        delete result.outline_review;
        warnings.push('剧本已修改，当前版本未通过自动忠实度复核。');
      }
    }
    return result;
  } catch(e) {
    if (e.issues?.some(issue=>issue.problem?.includes('关键动作缺失或乱序')))
      fail(e.message+'。如需替换已定稿的动作，请先修改大纲中对应段落的动作顺序并重新定稿。');
    fail(e.message);
  }
}

export function saveScript(store,ws,stage,base,requestId,label) {
  const {node_id,model,script_input,direction_spec,duration_ms,visibility_changes,warnings,outline_review,fidelity_review,scene_bindings}=stage;
  const master=masterOf(stage);
  const data={master,label,meta:{node_id,model,script_input,direction_spec,duration_ms,visibility_changes,warnings,
    outline_review,fidelity_review,scene_bindings}};
  const inputHash=digest(script_input??null);
  const item={slot:scriptSlot(ws),kind:'script_master',entityIds:[],inputHash,outputHash:digest(master),
    data,assets:[],dependencies:[{source:'outline',selector:'script_input',hash:inputHash,purpose:'generation'}]};
  return store.saveCandidates({baseId:base.id,requestId:'script/'+requestId,node:'script',items:[item]}).revisions;
}

export function resolveScript(store,ws,snapshot) {
  const id=snapshot.selections[scriptSlot(ws)];
  if(!id) fail('剧本版本不属于当前项目范围');
  const {data,version}=store.getRevision(id);
  const next=rebuildScript({...ws.script_stage,outline_review:undefined,scene_bindings:undefined,...data.meta},data.master,{validateEdit:false});
  return {...next,warnings:data.meta.warnings??next.warnings,outline_review:data.meta.outline_review,
    fidelity_review:data.meta.fidelity_review,version,revision_id:id,publication_id:snapshot.id};
}

export function listScripts(store,ws) {
  const base=store.openSnapshot(),slot=scriptSlot(ws);
  const rows=store.all(`SELECT r.id,r.version,r.created_at,p.id AS publication_id,min(p.rowid) AS first_use
    FROM artifact_revisions r JOIN publication_members m ON m.revision_id=r.id
    JOIN publications p ON p.id=m.publication_id WHERE r.slot_id=?
    GROUP BY r.id ORDER BY r.version DESC`,slot);
  return {base_id:base.id,selected:base.selections[slot],revisions:rows.map(({first_use,...r})=>{
    const {master,label}=store.getRevision(r.id).data;
    return {...r,master,label};
  })};
}

export function editScript(store,ws,stage,{operation,scene_id,patch,restore_id}) {
  const master=masterOf(stage);
  if(operation==='restore' || operation==='revert_scene') {
    if(!restore_id) fail('请选择历史剧本版本');
    const old=resolveScript(store,ws,store.openSnapshot(restore_id));
    if(operation==='restore') return old;
    if(!/^scene_\d+$/.test(scene_id) || !old.script[scene_id] || !master[scene_id]) fail('找不到要恢复的场次');
    master[scene_id]=old.script[scene_id];
  } else {
    if(operation!=='edit' || !patch || typeof patch!=='object' || Array.isArray(patch)) fail('请提供剧本修改');
    if(scene_id) {
      if(!/^scene_\d+$/.test(scene_id) || !master[scene_id]) fail('找不到要编辑的场次');
      master[scene_id]={...master[scene_id],...patch};
    } else {
      for(const [key,value] of Object.entries(patch)) {
        if(/^scene_\d+$/.test(key) && value===null) delete master[key];
        else if(/^scene_\d+$/.test(key) || [...groups,'visual_style','logline'].includes(key)) master[key]=value;
        else fail('不可编辑派生字段 '+key);
      }
    }
  }
  return rebuildScript(stage,master);
}

// 只考察本范围中实际发布过的组合。按最近使用顺序查找与目标输入吻合的结果。
export function scriptHistorySources(store,ws) {
  const rows=store.all(`SELECT m.revision_id,p.id,max(p.rowid) AS last_use FROM publication_members m
    JOIN publications p ON p.id=m.publication_id WHERE m.slot_id=? GROUP BY m.revision_id ORDER BY last_use DESC`,scriptSlot(ws));
  return rows.map(row=>{
    let snapshot,master,actions,plan;
    return {
      get master(){return master??=store.getRevision(row.revision_id).data.master;},
      get selections(){return (snapshot??=store.openSnapshot(row.id)).selections;},
      get plan(){
        return this.selections[boardManifest(ws)] && (plan??=splitBoard(resolveBoard(store,ws,this.selections)));
      },
      get actions(){return this.selections[actionManifest(ws)] && (actions??=resolveActions(store,ws,this.selections));}
    };
  });
}

const skeleton=s=>s.replace(/^([^:：。！？\r\n]+): [^\r\n]+$/gm,'$1: ').replace(/\r\n/g,'\n');
const actionFor=(stage,id)=>stage?.action_results?.find(s=>s.scene_id===id);
export function reconcileActions(previous,next,sources,impact) {
  const action_results=next.action_inputs.map(job=>{
    const id=job.sceneKey;
    const current=actionFor(previous,id);
    const old=previous?.action_inputs.find(s=>s.sceneKey===id);
    const sameBudget=sameActionBudget(old,job);
    if(current?.status==='ready' && sameBudget && equal(old?.input,job.input) && equal(old?.lines,job.lines)) return current;
    const input=job.input[id],prior=old?.input?.[id];
    const reordered=old && job.lines.some((d,i)=>d.line!==old.lines[i]?.line) &&
      equal(job.lines.map(d=>d.line).sort(),old.lines.map(d=>d.line).sort());
    if(!reordered && sameBudget && current?.status==='ready' && prior && job.input.logline===old.input.logline &&
        equal(old.input.scene_context,job.input.scene_context) &&
        prior.estimated_duration_sec===input.estimated_duration_sec && skeleton(prior.script)===skeleton(input.script)) {
      const updated=structuredClone(current);
      const changed=new Map(job.lines.filter((d,i)=>!equal(d,old.lines[i])).map(d=>[d.id,d]));
      for(const unit of updated.action_sequence)
        unit.dialogues=unit.dialogues.map(d=>changed.get(d.id)??d);
      try {
        validateActions({...previous,action_inputs:[job],action_results:[updated],all_ready:true});
        impact.dialogues.push(id);
        return updated;
      } catch(e) {
        if(!e.message.includes('口播')) throw e;
      }
    }
    for(const source of sources) {
      if(!equal(source.master[id]?.script,job.scene.script) || source.master.logline!==job.input.logline ||
          source.master[id]?.estimated_duration_sec!==input.estimated_duration_sec) continue;
      const saved=actionFor(source.actions,id);
      const priorJob=source.actions?.action_inputs?.find(s=>s.sceneKey===id);
      if(saved?.status==='ready' && sameActionBudget(priorJob,job) && equal(priorJob?.input?.scene_context,job.input.scene_context)) {
        impact.restored_actions.push(id);
        return saved;
      }
    }
    impact.actions.push(id);
    return {scene_id:id,status:'stale',issues:['剧本已修改，请重新生成本场动作'],action_sequence:[]};
  });
  const ids=new Set(action_results.map(s=>s.scene_id));
  for(const old of previous.action_results) if(!ids.has(old.scene_id)) impact.removed_scenes.push(old.scene_id);
  return {...previous,action_inputs:next.action_inputs,action_results,all_ready:!impact.actions.length};
}

export function assetMatches(before,after,group,id) {
  return equal(before.visual_style,after.visual_style) && !!byId(after[group],id) &&
    equal(byId(before[group],id),byId(after[group],id));
}

export function reconcileArt(store,ws,before,after,sources,changes,impact) {
  for(const [group,kind] of [['characters','character'],['props','prop']]) {
    const ids=new Set([...before[group],...after[group]].map(a=>a.id));
    for(const id of ids) {
      if(assetMatches(before,after,group,id)) continue;
      const key=artSlot(ws,kind,id);
      changes[key]=null;
      if(!byId(after[group],id)) {impact.removed_art.push(kind+'/'+id);continue;}
      for(const source of sources) {
        if(!assetMatches(source.master,after,group,id)) continue;
        const revision=source.selections[key];
        if(!revision) continue;
        try {store.readObject(store.getRevision(revision).data.image);}
        catch {continue;}
        changes[key]=revision;
        break;
      }
      impact[changes[key]?'restored_art':'art'].push(kind+'/'+id);
    }
  }
}

export function reconcileAtlas(store,ws,after,sources,changes,impact) {
  const prior=ws.atlas_stage;
  const stage={...prior,input:{...prior.input,...after.packages.scene_input,atlasByLocation:{}},
    matched:[],bindings:{},scene:{locations:[]},unmatched:[]};
  if(stage.input.style && stage.input.style!=='auto') stage.input.visual_style={...stage.input.visual_style,style_id:stage.input.style};
  for(const view of prior.view_versions) changes[view.slot]=null;
  for(const place of after.script.locations) {
    const {id}=place;
    for(const source of sources) {
      if(!assetMatches(source.master,after.script,'locations',id)) continue;
      const manifest=source.selections[atlasManifest(ws)];
      if(!manifest) continue;
      const data=store.getRevision(manifest).data;
      const location=byId(data.scene?.locations??[],id);
      if(!location || !data.bindings[id]) continue;
      const views={};
      try {
        for(const view of data.bindings[id]) {
          const key=atlasSlot(ws,id,view.id.slice(id.length+1));
          const revision=source.selections[key];
          store.readObject(store.getRevision(revision).data.image);
          views[key]=revision;
        }
      } catch {continue;}
      Object.assign(changes,views);
      stage.bindings[id]=data.bindings[id];
      stage.scene.locations.push(location);
      stage.matched.push(data.matched.find(m=>m.location_id===id));
      if(data.input.atlasByLocation?.[id]) stage.input.atlasByLocation[id]=data.input.atlasByLocation[id];
      if(!prior.bindings[id] || source!==sources[0]) impact.restored_atlas.push(id);
      break;
    }
    if(!stage.bindings[id]) {
      stage.unmatched.push({...place,location_id:id});
      impact.atlas.push(id);
    }
  }
  impact.removed_atlas=Object.keys(prior.bindings).filter(id=>!byId(after.script.locations,id));
  return stage;
}

// 已重新生成过的场次只能从输入一致的历史分镜恢复。其余场次保留当前的手工修改。
function validSubjects(raw,next,previous) {
  if(!raw.shot_spec.characters.every(c=>byId(next.characters,c.id))) return false;
  return (raw.first_frame?.props??[]).every(({item})=>{
    const prop=previous?.props?.find(p=>p.id===item || p.name===item);
    return !prop || byId(next.props,prop.id)?.name===prop.name;
  });
}

function recoverScene(plan,sources,after,action,atlas,id) {
  const location=after.script[id].location_id;
  const layout=views=>views?.map(({id,angle,adjacent_view_ids})=>({id,angle,adjacent_view_ids}));
  for(const source of sources) {
    if(!equal(source.master[id],after.script[id]) || source.master.logline!==after.script.logline ||
        !assetMatches(source.master,after.script,'locations',location)) continue;
    const saved=source.plan;
    if(!saved || saved.manifest.pending_script?.[id]) continue;
    const input=saved.manifest.storyboard_inputs?.find(s=>s.scene_id===id);
    if(!input || !equal(input.action_output?.[id]?.action_sequence,action.action_sequence) ||
        !equal(input.direction_spec,after.direction_spec) || !equal(input.scene_context,after.scene_contexts?.[id]) ||
        !equal(layout(input.atlas?.bindings?.[location]),layout(atlas?.bindings?.[location]))) continue;
    const items=saved.items.filter(s=>s.scene_id===id);
    if(!items.length || items.some(item=>!validSubjects(item.raw,after.script,source.master))) continue;
    const m=plan.manifest,index=m.scenes.findIndex(s=>s.scene_id===id);
    const oldIndex=saved.manifest.scenes.findIndex(s=>s.scene_id===id);
    const prior=plan.items.filter(s=>s.scene_id===id);
    plan.items.splice(plan.items.indexOf(prior[0]),prior.length,...items);
    m.scenes[index]=saved.manifest.scenes[oldIndex];
    m.storyboard_inputs[index]=input;
    if(m.results && saved.manifest.results) m.results[index]=saved.manifest.results[oldIndex];
    return true;
  }
  return false;
}

export function reconcileBoard(board,before,after,actions,impact,sources,atlas) {
  const plan=structuredClone(splitBoard(board));
  const m=plan.manifest;
  const pending={};
  for(let scene of m.scenes) {
    const id=scene.scene_id;
    const next=after.script.scenes.find(s=>s.id===id);
    const source=board.pending_script?.[id]??{scene:before.script[id],logline:before.script.logline,
      location:scene.location,style:before.script.visual_style,direction:before.direction_spec};
    let input=m.storyboard_inputs?.find(s=>s.scene_id===id);
    const units=input?.action_output?.[id];
    const current=actionFor(actions,id);
    const compatible=next && !source.atlas && !source.added && equal(source.direction,after.direction_spec) && equal(source.style,after.script.visual_style) &&
      equal(source.location,next.location) && equal(input?.scene_context,next.scene_context) && source.logline===after.script.logline &&
      source.scene.estimated_duration_sec===next.estimated_duration_sec && skeleton(source.scene.script)===skeleton(next.script) &&
      current?.status==='ready' && units && plan.items.filter(s=>s.scene_id===id)
        .every(s=>validSubjects(s.raw,next,scene));
    const prior={action_results:[{scene_id:id,...units}]},updated={action_results:[current]};
    const diff=compatible && actionDiff(prior,updated);
    if(!compatible || diff.structural) {
      if(!next || current?.status!=='ready' || !recoverScene(plan,sources,after,current,atlas,id)) {
        pending[id]=source;
        continue;
      }
      scene=m.scenes.find(s=>s.scene_id===id);
      input=m.storyboard_inputs.find(s=>s.scene_id===id);
      impact.restored_storyboards.push(id);
    } else {
      syncActionShots(plan,prior,updated,diff);
      impact.shots.push(...diff.changes.flatMap(c=>c.shots));
      if(board.pending_script?.[id]) impact.restored_storyboards.push(id);
    }
    for(const item of plan.items.filter(s=>s.scene_id===id)) {
      for(const actor of item.raw.shot_spec.characters) {
        const appearance=byId(next.characters,actor.id).appearance;
        if(appearance!==byId(scene.characters??[],actor.id)?.appearance) {
          actor.appearance=appearance;
          impact.shots.push(item.raw.shot_id);
        }
      }
    }
    input.art_input=after.packages.art_input;
    if(input.atlas && atlas?.bindings) input.atlas.bindings=atlas.bindings;
    Object.assign(scene,{characters:next.characters,props:next.props,script:next.script});
  }
  for(const s of after.script.scenes) if(!m.scenes.some(x=>x.scene_id===s.id)) pending[s.id]={added:true};
  if(before.script.logline!==after.script.logline) {
    m.info.script_outline=after.script.logline;
    m.info.meta.logline=after.script.logline;
  }
  if(!equal(before.script.visual_style,after.script.visual_style)) m.info.meta.visual_style=after.script.visual_style;
  m.pending_script=pending;
  impact.storyboards=Object.keys(pending);
  impact.shots=[...new Set(impact.shots)];
  return plan;
}
