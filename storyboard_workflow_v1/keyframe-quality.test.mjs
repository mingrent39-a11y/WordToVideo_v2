import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {frameFields,deliveredFrame} from '../keyframe_node_v1/handoff.mjs';
import {parseFrameReview} from '../keyframe_node_v1/quality.mjs';
import {runKeyframeStage,restoreSavedKeyframes} from './visual-stages.mjs';
import {frameQualityPolicy} from './keyframe-quality.mjs';
import {execFileSync} from 'node:child_process';
import {createKeyframeConfig} from './gateway.mjs';
import {imageGuard} from './state/model-calls.mjs';

function verdict(check,score=92,paired=false,uncertain=false) {
  const checks={identity:'pass',pose:'pass',props:'pass',layout:'pass',background:'pass',framing:'pass',concealment:'pass',
    ...(paired && {continuity:'pass'})};
  const issues=[];
  if(check){
    checks[check]=uncertain?'uncertain':'fail';
    issues.push({check,evidence:'图1左侧人物站错位置',fix:'对齐门框'});
  }
  return {checks,score,issues};
}
async function fixture(t,n=1){
  const root=await mkdtemp(join(tmpdir(),'quality-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const image=async name=>{
    const path=join(root,name+'.png');
    await writeFile(path,Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),Buffer.from(name)]));
    return path;
  };
  const plate=await image('plate'),actor=await image('person');
  const shots=['a','b','c'].slice(0,n).map((shot_id,i)=>({
    shot_id,scene_id:'s',transition_to_next:i===0?'continuous':'cut',
    first_frame:{content:'人物在门前',characters:[{name:'role1',pose:'站立',position:'门前'}],props:[]},
    video_spec:{camera_movement:'固定',action_sequence:[{action:'原地抬手',dialogues:[{line:'不传对白'}]}]},
    frame_constraints:{conceal_terms:['信件']},
  }));
  const camera={results:shots.map(({shot_id})=>({shot_id,status:'succeeded',camera_base_image:plate}))};
  const calls=[],reviews=[],events=[],queue=[];
  const models={
    keyframeReviewer:{model:'offline',complete:async messages=>{
      const data=JSON.parse(messages[1].content[0].text);
      reviews.push({data,messages});
      const next=queue.shift();
      if(next instanceof Error)throw next;
      return next??verdict(null,92,Boolean(data.previous));
    }},
    keyframeFn:async (input,config)=>{
      calls.push(input);
      config.onFrameReferences([{role:'character',id:'role1',image:actor}]);
      return {status:'succeeded',...frameFields(await image(input.storyboard_shot.shot_id+'-'+calls.length))};
    },
  };
  const run=(options={})=>runKeyframeStage(shots,{downstream_bindings:{}},camera,models,{
    runDir:root,onEvent:e=>events.push(e),...options,
  });
  return {root,plate,actor,image,shots,camera,models,calls,reviews,events,queue,run};
}

test('审核协议要求完整、不矛盾且有画面证据的逐项判定',()=>{
  const good=verdict();
  assert.equal(parseFrameReview(JSON.stringify(good),false).status,'pass');
  for (const input of [null,'',{}, {...good,score:101}, {...good,checks:{}}, {...good,score:'99'},
    {...good,issues:[{check:'identity',fix:'修正',evidence:'错人'}]}, {...verdict('identity'),issues:[]},
    {...verdict('identity'),status:'pass'},{...good,approved:false},verdict('invalid')])
    assert.throws(()=>parseFrameReview(input,false),/审核结果无效/);
  assert.throws(()=>parseFrameReview(good,true),/continuity/);
  assert.equal(parseFrameReview(verdict('identity',60,false,true)).status,'uncertain');
});

