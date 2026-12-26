// Offline contract audit. Model replies are recorded or deterministic test data.
// A substituted atlas is explicitly selected only here, inside a temporary workspace.
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {snapshot,replayChat} from '../interaction_agent_node_v1/integration/regression/replay.mjs';
import {buildScriptInput} from '../interaction_agent_node_v1/node.mjs';
import {loadAtlasIndex} from '../scene_atlas_node_v2/library/node.mjs';
import {previewAtlas} from '../scene_atlas_node_v2/node.mjs';
import {creativeDirection} from './creative-outline.mjs';
import {createOutlineSession,stepOutlineTurn,buildFinalBundle,runDownstreamPipeline} from './pipeline.mjs';
import {productionReview,productionVideoConfig} from './production-review.mjs';
import {currentVideoPlan} from './seedance-plan.mjs';

const readBookmark=async()=>JSON.parse(await readFile(new URL('../docs/outline-example-bookmark.json',import.meta.url)));
export async function bookmarkOutline(aspectRatio='16:9') {
  const draft=await readBookmark();
  draft.brief.aspect_ratio=aspectRatio;
  const {brief,outline:o}=draft;
  const patch={brief,outline:{...o}};
  for(const k of ['story_beats','characters','props','constraints','locations','suggestions','open_questions']){
    if(o[k].length)patch.outline[k]={upsert:o[k]};
    else delete patch.outline[k];
  }
  const edit=await stepOutlineTurn(createOutlineSession(),{patch});
  assert(edit.script_preflight?.preflight_ok,JSON.stringify(edit.script_preflight?.issues));
  const {session}=await stepOutlineTurn(edit.session,{approve:true,script_settings:{style_id:'3d_animation'}});
  const input={outline:session.draft_outline,...buildFinalBundle(session)};
  const script={characters:[],locations:[{id:'library',name:'图书馆'}],
    props:o.props.map(({id,name,description})=>({id,name,story_function:description,appearance:description}))};
  const beats=o.story_beats.map(({id,summary,duration_sec},i)=>{
    script['scene_00'+(i+1)]={beat_id:id,location_id:'library',script:summary,estimated_duration_sec:duration_sec};
    return {beat_id:id,evidence:summary.slice(0,14),issues:[]};
  });
  return {input,draft,session,replies:[{kind:'write',reply:script},{kind:'review_script',reply:{beats}}]};
}

// Use the scene text as a deterministic stub. Split long scenes into valid
// shots, retaining dialogue IDs and leaving real wording to the assembler.
function actionReply(input) {
  const scene=input[input.scene_context.scene_id];
  const body=scene.script.replace(/^(\[D\d+\]) .+$/gm,'$1').replaceAll('\n',' ');
  const duration=Math.max(2,scene.estimated_duration_sec);
  const count=Math.ceil(duration/15);
  const size=Math.floor(duration/count);
  const parts=body.match(/[^。！？]+[。！？]?/gu)??[body];
  return Array.from({length:count},(_,i)=>{
    const start=Math.floor(i*parts.length/count),end=Math.floor((i+1)*parts.length/count);
    return {duration_sec:size+(i<duration%count?1:0),
      action:parts.slice(start,end).join('').trim() || '保持场内物件的位置。'};
  });
}
const bookmarkFrames=['精装书摊开，右页有松树插图，蓝色书签背面朝上，仍在页外。',
  '书签纯蓝背面朝上，位于书脊附近，顶端露出书页。','精装书打开，书签纯蓝背面朝上，停在松树插图旁。'];
