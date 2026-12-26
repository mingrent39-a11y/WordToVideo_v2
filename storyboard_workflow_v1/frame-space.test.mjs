import test from 'node:test';
import assert from 'node:assert/strict';
import {keyframePlacementContext} from './visual-stages.mjs';
import {compileKeyframePrompt,previewKeyframe} from '../keyframe_node_v1/node.mjs';
import {supportRule} from '../shared/storyboard/plate.mjs';
import {cropPlacementPrompt,dualPlacementPrompt} from '../keyframe_node_v1/prompt.mjs';

const reserved_space='左边水面预留帆船甲板和栏杆，右侧海岸不变';
const shot={shot_id:'shot_1',scene_id:'sea',opening_camera:{composition:{reserved_space}},first_frame:{
  content:'船员全身站在左侧甲板上，右侧海岸清晰',
  characters:[{name:'crew',pose:'双脚站稳，手扶栏杆',position:'左侧甲板'}],props:[],
}};
const input={
  shot_id:shot.shot_id,first_frame:shot.first_frame,camera_base_image:'https://example.invalid/sea.png',
  character_images:{crew:'https://example.invalid/crew.png'},visual_style:'写实插画',
  placement_context:keyframePlacementContext(shot,{}),
};
const refuse={placements:[],missing:[{character_id:'crew',reason:'空景没有甲板，无法站立',reason_code:'out_of_frame'}]};
const ready={placements:[{character_id:'crew',anchor_id:null,position:'画面左下方的甲板上',pose:'双脚站稳',occlusion:''}],missing:[]};
const options=respond=>({textModel:'mock',textApiKey:'offline',textApiUrl:'https://example.invalid/vision',
  fetchImpl:async(_,init)=>Response.json({choices:[{message:{content:JSON.stringify(respond(JSON.parse(init.body).messages))}}]})});

test('工作台与整包调用都将分镜预留空间交给摆位，连续路线沿用移动载体规则',()=>{
  for(const data of [input,{...input,placement_context:undefined,storyboard_shot:shot}]){
    const [system,user]=previewKeyframe(data).writer_messages;
    assert(system.content.includes(supportRule));
    assert.equal(JSON.parse(user.content.at(-1).text).reserved_space,reserved_space);
  }
  assert([cropPlacementPrompt,dualPlacementPrompt].every(p=>p.includes(supportRule)));
});

test('首帧误把移动载体当成固定地面，仅用原图复核一次，保留原角色和姿态',async()=>{
  const calls=[];
  const prompt=await compileKeyframePrompt(input,options(messages=>{
    calls.push(messages);
    return calls.length===1?refuse:ready;
  }));
  assert.equal(calls.length,2);
  assert.deepEqual(calls[1][1],calls[0][1]);
  assert.match(calls[1].at(-1).content,/reserved_space/);
  assert.equal(prompt.characters[0].name,'crew');
  assert.equal(prompt.characters[0].pose,shot.first_frame.characters[0].pose);
  assert(!prompt.content.includes(reserved_space));
});

test('无法承托时不能越过摆位，缺少码头等真实地标直接拦截',async()=>{
  for(const [reason,n] of [['空景没有甲板，无法站立',2],['码头完全在画外',1]]){
    let calls=0;
    await assert.rejects(compileKeyframePrompt(input,options(()=>{
      calls++;
      return {placements:[],missing:[{character_id:'crew',reason}]};
    })),new RegExp(reason));
    assert.equal(calls,n);
  }
});