test('连续镜在同一次请求中收到真实上镜、动作和本镜底图、角色图，切镜没有前镜',async t=>{
  const {run,reviews,events}=await fixture(t,3);
  const result=await run();
  assert.ok(result.all_ready);
  assert.equal(reviews.length,3);
  assert.deepEqual(result.results.map(f=>f.used_route),['A','B','A']);
  const pair=reviews.find(r=>r.data.shot_id==='b');
  assert.deepEqual(pair.data.images.map(i=>i.role),['candidate','camera','previous','character']);
  assert.deepEqual(pair.data.previous.actions,[{action:'原地抬手'}]);
  assert.deepEqual(pair.data.frame_constraints.conceal_terms,['信件']);
  assert.ok(!JSON.stringify(pair.messages).includes('不传对白'));
  assert.equal(pair.messages[1].content[3].image_url.url,'data:image/png;base64,'+
    (await readFile(result.results[0].first_frame_image)).toString('base64'));
  assert.equal(reviews.find(r=>r.data.shot_id==='c').data.previous,undefined);
  assert.ok(events.findIndex(e=>e.type==='frame_review_done' && e.shot_id==='a')<
    events.findIndex(e=>e.type==='visual_shot_start' && e.shot_id==='b'));
});

test('审核拒绝时不流入下一镜，自动恢复旧候选逻辑不能放行，其他独立镜仍成功',async t=>{
  const {run,calls,models}=await fixture(t,3);
  models.keyframeReviewer.complete=messages=>JSON.parse(messages[1].content[0].text).shot_id==='a'?verdict('props'):verdict();
  const stage=await run();
  const [first,second,third]=stage.results;
  assert.equal(stage.all_ready,false);
  assert.equal(first.status,'needs_review');
  assert.equal(second.stage,'continuity_reference');
  assert.equal(third.status,'succeeded');
  assert.equal(first.quality_review.attempts.length,2);
  assert.equal(deliveredFrame(first,'a'),null);
  assert.equal(first.reference_frames,null);
  assert.equal((await restoreSavedKeyframes(stage)).results[0].status,'needs_review');
  assert.equal(calls.length,3);
});

test('只有通过的重画才能采用，修复使用同镜本轮候选，已采用的输入保留到审核通过',async t=>{
  const {run,root,queue,calls,plate}=await fixture(t);
  const file=join(root,'05_media','keyframe','a_input.json');
  const old=await run();
  const original=await readFile(file,'utf8');
  const target={previous:old,onlyShotId:'a'};
  queue.push(verdict('identity',84),verdict('identity',60));
  const rejected=await run(target);
  assert.equal(rejected.results[0].first_frame_image,old.results[0].first_frame_image);
  assert.equal(rejected.shot_attempt.quality_review.selected,1);
  assert.equal(await readFile(file,'utf8'),original);
  assert.equal(calls.at(-1).edit_reference.mode,'repair');
  assert.equal(calls.at(-1).edit_reference.image,rejected.shot_attempt.candidate_image);
  assert.notEqual(calls.at(-1).edit_reference.image,plate);
  queue.push(verdict('pose',95),verdict(null,81));
  const accepted=await run(target);
  assert.equal(accepted.shot_attempt.status,'succeeded');
  assert.equal(accepted.shot_attempt.quality_review.selected,2);
  assert.equal(JSON.parse(await readFile(file)).quality_feedback[0].check,'pose');
});

test('审核无效、无法判定或超时时停止，保留实际图片且不擅自重发',async t=>{
  const {run,queue,calls}=await fixture(t);
  for(const value of ['bad',verdict('pose',80,false,true),new Error('审核服务异常')]){
    const before=calls.length;
    queue.push(value);
    const result=await run();
    assert.equal(result.results[0].status,'needs_review');
    assert.ok(result.results[0].candidate_image);
    assert.equal(calls.length,before+1);
  }
});