function frameFor(context,bookmark) {
  if(!bookmark)return {content:'场内物件保持初始位置。',characters:[],props:[]};
  return {content:bookmarkFrames[context.beat_index-1],characters:[],
    props:[{item:'精装书',state:'摊开在松树插图页'},{item:'蓝色书签',state:'纯蓝背面朝上'}]};
}
export function offlineModels(replies,{bookmark=false}={}) {
  const responses=structuredClone(replies);
  const requests=new Map(),stages=new Map(),frames=[];
  const models={
    scriptModel:{complete:async({input})=>{
      const response=responses.shift();
      assert.equal(input.task??'write',response?.kind,'未预期的剧本请求 '+(input.correction??''));
      return response.reply;
    }},
    actionModel:{complete:({input})=>{
      const c=input.scene_context;
      assert(c?.beat_id && input[c.scene_id],'动作请求未收到对应段落');
      assert(!input.messages && !input.preferences);
      requests.set(c.scene_id,structuredClone(c));
      return actionReply(input);
    }},
    storyboardModel:{complete:({content,stage,feedback})=>{
      assert(!feedback,JSON.stringify(feedback));
      const data=JSON.parse(content[0].text);
      const context=data.scene_context;
      assert(context, '分镜环节缺少本场要求');
      const id=context.scene_id;
      assert.deepEqual(context,requests.get(id));
      assert(!data.messages && !data.preferences);
      if(!stages.has(id))stages.set(id,new Set());
      stages.get(id).add(stage);
      const frame=frameFor(context,bookmark);
      const state={visible:{},offscreen:{},props:Object.fromEntries(frame.props.map(p=>[p.item,p.state]))};
      if(stage===0) {
        assert.equal(content.filter(c=>c.type==='image_url').length,4);
        const opening_camera={location_id:data.location_id,reference_view_id:data.location_id+'-front',shot_size:'中景',
          composition:{description:'物件位于画面中央',must_include:[],must_exclude:[],reserved_space:'物件移动区域'}};
        return {status:'ready',issues:[],shots:data.action_sequence.map(({action_id,action},i)=>({
          shot_id:id+'_shot_'+String(i+1).padStart(3,'0'),opening_camera,start_state:state,end_state:state,
          camera_intent:'固定机位',transition_to_next:i===data.action_sequence.length-1?'scene_end':'cut',
          beats:[{action_id,change:action}]}))};
      }
      return Object.fromEntries(data.shots.map(s=>[s.shot_id,stage===1?frame:{
        scene_layout:'固定在原有空间内',camera_movement:'固定机位',characters:[],continuity_locks:[],
        action_sequence:s.beats.map(({action_id,action})=>({action_id,performance_direction:action}))
      }]));
    }},
    cameraVision:async({input})=>{
      const {width,height}=input.source_size;
      const [x,y]=input.target_aspect_ratio.split(':').map(Number);
      const n=Math.min(width/x,height/y)*0.8;
      const dx=Math.round(n*x/width*500),dy=Math.round(n*y/height*500);
      return {match_level:'exact',unmet_constraints:[],anchors:[],crop_box:[500-dx,500-dy,500+dx,500+dy],reason:'居中取景检查画幅'};
    },
    artAssetsFn:async({art_input})=>({status:'succeeded',visual_style:art_input.visual_style,
      downstream_bindings:{character_images:{},prop_images:{}}}),
    keyframeFn:async(input,config)=>{
      frames.push({input,config});
      // A crop is a placeholder for exercising local wiring, never a finished still.
      return {status:'succeeded',first_frame_image:input.camera_setup.camera_base_image};
    }
  };
  return {models,frames,requests,stages,verify(){
    assert.equal(responses.length,0);
    for(const id of requests.keys())assert.deepEqual([...stages.get(id)??[]],[0,1,2],id);
  }};
}

export async function auditSample(id,row,runDir) {
  const session=await replayChat(id,row);
  const packet=await buildScriptInput(session,session.script_delivery?.style_id?{style_id:session.script_delivery.style_id}:{});
  const input={script_input:packet,outline:session.draft.outline,direction_spec:creativeDirection(packet)};
  const before=await previewAtlas(packet);
  const entry=(await loadAtlasIndex()).entries.find(e=>e.status==='ready' && e.scene_type==='library' && e.style==='3d_animation');
  assert(entry);
  const locations=row.replies.find(r=>r.kind==='write').reply.locations;
  const overrides=Object.fromEntries(locations.map(loc=>[loc.id,entry.atlas_id]));
  const fixture=offlineModels(row.replies);
  const result=await runDownstreamPipeline(input,fixture.models,{runDir,media:{scene_atlas_by_location:overrides}});
  fixture.verify();
  assert(result.fidelity_review?.passed);
  assert.equal(fixture.requests.size,result.scene_plan.length);
  assert.equal(result.storyboard_results.length,result.scene_plan.length);
  assert.equal(result.storyboard_sheet.shots.length>0,true);
  assert(result.atlas_stage.matched.every(s=>s.manual));
  const preview=await previewAtlas(result.script.packages.scene_input);
  const shots=result.storyboard_sheet.shots;
  const config=productionVideoConfig({min_duration_seconds:4,max_duration_seconds:15},packet);
  // Inline placeholder paths allow the planner to apply the provider duration limits.
  const sheet={...result.storyboard_sheet,shots:shots.map(s=>({...s,media:{keyframe:{first_frame_image:'fixture.png'}}}))};
  const plan=currentVideoPlan(sheet,{config,prompts:{},modes:{},durations:{}});
  const review=productionReview(result,sheet,plan,config);
  assert(review.complete && review.mapped);
  return {id,before,preview,result,review,summary:{sample:id,beats:packet.story_beats.length,scenes:result.scene_plan.length,
    native_atlas:preview.status,fixture_shots:shots.length,
    target_sec:packet.timing.target_duration_sec??null,planned_sec:review.duration_sec??null}};
}

export async function auditGeneralization() {
  const {samples}=await snapshot();
  const root=await mkdtemp(join(tmpdir(),'creative-audit-'));
  try {
    const summary=[];
    for(const [id,row] of Object.entries(samples)) {
      const item=await auditSample(id,row,join(root,id));
      summary.push(item.summary);
    }
    return summary;
  } finally {await rm(root,{recursive:true,force:true});}
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  console.table(await auditGeneralization());
  console.log('native_atlas 是未补选的匹配结果。分镜使用显式指定的测试图集与模拟模型，计划秒数仅供核对。未请求生图、配音或视频。');
}
