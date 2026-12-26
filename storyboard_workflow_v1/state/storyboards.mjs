import { actionScope, actionSlot } from './actions.mjs';
import { isDeepStrictEqual } from 'node:util';
import { assembleStoryboardSheet, renderStoryboardMarkdown } from '../storyboard-sheet.mjs';
import { buildPackages } from '../../storyboard_node_v2/node.mjs';
import { validateKeyframeRoute } from '../visual-stages.mjs';
import { conflict, hash } from './manager.mjs';
import { local, portable } from './images.mjs';
import { atlasManifest } from './atlas.mjs';

export const boardScope=ws=>ws.storyboard_stage?.board_scope;
export const boardPrefix=ws=>'storyboard/'+boardScope(ws)+'/';
export const boardManifest=ws=>boardPrefix(ws)+'sequence';
export const shotSlot=(ws,id)=>boardScope(ws)?boardPrefix(ws)+'shot/'+id:'storyboard/'+id;
const digest=value=>hash(JSON.stringify(value??null));
const fields=['opening_camera','first_frame','shot_spec','transition_to_next','grouping_reason'];
const object=v=>v && typeof v==='object' && !Array.isArray(v);
const fail=message=>{throw conflict(message);};

// 仅保存节点原始字段。顺序、总时长、V2 转换后的时间线和 Markdown 从同一组镜头重建。
export function splitBoard(stage) {
  const {storyboard_sheet:sheet,storyboard_inputs,node_id,uses_atlas,model,duration_ms}=stage;
  const {shots,scenes,pending_scenes,...info}=sheet;
  const items=shots.map(s=>{
    const raw={shot_id:s.shot_id,opening_camera:s.opening_camera,first_frame:s.first_frame,
      shot_spec:s.video_spec??s.shot_spec,transition_to_next:s.transition_to_next};
    for(const key of ['grouping_reason','camera_change','source_action_indices'])
      if(s[key]!==undefined && !(s.video_spec && key==='source_action_indices')) raw[key]=s[key];
    return {scene_id:s.scene_id,raw_shot_id:s.raw_shot_id??s.shot_id,raw};
  });
  const results=stage.storyboard_results?.map(({shots,storyboard,packages,...rest})=>rest);
  const manifest={info,pending_script:stage.pending_script,scenes:scenes.map(({shots,...scene})=>scene),storyboard_inputs,results,
    node_id,uses_atlas,model,duration_ms};
  return {manifest,items};
}

export function materialize(ws,{manifest:m,items},versions={}) {
  const {info,scenes,storyboard_inputs,results,node_id,uses_atlas,model,duration_ms}=m;
  const ordered=scenes.map(scene=>items.filter(item=>item.scene_id===scene.scene_id));
  const flat=ordered.flat();
  if(!items.length || items.length!==flat.length || items.some((item,i)=>item!==flat[i]) ||
      new Set(items.map(s=>s.raw.shot_id)).size!==items.length) fail('分镜场次、顺序或镜号无效');
  const storyboard_results=scenes.map((scene,i)=>{
    const shots=ordered[i].map(s=>s.raw);
    const result={...results?.[i],status:'ready',scene_id:scene.scene_id,shots};
    if(node_id==='storyboard_node_v2') {
      result.storyboard={scene_id:scene.scene_id,shots};
      try {result.packages=buildPackages(result.storyboard);}
      catch(e) {fail('分镜校验失败：'+e.message);}
    }
    if(m.pending_script?.[scene.scene_id]) result.status='stale';
    return result;
  });
  // 两版都沿用工作台现有的组表逻辑，手动调整后镜号不再随数组位置改变。
  // 场次摘要不保存 V3 上下文。按原场次 ID 还原画幅、首帧遮挡和揭示条件。
  const contexts=new Map((storyboard_inputs??[]).filter(input=>input?.scene_context)
    .map(input=>[input.scene_id,input.scene_context]));
  const assembled=assembleStoryboardSheet({script:{packages:true,scenes:scenes.map(s=>({
    ...s,id:s.scene_id,scene_context:contexts.get(s.scene_id)??s.scene_context,
  }))},
    action_results:[],storyboard_results});
  const shots=assembled.shots;
  for(const [i,s] of shots.entries()) s.raw_shot_id=items[i].raw_shot_id;
  const sheet={...info,meta:{...info.meta,total_scenes:scenes.length,total_shots:shots.length,
    estimated_total_duration_seconds:assembled.meta.estimated_total_duration_seconds},shots,
    scenes:assembled.scenes.map((scene,i)=>({...scenes[i],scene_index:i+1,shot_count:scene.shot_count,
      shots:scene.shots,duration_seconds:scene.duration_seconds}))};
  const pending=Object.keys(m.pending_script??{});
  if(pending.length) sheet.pending_scenes=pending;
  const old=ws.storyboard_stage;
  const keyframe_routes=Object.fromEntries(Object.entries(old?.keyframe_routes??{})
    .filter(([id,route])=>!validateKeyframeRoute(shots,id,route)));
  return {node_id,uses_atlas,model,duration_ms,run_dir:ws.run_dir,storyboard_inputs,storyboard_results,
    board_scope:old.board_scope,camera_scope:old.camera_scope,frame_scope:old.frame_scope,keyframe_routes,
    pending_script:m.pending_script,all_ready:!pending.length,
    failed_scenes:pending.map(scene_id=>({scene_id,status:'stale',issues:['剧本已更新，请重新生成分镜']})),storyboard_sheet:sheet,storyboard_markdown:(pending.length?'**剧本已更新，以下场次沿用旧分镜，等待重做：'+pending.join('、')+'**\n\n':'')+
      renderStoryboardMarkdown(sheet),...versions};
}

