import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { mock, turns } from '../outline_node_v2/demo.mjs';
import { createOutlineSession, stepOutlineTurn } from './pipeline.mjs';

// 与工作流集成测试共用同一套离线应答。首帧使用裁剪图占位，绝不提交视频。
export async function demoOutline() {
  let session=createOutlineSession();
  for(const turn of turns){
    const input=turn.selected_options ? {selected_options:Object.keys(turn.selected_options).map(group_id=>({group_id,option_id:'0'}))} : turn;
    session=(await stepOutlineTurn(session,input,mock)).session;
  }
  const confirmed=await stepOutlineTurn(session,{user_text:'确认最终定稿'},mock);
  assert.equal(confirmed.stage,'confirmed');
  return { outline: confirmed.session.draft_outline, script_input: confirmed.script_input,
    direction_spec: confirmed.direction_spec };
}

export function demoModels(fault,{finishProject=false}={}) {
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
  // 22 秒定长用例保留三句对白，再用第二镜完成记录本上的操作。
  if(finishProject){
    const next='scene_001_shot_002';
    replies[0].shots.push({...replies[0].shots[0],shot_id:next,
      beats:[{action_id:'action_002',change:'一起补上第一步'}]});
    replies[0].shots[0].transition_to_next='cut';
    replies[1][next]={...replies[1][id],content:'两人低头看桌上的记录本'};
    replies[2][next]={...replies[2][id],action_sequence:[{action_id:'action_002',performance_direction:'两人一起补上第一步'}]};
  }
  const calls = { script: 0, action: 0, storyboard: 0, vision: 0, art: 0, keyframe: 0 };
  const deliveries=new Map();
  let delivered, injected = false;
  const models = {
    scriptModel:{complete:async()=>{ calls.script++; return JSON.parse(await readFile(new URL('../script_node_v2/examples/model_output.json',import.meta.url))); }},
    actionModel:{complete:({input})=>{
      calls.action++;
      assert.match(input.scene_001.script,/\[D03\]/);
      return [{duration_sec:15,action:'Mike 走到课桌边。[D01] John 抬起头。[D02] Mike 指向记录本。[D03]'},
        ...(finishProject?[{duration_sec:7,action:'两人一起在记录本上补上了第一步。'}]:[])];
    }},
    storyboardModel:{complete:({content,feedback})=>{
      calls.storyboard++;
      if(fault==='storyboard' && !injected){injected=true;throw Error('网关 HTTP 503')}
      assert.ok(!feedback,JSON.stringify(feedback));
      if(replies.length===3) assert.equal(content.filter(c=>c.type==='image_url').length,4);
      return JSON.stringify(replies.shift());
    }},
    cameraVision:async()=>{
      calls.vision++;
      if(fault==='camera' && !injected){injected=true;throw Error('视觉接口 HTTP 502')}
      return {match_level:'exact',unmet_constraints:[],anchors:[{name:'桌面',bbox:[240,500,700,650]}],crop_box:[100,100,900,900],reason:'保留桌面'};},
    artAssetsFn:async({art_input})=>{
      calls.art++;
      if(fault==='art') throw Error('离线模拟美术服务不可用');
      return {status:'succeeded',visual_style:art_input.visual_style,
        downstream_bindings:{character_images:{},prop_images:{}}};
    },
    keyframeFn:async input=>{
      calls.keyframe++;
      delivered=input;
      deliveries.set(input.camera_setup.shot_id,input);
      return {status:'succeeded',first_frame_image:input.camera_setup.camera_base_image};
    },
  };
  return { models, calls, deliveries, get delivered() { return delivered; }, get injected() { return injected; } };
}