test('审核中断可以从候选继续，已支付的图片丢失后拒绝重发',async t=>{
  const {run,calls,queue}=await fixture(t);
  const cache=new Map();
  const checkpoint={read:k=>cache.get(k),write:(k,v)=>cache.set(k,v)};
  queue.push(new Error('审核临时失败'));
  const stage=await run({checkpoint});
  assert.equal(stage.results[0].status,'needs_review');
  assert.ok((await run({checkpoint})).all_ready);
  assert.equal(calls.length,1);
  cache.delete('shot-0');
  await writeFile(stage.results[0].candidate_image,'broken');
  const retry=await run({checkpoint});
  assert.equal(retry.results[0].status,'failed');
  assert.match(retry.results[0].issue,/丢失或内容改变/);
  assert.equal(calls.length,1);
});

test('连续空间冲突从 B 升到 D1，多人站位问题直接走 D2，保留前镜原图和纠错信息',async t=>{
  const {run,calls,shots,queue,models}=await fixture(t,2);
  models.keyframeConfig={frameQuality:{maxImages:3}};
  queue.push(verdict(),verdict('continuity',45,true),verdict('continuity',60,true),verdict(null,95,true));
  const first=await run();
  assert.ok(first.all_ready);
  assert.deepEqual(first.results[1].quality_review.attempts.map(a=>a.route),['B','D1','D2']);
  for(const input of calls.slice(2)){
    assert.equal(input.edit_reference.image,first.results[0].first_frame_image);
    assert.equal(input.edit_reference.dual.previous_actions[0].action,'原地抬手');
    assert.equal(input.quality_feedback[0].check,'continuity');
  }
  shots[1].first_frame.characters.push({name:'role2',pose:'站立',position:'门边'});
  queue.push(verdict('layout',80,true),verdict(null,90,true));
  const second=await run({previous:first,onlyShotId:'b'});
  assert.deepEqual(second.shot_attempt.quality_review.attempts.map(a=>a.route),['B','D2']);
  assert.equal(calls.at(-1).edit_reference.dual.variant,'D2');
});

test('真实竖屏机位放宽只发生一次，重新审核仍失败就留给人工',async t=>{
  const {run,calls,camera,root,shots,queue,models}=await fixture(t);
  const source=join(root,'atlas.png');
  execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=blue:s=400x640','-frames:v','1',source]);
  shots[0].aspect_ratio='9:16';
  camera.results[0].meta={source_image:source,reference_view_id:'v',crop_box:{x:9,y:5,width:180,height:320},
    method:'crop',target_aspect_ratio:'9:16'};
  models.keyframeConfig={frameQuality:{maxImages:4}};
  queue.push(verdict('framing',48),verdict('framing',67));
  const result=(await run()).results[0];
  assert.equal(result.status,'needs_review');
  assert.equal(calls.length,2);
  assert.deepEqual(result.camera_override.meta.crop_box,{x:0,y:0,width:360,height:640});
  assert.equal(result.quality_review.selected,2);
  assert.equal(calls[1].quality_feedback[0].check,'framing');
  assert.equal(camera.results[0].meta.crop_box.width,180);
});

test('审核预算有硬上限，关闭自动修复仍审核一次，关闭审核保持原有单次生成',async t=>{
  const {run,models,queue,calls,reviews}=await fixture(t);
  for(const quality of [{maxImages:5},{maxImages:0},{maxImages:2,targetPasses:3},{maxImages:'invalid'}])
    assert.throws(()=>frameQualityPolicy({keyframeConfig:{frameQuality:quality}}),/每镜上限/);
  queue.push(verdict('props'));
  const result=await run({autoRepair:false});
  assert.equal(result.results[0].status,'needs_review');
  assert.equal(calls.length,1);
  models.keyframeConfig={frameQuality:{enabled:false}};
  assert.ok((await run()).all_ready);
  assert.equal(reviews.length,1);
});