export function resolveBoard(store,ws,selections) {
  const id=selections[boardManifest(ws)];
  if(!boardScope(ws) || !id) return ws.storyboard_stage;
  const revision=store.getRevision(id);
  const {order,manifest}=local(revision.data,ws.run_dir);
  const versions={};
  const items=order.map(shot_id=>{
    const slot=shotSlot(ws,shot_id);
    const rev=store.getRevision(selections[slot]);
    if(rev.slot_id!==slot || rev.data.raw.shot_id!==shot_id) fail('镜头与分镜版本不匹配');
    versions[shot_id]={revision_id:rev.id,version:rev.version};
    return local(rev.data,ws.run_dir);
  });
  return materialize(ws,{manifest,items},{revision_id:id,version:revision.version,shot_versions:versions});
}

export function saveBoard(store,ws,plan,base,requestId,label) {
  const items=[],order=[],ids=[];
  for(const item of plan.items) {
    const id=item.raw.shot_id,slot=shotSlot(ws,id),data=portable(item,ws.run_dir);
    const outputHash=digest(data);
    order.push(id);
    ids.push(outputHash);
    if(base.selections[slot] && store.getRevision(base.selections[slot]).output_hash===outputHash) continue;
    const input=plan.manifest.storyboard_inputs?.find(s=>s.scene_id===item.scene_id);
    const dependencies=[];
    const add=(source,selector,value,revision)=>dependencies.push({source,selector,hash:digest(value),revision,purpose:'generation'});
    if(input) {
      const units=input.action_output?.[item.scene_id]?.action_sequence;
      if(units) {
        for(const part of item.raw.shot_spec.action_sequence) {
          const unit=units.find(a=>a.action_id===part.action_id);
          if(!unit) continue; // 手工插入的独立动作
          const source=actionScope(ws) ? actionSlot(ws,item.scene_id,part.action_id)
            : 'action_sequence/'+item.scene_id+'/'+part.action_id;
          for(const field of ['action','dialogues','duration_sec'])
            add(source,field,unit[field],base.selections[source]);
        }
      } else {
        for(const index of item.raw.source_action_indices??[])
          add('action_sequence/'+item.scene_id,'action_sequence/'+index,input.action_sequence?.[index]);
      }
      add('script/'+item.scene_id,'scene',[input.scene_script,input.location,input.spatial_context,input.art_input]);
      add('outline','direction_spec',[input.direction_spec,input.shot_constraints]);
      if(input.scene_context)add('outline','scene_context/'+item.scene_id,input.scene_context);
      const views=(input.atlas?.bindings??input.scene_views_by_location)?.[item.raw.opening_camera?.location_id];
      if(views) add(atlasManifest(ws),'layout',views.map(({id,angle,adjacent_view_ids})=>[id,angle,adjacent_view_ids]),
        base.selections[atlasManifest(ws)]);
    }
    items.push({slot,kind:'storyboard_shot',entityIds:[id],data,inputHash:digest([dependencies,plan.manifest.model]),
      outputHash,assets:[],dependencies});
  }
  const data=portable({manifest:plan.manifest,order,label},ws.run_dir);
  items.push({slot:boardManifest(ws),kind:'storyboard_sequence',entityIds:[],data,
    inputHash:digest(ids),outputHash:digest([order,ids]),assets:[],dependencies:[]});
  return store.saveCandidates({requestId,baseId:base.id,node:'storyboard',items}).revisions;
}

