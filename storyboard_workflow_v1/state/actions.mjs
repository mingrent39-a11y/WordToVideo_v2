import { isDeepStrictEqual as equal } from 'node:util';
import { assemble } from '../../action_sequence_node_v3/node.mjs';
import { conflict, hash } from './manager.mjs';
import { local, portable } from './images.mjs';

export const actionScope=ws=>ws.script_stage?.action_scope;
export const actionPrefix=ws=>'action_sequence/'+actionScope(ws)+'/';
export const actionManifest=ws=>actionPrefix(ws)+'sequence';
export const actionSlot=(ws,scene,id)=>actionPrefix(ws)+scene+'/'+id;
const digest=value=>hash(JSON.stringify(value));
const sceneOf=(stage,id)=>stage.action_results.find(s=>s.scene_id===id);
const unitOf=(stage,scene,id)=>sceneOf(stage,scene)?.action_sequence.find(a=>a.action_id===id);
const fields=['action','duration_sec','dialogues'];
const fail=message=>{throw conflict(message);};

// 用户可改台词内容，原剧本输入、标记顺序和说话人仍是生成时的依据。
export function validateActions(stage) {
  if(!stage?.all_ready || stage.node_id!=='action_sequence_node_v3' || !stage.action_results?.length ||
    stage.action_results.length!==stage.action_inputs?.length) fail('请先完成动作序列 V3');
  const scenes=new Set();
  for(const [i,scene] of stage.action_results.entries()) {
    const {sceneKey,lines}=stage.action_inputs[i];
    if(scene.status!=='ready' || sceneKey!==scene.scene_id || scenes.has(sceneKey) || !/^scene_\d+$/.test(sceneKey))
      fail('动作场次不匹配');
    scenes.add(sceneKey);
    const sequence=scene.action_sequence;
    const edited=sequence.flatMap(a=>a.dialogues);
    if(edited.length!==lines.length || edited.some((d,i)=>!d || d.id!==lines[i].id ||
        d.speaker!==lines[i].speaker || typeof d.line!=='string' || !d.line.trim()))
      fail('请保留对白编号、顺序和说话人，台词不能为空');
    try {
      const checked=assemble({lines:edited,input:stage.action_inputs[i].input},sequence.map(({action,duration_sec})=>({action,duration_sec})));
      if(!equal(checked.action_sequence,sequence)) fail('动作编号或台词标记与动作不匹配');
    } catch(e) {fail(sceneKey+' '+e.message);}
  }
}

export function saveActions(store,ws,stage,base,requestId,label) {
  const items=[],keep=new Set([actionManifest(ws)]),outputs=[];
  const scenes=stage.action_results.map(({action_sequence,...scene})=>{
    const order=action_sequence.map(unit=>{
      const slot=actionSlot(ws,scene.scene_id,unit.action_id);
      keep.add(slot);
      const outputHash=digest(unit);
      outputs.push(outputHash);
      const current=base.selections[slot];
      if(!current || store.getRevision(current).output_hash!==outputHash) {
        const job=stage.action_inputs.find(s=>s.sceneKey===scene.scene_id);
        const inputHash=digest({input:job.input,lines:job.lines,target_duration_sec:job.target_duration_sec});
        const source=ws.script_stage?.script_scope?'script/'+ws.script_stage.script_scope+'/master':'script/'+scene.scene_id;
        items.push({slot,kind:'action',entityIds:[scene.scene_id,unit.action_id],inputHash,outputHash,
          data:unit,assets:[],dependencies:[{source,revision:base.selections[source],selector:'action_input/'+scene.scene_id,
            hash:inputHash,purpose:'generation'}]});
      }
      return unit.action_id;
    });
    return {...scene,order};
  });
  const {node_id,model,duration_ms,action_inputs}=stage;
  const data=portable({node_id,model,duration_ms,action_inputs,scenes,label},ws.run_dir);
  items.push({slot:actionManifest(ws),kind:'action_sequence',entityIds:[],data,
    inputHash:digest(action_inputs),outputHash:digest(outputs),assets:[],dependencies:[]});
  const changes=store.saveCandidates({requestId:'actions/'+requestId,baseId:base.id,node:'action_sequence',items}).revisions;
  for(const key of Object.keys(base.selections))
    if(key.startsWith('action_sequence/') && !keep.has(key)) changes[key]=null;
  return changes;
}

export function resolveActions(store,ws,selections) {
  const key=actionManifest(ws);
  if(!selections[key]) fail('动作版本不属于当前剧本');
  const rev=store.getRevision(selections[key]);
  const {scenes,label,...meta}=local(rev.data,ws.run_dir);
  const action_results=scenes.map(({order,...scene})=>({...scene,action_sequence:order.map(id=>{
    const slot=actionSlot(ws,scene.scene_id,id);
    const unit=store.getRevision(selections[slot]);
    if(unit.slot_id!==slot || unit.data.action_id!==id) fail('动作版本与场次不匹配');
    return unit.data;
  })}));
  const failed_scenes=action_results.filter(s=>s.status!=='ready').map(({scene_id,issues,status})=>({scene_id,status,issues}));
  return {...meta,action_results,run_dir:ws.run_dir,all_ready:!failed_scenes.length,failed_scenes,version:rev.version,revision_id:rev.id};
}