test('多候选仅从通过项择优，保存最终采用图对应的入参和路由',async t=>{
  const {run,models,queue,calls,root}=await fixture(t);
  models.keyframeConfig={frameQuality:{maxImages:3,targetPasses:2}};
  queue.push(verdict('identity',99),verdict(null,98),verdict(null,76));
  const stage=await run();
  const f=stage.results[0];
  assert.equal(calls.length,3);
  assert.equal(f.first_frame_image,f.quality_review.attempts[1].image);
  assert.equal(f.used_route,'repair');
  assert.equal(f.quality_review.score,98);
  assert.equal(JSON.parse(await readFile(join(root,'05_media/keyframe/a_input.json'))).edit_reference.mode,'repair');
});

test('回执未知时不再换路由，也不拿已生成的其他候选冒充交付',async t=>{
  const {run,models,calls,queue}=await fixture(t);
  models.keyframeConfig={frameQuality:{maxImages:4,targetPasses:2}};
  const generate=models.keyframeFn;
  let count=0;
  models.keyframeFn=(...args)=>++count===1?generate(...args):{status:'unknown',issue:'结果未知'};
  queue.push(verdict());
  const stage=await run();
  assert.equal(count,2);
  assert.equal(calls.length,1);
  assert.equal(stage.results[0].status,'unknown');
  assert.equal(deliveredFrame(stage.results[0],'a'),null);
});

test('追加采样遇到明确拒绝时，保留上一张已通过的候选并展示失败信息',async t=>{
  const {run,models,calls}=await fixture(t);
  models.keyframeConfig={frameQuality:{maxImages:4,targetPasses:2}};
  const generate=models.keyframeFn;
  models.keyframeFn=(...args)=>calls.length?{status:'failed',issue:'服务拒绝追加采样'}:generate(...args);
  const [frame]=(await run()).results;
  assert.equal(frame.status,'succeeded');
  assert.equal(frame.quality_review.selected,1);
  assert.equal(frame.quality_review.stop_reason,'render_failed');
  assert.equal(frame.quality_review.render_error.message,'服务拒绝追加采样');
  assert.equal(deliveredFrame(frame,'a'),frame.quality_review.attempts[0].image);
});

test('从连续改为独立时不能复用已按前镜审核的版本',async t=>{
  const {run,calls,reviews}=await fixture(t,2);
  const previous=await run();
  const result=await run({previous,videoModes:{a:'cut'}});
  assert.equal(calls.length,3);
  assert.equal(reviews.at(-1).data.previous,undefined);
  assert.equal(result.results[1].used_route,'A');
  assert.equal(result.results[1].quality_review.previous_shot_id,undefined);
});