export function boardHistory(store,ws,shotId) {
  const base=store.openSnapshot(),key=boardManifest(ws);
  const rows=store.all(`SELECT r.id,r.version,r.created_at,min(p.rowid) AS first_use
    FROM artifact_revisions r JOIN publication_members m ON m.revision_id=r.id
    JOIN publications p ON p.id=m.publication_id WHERE r.slot_id=?
    GROUP BY r.id ORDER BY r.version DESC`,key);
  return {base_id:base.id,selected:base.selections[key],revisions:rows.map(({first_use,...r})=>{
    const {order,label}=store.getRevision(r.id).data;
    const publication_id=store.one('SELECT id FROM publications WHERE rowid=?',first_use).id;
    const selected=shotId && store.one('SELECT revision_id FROM publication_members WHERE publication_id=? AND slot_id=?',
      publication_id,shotSlot(ws,shotId));
    const shot=selected && store.getRevision(selected.revision_id);
    const raw=shot?.data.raw;
    return {...r,label,order,publication_id,...(raw && {shot:{version:shot.version,
      description:[raw.opening_camera?.shot_size,raw.first_frame?.content??raw.first_frame?.frame_layout,
        raw.shot_spec?.camera_movement].filter(Boolean).join(' · ')}})};
  })};
}

// 连续参考绑定前镜身份。独立生成的切镜不依赖排在它前面的任意镜头。
export function incoming(shots,id,frame) {
  const i=shots.findIndex(s=>s.shot_id===id);
  const prev=shots[i-1];
  const route=frame.requested_route??'auto';
  if(route==='A' || !prev || prev.scene_id!==shots[i].scene_id) return null;
  if(frame.continuity_reference_shot_id || route!=='auto') return [prev.shot_id,prev.transition_to_next];
  return prev.transition_to_next==='continuous' ? [prev.shot_id,'continuous'] : null;
}

function validateShot(ws,item) {
  const {opening_camera:c,first_frame:f,shot_spec:s,transition_to_next:t}=item.raw;
  if(!object(c) || !object(f) || !object(s)) fail('镜头需要开场机位、首帧和镜头规格');
  if(!['continuous','cut','scene_end'].includes(t)) fail('无效的衔接方式');
  const views=ws.atlas_stage?.bindings?.[c.location_id];
  if(ws.storyboard_stage.uses_atlas && Object.keys(ws.atlas_stage?.bindings??{}).length &&
     !views?.some(v=>v.id===c.reference_view_id)) fail('机位视角不属于当前地点');
  const scene=ws.storyboard_stage.storyboard_sheet.scenes.find(sc=>sc.scene_id===item.scene_id);
  if(scene?.location?.id && c.location_id!==scene.location.id) fail('机位地点与场次不一致');
  if(ws.storyboard_stage.node_id==='storyboard_node_v2') {
    const valid=new Set(ws.script_stage?.script?.packages?.art_input?.characters?.map(c=>c.id));
    if(valid.size && Array.isArray(s.characters) && s.characters.some(c=>!valid.has(c?.id))) fail('整镜人物不属于本剧本');
    return;
  }
  if(!object(s.shot) || !Array.isArray(s.shot.action_sequence) || !s.shot.action_sequence.length ||
     !Array.isArray(s.shot.characters) || !Number.isFinite(s.shot.duration_seconds)) fail('镜头规格缺少时间轴、人物或时长');
  let time=0;
  for(const a of s.shot.action_sequence) {
    if(a?.start_seconds!==time || !Number.isFinite(a.end_seconds) || a.end_seconds<=time || !a.action?.trim?.())
      fail('动作时间轴必须从 0 开始且连续');
    time=a.end_seconds;
  }
  if(time!==s.shot.duration_seconds) fail('动作结束时间与镜头时长不符');
  if(!Array.isArray(f.characters) || !Array.isArray(f.props) || !(f.frame_layout||f.content)) fail('首帧缺少构图、人物或道具');
}