export function listActions(store,ws,scene,id) {
  const base=store.openSnapshot(),key=actionManifest(ws);
  const rows=store.all(`SELECT r.id,r.version,r.created_at,min(p.rowid) AS first_use
    FROM artifact_revisions r JOIN publication_members m ON m.revision_id=r.id
    JOIN publications p ON p.id=m.publication_id WHERE r.slot_id=?
    GROUP BY r.id ORDER BY r.version DESC`,key);
  return {base_id:base.id,selected:base.selections[key],revisions:rows.map(({first_use,...row})=>{
    const publication_id=store.one('SELECT id FROM publications WHERE rowid=?',first_use).id;
    const unit=scene && id && store.one('SELECT revision_id FROM publication_members WHERE publication_id=? AND slot_id=?',
      publication_id,actionSlot(ws,scene,id));
    const {label}=store.getRevision(row.id).data;
    return {...row,label,publication_id,...(unit && {action:store.getRevision(unit.revision_id).data})};
  })};
}

export function editActions(stage,{operation,scene_id,action_id,patch},history) {
  if(operation==='restore') return history;
  const next=structuredClone(stage);
  const unit=unitOf(next,scene_id,action_id);
  if(!unit) fail('该场次没有这个动作');
  if(operation==='revert_action') {
    patch=unitOf(history,scene_id,action_id);
    if(!patch) fail('历史版本中没有这个动作');
  } else if(operation!=='edit' || !patch || typeof patch!=='object' || Array.isArray(patch) ||
      Object.keys(patch).some(k=>!fields.includes(k))) fail('只允许编辑动作、时长和台词');
  if('dialogues' in patch) {
    if(!Array.isArray(patch.dialogues) || patch.dialogues.length!==unit.dialogues.length ||
      patch.dialogues.some((d,i)=>!d || d.id!==unit.dialogues[i].id || d.speaker!==unit.dialogues[i].speaker ||
        Object.keys(d).some(k=>!['id','speaker','line'].includes(k)))) fail('请保留原台词编号和说话人');
    unit.dialogues.forEach((d,i)=>d.line=patch.dialogues[i].line);
  }
  for(const key of ['action','duration_sec']) if(key in patch) unit[key]=patch[key];
  return next;
}

// 不比较整场哈希，也不以全局序号或累计时间推断归属。同名动作只在本场有意义。
export function actionDiff(before,after) {
  const changes=[];
  let structural=before.action_results.length!==after.action_results.length;
  for(const scene of after.action_results) {
    const prior=sceneOf(before,scene.scene_id);
    if(!prior || prior.action_sequence.length!==scene.action_sequence.length) structural=true;
    for(const unit of scene.action_sequence) {
      const old=unitOf(before,scene.scene_id,unit.action_id);
      const changed=fields.filter(k=>!equal(old?.[k],unit[k]));
      if(!changed.length) continue;
      if(!equal(old?.dialogues.map(d=>[d.id,d.speaker]),unit.dialogues.map(d=>[d.id,d.speaker]))) structural=true;
      changes.push({scene_id:scene.scene_id,action_id:unit.action_id,fields:changed,shots:[]});
    }
  }
  return {changes,structural};
}

export function syncActionShots(plan,before,after,diff) {
  if(diff.structural) fail('动作数量或对白归属改变，无法安全沿用原分镜，已保留上一版');
  const byScene=new Map();
  for(const change of diff.changes) {
    if(!byScene.has(change.scene_id)) byScene.set(change.scene_id,new Map());
    byScene.get(change.scene_id).set(change.action_id,change);
  }
  for(const input of plan.manifest.storyboard_inputs??[]) {
    if(byScene.has(input.scene_id)) input.action_output={[input.scene_id]:{action_sequence:sceneOf(after,input.scene_id).action_sequence}};
  }
  for(const result of plan.manifest.results??[]) if(byScene.has(result.scene_id)) delete result.draft;
  for(const {scene_id,raw} of plan.items) {
    const map=byScene.get(scene_id);
    if(!map) continue;
    const spec=raw.shot_spec;
    if(!spec.action_sequence) fail('当前分镜缺少 V3 动作引用');
    let time=0,retime=false;
    for(const part of spec.action_sequence) {
      const change=map.get(part.action_id);
      let duration=part.end_sec-part.start_sec;
      if(change) {
        change.shots.push(raw.shot_id);
        const unit=unitOf(after,scene_id,part.action_id);
        if(change.fields.includes('action')) part.action=unit.action;
        if(change.fields.includes('dialogues')) {
          const old=unitOf(before,scene_id,part.action_id);
          for(const [i,d] of unit.dialogues.entries()) {
            if(d.line===old.dialogues[i].line) continue;
            const line=part.dialogues.find(l=>l.id===d.id && l.speaker===d.speaker);
            if(!line) fail(raw.shot_id+' 的台词归属已改变，请先核对分镜');
            line.line=d.line;
          }
        }
        if(change.fields.includes('duration_sec')) {
          duration=unit.duration_sec;
          retime=true;
        }
      }
      if(retime) {part.start_sec=time;part.end_sec=time+duration;}
      time+=duration;
    }
    if(time>15) fail(raw.shot_id+' 合镜后 '+time+' 秒，超过 15 秒，请缩短动作或调整分镜');
    if(retime) spec.duration_sec=time;
  }
}