test('GPT Image 实际表单隔离审核选项，返修传入原候选与纠错证据，断点不重复扣费',async t=>{
  const {root,shots,camera}=await fixture(t);
  const png=color=>execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color='+color+':s=640x360',
    '-frames:v','1','-c:v','png','-f','image2pipe','-']);
  const red=png('red'),blue=png('blue'),plate=join(root,'plate.png');
  await writeFile(plate,blue);
  const art={status:'succeeded',visual_style:'插画',downstream_bindings:{
    character_images:{role1:{images:[plate],appearance:'蓝上衣'}},prop_images:{}}};
  const config=createKeyframeConfig({
    KEYFRAME_API_URL:'https://api.openai.com/v1/images/generations',KEYFRAME_API_KEY:'test-image',
    KEYFRAME_MODEL:'gpt-image-2.6-sunburst',
    KEYFRAME_VISION_API_URL:'https://offline.invalid/v1/chat/completions',KEYFRAME_VISION_MODEL:'offline',
    KEYFRAME_VISION_API_KEY:'test-vision',KEYFRAME_MAX_IMAGES:'2',
  });
  let placements=0,images=0,reviews=0;
  const calls=[];
  const receipts=new Map();
  const checkpoint={read:k=>receipts.get(k),write:(k,v)=>receipts.set(k,v),claim:(k,old,v)=>{
    if(receipts.get(k)!==old)return false;
    receipts.set(k,v);return true;
  }};
  config.imageGuard=imageGuard(checkpoint,'keyframe');
  config.fetchImpl=async (url,{body})=>{
    if(body instanceof FormData){
      const files=body.getAll('image[]');
      calls.push({url,quality:body.get('quality'),prompt:JSON.parse(body.get('prompt')),
        first:Buffer.from(await files[0].arrayBuffer()),n:files.length});
      return Response.json({data:[{b64_json:(++images===1?red:blue).toString('base64')}]});
    }
    const {messages}=JSON.parse(body);
    const review=messages[0].content.startsWith('首帧成图审核');
    const result=review ? verdict(++reviews===1?'identity':null) : {
      placements:[{character_id:'role1',anchor_id:null,position:'门前',pose:'站立',occlusion:''}],missing:[]};
    if(!review)placements++;
    return Response.json({choices:[{message:{content:JSON.stringify(result)}}]});
  };
  const execute=()=>runKeyframeStage(shots,art,camera,{keyframeConfig:config},{checkpoint,runDir:root,onlyShotId:'a'});
  const stage=await execute();
  assert.ok(stage.all_ready,JSON.stringify(stage.failed_shots));
  assert.equal(calls[0].url,'https://api.openai.com/v1/images/edits');
  assert.deepEqual(calls.map(c=>[c.n,c.quality]),[[2,null],[3,null]]);
  assert.deepEqual(calls[1].first,red);
  assert.match(calls[1].prompt.content,/对齐门框/);
  assert.equal(stage.shot_attempt.quality_review.selected,2);
  assert.equal(stage.shot_attempt.used_route,'repair');
  assert.ok((await execute()).all_ready);
  assert.deepEqual([images,placements,reviews],[2,2,2]);
  assert.equal([...receipts].filter(([k])=>k.startsWith('call/keyframe/')).length,2);
  assert.equal([...receipts].filter(([k])=>k.startsWith('image/keyframe/')).length,1);
  assert.ok(!JSON.stringify(stage).includes('test-vision'));
});

test('真实双图摆位与竖屏 D2 示意图进入图片请求，审核始终对照前镜定稿',async t=>{
  const {root,shots,camera,plate}=await fixture(t,2);
  for (const shot of shots)shot.aspect_ratio='9:16';
  const png=color=>execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color='+color+':s=360x640',
    '-frames:v','1','-c:v','png','-f','image2pipe','-']);
  const predecessor=png('red'),target=png('blue'),output=png('green');
  const previousPath=join(root,'prev.png');
  await writeFile(previousPath,predecessor);
  await writeFile(plate,target);
  const previous={results:[{shot_id:'a',status:'succeeded',...frameFields(previousPath)}]};
  const art={status:'succeeded',visual_style:'插画',downstream_bindings:{
    character_images:{role1:{images:[plate],appearance:'蓝上衣'}},prop_images:{}}};
  const config=createKeyframeConfig({
    KEYFRAME_API_URL:'https://api.openai.com/v1/images/generations',KEYFRAME_API_KEY:'test-image',
    KEYFRAME_MODEL:'gpt-image-2.6-sunburst',
    KEYFRAME_VISION_API_URL:'https://offline.invalid/v1/chat/completions',KEYFRAME_VISION_MODEL:'offline',
    KEYFRAME_VISION_API_KEY:'test-vision',KEYFRAME_MAX_IMAGES:'3',
  });
  const placements=[],images=[],reviews=[];
  config.fetchImpl=async (url,{body})=>{
    if(body instanceof FormData){
      images.push(await Promise.all(body.getAll('image[]').map(async file=>Buffer.from(await file.arrayBuffer()))));
      return Response.json({data:[{b64_json:output.toString('base64')} ]});
    }
    const {messages}=JSON.parse(body);
    const inputs=messages[1].content.filter(part=>part.type==='image_url').map(part=>part.image_url.url);
    let result;
    if(messages[0].content.startsWith('首帧成图审核')){
      reviews.push(inputs);
      result=verdict(reviews.length===3?null:'continuity',80,true);
    }else{
      placements.push(inputs);
      result={placements:[{character_id:'role1',anchor_id:null,position:'门前',pose:'站立',occlusion:'',
        ...(inputs.length===2 && {previous_position:'门前',movement:'原地',relative_position:'门左侧'}),
        ...(placements.length===3 && {bbox:[100,150,500,900],head_center:[330,230]})}],
        missing:[],continuity_locks:[],conflicts:[]};
    }
    return Response.json({choices:[{message:{content:JSON.stringify(result)}}]});
  };
  const stage=await runKeyframeStage(shots,art,camera,{keyframeConfig:config},{previous,onlyShotId:'b',runDir:root});
  const f=stage.shot_attempt;
  assert.equal(f.status,'succeeded',JSON.stringify(f.quality_review??f.issue));
  assert.deepEqual(f.quality_review.attempts.map(row=>row.route),['B','D1','D2']);
  assert.deepEqual(placements.map(row=>row.length),[1,2,2]);
  const original='data:image/png;base64,'+predecessor.toString('base64');
  assert.ok(placements.slice(1).every(row=>row[1]===original));
  assert.ok(reviews.length===3 && reviews.every(row=>row[2]===original));
  assert.equal(f.prompt_fields.reference_roles.at(-1).role,'layout');
  const layout=await readFile(f.placement_plan.layout_image);
  assert.deepEqual([layout.readUInt32BE(16),layout.readUInt32BE(20)],[720,1280]);
  assert.deepEqual(images[2].at(-1),layout);
  assert.ok(images[2].some(file=>file.equals(predecessor)));
});