// 插入时允许复制本镜作为模板，重新分配本场唯一的动作和台词编号。
function renumberInserted(items,next,inputs) {
  const actions=items.filter(s=>s.scene_id===next.scene_id).flatMap(s=>s.raw.shot_spec.action_sequence);
  // 已删镜头的原动作 ID 仍归动作节点所有，复制镜头不能占用。
  actions.push(...(inputs?.find(i=>i.scene_id===next.scene_id)?.action_output?.[next.scene_id]?.action_sequence??[]));
  let action=0,dialogue=0;
  const used=new Set(actions.map(a=>a.action_id));
  const lines=new Set(actions.flatMap(a=>a.dialogues.map(d=>d.id)));
  for(const a of next.raw.shot_spec.action_sequence) {
    if(used.has(a.action_id)) do {a.action_id='action_'+String(++action).padStart(3,'0');} while(used.has(a.action_id));
    used.add(a.action_id);
    const mapping=new Map();
    for(const d of a.dialogues) {
      const old=d.id;
      if(lines.has(old)) do {d.id='D'+String(++dialogue).padStart(2,'0');} while(lines.has(d.id));
      lines.add(d.id);
      mapping.set(old,d.id);
    }
    for(const key of ['action','performance_direction'])
      a[key]=a[key].replace(/\[(D\d+)\]/g,(mark,id)=>mapping.has(id)?'['+mapping.get(id)+']':mark);
  }
}

export function editBoard(ws,stage,command,history) {
  const {operation,shot_id:id,patch,new_shot_id:newId}=command;
  if(operation==='restore') return splitBoard(history);
  const plan=structuredClone(splitBoard(stage));
  const items=plan.items;
  const i=items.findIndex(s=>s.raw.shot_id===id);
  if(i<0) fail('找不到目标镜头');
  const item=items[i];
  const same=j=>items[j]?.scene_id===item.scene_id;
  if(operation==='delete') {
    if(!same(i-1) && !same(i+1)) fail('每场至少保留一个镜头');
    items.splice(i,1);
  } else if(operation==='up' || operation==='down') {
    const to=i+(operation==='up'?-1:1);
    if(!same(to)) fail('只能在同一场次内移动镜头');
    [items[i],items[to]]=[items[to],items[i]];
  } else if(operation==='revert_shot') {
    const prior=splitBoard(history).items.find(s=>s.raw.shot_id===id && s.scene_id===item.scene_id);
    if(!prior) fail('历史版本中没有这个镜头');
    items[i]=prior;
  } else if(operation==='edit' || operation==='insert') {
    if(!object(patch) || Object.keys(patch).some(k=>!fields.includes(k))) fail('只允许编辑分镜业务字段');
    const next=structuredClone(item);
    // JSON 编辑器可能改变字段排列。未改内容继续沿用原对象及字段顺序。
    for(const [key,value] of Object.entries(patch)) {
      if(!isDeepStrictEqual(value,next.raw[key])) next.raw[key]=structuredClone(value);
    }
    if(operation==='insert') {
      if(typeof newId!=='string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/.test(newId) ||
          items.some(s=>s.raw.shot_id===newId)) fail('新镜号无效或已使用');
      next.raw.shot_id=next.raw_shot_id=newId;
      if(stage.node_id==='storyboard_node_v2') {
        try {renumberInserted(items,next,plan.manifest.storyboard_inputs);}
        catch {fail('请检查新增镜头的动作时间轴和台词');}
      }
      items.splice(i+1,0,next);
    } else items[i]=next;
    validateShot(ws,next);
  } else fail('未知的分镜操作');
  const structural=['insert','delete','up','down','revert_shot'].includes(operation);
  for(const [j,s] of items.entries()) {
    if(s.scene_id!==item.scene_id) continue;
    if(structural && (operation!=='revert_shot' || j===i)) {
      const following=items[j+1];
      if(following?.scene_id!==s.scene_id && (operation!=='revert_shot' || stage.node_id==='storyboard_node_v2')) s.raw.transition_to_next='scene_end';
      else if(s.raw.transition_to_next==='scene_end' ||
        (s.raw.transition_to_next==='continuous' && following?.raw.opening_camera?.reference_view_id!==s.raw.opening_camera?.reference_view_id))
        s.raw.transition_to_next='cut';
    }
  }
  if(isDeepStrictEqual(plan.items,splitBoard(stage).items)) fail('分镜没有变化');
  if(plan.manifest.results) for(const result of plan.manifest.results)
    if(result.scene_id===item.scene_id) delete result.draft;
  return plan;
}
