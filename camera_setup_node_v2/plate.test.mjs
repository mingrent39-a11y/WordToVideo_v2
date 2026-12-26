import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createVision,propSpaceFeedback} from './vision.mjs';
import {runCameraSetup} from './node.mjs';
import {plateRule} from '../shared/storyboard/plate.mjs';
import {prompts} from '../storyboard_node_v2/skills.mjs';

const sceneFile=fileURLToPath(new URL('../scene_atlas_node_v2/examples/scene_package/scene.json',import.meta.url));
const opening_camera={location_id:'classroom',reference_view_id:'classroom-back',shot_size:'中景',
  composition:{must_include:['桌面','信封和上面的邮票'],must_exclude:[],reserved_space:'留出拆信位置'}};
const first_frame={content:'手拿信封',props:[{item:'p1',state:'信封右上角贴有邮票'}]};
const exact={match_level:'exact',anchors:[],crop_box:[0,0,1000,1000],unmet_constraints:[],reason:'桌面可用'};
const impossible=reason=>({match_level:'impossible',anchors:[],crop_box:null,unmet_constraints:[reason],reason});
async function run(t,vision,options={}){
  const root=await mkdtemp(join(tmpdir(),'camera-plate-'));
  t.after(()=>rm(root,{force:true,recursive:true}));
  const [result]=await runCameraSetup({sceneFile,vision,outputDir:join(root,'out'),
    cameras:{one:opening_camera},frames:{one:first_frame},...options});
  return result;
}

test('分镜、取景与各类复核共用无人底图规则',async()=>{
  assert(prompts.every(prompt=>prompt.includes(plateRule)));
  const sent=[];
  const vision=createVision({WORKFLOW_API_KEY:'test',WORKFLOW_API_URL:'https://example.invalid',WORKFLOW_MODEL:'test'},async(_,opts)=>{
    sent.push(JSON.parse(opts.body).messages[0].content);
    return {ok:true,json:async()=>({choices:[]})};
  });
  const scene=JSON.parse(await readFile(sceneFile,'utf8'));
  const source=join(dirname(sceneFile),scene.locations[0].views.front.image);
  for(const review of [undefined,{path:source},{path:source,unmet_constraints:['桌沿']}])
    await vision({input:{opening_camera},source,review});
  await vision({input:{first_frame,opening_camera},source,review:{path:source}});
  assert.equal(sent.length,4);
  assert(sent.every(prompt=>prompt.includes(plateRule)));
});

test('旧分镜将道具部件写成必留项时按状态识别，缺少必要结构仍阻塞',()=>{
  const input={opening_camera:{composition:{must_include:['海平线','完整的一段桅杆与旗杆顶']}},
    first_frame:{props:[{item:'p6',state:'舰体上部与上层建筑、桅杆在画内'}]}};
  assert.match(propSpaceFeedback(input,'没有舰体、上层建筑、桅杆与旗杆，无法保留桅杆与旗杆顶'),/放置空间/);
  assert.equal(propSpaceFeedback(input,'缺少码头与海平线'),undefined);
  assert.equal(propSpaceFeedback(input,'桅杆上方净空不足'),undefined);
  assert.equal(propSpaceFeedback({},'没有桅杆'),undefined);
});

test('首轮误把带 ID 的道具部件当作底图条件时仅重看本镜一次',async t=>{
  const calls=[];
  const result=await run(t,({feedback})=>{
    calls.push(feedback);
    return feedback?exact:impossible('原图中没有邮票');
  });
  assert.equal(result.status,'succeeded',result.issue);
  assert.equal(calls.length,2);
  assert.match(calls[1].issue,/first_frame.props/);
  assert.equal(calls[1].previous_issue,'原图中没有邮票');
});

test('固定条件不符直接拦截，重看后仍不可行也不能自动放行',async t=>{
  for(const [issue,n] of [['桌面完全不可见',1],['没有信封',2]]){
    let calls=0;
    const result=await run(t,()=>{calls++;return impossible(issue)});
    assert.equal(calls,n);
    assert.equal(result.status,'needs_input');
    assert.equal(result.issue,issue);
    assert.equal(result.camera_base_image,undefined);
  }
});

test('复核把首帧道具当成地标时提供针对性反馈，第二次仍要复核',async t=>{
  const reviews=[],requests=[];
  const result=await run(t,({review,feedback})=>{
    if(!review){requests.push(feedback);return exact}
    reviews.push(review);
    return {accepted:reviews.length===2,reason:reviews.length===1?'空景没有信封':'有足够空间'};
  },{review:true});
  assert.equal(result.status,'succeeded',result.issue);
  assert.equal(reviews.length,2);
  assert.match(requests[1].issue,/放置空间/);
});