test('放宽机位遇到母图缺失时保留已付费候选及失败原因',async t=>{
  const {run,root,calls,camera,queue}=await fixture(t);
  camera.results[0].meta={source_image:join(root,'missing.png'),crop_box:{x:0,y:0,width:320,height:180},method:'crop'};
  queue.push(verdict('framing'));
  const [frame]=(await run()).results;
  assert.equal(calls.length,1);
  assert.equal(frame.status,'needs_review');
  assert.ok(frame.candidate_image);
  assert.match(frame.issue,/放宽机位失败/);
});

test('全量独立镜头限制审核并发，同时释放失败请求的名额',async t=>{
  const {run,models,shots}=await fixture(t,3);
  shots[0].transition_to_next='cut';
  let active=0,peak=0,count=0;
  models.keyframeReviewer.complete=async ()=>{
    peak=Math.max(++active,peak);
    await new Promise(resolve=>setTimeout(resolve,12));
    active--;
    if(++count===1)throw Error('审核异常');
    return verdict();
  };
  const result=await run({concurrency:1});
  assert.equal(peak,1);
  assert.equal(count,3);
  assert.equal(result.results.filter(r=>r.status==='succeeded').length,2);
});

test('审核调用无回执时恢复不重发，也不允许将首个已通过的候选当作本轮结果',async t=>{
  const {run,models,queue,calls,reviews}=await fixture(t);
  models.keyframeConfig={frameQuality:{maxImages:3,targetPasses:2}};
  const entries=new Map();
  const checkpoint={read:k=>entries.get(k),write:(k,v)=>entries.set(k,v),claim:(k,old,v)=>{
    if(entries.get(k)!==old)return false;
    entries.set(k,v);return true;
  }};
  queue.push(verdict(),Object.assign(Error('请求超时'),{name:'TimeoutError'}));
  for(let i=0;i<2;i++){
    const [row]=(await run({checkpoint})).results;
    assert.equal(row.status,'unknown');
    assert.equal(row.quality_review.status,'unknown');
    assert.equal(row.error.code,'SUBMISSION_UNKNOWN');
    assert.equal(deliveredFrame(row,'a'),null);
  }
  assert.equal(calls.length,2);
  assert.equal(reviews.length,2);
});
