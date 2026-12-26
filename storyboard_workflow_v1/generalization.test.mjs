import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {mkdir,mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {snapshot} from '../interaction_agent_node_v1/integration/regression/replay.mjs';
import {assemble as assembleActions,runAction} from '../action_sequence_node_v3/node.mjs';
import {validateBox} from '../camera_setup_node_v2/node.mjs';
import {parseDecision} from '../camera_setup_node_v2/vision.mjs';
import {probeImageDimensions} from '../art_asset_node_v1/crop_grid.mjs';
import {imageRequestSize} from '../shared/seedream.mjs';
import {verifyFirstFrame,verifyPerformance,frameConstraints} from '../shared/scene-guards.mjs';
import {prepareKeyframe,fieldsFromPlacement} from '../keyframe_node_v1/prompt.mjs';
import {normalizeKeyframeInput} from '../keyframe_node_v1/handoff.mjs';
import {buildRequest} from '../seedance生成节点/seedance-node-v2/node.mjs';
import {auditSample,bookmarkOutline,offlineModels} from './generalization-audit.mjs';
import {currentVideoPlan} from './seedance-plan.mjs';
import {productionReview,productionVideoConfig} from './production-review.mjs';
import {runDownstreamPipeline} from './pipeline.mjs';
import {sceneBindings,sceneContexts,visualScript} from './scene-context.mjs';
import {rebuildScript,masterOf} from './state/scripts.mjs';
import {bindVideoSettings,currentRequests} from './state/videos.mjs';
import {storeVideo,checkedVideo} from './state/video-files.mjs';
import {StateManager} from './state/manager.mjs';
import {inspectDelivery,renderMovie} from './final-video.mjs';

async function workspace(t) {
  const dir=await mkdtemp(join(tmpdir(),'creative-multigenre-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}
const config={protocol:'newapi_video',model:'offline',ratio:'16:9',generate_audio:true,
  min_duration_seconds:4,max_duration_seconds:15,delivery_pixel_resolution:'1920x1080',
  transcode_delivery:true,delivery_fps:24};
const options={prompts:{},durations:{},modes:{},config};

test('八题材录制回放走真实审批、剧本校验、动作、三阶段分镜与编排，补选素材仅限测试目录',async t=>{
  const root=await workspace(t);
  const {samples}=await snapshot();
  const totals={beats:0,scenes:0};
  for(const [id,row] of Object.entries(samples)){
    const {result:r,before,preview,review}=await auditSample(id,row,join(root,id));
    const packet=r.script_input;
    totals.beats+=packet.story_beats.length;
    totals.scenes+=r.scene_plan.length;
    assert.equal(r.storyboard_sheet.shots.length,r.action_results.flatMap(a=>a.action_sequence).length);
    assert(r.atlas_stage.all_ready);
    for(const s of preview.selections)if(!s.atlas_id)assert(s.reason && s.message);
    for(const scene of r.scene_plan) {
      const c=r.scene_contexts[scene.id];
      assert.equal(c.scene_id,scene.id);
      assert(c.constraints.every(rule=>!rule.beat_id || rule.beat_id===c.beat_id));
      assert.deepEqual(r.storyboard_inputs.find(b=>b.scene_id===scene.id).scene_context,c);
      assert(!('messages' in c));
    }
    assert.deepEqual(Object.keys(r.script.packages).sort(),['action_input','art_input','scene_input']);
    assert(!JSON.stringify(r.script.packages).includes('"scene_context"'));
    if(id==='repair'){
      assert(packet.constraints.some(c=>c.text==='也不要照片'));
      for(const shot of r.storyboard_sheet.shots) {
        assert(shot.frame_constraints.rules.includes('也不要照片'));
        assert(shot.video_locks.includes('不要车站'));
      }
      for(const c of Object.values(r.scene_contexts).slice(0,-1))assert(c.conceal_terms.includes('星图'));
      assert.deepEqual(r.scene_contexts.scene_004.reveal_terms,['星图']);
    }
    if(id==='lesson'){
      const lines=r.storyboard_sheet.shots.flatMap(s=>s.video_spec.action_sequence.flatMap(a=>a.dialogues));
      assert.deepEqual(lines.map(d=>d.line),packet.locked_dialogue.map(d=>d.text));
      assert.equal(packet.locked_dialogue.length,4);
      assert.equal(new Set(packet.locked_dialogue.map(d=>d.id)).size,4);
      assert.equal(new Set(lines.map(d=>d.line)).size<4,true);
    }
    if(id==='ad'){
      assert.equal(before.status,'pending_script');
      assert(r.storyboard_sheet.shots.every(s=>s.frame_constraints.rules.includes('不出现人物或手。')));
      assert.equal(review.audio_mode,'silent');
      assert(!r.action_inputs.at(-1).input.scene_003.script.includes(packet.story_beats[2].subtitle));
      assert.equal(review.beats[2].subtitle,packet.story_beats[2].subtitle);
    }
    if(id==='science'){
      assert.deepEqual(r.script.characters,[]);
      assert(r.action_results.every(a=>a.action_sequence.every(s=>!s.dialogues.length)));
      assert(review.beats.every(b=>b.narration && b.subtitle));
      assert.equal(review.duration_sec,32);
    }
    if(id==='radio'){
      assert.equal(review.target_duration_sec,36);
      // 动作按段落分配到 36 秒，模拟视频供应商每镜至少 4 秒，须单独报告偏差。
      assert.equal(r.storyboard_sheet.meta.estimated_total_duration_seconds,36);
      assert.equal(review.duration_sec,47);
      assert(review.warnings.some(m=>m.includes('36 秒') && m.includes('47 秒')));
      assert.equal(review.beats.length,3);
      assert.equal(review.beats.flatMap(b=>b.scene_ids).length,11);
    }
    if(id==='archive'){
      assert.equal(review.target_duration_sec,undefined);
      assert.equal(review.beats[3].narration,'补版人是陆芷。');
      assert(!r.action_inputs.at(-1).input.scene_004.script.includes('补版人是陆芷。'));
    }
  }
  assert.deepEqual(totals,{beats:31,scenes:42});
});

test('同段多场只给命中的动作和揭示，分段文案只排一次，缺关联不猜场次',async()=>{
  const {input:{script_input:p}}=await bookmarkOutline();
  const [first,second,last]=p.story_beats;
  const master={scene_001:{script:first.summary},scene_002:{script:'精装书合拢。'},
    scene_003:{script:'精装书重新打开。'},scene_004:{script:'蓝色书签原地翻面。'},scene_005:{script:'露出银色月牙。'}};
  const beats=[{id:first.id,scene_ids:['scene_001']},{id:second.id,scene_ids:['scene_002','scene_003']},
    {id:last.id,scene_ids:['scene_004','scene_005']}];
  const bindings=sceneBindings(p,master,{beats});
  const c=sceneContexts(p,master,bindings);
  assert.deepEqual(c.scene_002.action_order,['精装书合拢']);
  assert.deepEqual(c.scene_003.action_order,['重新打开']);
  assert.deepEqual(c.scene_002.constraints.map(r=>r.id),['k1','k2','k4']);
  assert.deepEqual(c.scene_004.conceal_terms,['银色月牙']);
  assert.deepEqual(c.scene_005.reveal_terms,['银色月牙']);
  assert(!c.scene_005.reveal_after);
  assert(!JSON.stringify(c).includes(last.subtitle));
  const newCopy=structuredClone(p);
  newCopy.story_beats.at(-1).subtitle='下回再见。';
  assert.deepEqual(sceneContexts(newCopy,master,bindings),c);
  assert.deepEqual(sceneBindings(p,master,null,bindings),bindings);
  assert.equal(sceneBindings(p,master,{beats:[...beats].reverse()}),undefined);
  assert.equal(sceneBindings(p,{...master,scene_006:{script:'尾声'}},null,bindings),undefined);
  const global=sceneContexts(p,master);
  assert.deepEqual(global.scene_003.constraints.map(c=>c.id),['k1','k2']);
  assert.equal(global.scene_003.beat_id,undefined);
  const sheet={shots:Object.keys(master).map((id,i)=>({shot_id:'s'+i,scene_id:id}))};
  const plan={shots:sheet.shots.map(({shot_id},i)=>({shot_id,duration_seconds:i?2:4}))};
  const review=productionReview({script_input:p,scene_bindings:bindings},sheet,plan,config,{measured:true});
  assert.deepEqual(review.beats.map(b=>[b.start_sec,b.end_sec]),[[0,4],[4,8],[8,12]]);
  assert.equal(review.beats.filter(b=>b.subtitle).length,1);
  const reordered={shots:[...sheet.shots,{shot_id:'s5',scene_id:'scene_001'}]};
  const repeat=productionReview({script_input:p,scene_bindings:bindings},reordered,
    {shots:[...plan.shots,{shot_id:'s5',duration_seconds:4}]},config);
  assert(!repeat.mapped && !repeat.beats[0].end_sec);
  plan.shots.pop();
  const partial=productionReview({script_input:p,scene_bindings:bindings},sheet,plan,config);
  assert(!partial.complete && !partial.beats[0].end_sec && !partial.duration_sec);
  assert.equal(visualScript('[D01] 甲: 下次，从这里开始。',last),'[D01] 甲: 下次，从这里开始。');
});

test('违规动作返回具体反馈，揭示当镜第 0 秒保留背面，后镜才放开',async()=>{
  assert.equal(frameConstraints({constraints:[{kind:'content',text:'不要配乐'},
    {text:'不要旁白'},{kind:'text',text:'不要照片'},{required_text:'照片',text:'不要照片'}]}),undefined);
  const job={sceneKey:'scene_001',lines:[],input:{scene_context:{conceal_terms:['银色月牙']}}};
  const valid=[{action:'蓝色书签背面朝上。',duration_sec:4}];
  let calls=0;
  const result=await runAction(job,{complete:({system})=>{
    if(!calls++)return [{action:'银色月牙朝上。',duration_sec:4}];
    assert.match(system,/提前出现/);
    return valid;
  }});
  assert.equal(result.status,'ready');
  assert.equal(calls,2);
  const guard={reveal_after:'书签翻面',reveal_terms:['银色月牙'],action_order:['书签翻面']};
  const rows=text=>assembleActions({lines:[],input:{scene_context:guard}},[{action:text,duration_sec:4}]);
  assert.throws(()=>rows('银色月牙露出，书签翻面。'),/请先/);
  const after=rows('书签翻面，银色月牙露出。').action_sequence;
  const early={content:'银色月牙朝上',characters:[],props:[]};
  assert.throws(()=>verifyFirstFrame(guard,early,[]),/首帧/);
  assert.throws(()=>verifyPerformance(guard,'银色月牙出现。',result.action_sequence[0],[]),/表演/);
  assert.doesNotThrow(()=>verifyFirstFrame(guard,early,after));
  assert.equal(frameConstraints(guard,after),undefined);
});

test('三种画幅、禁声优先级、格式边界和旧版参数隔离',()=>{
  assert.equal(productionVideoConfig(config,{schema_version:2}),config);
  assert.equal(productionVideoConfig(config,{schema_version:3,dialogue_policy:{mode:'none'}}),config);
  assert.equal(productionVideoConfig(config,{schema_version:3,constraints:[{text:'全片静音。'}]}).generate_audio,false);
  assert.equal(productionVideoConfig(config,{schema_version:3,constraints:[{beat_id:'a',text:'全片静音。'}]}).generate_audio,true);
  const base={match_level:'exact',reason:'机位模拟',anchors:[],unmet_constraints:[],crop_box:[0,0,1000,1000]};
  for (const [ratio,width,height,delivery,frame] of [['16:9',1600,900,'1920x1080','1536x864'],
    ['9:16',900,1600,'1080x1920','864x1536'],['1:1',1000,1000,'1080x1080','1024x1024']]){
    const size={width,height};
    assert.deepEqual(validateBox(parseDecision(base,size,ratio).box,size,ratio),{x:0,y:0,...size});
    assert.throws(()=>validateBox({x:0,y:0,width:width-1,height},size,ratio),/宽高比/);
    assert.equal(imageRequestSize('gpt-image-2','1536x864',ratio),frame);
    const effective=productionVideoConfig(config,{schema_version:3,production_settings:{aspect_ratio:ratio}});
    assert.equal(effective.delivery_pixel_resolution,delivery);
    assert.equal(effective.ratio,ratio);
  }
  assert.equal(config.ratio,'16:9');
  assert.equal(config.generate_audio,true);
});

test('书签产品片从审批到真实竖屏裁剪、首帧请求、静音视频组包和本地媒体检查',async t=>{
  const runDir=await workspace(t);
  const {input,replies}=await bookmarkOutline('9:16');
  const fixture=offlineModels(replies,{bookmark:true});
  const r=await runDownstreamPipeline(input,fixture.models,{runDir,media:{enable_keyframe:true}});
  fixture.verify();
  assert(r.visual_all_ready);
  assert(r.atlas_stage.matched.every(s=>!s.manual));
  assert.deepEqual(JSON.parse(await readFile(join(runDir,'02_script','scene_contexts.json'))),r.scene_contexts);
  const sheet=r.storyboard_sheet;
  assert.equal(sheet.shots.length,3);
  const actual=productionVideoConfig(config,r.script_input);
  const videos=currentVideoPlan(sheet,{...options,config:actual});
  assert.equal(videos.shots.length,3);
  for(const [i,shot] of sheet.shots.entries()) {
    assert.equal(shot.aspect_ratio,'9:16');
    assert.deepEqual(shot.frame_constraints.conceal_terms,['银色月牙']);
    const {width,height}=await probeImageDimensions(shot.media.camera_setup.camera_base_image);
    assert.equal(width*16,height*9);
    const model=fixture.frames.find(f=>f.input.storyboard_shot.shot_id===shot.shot_id);
    assert.equal(model.config.size,'1440x2560');
    const plan=prepareKeyframe(normalizeKeyframeInput(model.input));
    const prompt=fieldsFromPlacement(plan,{placements:[]});
    assert.match(prompt.content,/不可见.*银色月牙/);
    assert(!prompt.content.includes('下次，从这里开始'));
    const entry=videos.shots[i];
    const payload=buildRequest(entry.input,actual,entry.reference_frames);
    assert.equal(payload.ratio,'9:16');
    assert.equal(payload.metadata.ratio,'9:16');
    assert.equal(payload.generate_audio,false);
    assert.equal(payload.duration,4);
    assert.match(payload.prompt,/不得展示|指定动作发生后揭示/);
    assert(!payload.prompt.includes('下次，从这里开始'));
  }
  const edited=currentVideoPlan(sheet,{...options,config:actual,prompts:{scene_002_shot_001:'人工设置'},
    durations:{scene_002_shot_001:7}});
  const preview=productionReview(r,sheet,edited,actual);
  assert.equal(preview.duration_sec,15);
  assert.deepEqual(preview.overrides[0].fields,['提示词','时长']);
  assert(preview.warnings.some(x=>x.includes('第 2 段')));
  assert.equal(preview.beats[2].start_sec,11);
  const master=masterOf(r);
  master.scene_002.script+='书页保持平整。';
  const manual=rebuildScript(r,master);
  assert.deepEqual(manual.scene_bindings,r.scene_bindings);
  assert.deepEqual(manual.scene_contexts.scene_002.constraints.map(c=>c.id),['k1','k2','k4']);
  assert(!manual.fidelity_review);
  const leak=masterOf(r);
  leak.scene_001.script+='书签映出银色月牙。';
  assert.throws(()=>rebuildScript(r,leak),/提前揭示/);
  const missing=masterOf(r);
  missing.scene_002.script='精装书合拢。';
  assert.throws(()=>rebuildScript(r,missing),/动作缺失|乱序/);
  const stage={storyboard_sheet:sheet,results:sheet.shots.map(s=>({...s.media.keyframe,freshness:'fresh',
    image_sha:'sha-'+s.shot_id,revision_id:'rev-'+s.shot_id}))};
  const ws={run_dir:runDir,session_id:'outline-0000abcd',session:{stage:'confirmed'},script_stage:r,
    storyboard_stage:{storyboard_sheet:sheet,frame_scope:'test',all_ready:true},keyframe_stage:stage};
  bindVideoSettings(ws,options);
  const requests=currentRequests(ws,stage);
  const other={...ws,script_stage:null};
  bindVideoSettings(other,options);
  assert.notEqual(requests.get(sheet.shots[0].shot_id).input_fingerprint,
    currentRequests(other,stage).get(sheet.shots[0].shot_id).input_fingerprint);
  const dir=join(runDir,'06_video');
  await mkdir(dir,{recursive:true});
  const path=join(dir,'silent-test.mp4');
  // The middle clip simulates a provider adding an audio track longer than the picture.
  execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','color=blue:s=90x160:r=12:d=4',
    '-an','-c:v','libx264','-pix_fmt','yuv420p',path]);
  const {sha}=storeVideo(runDir,path);
  const mixed=join(dir,'long-track.mp4');
  execFileSync('ffmpeg',['-nostdin','-v','error','-i',path,'-f','lavfi','-i','anullsrc=r=44100:cl=mono:d=5',
    '-c:v','copy','-c:a','aac',mixed]);
  const alternate=storeVideo(runDir,mixed);
  ws.seedance_stage={results:sheet.shots.map(({shot_id},i)=>{
    const video_sha=i===1?alternate.sha:sha;
    return {shot_id,status:'succeeded',revision_id:'vid-'+shot_id,
      input_fingerprint:requests.get(shot_id).input_fingerprint,video_sha,
      video:{file_path:checkedVideo(runDir,video_sha)}};
  })};
  const store=new StateManager(runDir,ws.session_id);
  const base_id=store.head;
  store.close();
  const delivery=await inspectDelivery({view:ws,pending:new Set(),base_id});
  assert(delivery.report.complete,JSON.stringify(delivery.report.issues));
  assert(delivery.report.silent);
  assert.equal(delivery.report.production_review.duration_sec,12);
  assert.equal(delivery.report.production_review.beats[2].start_sec,8);
  assert.equal(delivery.report.production_review.beats[2].subtitle,'下次，从这里开始。');
  assert.equal(delivery.report.exportable,false);
  const previewPath=await renderMovie(delivery,'preview');
  const media=JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries','stream=codec_type:format=duration','-of','json',previewPath]));
  assert.deepEqual(media.streams,[{codec_type:'video'}]);
  assert.equal(Number(media.format.duration),12);
  const manifest=JSON.parse(await readFile(previewPath.replace(/mp4$/,'json')));
  assert.equal(manifest.production_review.basis,'clips');
  assert.equal(manifest.silent,true);
});
