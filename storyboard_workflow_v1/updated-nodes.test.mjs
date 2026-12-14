import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {mock,turns} from '../outline_node_v2/demo.mjs';
import {createOutlineSession,stepOutlineTurn,runDownstreamPipeline} from './pipeline.mjs';
import {assemble} from '../action_sequence_node_v3/node.mjs';

test('动作 V3 拒绝错序对白和口播超时',()=>{
  const job={lines:[{id:'D01',line:'one two three four five'}]};
  assert.throws(()=>assemble(job,[{action:'开口[D02]',duration_sec:3}]),/乱序/);
  assert.throws(()=>assemble(job,[{action:'开口[D01]',duration_sec:2}]),/口播/);
});

test('新项目经大纲、剧本、动作、图集、美术、三阶段分镜、视觉裁剪交付首帧',async t=>{
  const runDir=await mkdtemp(join(tmpdir(),'workflow-v2-'));
  t.after(()=>rm(runDir,{recursive:true,force:true}));
  let session=createOutlineSession();
  for(const turn of turns){
    const input=turn.selected_options ? {selected_options:Object.keys(turn.selected_options).map(group_id=>({group_id,option_id:'0'}))} : turn;
    session=(await stepOutlineTurn(session,input,mock)).session;
  }
  const confirmed=await stepOutlineTurn(session,{user_text:'确认最终定稿'},mock);
  assert.equal(confirmed.stage,'confirmed');
  const id='scene_001_shot_001';
  const state={visible:{john:'坐在桌前',mike:'站在桌边'},offscreen:{},props:{}};
  const opening_camera={location_id:'classroom',reference_view_id:'classroom-back',shot_size:'中景',
    composition:{description:'两张课桌占据下半幅',must_include:['课桌'],must_exclude:[],reserved_space:'两人对话'}};
  const cast=['john','mike'];
  const replies=[
    {status:'ready',issues:[],shots:[{shot_id:id,opening_camera,start_state:state,end_state:state,
      camera_intent:'固定',transition_to_next:'scene_end',beats:[{action_id:'action_001',change:'两人商量'}]}]},
    {[id]:{content:'两人在课桌边',characters:cast.map(name=>({name,pose:state.visible[name],position:name==='john'?'左':'右'})),props:[]}},
    {[id]:{scene_layout:'两人在课桌边',camera_movement:'固定机位',characters:cast.map(id=>({id})),
      action_sequence:[{action_id:'action_001',performance_direction:'Mike 看向 John，John 点头回应'}],continuity_locks:[]}},
  ];
  let delivered;
  const result=await runDownstreamPipeline(confirmed,{
    scriptModel:{complete:async()=>JSON.parse(await readFile(new URL('../script_node_v2/examples/model_output.json',import.meta.url)))},
    actionModel:{complete:({input})=>{
      assert.match(input.scene_001.script,/\[D03\]/);
      return [{duration_sec:15,action:'Mike 问[D01]。John 回答[D02]。Mike 追问[D03]。'}];
    }},
    storyboardModel:{complete:({content,feedback})=>{
      assert.ok(!feedback,JSON.stringify(feedback));
      if(replies.length===3) assert.equal(content.filter(c=>c.type==='image_url').length,4);
      return JSON.stringify(replies.shift());
    }},
    cameraVision:async()=>({match_level:'exact',unmet_constraints:[],anchors:[{name:'桌面',bbox:[240,500,700,650]}],crop_box:[100,100,900,900],reason:'保留桌面'}),
    artAssetsFn:async({art_input})=>({status:'succeeded',visual_style:art_input.visual_style,
      downstream_bindings:{character_images:{},prop_images:{}}}),
    keyframeFn:async input=>{
      delivered=input;
      return {status:'succeeded',first_frame_image:input.camera_setup.camera_base_image};
    },
  },{runDir,media:{enable_keyframe:true}});
  assert.equal(result.visual_all_ready,true,JSON.stringify(result.media_results));
  assert.equal(delivered.camera_setup.shot_id,id);
  assert.equal(delivered.storyboard_shot.shot_id,id);
  assert.equal(delivered.art_assets.status,'succeeded');
  assert.equal(delivered.storyboard_shot.shot_spec.action_sequence[0].dialogues.length,3);
  assert.ok((await stat(delivered.camera_setup.camera_base_image)).size);
  assert.match(result.storyboard_markdown,/What's the matter/);
});
