import {dashboard} from './state/dashboard.mjs';
import {childReady} from './test-support/child-ready.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,realpath,rename,rm,writeFile} from 'node:fs/promises';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {join,sep} from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';
import {StateManager,withPublicationBase} from './state/manager.mjs';
import {copyProject} from './state/copy-project.mjs';
import {matchSceneAtlas,runCameraFallbackStage} from './visual-stages.mjs';
import {openActions,changeActions,actionHistory,finishActions,openStoryboard, changeStoryboard, storyboardHistory, finishStoryboard, atlasHistory,changeAtlas,saveAtlasCandidate,finishAtlas,artHistory,changeArt,finishArt,prepareArt,cameraHistory,changeCamera,finishCameras,changeFrames,finishFrames,frameHistory,prepareFrames,restoreFrames} from './state/keyframes.mjs';
import {orderedClips} from './final-video.mjs';
import {frameFields} from '../keyframe_node_v1/handoff.mjs';

const png=color=>execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color='+color+':s=640x360','-frames:v','1','-c:v','png','-f','image2pipe','-']);
const blue=png('blue'),red=png('red'),white=png('white');
const sid='outline-eeddbbcc';
async function fixture(t) {
  const parent=await mkdtemp(join(tmpdir(),'wtv-versions-'));
  t.after(()=>rm(parent,{recursive:true,force:true}));
  const root=join(parent,sid);
  await mkdir(root);
  const demo=JSON.parse(await readFile(new URL('../keyframe_node_v1/input.example.json',import.meta.url)));
  const base=join(root,'base.png');
  await writeFile(base,blue);
  await writeFile(join(root,'new.png'),red);
  const shots=['A','B','C','D'].map(shot_id=>({...demo.storyboard_shot,shot_id,scene_id:'room',transition_to_next:'cut'}));
  const art=demo.art_assets;
  art.downstream_bindings.character_images.boy_brown.images=[base];
  const ws={session_id:sid,run_dir:root,turn_count:1,
    storyboard_stage:{uses_atlas:true,all_ready:true,storyboard_sheet:{shots,scenes:[{scene_id:'room',shots}]}},
    camera_fallback_stage:{all_ready:true,results:shots.map(({shot_id})=>({shot_id,status:'succeeded',camera_base_image:base}))},
    art_stage:{...art,all_ready:true},atlas_stage:{all_ready:true,bindings:{}},
    keyframe_stage:{camera_source:'camera_fallback',all_ready:true,results:shots.map(({shot_id})=>({
      shot_id,status:'succeeded',...frameFields(base),...(shot_id==='C' && {continuity_reference_shot_id:'B',continuity_reference_image:base})
    }))},
    seedance_stage:{all_ready:true,results:shots.map(({shot_id})=>({shot_id,status:'succeeded',mode:shot_id==='A'?'continuous':'cut',
      video:{file_path:join(root,'06_video',shot_id+'.mp4')}}))}};
  await writeFile(join(root,'session.json'),JSON.stringify({session_id:sid,turn_count:1,stage:'confirmed',last_result:{}}));
  await writeFile(join(root,'workspace_state.json'),JSON.stringify(ws));
  return {parent,root,ws};
}
function generate(ws,requestId,manual=true) {
  const base=prepareFrames(ws);
  const shot={shot_id:'B',status:'succeeded',...frameFields(join(ws.run_dir,'new.png'))};
  return finishFrames(ws,base,{...ws.keyframe_stage,shot_attempts:[shot]}, {requestId,manual});
}
test('重画候选、影响预览、采用、回滚和备份恢复', async t=>{
  const {ws,parent,root}=await fixture(t);
  const base=prepareFrames(ws).baseId;
  const result=generate(ws,'generate');
  const history=frameHistory(ws,'B');
  const [latest,old]=history.revisions;
  assert.equal(history.selected,old.id);
  assert.equal(result.publication_id,base);
  assert.equal(latest.version,2);
  const change={base_id:base,request_id:'accept',shot_id:'B',revision_id:latest.id};
  assert.deepEqual(changeFrames(ws,change,true).videos,['A','B','C']);
  assert.equal(frameHistory(ws,'B').base_id,base);
  const published=changeFrames(ws,change,false);
  assert.deepEqual(changeFrames(ws,change,false),published);
  assert.deepEqual(ws.seedance_stage.results.map(r=>r.status),['stale','stale','pending_validation','succeeded']);
  assert.deepEqual(orderedClips(ws.storyboard_stage.storyboard_sheet.shots,ws.seedance_stage.results).map(r=>r.shot_id),['D']);
  assert.throws(()=>changeFrames(ws,{...change,request_id:'late'},false),/已有新版本/);
  assert.throws(()=>changeFrames(ws,{...change,shot_id:'A'},false),/不匹配/);
  const restored=changeFrames(ws,{base_id:published.publication_id,restore_id:base,request_id:'restore'},false);
  assert.notEqual(restored.publication_id,base);
  assert.deepEqual(changeFrames(ws,change,false),published);
  assert.equal(ws.keyframe_stage.publication_id,restored.publication_id);
  assert.equal(ws.seedance_stage.all_ready,true);
  assert.equal(frameHistory(ws,'B').selected,old.id);
  await writeFile(join(root,'workspace_state.json'),JSON.stringify(ws));
  const clone=await copyProject(root,join(parent,'迁移 副本'));
  assert.notEqual(clone.session_id,sid);
  await rename(root,join(parent,'unreachable'));
  const copy=JSON.parse(await readFile(join(clone.run_dir,'workspace_state.json')));
  restoreFrames(copy);
  assert.equal(frameHistory(copy,'B').selected,old.id);
  assert.deepEqual(await readFile(copy.keyframe_stage.results[1].first_frame_image),blue);
  changeFrames(copy,{...change,base_id:restored.publication_id,request_id:'again'},false);
  assert.deepEqual(await readFile(copy.keyframe_stage.results[1].first_frame_image),red);
  assert.ok(copy.camera_fallback_stage.results[0].camera_base_image.startsWith(clone.run_dir));
});
test('审核记录随版本保留同轮图片，选中图片在审核后被替换则拒绝发布',async t=>{
  const {ws,root}=await fixture(t);
  const prepared=prepareFrames(ws);
  const file=join(root,'new.png'),other=join(root,'other.png');
  await writeFile(other,white);
  const shot={shot_id:'B',status:'succeeded',...frameFields(file),quality_review:{status:'pass',selected:2,attempts:[
    {index:1,image:other,route:'A',status:'fail',score:42},
    {index:2,image:file,route:'repair',status:'pass',score:96,image_sha:'0'.repeat(64)},
  ]}};
  const result={...ws.keyframe_stage,shot_attempts:[shot]};
  assert.throws(()=>finishFrames(ws,prepared,result,{requestId:'replaced'}),/与送审内容不一致/);
  assert.equal(frameHistory(ws,'B').revisions.length,1);
  const {createHash}=await import('node:crypto');
  shot.quality_review.attempts[1].image_sha=createHash('sha256').update(red).digest('hex');
  finishFrames(ws,prepared,result,{requestId:'approved'});
  await writeFile(other,blue);
  const [version]=frameHistory(ws,'B').revisions;
  assert.equal(version.comparisons.length,1);
  assert.equal(version.comparisons[0].score,42);
  assert.deepEqual(await readFile(version.comparisons[0].path),white);
  assert.deepEqual(await readFile(version.path),red);
  assert.equal(ws.keyframe_stage.results[1].quality_review.attempts[1].image,version.path);
});
test('未通过审核的连续候选在前镜换图后失效，人工确认也不能沿用旧依据',async t=>{
  const {ws,root}=await fixture(t);
  ws.storyboard_stage.storyboard_sheet.shots[1].transition_to_next='continuous';
  const prepared=prepareFrames(ws);
  const image=join(root,'new.png');
  const pending={shot_id:'C',status:'needs_review',...frameFields(null),candidate_image:image,
    quality_review:{status:'needs_review',previous_shot_id:'B',selected:1,attempts:[{image,status:'fail',index:1}]},
    continuity_reference_shot_id:'B',continuity_reference_image:ws.keyframe_stage.results[1].first_frame_image};
  finishFrames(ws,prepared,{...ws.keyframe_stage,shot_attempts:[pending]},{requestId:'pending-c'});
  const {revisions,selected,base_id}=frameHistory(ws,'C');
  assert.equal(revisions[0].requires_review,true);
  assert.equal(revisions[1].id,selected);
  const change={base_id,shot_id:'C',request_id:'choose-c',revision_id:revisions[0].id,confirm_review:true};
  assert.doesNotThrow(()=>changeFrames(ws,change,true));
  const previous=ws.storyboard_stage.storyboard_sheet.shots[1];
  previous.shot_spec=structuredClone(previous.shot_spec);
  const action=previous.shot_spec.shot.action_sequence[0];
  action.dialogues=[{line:'只改对白'}];
  assert.doesNotThrow(()=>changeFrames(ws,change,true));
  const before=action.action;
  action.action='从窗边走到门口';
  assert.throws(()=>changeFrames(ws,change,true),/生成依据已经改变/);
  action.action=before;
  assert.doesNotThrow(()=>changeFrames(ws,change,true));
  const replacement=generate(ws,'replace-b',false);
  assert.ok(Object.values(replacement.pending_reviews).includes(revisions[0].id));
  for(const preview of [true,false])
    assert.throws(()=>changeFrames(ws,{...change,base_id:replacement.publication_id},preview),/生成依据已经改变/);
  assert.equal(frameHistory(ws,'C').selected,selected);
});
test('从空库批量生成，失败保留当前版本，JSON 落后时按已提交的 HEAD 恢复',async t=>{
  const {ws,root}=await fixture(t);
  const initial=ws.keyframe_stage;
  ws.keyframe_stage=null;
  ws.seedance_stage=null;
  const start=prepareFrames(ws);
  assert.equal(start.baseId,ws.camera_fallback_stage.publication_id);
  assert.equal(cameraHistory(ws,'B').revisions.length,1);
  assert.equal(frameHistory(ws,'B').revisions.length,0);
  const savedBeforePublish=structuredClone(ws);
  const first=finishFrames(ws,start,initial,{requestId:'initial'});
  assert.equal(first.all_ready,true);
  restoreFrames(savedBeforePublish);
  assert.equal(savedBeforePublish.keyframe_stage.publication_id,first.publication_id);
  assert.equal(savedBeforePublish.keyframe_stage.results.length,4);
  const failed=finishFrames(ws,prepareFrames(ws),{shot_attempts:[{status:'failed',shot_id:'B'}]},
    {requestId:'failed'});
  assert.equal(failed.publication_id,first.publication_id);
  assert.equal(frameHistory(ws,'B').revisions.length,1);
  assert.equal(failed.results[1].revision_id,first.results[1].revision_id);
  ws.storyboard_stage.storyboard_sheet.shots[1].first_frame={content:'变更'};
  restoreFrames(ws);
  assert.deepEqual(ws.keyframe_stage.results.map(r=>r.freshness),['fresh','stale','pending_validation','fresh']);
  const frames=dashboard(ws).nodes.find(n=>n.id==='keyframe').items;
  assert.equal(frames.length,4);
  assert.match(frames.find(i=>i.entities[0]==='B').issue,/生成依据/);
  assert.equal(frames.find(i=>i.entities[0]==='C').status,'pending_validation');
  assert.deepEqual(frames.find(i=>i.entities[0]==='B').dependencies.filter(d=>d.changed).map(d=>d.selector),['first_frame']);
  await rename(join(root,'state.sqlite'),join(root,'moved.sqlite'));
  assert.throws(()=>prepareFrames(ws),/缺少项目/);
});
test('相同内容不传播失效。发布失败不留下半份成员，错误项目、文件损坏均被识别',async t=>{
  const {ws,root,parent}=await fixture(t);
  prepareFrames(ws);
  await writeFile(join(root,'new.png'),blue);
  generate(ws,'repeat',false);
  assert.ok(ws.seedance_stage.all_ready);
  assert.throws(()=>new StateManager(root,'another'),/不属于/);
  const db=new StateManager(root,sid);
  const baseId=db.head;
  try {
    const [a,b]=Object.keys(db.openSnapshot().selections);
    const count=db.listPublications().length;
    assert.throws(()=>db.publish({baseId,requestId:'bad',changes:{[b]:db.openSnapshot().selections[a]}}),/不匹配/);
    assert.equal(db.head,baseId);
    assert.equal(db.listPublications().length,count);
    assert.equal(db.one('SELECT count(*) n FROM publication_members WHERE publication_id NOT IN (SELECT id FROM publications)').n,0);
  }finally{db.close();}
  await writeFile(ws.keyframe_stage.results[1].first_frame_image,'broken');
  restoreFrames(ws);
  assert.equal(ws.keyframe_stage.results[1].freshness,'missing');
  await assert.rejects(copyProject(root,join(parent,'copy')),/损坏/);
});

// 在独立工作台进程中运行真实的首帧输入、摆位、生图解析与落盘流程。所有模型请求都在进程内拦截。
const clip=color=>execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color='+color+':s=320x180:d=0.5','-c:v','libx264','-movflags','frag_keyframe+empty_moov','-f','mp4','-']);
const clipBlue=clip('blue'),clipRed=clip('red');
async function serve(parent,fn,env={}) {
  const child=spawn(process.execPath,['--input-type=module','-e',`
    import {once} from 'node:events';
    import {appendFileSync} from 'node:fs';
    let count=0;
    globalThis.fetch=async(url,{body,method})=>{
      if(process.env.TASK_LOG) appendFileSync(process.env.TASK_LOG,method+' '+url+'\\n');
      if(method==='GET' && String(url).includes('offline-video.invalid')) {
        if(process.env.HOLD_POLL || process.env.HOLD_SECOND && String(url).includes("-2")) await new Promise(()=>{});
        const clip=String(url).includes('red') ? process.env.TEST_RED : process.env.TEST_BLUE;
        return new Response(Buffer.from(clip,'base64'),{headers:{'content-type':'video/mp4'}});
      }
      const data=JSON.parse(body);
      if(data.content && data.duration) {
        if(process.env.DROP_RECEIPT) throw Error('mock interrupted submit');
        if (++count===Number(process.env.FAIL_SUBMISSION)) return Response.json({error:'offline failure'},{status:400});
        const color=data.content.some(c=>c.image_url?.url?.endsWith(process.env.TEST_PNG))?'red':'blue';
        return Response.json({task_id:(process.env.TEST_TASK_PREFIX||'')+color+'-'+count});
      }
      if(data.messages?.[0].content.startsWith('首帧成图审核')) {
        const paired=JSON.parse(data.messages[1].content[0].text).previous;
        const checks={identity:'pass',pose:'pass',props:'pass',layout:'pass',background:'pass',framing:'pass',concealment:'pass',
          ...(paired && {continuity:'pass'})};
        if(process.env.TEST_QUALITY_FAIL){
          checks.identity='fail';
          return Response.json({choices:[{message:{content:JSON.stringify({score:38,checks,
            issues:[{check:'identity',evidence:'主角衣服画错',fix:'对齐人物参考图'}]})}}]});
        }
        return Response.json({choices:[{message:{content:JSON.stringify({score:95,checks,issues:[]})}}]});
      }
      if(data.messages && process.env.TEST_ART_PLAN) return Response.json({
        choices:[{message:{content:process.env.TEST_ART_PLAN}}]});
      if(data.messages) return Response.json({choices:[{message:{content:JSON.stringify({
        placements:[{character_id:'boy_brown',anchor_id:null,pose:'前倾',position:'画面左侧',occlusion:''}],missing:[]
      })}}]});
      if(data.prompt) return Response.json({data:[{b64_json:data.image?process.env.TEST_PNG:process.env.TEST_ART}]});
      throw Error('unexpected offline request');
    };
    const {server}=await import('./server.mjs');
    if(!server.listening) await once(server,'listening');
    process.send(server.address().port);
  `],{cwd:import.meta.dirname,stdio:['ignore','ignore','inherit','ipc'],
    env:{...process.env,TEST_ART:white.toString('base64'),TEST_PNG:red.toString('base64'),WORKFLOW_PORT:'0',WORKFLOW_RUN_DIR:parent,
      WORKFLOW_API_KEY:'offline-text',WORKFLOW_MODEL:'offline-vision',WORKFLOW_API_URL:'https://offline-text.invalid/chat',
      WORKFLOW_IMAGE_API_KEY:'offline-image',WORKFLOW_IMAGE_MODEL:'offline-image',WORKFLOW_IMAGE_API_URL:'https://offline-image.invalid/images',
      TEST_BLUE:clipBlue.toString('base64'),TEST_RED:clipRed.toString('base64'),
      SEEDANCE_API_KEY:'offline-video-key',SEEDANCE_PROTOCOL:'newapi_video',SEEDANCE_POLL_INTERVAL:'0.01',
      SEEDANCE_ENDPOINT:'https://offline-video.invalid/tasks',SEEDANCE_STATUS_ENDPOINT_TEMPLATE:'https://offline-video.invalid/{task_id}',
      SEEDANCE_TRANSCODE_DELIVERY:'false',AGENT_NODE_LOG_DISABLE:'1',LANGSMITH_TRACING:'false',LANGCHAIN_TRACING_V2:'false',...env}});
  try {
    const port=await childReady(child);
    return await fn(async(path,body,status=200)=>{
      // 有些步骤会同步运行 CLI 或重启服务，避免复用已被服务端空闲计时器回收的连接。
      const response=await fetch('http://127.0.0.1:'+port+'/api/'+path,{
        headers:{'content-type':'application/json',connection:'close'},
        ...(body && {method:'POST',body:JSON.stringify(body)})});
      const result=await response.json();
      assert.equal(response.status,status,JSON.stringify(result).slice(0,1500));
      return result;
    },path=>fetch('http://127.0.0.1:'+port+'/api/media?path='+encodeURIComponent(path),{headers:{range:'bytes=0-15'}}));
  } finally {if(child.kill(env.HOLD_POLL || env.HOLD_SECOND?'SIGKILL':'SIGTERM'))await once(child,'exit');}
}
test('工作台跨进程全链路：真实 Keyframe 节点重画、采用、重启、选择旧版、复制后再打开', {timeout:30000},async t=>{
  const {parent,root}=await fixture(t);
  const history='keyframes/history?session_id='+sid+'&shot_id=B';
  const preview=async (request,session_id,expected)=>{
    const plan=await request('node/seedance',{session_id,dry_run:true,shot_ids:['A','B']});
    assert.equal(plan.status,'preview_only');
    const [a,b]=plan.shots;
    assert.equal(a.mode,'continuous');
    assert.equal(a.last_frame,b.first_frame);
    assert.deepEqual(await readFile(a.first_frame),blue);
    assert.deepEqual(await readFile(b.first_frame),expected);
    return plan.review_id;
  };
  let oldId;
  await serve(parent,async request=>{
    const job=await request('node/keyframe/shot',{session_id:sid,shot_id:'B',adoption:'manual',request_id:'redraw',
      model_config:{api_key:'test',model:'offline',api_url:'https://example.invalid/v1/chat/completions',
        image_api_key:'test',image_model:'doubao-seedream-5-0-lite-260128',image_api_url:'https://example.invalid/v1/images/generations'}});
    let state;
    do {
      await pause(50);
      state=await request('node/status?session_id='+sid+'&job_id='+job.job_id);
    }while(state.status==='running');
    assert.equal(state.status,'completed',state.error);
    const h=await request(history);
    assert.equal(h.revisions.length,2);
    oldId=h.selected;
    assert.equal(h.revisions[1].id,oldId);
    const mode=await request('node/seedance/mode',{session_id:sid,shot_id:'A',mode:'continuous'});
    const previousReview=await preview(request,sid,blue);
    const readExport=async()=>JSON.parse(await readFile(join(root,'05_media','keyframe','B_result.json')));
    assert.equal((await readExport()).revision_id,oldId);
    const change={session_id:sid,request_id:'use-new',base_id:mode.publication_id,shot_id:'B',revision_id:h.revisions[0].id};
    await request('keyframes/impact',{...change,base_id:h.base_id},409);
    const impact=await request('keyframes/impact',change);
    assert.deepEqual(impact.videos,['A','B','C']);
    const picked=await request('keyframes/publish',change);
    assert.equal((await readExport()).revision_id,h.revisions[0].id);
    assert.deepEqual(await readFile(picked.keyframe_stage.results[1].first_frame_image),red);
    assert.equal(picked.seedance_stage.results[1].status,'stale');
    assert.notEqual(await preview(request,sid,red),previousReview);
  });
  await serve(parent,async request=>{
    const h=await request(history);
    assert.equal(h.selected,h.revisions[0].id);
    const picked=await request('keyframes/publish',{session_id:sid,shot_id:'B',revision_id:oldId,base_id:h.base_id,request_id:'old'});
    assert.ok(picked.seedance_stage.all_ready);
    await preview(request,sid,blue);
  });
  const clone=await copyProject(root,join(parent,'restored'));
  await rename(root,join(parent,'offline'));
  await serve(join(parent,'restored'),async request=>{
    const ws=await request('session/state?session_id='+clone.session_id);
    assert.equal(ws.keyframe_stage.results[1].revision_id,oldId);
    assert.deepEqual(await readFile(ws.keyframe_stage.results[1].first_frame_image),blue);
    assert.equal((await request(history.replace(sid,clone.session_id))).revisions.length,2);
    await preview(request,clone.session_id,blue);
  });
});

test('首帧审核失败后重启仍需人工确认，采用前不交付，回滚不丢失原图', {timeout:45000},async t=>{
  const {parent,root,ws}=await fixture(t);
  ws.keyframe_stage.results=ws.keyframe_stage.results.filter(f=>f.shot_id!=='B');
  ws.keyframe_stage.all_ready=false;
  ws.seedance_stage=null;
  await writeFile(join(root,'workspace_state.json'),JSON.stringify(ws));
  const history='keyframes/history?session_id='+sid+'&shot_id=B';
  let change;
  await serve(parent,async request=>{
    const job=await request('node/keyframe/shot',{session_id:sid,shot_id:'B',request_id:'pending-review',
      model_config:{api_key:'test',model:'offline',api_url:'https://example.invalid/v1/chat/completions',
        image_api_key:'test',image_model:'doubao-seedream-5-0-lite-260128',image_api_url:'https://example.invalid/v1/images/generations'}});
    let state;
    do {
      await pause(50);
      state=await request('node/status?session_id='+sid+'&job_id='+job.job_id);
    }while(state.status==='running');
    assert.equal(state.status,'failed',state.error);
    const a=state.result.shot_attempt;
    assert.equal(a.status,'needs_review',state.error);
    assert.equal(a.reference_frames,null);
    assert.deepEqual(a.quality_review.attempts.map(row=>row.route),['A','repair']);
    const h=await request(history);
    assert.equal(h.revisions.length,1);
    assert.equal(h.revisions[0].requires_review,true);
    assert.equal(h.selected,null);
    change={session_id:sid,base_id:h.base_id,shot_id:'B',revision_id:h.revisions[0].id,request_id:'manual-review'};
  },{TEST_QUALITY_FAIL:'1',KEYFRAME_MAX_IMAGES:'2',KEYFRAME_QUALITY_ENABLED:'1'});
  await serve(parent,async request=>{
    const saved=await request('session/state?session_id='+sid);
    assert.equal(saved.keyframe_stage.results.find(f=>f.shot_id==='B').status,'needs_review');
    await request('node/seedance',{session_id:sid,shot_ids:['B'],dry_run:true},400);
    await request('keyframes/impact',change);
    await request('keyframes/publish',change,409);
    const accepted=await request('keyframes/publish',{...change,confirm_review:true});
    const b=accepted.keyframe_stage.results.find(f=>f.shot_id==='B');
    assert.equal(b.status,'succeeded');
    assert.equal(b.quality_review.status,'manual_pass');
    assert.deepEqual(await readFile(b.first_frame_image),red);
    assert.equal((await request(history)).selected,change.revision_id);
    assert.equal((await request('node/seedance',{session_id:sid,shot_ids:['B'],dry_run:true})).status,'preview_only');
  });
  await serve(parent,async request=>{
    const saved=await request('session/state?session_id='+sid);
    assert.equal(saved.keyframe_stage.results.find(f=>f.shot_id==='B').quality_review.status,'manual_pass');
  });
});

test('Seedance 首尾帧版本闭环：并发交付、自动恢复、参数隔离、历史选择、拼接和异地重启', {timeout:45000},async t=>{
  const {parent,root,ws}=await fixture(t);
  ws.seedance_stage=null;
  const first=prepareFrames(ws);
  generate(ws,'red-candidate');
  const [redFrame,blueFrame]=frameHistory(ws,'B').revisions;
  await writeFile(join(root,'workspace_state.json'),JSON.stringify(ws));
  await writeFile(join(root,'07_video_modes.json'),JSON.stringify({modes:{A:'continuous'}}));
  let original,updated;
  const byId=(stage,id)=>stage.results.find(r=>r.shot_id===id);
  const history=(request,id,session=sid)=>request('videos/history?session_id='+session+'&shot_id='+id);
  const run=async(request,shot_ids,request_id)=>{
    const body={session_id:sid,shot_ids};
    const plan=await request('node/seedance',{...body,dry_run:true});
    const job=await request('node/seedance',{...body,request_id,approved_review_id:plan.review_id});
    for(let i=0;i<200;i++){
      await pause(50);
      const state=await request('node/status?session_id='+sid+'&job_id='+job.job_id);
      if(state.status==='running') continue;
      assert.equal(state.status,'completed',state.error);
      return state.result;
    }
    assert.fail('视频生成超时');
  };
  await serve(parent,async request=>{
    original=await run(request,['A','B','D'],'first');
    const a=byId(original,'A'), b=byId(original,'B');
    assert.deepEqual(a.frame_inputs.map(f=>f.shot_id),['A','B']);
    assert.equal(b.frame_inputs.length,1);
    assert.deepEqual(await readFile(a.video.file_path),clipBlue);
    const db=new StateManager(root,sid);
    try {
      assert.equal(db.getRevision(a.revision_id).dependencies[1].observed_revision,blueFrame.id);
      assert.equal(db.getRevision(b.revision_id).dependencies[0].selector,'first_frame');
      const selected=Object.keys(db.openSnapshot().selections);
      assert.equal(selected.filter(key=>key.startsWith('camera_setup/')).length,4);
      assert.equal(selected.filter(key=>!key.startsWith('camera_setup/')).length,7);
      assert.notEqual(db.head,first.baseId);
    } finally { db.close(); }
    const useRed={session_id:sid,shot_id:'B',base_id:original.publication_id,revision_id:redFrame.id,request_id:'red'};
    const picked=await request('keyframes/publish',useRed);
    assert.deepEqual(picked.seedance_stage.results.map(r=>r.status),['stale','stale','succeeded']);
    updated=await run(request,['A','B'],'second');
    assert.deepEqual(await readFile(byId(updated,'A').video.file_path),clipRed);
    assert.equal(byId(updated,'D').revision_id,byId(original,'D').revision_id);
    const undo={...useRed,base_id:updated.publication_id,revision_id:blueFrame.id,request_id:'undo'};
    const preview=await request('keyframes/impact',undo);
    assert.deepEqual(preview.restored_videos,['A','B']);
    assert.deepEqual(preview.videos,[]);
    const restored=await request('keyframes/publish',undo);
    assert.equal(restored.seedance_stage.publication_id,restored.publication_id);
    for(const id of ['A','B','D']) assert.equal(byId(restored.seedance_stage,id).revision_id,byId(original,id).revision_id);
    assert.equal((await history(request,'A')).revisions.length,2);
    const db2=new StateManager(root,sid);
    try {
      const snap=db2.openSnapshot();
      assert.equal(snap.parent_id,updated.publication_id);
      assert.ok(Object.values(snap.selections).includes(a.revision_id));
      assert.ok(Object.values(snap.selections).includes(blueFrame.id));
    } finally { db2.close(); }
    await request('videos/publish',{session_id:sid,shot_id:'A',base_id:restored.publication_id,revision_id:byId(updated,'A').revision_id,request_id:'bad'},409);
    const edit=(field,value)=>request('node/seedance/'+field,{session_id:sid,shot_id:'A',[field==='duration'?'duration_seconds':field]:value});
    for(const [field,value,reset] of [['prompt','新提示词',''],['duration',8,null],['mode','cut','continuous']]){
      const changed=await edit(field,value);
      assert.equal(byId(changed.seedance_stage,'A').status,'stale');
      assert.equal(byId(changed.seedance_stage,'B').status,'succeeded');
      assert.equal(byId((await edit(field,reset)).seedance_stage,'A').status,'succeeded');
    }
    const again=await run(request,['A'],'again');
    assert.equal(byId(again,'A').version,3);
    const back={session_id:sid,shot_id:'A',base_id:again.publication_id,revision_id:a.revision_id,request_id:'old-video'};
    const selected=await request('videos/publish',back);
    assert.equal(byId(selected.seedance_stage,'A').revision_id,a.revision_id);
    assert.equal((await request('videos/publish',back)).publication_id,selected.publication_id);
    await request('videos/publish',{...back,request_id:'stale'},409);
    assert.deepEqual((await request('node/cut',{session_id:sid})).shot_ids,['A','B','D']);
  });
  const clone=await copyProject(root,join(parent,'复制视频'));
  await rename(root,join(parent,'unreachable'));
  await serve(join(parent,'复制视频'),async request=>{
    const session_id=clone.session_id;
    const h=await history(request,'A',session_id);
    assert.equal(h.revisions.length,3);
    assert.equal(h.selected,byId(original,'A').revision_id);
    const edited=await request('node/seedance/prompt',{session_id,shot_id:'A',prompt:'changed after copy'});
    const redo=await request('keyframes/publish',{session_id,shot_id:'B',base_id:edited.publication_id,revision_id:redFrame.id,request_id:'redo'});
    assert.equal(byId(redo.seedance_stage,'A').status,'stale');
    assert.equal(byId(redo.seedance_stage,'B').revision_id,byId(updated,'B').revision_id);
    const reset=await request('node/seedance/prompt',{session_id,shot_id:'A',prompt:null});
    const a=byId(reset.seedance_stage,'A');
    assert.equal(a.revision_id,byId(updated,'A').revision_id);
    assert.ok((await realpath(a.video.file_path)).startsWith(clone.run_dir+sep));
    assert.deepEqual(await readFile(a.video.file_path),clipRed);
    await writeFile(a.video.file_path,'damaged');
    assert.equal((await history(request,'A',session_id)).revisions[1].status,'missing');
    assert.deepEqual((await request('node/cut',{session_id})).shot_ids,['D']);
  });
});

test('Seedance V2 从旧项目接入，保存原片，失败不覆盖已发布版本，模型变化禁止复用',async t=>{
  const {parent,root,ws}=await fixture(t);
  const sample=JSON.parse(await readFile(new URL('../seedance生成节点/seedance-node-v2/input.example.json',import.meta.url)));
  const shots=ws.storyboard_stage.storyboard_sheet.shots;
  const shot=shots[0];
  shot.shot_id=sample.shot_id;
  shot.video_spec=sample.shot_spec;
  delete shot.shot_spec;
  const id=shot.shot_id;
  ws.camera_fallback_stage.results[0].shot_id=id;
  ws.keyframe_stage.results[0].shot_id=id;
  await mkdir(join(root,'06_video'));
  const old=join(root,'06_video','legacy.mp4');
  await writeFile(old,clipRed);
  ws.seedance_stage.results=[{shot_id:id,status:'succeeded',mode:'cut',video:{file_path:old}}];
  await writeFile(join(root,'workspace_state.json'),JSON.stringify(ws));
  const history='videos/history?session_id='+sid+'&shot_id='+id;
  let selected;
  await serve(parent,async request=>{
    const body={session_id:sid,shot_ids:[id]};
    for (const retry of [false,true]) {
      const review=await request('node/seedance',{...body,dry_run:true});
      const job=await request('node/seedance',{...body,approved_review_id:review.review_id,request_id:'v2-'+retry});
      let result;
      for(let i=0;i<120;i++){
        await pause(40);
        result=await request('node/status?session_id='+sid+'&job_id='+job.job_id);
        if(result.status!=='running') break;
      }
      assert.equal(result.status,retry?'failed':'completed',result.error);
      const h=await request(history);
      assert.equal(h.revisions.length,2);
      assert.equal(h.revisions[1].status,'unverified');
      assert.deepEqual(await readFile(h.revisions[1].video.file_path),clipRed);
      assert.equal(h.revisions[0].status,'succeeded');
      selected??=h.selected;
      assert.equal(h.selected,selected);
      assert.equal(result.result.results[0].revision_id,selected);
    }
  },{FAIL_SUBMISSION:'2'});
  await serve(parent,async request=>{
    const h=await request(history);
    assert.equal(h.revisions[0].status,'stale');
    await request('videos/publish',{session_id:sid,base_id:h.base_id,shot_id:id,revision_id:selected,request_id:'wrong-model'},409);
  },{SEEDANCE_MODEL:'changed-model'});
});

const submit=async(request,node,payload)=>{
  const job=await request('node/'+node,{session_id:sid,...payload});
  for(let i=0;i<200;i++) {
    await pause(40);
    const state=await request('node/status?session_id='+sid+'&job_id='+job.job_id);
    if(state.status==='running')continue;
    assert.equal(state.status,'completed',state.error);
    assert.equal(state.engine,'langgraph');
    assert.equal(state.target.node,node.split('/')[0].replace('camera_fallback','camera'));
    assert.equal(state.events.at(-1)?.type,'graph_step');
    return state;
  }
  assert.fail(node+' 超时');
};
const video=async(request,shot_ids,request_id)=>{
  const review=await request('node/seedance',{session_id:sid,shot_ids,dry_run:true});
  const job=await submit(request,'seedance',{request_id,shot_ids,approved_review_id:review.review_id});
  return job.result;
};

test('Camera Setup 三级闭环：真实单镜裁剪、重画、出片、回滚与复制重启', {timeout:45000},async t=>{
  const {root,parent,ws}=await fixture(t);
  ws.seedance_stage=null;
  const shots=ws.storyboard_stage.storyboard_sheet.shots;
  const scene={locations:[{id:'room',views:{front:{image:'new.png'}}}]};
  ws.atlas_stage={all_ready:true,bindings:{},scene,sceneRoot:root,sceneFile:join(root,'scene.json')};
  await writeFile(ws.atlas_stage.sceneFile,JSON.stringify(scene));
  for (const shot of shots) shot.opening_camera={location_id:'room',reference_view_id:'room-front',
    shot_size:'中景',crop_box:{x:0,y:0,width:640,height:360}};
  await writeFile(join(root,'workspace_state.json'),JSON.stringify(ws));
  await writeFile(join(root,'07_video_modes.json'),JSON.stringify({modes:{A:'continuous'}}));
  const history=(kind,id='B',session=sid)=>kind+'/history?session_id='+session+'&shot_id='+id;
  const item=(stage,id)=>stage.results.find(r=>r.shot_id===id);
  let original,second,oldCamera,newCamera,oldFrame,newFrame;
  await serve(parent,async request=>{
    original=await video(request,['A','B','D'],'before');
    oldFrame=(await request(history('keyframes'))).selected;
    const job=await submit(request,'camera_fallback/shot',{shot_id:'B',request_id:'reframe',adoption:'manual'});
    assert.equal(job.result.node_id,'camera_setup_node_v2');
    assert.equal(job.result.shot_attempts.length,1);
    const h=await request(history('cameras'));
    assert.equal(h.revisions.length,2);
    assert.equal((await request(history('cameras','D'))).revisions.length,1);
    newCamera=h.revisions[0].id;
    oldCamera=h.revisions[1].id;
    assert.equal(h.selected,oldCamera);
    assert.equal(h.base_id,original.publication_id);
    const use={session_id:sid,base_id:h.base_id,shot_id:'B',revision_id:newCamera,request_id:'cam-new'};
    const impact=await request('cameras/impact',use);
    assert.deepEqual(impact.frames.map(f=>f.shot_id),['B','C']);
    assert.deepEqual(impact.videos,['A','B']);
    assert.equal((await request(history('cameras'))).selected,oldCamera);
    await request('cameras/publish',{...use,shot_id:'A'},409);
    const picked=await request('cameras/publish',use);
    assert.equal(item(picked.camera_fallback_stage,'B').revision_id,newCamera);
    assert.equal(item(picked.keyframe_stage,'B').status,'stale');
    assert.equal(item(picked.keyframe_stage,'C').status,'pending_validation');
    assert.equal(item(picked.seedance_stage,'D').status,'succeeded');
    assert.equal((await request('cameras/publish',use)).publication_id,picked.publication_id);
    await request('cameras/publish',{...use,request_id:'late'},409);
    await request('node/seedance',{session_id:sid,shot_ids:['B'],dry_run:true},400);
    const frame=await submit(request,'keyframe/shot',{shot_id:'B',request_id:'frame-new',
      model_config:{api_key:'test',model:'offline',api_url:'https://example.invalid/v1/chat/completions',
        image_api_key:'test',image_model:'doubao-seedream-5-0-lite-260128',image_api_url:'https://example.invalid/v1/images/generations'}});
    newFrame=item(frame.result,'B').revision_id;
    assert.notEqual(newFrame,oldFrame);
    second=await video(request,['A','B'],'after');
    assert.deepEqual(await readFile(item(second,'A').video.file_path),clipRed);
    const db=new StateManager(root,sid);
    try {
      const dep=db.getRevision(newFrame).dependencies.find(d=>d.selector==='camera_base_image');
      assert.equal(dep.observed_revision,newCamera);
      assert.equal(dep.value_hash,db.getRevision(newCamera).output_hash);
    } finally {db.close();}
  });
  await serve(parent,async request=>{
    const undo={session_id:sid,base_id:second.publication_id,shot_id:'B',revision_id:oldCamera,request_id:'cam-old'};
    const preview=await request('cameras/impact',undo);
    assert.deepEqual(preview.restored_frames,['B','C']);
    assert.deepEqual(preview.restored_videos,['A','B']);
    assert.deepEqual(preview.frames,[]);
    const back=await request('cameras/publish',undo);
    assert.equal(item(back.keyframe_stage,'B').revision_id,oldFrame);
    assert.equal(item(back.keyframe_stage,'C').status,'succeeded');
    for(const id of ['A','B','D']) assert.equal(item(back.seedance_stage,id).revision_id,item(original,id).revision_id);
    const db=new StateManager(root,sid);
    try {
      const head=db.openSnapshot();
      assert.equal(head.parent_id,second.publication_id);
      for(const id of [oldCamera,oldFrame,item(original,'A').revision_id,item(original,'B').revision_id])
        assert.ok(Object.values(head.selections).includes(id));
    }finally{db.close();}
    assert.equal(JSON.parse(await readFile(join(root,'05_media','camera_fallback','B_result.json'))).revision_id,oldCamera);
    assert.equal((await request(history('keyframes'))).revisions.length,2);
    assert.equal((await request(history('videos'))).revisions.length,2);
  });
  const clone=await copyProject(root,join(parent,'camera-copy'));
  await rename(root,join(parent,'removed'));
  await serve(join(parent,'camera-copy'),async request=>{
    const session_id=clone.session_id;
    const h=await request(history('cameras','B',session_id));
    assert.equal(h.selected,oldCamera);
    const redo=await request('cameras/publish',{session_id,base_id:h.base_id,shot_id:'B',revision_id:newCamera,request_id:'redo-camera'});
    assert.equal(item(redo.keyframe_stage,'B').revision_id,newFrame);
    assert.equal(item(redo.seedance_stage,'A').revision_id,item(second,'A').revision_id);
    assert.deepEqual(await readFile(item(redo.seedance_stage,'B').video.file_path),clipRed);
    assert.deepEqual((await request('node/cut',{session_id})).shot_ids,['A','B','D']);
  });
});

test('机位同图复用、失败保留、跨镜拒绝、候选隔离与损坏保护',async t=>{
  const {ws,root}=await fixture(t);
  const initial=prepareFrames(ws);
  const previous=ws.keyframe_stage.results.map(f=>f.revision_id);
  const deliver=(attempts,requestId,manual=false)=>finishCameras(ws,prepareFrames(ws,{},true),
    {results:attempts,shot_attempts:attempts},{requestId,manual});
  const camera=(id,file)=>({shot_id:id,status:'succeeded',camera_base_image:join(root,file)});
  const failure={shot_id:'B',status:'failed',issue:'裁剪失败'};
  const failed=deliver([failure],'failed');
  assert.equal(failed.publication_id,initial.baseId);
  assert.equal(cameraHistory(ws,'B').revisions.length,1);
  assert.equal(failed.results[1].status,'succeeded');
  const same=deliver([{...camera('B','base.png'),meta:{note:'诊断改变'}}],'same');
  assert.equal(same.results[1].version,2);
  assert.deepEqual(ws.keyframe_stage.results.map(r=>r.revision_id),previous);
  assert.equal(ws.seedance_stage.all_ready,true);
  const attempt=deliver([camera('B','new.png')],'manual',true);
  const h=cameraHistory(ws,'B');
  assert.equal(h.base_id,same.publication_id);
  assert.notEqual(h.selected,h.revisions[0].id);
  assert.deepEqual(Object.values(attempt.candidates),[h.revisions[0].id]);
  const payload={base_id:h.base_id,revision_id:h.revisions[0].id,request_id:'publish-camera',shot_id:'B'};
  assert.throws(()=>changeCamera(ws,{...payload,shot_id:'A'},false),/不匹配/);
  await writeFile(h.revisions[0].path,'broken');
  assert.throws(()=>changeCamera(ws,payload,false),/损坏/);
  assert.equal(cameraHistory(ws,'B').base_id,same.publication_id);
  assert.equal(ws.seedance_stage.all_ready,true);
});

test('机位批量提交只采用成功镜头，回滚不会自动启用未采用的首帧候选',async t=>{
  const {ws,root}=await fixture(t);
  prepareFrames(ws);
  const original=cameraHistory(ws,'B').selected;
  const other=cameraHistory(ws,'D').selected;
  const firstFrame=frameHistory(ws,'B').selected;
  generate(ws,'unpublished',true);
  const prepared=prepareFrames(ws,{},true);
  const batch=finishCameras(ws,prepared,{results:[
    {shot_id:'B',status:'succeeded',camera_base_image:join(root,'new.png')},
    {shot_id:'D',status:'failed',issue:'机位不可用'}
  ]},{requestId:'batch'});
  assert.equal(cameraHistory(ws,'D').selected,other);
  assert.equal(batch.results[3].status,'succeeded');
  assert.equal(ws.keyframe_stage.results[1].status,'stale');
  assert.equal(ws.keyframe_stage.results[2].status,'pending_validation');
  assert.equal(ws.keyframe_stage.results[3].status,'succeeded');
  generate(ws,'repaint',false);
  assert.equal(ws.keyframe_stage.results[1].status,'succeeded');
  const head=frameHistory(ws,'B').base_id;
  const beforeCommit=structuredClone(ws);
  changeCamera(ws,{shot_id:'B',revision_id:original,base_id:head,request_id:'restore-camera'},false);
  restoreFrames(beforeCommit);
  assert.equal(beforeCommit.camera_fallback_stage.results[1].revision_id,original);
  assert.equal(beforeCommit.keyframe_stage.results[1].revision_id,firstFrame);
  assert.equal(beforeCommit.seedance_stage.all_ready,true);
  assert.equal(frameHistory(ws,'B').selected,firstFrame);
});

test('相邻镜头切换机位后按当前裁剪框重算衔接，切回原机位时恢复',async t=>{
  const {ws,root}=await fixture(t);
  const shots=ws.storyboard_stage.storyboard_sheet.shots;
  shots[0].transition_to_next='continuous';
  const crop=x=>({source_image:join(root,'base.png'),crop_box:{x,y:0,width:320,height:180}});
  for(const c of ws.camera_fallback_stage.results) Object.assign(c,{meta:crop(0),transition:'cut'});
  const prepared=prepareFrames(ws);
  assert.equal(ws.camera_fallback_stage.results[0].transition,'continuous');
  const original=cameraHistory(ws,'B').selected;
  const next=finishCameras(ws,prepared,{results:[{shot_id:'B',status:'succeeded',
    camera_base_image:join(root,'new.png'),meta:crop(320),transition:null}]},{requestId:'move'});
  assert.equal(next.results[0].transition,'cut');
  changeCamera(ws,{shot_id:'B',revision_id:original,base_id:next.publication_id,request_id:'back'},false);
  assert.equal(ws.camera_fallback_stage.results[0].transition,'continuous');
});

async function artFixture(t) {
  const fixtureData=await fixture(t);
  const {root,ws}=fixtureData;
  const {art_input}=JSON.parse(await readFile(new URL('../art_asset_node_v1/input.example.json',import.meta.url)));
  art_input.characters=[{...art_input.characters[0],id:'boy_brown'}];
  art_input.props=art_input.props.slice(0,1);
  ws.script_stage={script:{scenes:[{location:{id:'classroom'}}],packages:{art_input}}};
  const character={id:'boy_brown',fixed_appearance:'棕色短发，蓝色背带裤',side_and_back_details:'短发，背带交叉'};
  const prop={id:'cat_drawing',name:'猫画',fixed_appearance:'白色画纸',needs_reference_image:true,
    view_details:{front:'猫',side:'薄纸',back:'白色'}};
  const image=join(root,'base.png');
  const asset=a=>({...a,image,status:'succeeded'});
  ws.art_stage={...ws.art_stage,visual_style:art_input.visual_style,
    asset_plan:{characters:[character],props:[prop],visual_style:art_input.visual_style},
    characters:[asset(character)],props:[asset(prop)]};
  ws.keyframe_stage.results[1].frame_references=[{role:'character',id:character.id,image}];
  ws.keyframe_stage.results[1].art_fields=[{role:'character',id:character.id,selector:'fixed_appearance',value:character.fixed_appearance}];
  ws.keyframe_stage.results[3].prompt_fields={reference_roles:[{role:'prop',subject:prop.id}]};
  return fixtureData;
}
test('Art Asset 单项重画、采用、出片、重启后回滚与复制，再单独更换道具', {timeout:45000},async t=>{
  const {root,parent,ws}=await artFixture(t);
  ws.seedance_stage=null;
  await writeFile(join(root,'workspace_state.json'),JSON.stringify(ws));
  await writeFile(join(root,'07_video_modes.json'),JSON.stringify({modes:{A:'continuous'}}));
  const model_config={api_key:'test',model:'offline',api_url:'https://example.invalid/v1/chat/completions',
    image_api_key:'test',image_model:'doubao-seedream-5-0-lite-260128',image_api_url:'https://example.invalid/v1/images/generations'};
  const character={asset_kind:'character',asset_id:'boy_brown'};
  const prop={asset_kind:'prop',asset_id:'cat_drawing'};
  const history=(asset,session_id=sid)=>'art-assets/history?'+new URLSearchParams({session_id,...asset});
  const item=(stage,id)=>stage.results.find(r=>r.shot_id===id);
  const cameras=stage=>stage.results.map(c=>c.revision_id);
  let original,second,oldArt,newArt,oldFrame,newFrame,originalCameras;
  await serve(parent,async request=>{
    original=await video(request,['A','B','D'],'art-before');
    const before=await request('session/state?session_id='+sid);
    oldFrame=item(before.keyframe_stage,'B').revision_id;
    originalCameras=cameras(before.camera_fallback_stage);
    await request('node/art',{session_id:sid,model_config,...prop,asset_id:'unknown'},400);
    const job=await submit(request,'art',{...character,model_config,request_id:'new-art',adoption:'manual'});
    const h=await request(history(character));
    assert.equal(h.revisions.length,2);
    assert.equal((await request(history(prop))).revisions.length,1);
    oldArt=h.selected;
    newArt=h.revisions[0].id;
    assert.equal(oldArt,h.revisions[1].id);
    assert.equal(job.result.characters[0].revision_id,oldArt);
    assert.equal(job.keyframe_stage.all_ready,true);
    assert.equal(h.base_id,original.publication_id);
    const use={session_id:sid,...character,base_id:h.base_id,revision_id:newArt,request_id:'use-art'};
    const impact=await request('art-assets/impact',use);
    assert.deepEqual(impact.frames.map(f=>f.shot_id),['B','C']);
    assert.deepEqual(impact.videos,['A','B']);
    await request('art-assets/publish',{...use,...prop},409);
    const selected=await request('art-assets/publish',use);
    assert.deepEqual(cameras(selected.camera_fallback_stage),originalCameras);
    assert.equal(item(selected.keyframe_stage,'B').status,'stale');
    assert.equal(item(selected.keyframe_stage,'C').status,'pending_validation');
    assert.equal(item(selected.seedance_stage,'D').status,'succeeded');
    assert.equal((await request('art-assets/publish',use)).publication_id,selected.publication_id);
    await request('art-assets/publish',{...use,request_id:'late-art'},409);
    const manifest=JSON.parse(await readFile(join(root,'05_media','art','art_assets.json')));
    assert.equal(manifest.characters[0].revision_id,newArt);
    assert.equal(manifest.downstream_bindings.character_images.boy_brown.images[0],h.revisions[0].path);
    const frame=await submit(request,'keyframe/shot',{shot_id:'B',request_id:'use-new-art',model_config});
    newFrame=item(frame.result,'B').revision_id;
    assert.notEqual(newFrame,oldFrame);
    second=await video(request,['A','B'],'art-after');
    const db=new StateManager(root,sid);
    try {
      const deps=db.getRevision(newFrame).dependencies.filter(d=>d.source_key.startsWith('art_asset/'));
      assert.deepEqual(deps.map(d=>d.selector),['image','fixed_appearance']);
      assert.ok(deps.every(d=>d.observed_revision===newArt));
    } finally {db.close();}
  });
  await serve(parent,async request=>{
    const undo={session_id:sid,...character,revision_id:oldArt,base_id:second.publication_id,request_id:'undo-art'};
    const preview=await request('art-assets/impact',undo);
    assert.deepEqual(preview.restored_frames,['B','C']);
    assert.deepEqual(preview.restored_videos,['A','B']);
    const back=await request('art-assets/publish',undo);
    assert.equal(item(back.keyframe_stage,'B').revision_id,oldFrame);
    assert.deepEqual(cameras(back.camera_fallback_stage),originalCameras);
    for(const id of ['A','B','D']) assert.equal(item(back.seedance_stage,id).revision_id,item(original,id).revision_id);
    await submit(request,'art',{...prop,model_config,request_id:'draw-prop',adoption:'manual'});
    const h=await request(history(prop));
    const swap={session_id:sid,...prop,base_id:h.base_id,revision_id:h.revisions[0].id,request_id:'use-prop'};
    const impact=await request('art-assets/impact',swap);
    assert.deepEqual(impact.frames.map(f=>f.shot_id),['D']);
    assert.deepEqual(impact.videos,['D']);
    const changed=await request('art-assets/publish',swap);
    assert.deepEqual(cameras(changed.camera_fallback_stage),originalCameras);
    assert.equal(changed.art_stage.characters[0].revision_id,oldArt);
    assert.equal(changed.art_stage.downstream_bindings.prop_images.cat_drawing.image,h.revisions[0].path);
    await request('art-assets/publish',{...swap,base_id:changed.publication_id,revision_id:h.selected,request_id:'undo-prop'});
  });
  const clone=await copyProject(root,join(parent,'art-copy'));
  await rename(root,join(parent,'removed'));
  await serve(join(parent,'art-copy'),async request=>{
    const session_id=clone.session_id;
    const h=await request(history(character,session_id));
    assert.equal(h.selected,oldArt);
    const redo=await request('art-assets/publish',{session_id,...character,base_id:h.base_id,revision_id:newArt,request_id:'redo-art'});
    assert.equal(item(redo.keyframe_stage,'B').revision_id,newFrame);
    assert.equal(item(redo.seedance_stage,'A').revision_id,item(second,'A').revision_id);
    assert.deepEqual(await readFile(item(redo.seedance_stage,'B').video.file_path),clipRed);
    assert.ok((await realpath(redo.art_stage.characters[0].image)).startsWith(clone.run_dir+sep));
    assert.deepEqual(cameras(redo.camera_fallback_stage),originalCameras);
  });
});

test('Art Asset 在分镜前独立发布，重启恢复计划，失败与损坏不覆盖已选版本',async t=>{
  const {ws,root}=await artFixture(t);
  const art=ws.art_stage;
  ws.art_stage=ws.storyboard_stage=ws.camera_fallback_stage=ws.keyframe_stage=ws.seedance_stage=null;
  const start=prepareArt(ws);
  finishArt(ws,start,art,{requestId:'before-board'});
  const h=artHistory(ws,'character','boy_brown');
  assert.ok(h.selected);
  assert.equal(artHistory(ws,'prop','cat_drawing').base_id,h.base_id);
  ws.art_stage=null;
  restoreFrames(ws);
  assert.equal(ws.art_stage.all_ready,true);
  assert.equal(ws.art_stage.asset_plan.characters[0].id,'boy_brown');
  assert.equal(ws.keyframe_stage,null);
  const target={kind:'character',id:'boy_brown'};
  finishArt(ws,prepareArt(ws),{characters:[{id:target.id,status:'failed'}]},{requestId:'failed',target});
  assert.equal(ws.art_stage.characters[0].revision_id,h.selected);
  const next={...art.characters[0],image:join(root,'new.png')};
  finishArt(ws,prepareArt(ws),{...art,characters:[next],props:[]},{requestId:'manual',target,manual:true});
  const candidate=artHistory(ws,target.kind,target.id).revisions[0];
  await writeFile(candidate.path,'broken');
  const body={asset_kind:target.kind,asset_id:target.id,base_id:h.base_id,revision_id:candidate.id,request_id:'broken'};
  assert.throws(()=>changeArt(ws,body,false),/损坏/);
  assert.equal(artHistory(ws,target.kind,target.id).selected,h.selected);
  assert.deepEqual(await readFile(ws.art_stage.characters[0].image),blue);
});

test('Art Asset 同图同描述保留首帧，外观变化独立失效，部分失败保留已发布道具',async t=>{
  const {ws}=await artFixture(t);
  const art=ws.art_stage;
  prepareFrames(ws);
  const old=ws.keyframe_stage.results.map(f=>f.revision_id);
  const oldArt=ws.art_stage.characters[0].revision_id,oldProp=ws.art_stage.props[0].revision_id;
  finishArt(ws,prepareArt(ws),art,{requestId:'same'});
  assert.notEqual(oldArt,ws.art_stage.characters[0].revision_id);
  assert.equal(ws.keyframe_stage.all_ready,true);
  const changed={...art.characters[0],fixed_appearance:'绿色背带裤'};
  const {image,status,...design}=changed;
  const partial={...art,asset_plan:{...art.asset_plan,characters:[design]},characters:[changed],
    props:[{id:'cat_drawing',status:'failed'}]};
  finishArt(ws,prepareArt(ws),partial,{requestId:'description'});
  assert.equal(ws.art_stage.downstream_bindings.character_images.boy_brown.appearance,'绿色背带裤');
  assert.equal(ws.art_stage.props[0].version,2);
  assert.notEqual(ws.art_stage.props[0].revision_id,oldProp);
  assert.equal(ws.art_stage.all_ready,true);
  assert.deepEqual(ws.keyframe_stage.results.map(f=>f.status),['succeeded','stale','pending_validation','succeeded']);
  changeArt(ws,{asset_kind:'character',asset_id:'boy_brown',revision_id:oldArt,
    base_id:ws.art_stage.publication_id,request_id:'old-description'},false);
  assert.equal(ws.art_stage.asset_plan.characters[0].fixed_appearance,art.characters[0].fixed_appearance);
  assert.deepEqual(ws.keyframe_stage.results.map(f=>f.revision_id),old);
  assert.equal(ws.keyframe_stage.all_ready,true);
});

test('Art Asset 和机位可按任意顺序完成，同一个资产的并发写入拒绝覆盖',async t=>{
  for(const artFirst of [true,false]) {
    const {ws,root}=await artFixture(t);
    const art=ws.art_stage;
    const camera=prepareFrames(ws);
    const base=prepareArt(ws);
    const redraw=()=>finishArt(ws,base,{...art,characters:[{...art.characters[0],image:join(root,'new.png')}]},
      {requestId:'parallel-art'});
    const crop=()=>finishCameras(ws,camera,{results:[{shot_id:'D',status:'succeeded',camera_base_image:join(root,'new.png')}]},
      {requestId:'parallel-camera'});
    if(artFirst) { redraw(); crop(); } else { crop(); redraw(); }
    assert.equal(ws.art_stage.characters[0].version,2);
    assert.equal(ws.camera_fallback_stage.results[3].version,2);
    assert.equal(ws.art_stage.publication_id,ws.camera_fallback_stage.publication_id);
    assert.deepEqual(ws.keyframe_stage.results.map(f=>f.status),['succeeded','stale','pending_validation','stale']);
    assert.throws(()=>finishArt(ws,base,art,{requestId:'obsolete'}),/已有新版本/);
  }
});

test('Art Asset 影响预览排除其他资产已失效的首帧与视频',async t=>{
  const {ws,root}=await artFixture(t);
  const art=ws.art_stage;
  const base=prepareArt(ws);
  const image=join(root,'new.png');
  finishArt(ws,base,{...art,characters:[{...art.characters[0],image}],props:[{...art.props[0],image}]},
    {requestId:'candidates',manual:true});
  const select=(asset_kind,asset_id,preview)=>{
    const h=artHistory(ws,asset_kind,asset_id);
    return changeArt(ws,{asset_kind,asset_id,revision_id:h.revisions[0].id,base_id:h.base_id,
      request_id:'select-'+asset_kind},preview);
  };
  select('character','boy_brown',false);
  assert.equal(ws.keyframe_stage.results[1].status,'stale');
  const impact=select('prop','cat_drawing',true);
  assert.deepEqual(impact.frames.map(f=>f.shot_id),['D']);
  assert.deepEqual(impact.videos,['D']);
});

async function atlasFixture(t) {
  const data=await artFixture(t);
  const {root,ws}=data;
  const sceneInput={locations:[{id:'room',name:'教室'}],visual_style:{style_id:'3d_animation',label:'动画',details:null}};
  ws.script_stage.script.packages.scene_input=sceneInput;
  ws.script_stage.script.scenes=[{id:'room',location:sceneInput.locations[0]}];
  ws.atlas_stage=await matchSceneAtlas({sceneInput},{style:'auto',runDir:root});
  ws.seedance_stage=null;
  const shots=ws.storyboard_stage.storyboard_sheet.shots;
  for(const [i,shot] of shots.entries()) {
    const direction=['left','front','back','right'][i];
    shot.opening_camera={location_id:'room',reference_view_id:'room-'+direction,
      shot_size:'中景',crop_box:{x:0,y:0,width:640,height:360}};
  }
  ws.camera_fallback_stage=await runCameraFallbackStage(shots,ws.atlas_stage,{runDir:root,vision:()=>assert.fail('已有裁剪框')});
  assert.equal(ws.camera_fallback_stage.all_ready,true,JSON.stringify(ws.camera_fallback_stage.failed_shots));
  await writeFile(join(root,'workspace_state.json'),JSON.stringify(ws));
  await writeFile(join(root,'07_video_modes.json'),JSON.stringify({modes:{A:'continuous'}}));
  return data;
}

test('Scene Atlas 单视角换图 → 机位 → 首帧 → 视频，跨进程回滚、复制与重新采用', {timeout:50000},async t=>{
  const {parent,root,ws}=await atlasFixture(t);
  const view={location_id:'room',direction:'front'};
  const history=(session_id=sid,direction='front')=>'atlas-views/history?'+new URLSearchParams({...view,session_id,direction});
  const item=(stage,id)=>stage.results.find(r=>r.shot_id===id);
  const originalId=ws.atlas_stage.matched[0].atlas_id;
  const atlas_id=ws.atlas_stage.matched[0].candidates.find(id=>id!==originalId);
  assert.ok(atlas_id);
  let before,second,oldView,newView,newCamera,newFrame;
  await serve(parent,async request=>{
    const original=await video(request,['A','B','D'],'atlas-before');
    before=await request('session/state?session_id='+sid);
    assert.equal(before.atlas_stage.view_versions.length,4);
    const same=await request('node/atlas',{session_id:sid});
    assert.equal(same.invalidated,false);
    const h=await request(history());
    oldView=h.selected;
    assert.equal(h.revisions.length,1);
    assert.equal(h.base_id,original.publication_id);
    const candidate={...view,session_id:sid,base_id:h.base_id,request_id:'new-view',atlas_id};
    await request('atlas-views/candidates',{...candidate,atlas_id:'bad'},409);
    newView=(await request('atlas-views/candidates',candidate)).revision_id;
    assert.equal((await request('atlas-views/candidates',candidate)).revision_id,newView);
    const choices=await request(history());
    assert.equal(choices.revisions.length,2);
    assert.equal(choices.selected,oldView);
    assert.equal((await request(history(sid,'left'))).revisions.length,1);
    const use={...view,session_id:sid,base_id:h.base_id,revision_id:newView,request_id:'pick-view'};
    await request('atlas-views/publish',{...use,direction:'left'},409);
    const impact=await request('atlas-views/impact',use);
    assert.deepEqual(impact.cameras,['B']);
    assert.deepEqual(impact.frames.map(f=>f.shot_id),['B','C']);
    assert.deepEqual(impact.videos,['A','B']);
    assert.equal((await request(history())).selected,oldView);
    const changed=await request('atlas-views/publish',use);
    assert.equal((await request('atlas-views/publish',use)).publication_id,changed.publication_id);
    await request('atlas-views/publish',{...use,request_id:'old-base'},409);
    assert.equal(item(changed.camera_fallback_stage,'B').status,'stale');
    assert.equal(item(changed.keyframe_stage,'C').status,'pending_validation');
    assert.equal(item(changed.seedance_stage,'D').status,'succeeded');
    const now=await request('session/state?session_id='+sid);
    assert.equal(now.art_stage.characters[0].revision_id,before.art_stage.characters[0].revision_id);
    assert.equal(now.storyboard_stage.frame_scope,before.storyboard_stage.frame_scope);
    assert.deepEqual(now.atlas_stage.scene,before.atlas_stage.scene);
    assert.deepEqual(await readFile(join(now.atlas_stage.sceneRoot,'room','front.png')),await readFile(choices.revisions[0].path));
    for(const id of ['A','C','D']) assert.equal(item(now.camera_fallback_stage,id).revision_id,item(before.camera_fallback_stage,id).revision_id);
    const crop=await submit(request,'camera_fallback/shot',{shot_id:'B',request_id:'atlas-crop'});
    newCamera=item(crop.result,'B').revision_id;
    const frame=await submit(request,'keyframe/shot',{shot_id:'B',request_id:'atlas-frame',
      model_config:{api_key:'test',model:'offline',api_url:'https://example.invalid/v1/chat/completions',
        image_api_key:'test',image_model:'doubao-seedream-5-0-lite-260128',image_api_url:'https://example.invalid/v1/images/generations'}});
    newFrame=item(frame.result,'B').revision_id;
    second=await video(request,['A','B'],'atlas-after');
    const db=new StateManager(root,sid);
    try {
      const dep=db.getRevision(newCamera).dependencies.find(d=>d.source_key.startsWith('scene_atlas/'));
      assert.equal(dep.observed_revision,newView);
      assert.equal(dep.value_hash,db.getRevision(newView).output_hash);
    } finally {db.close();}
  });
  await serve(parent,async request=>{
    const undo={session_id:sid,...view,base_id:second.publication_id,revision_id:oldView,request_id:'undo-view'};
    const impact=await request('atlas-views/impact',undo);
    assert.deepEqual(impact.restored_cameras,['B']);
    assert.deepEqual(impact.restored_frames,['B','C']);
    assert.deepEqual(impact.restored_videos,['A','B']);
    const back=await request('atlas-views/publish',undo);
    const db=new StateManager(root,sid);
    try {
      const head=db.openSnapshot();
      assert.equal(head.parent_id,second.publication_id);
      assert.ok(Object.values(head.selections).includes(oldView));
      for(const key of ['camera_fallback_stage','keyframe_stage','seedance_stage']) {
        const id=item(before[key],'B').revision_id;
        assert.equal(item(back[key],'B').revision_id,id);
        assert.ok(Object.values(head.selections).includes(id));
      }
    } finally {db.close();}
  });
  const clone=await copyProject(root,join(parent,'atlas-copy'));
  await rename(root,join(parent,'removed'));
  await serve(join(parent,'atlas-copy'),async request=>{
    const session_id=clone.session_id;
    const h=await request(history(session_id));
    assert.equal(h.selected,oldView);
    for(const revision of h.revisions) assert.ok((await realpath(revision.path)).startsWith(clone.run_dir+sep));
    const redo=await request('atlas-views/publish',{session_id,...view,base_id:h.base_id,revision_id:newView,request_id:'redo-view'});
    assert.equal(item(redo.camera_fallback_stage,'B').revision_id,newCamera);
    assert.equal(item(redo.keyframe_stage,'B').revision_id,newFrame);
    assert.equal(item(redo.seedance_stage,'A').revision_id,item(second,'A').revision_id);
    assert.deepEqual(await readFile(item(redo.seedance_stage,'B').video.file_path),clipRed);
  });
});

test('Scene Atlas 同图复用、实际取景与分镜指定视角不同、损坏拒绝和整套重配',async t=>{
  const {ws,root}=await atlasFixture(t);
  const original=ws.atlas_stage;
  const [matched]=original.matched;
  const alternate=matched.candidates.find(id=>id!==matched.atlas_id);
  // 分镜建议用左侧面，实际机位用的是正面。
  ws.storyboard_stage.storyboard_sheet.shots[1].opening_camera.reference_view_id='room-left';
  prepareFrames(ws);
  const initial=ws.camera_fallback_stage.results.map(r=>r.revision_id);
  const select=(direction,atlas_id,request_id)=>{
    const h=atlasHistory(ws,'room',direction);
    const input={location_id:'room',direction,base_id:h.base_id,atlas_id,request_id};
    return {...input,...saveAtlasCandidate(ws,input)};
  };
  const same=select('front',matched.atlas_id,'same');
  const impact=changeAtlas(ws,same,true);
  assert.deepEqual(impact.cameras,[]);
  assert.deepEqual(impact.frames,[]);
  changeAtlas(ws,same,false);
  assert.equal(ws.keyframe_stage.all_ready,true);
  assert.deepEqual(ws.camera_fallback_stage.results.map(r=>r.revision_id),initial);
  const left=select('left',alternate,'left');
  assert.deepEqual(changeAtlas(ws,left,true).cameras,['A']);
  const front=select('front',alternate,'front');
  assert.deepEqual(changeAtlas(ws,front,true).cameras,['B']);
  const stage=structuredClone(original);
  stage.bindings.room[0].image=atlasHistory(ws,'room','front').revisions[0].path;
  assert.equal(finishAtlas(ws,stage),false);
  assert.equal(ws.camera_fallback_stage.results[1].status,'stale');
  assert.equal(finishAtlas(ws,original),false);
  assert.equal(ws.keyframe_stage.all_ready,true);
  const h=atlasHistory(ws,'room','left');
  const broken=h.revisions.find(r=>r.id===left.revision_id);
  await writeFile(broken.path,'bad');
  assert.throws(()=>changeAtlas(ws,{...left,base_id:h.base_id},false),/损坏/);
  assert.equal(atlasHistory(ws,'room','left').selected,h.selected);
  assert.throws(()=>finishAtlas(ws,{all_ready:false,errors:['不完整']}),/不完整/);
  assert.equal(ws.camera_fallback_stage.all_ready,true);
  const replaced=await matchSceneAtlas({sceneInput:ws.script_stage.script.packages.scene_input},
    {style:'auto',runDir:root,atlasByLocation:{room:alternate}});
  const art=ws.art_stage.characters[0].revision_id;
  // 损坏的历史对象不能被用来发布整套新选择。
  assert.throws(()=>finishAtlas(ws,replaced),/损坏/);
  assert.equal(atlasHistory(ws,'room','left').base_id,h.base_id);
  await writeFile(broken.path,await readFile(replaced.bindings.room.find(v=>v.id==='room-left').image));
  assert.equal(finishAtlas(ws,replaced),true);
  assert.equal(ws.storyboard_stage,null);
  assert.equal(ws.camera_fallback_stage,null);
  assert.equal(ws.keyframe_stage,null);
  assert.equal(ws.art_stage.characters[0].revision_id,art);
});

test('Scene Atlas 在分镜前建立版本库，同图不同地点独立选择，按 HEAD 恢复',async t=>{
  const {ws,root}=await fixture(t);
  const sceneInput={locations:[{id:'a',name:'教室'},{id:'b',name:'教室'}],
    visual_style:{style_id:'3d_animation',label:'动画',details:null}};
  ws.script_stage={script:{packages:{scene_input:sceneInput}}};
  ws.atlas_stage=ws.storyboard_stage=ws.camera_fallback_stage=ws.keyframe_stage=ws.seedance_stage=null;
  const stage=await matchSceneAtlas({sceneInput},{style:'auto',runDir:root});
  assert.equal(finishAtlas(ws,stage),false);
  const a=atlasHistory(ws,'a','front'),b=atlasHistory(ws,'b','front');
  assert.notEqual(a.selected,b.selected);
  assert.equal(a.revisions[0].path,b.revisions[0].path);
  const atlas_id=stage.matched[0].candidates.find(id=>id!==stage.matched[0].atlas_id);
  const input={location_id:'a',direction:'front',base_id:a.base_id,atlas_id,request_id:'a-only'};
  const pick={...input,...saveAtlasCandidate(ws,input)};
  assert.throws(()=>changeAtlas(ws,{...pick,location_id:'b'},false),/不匹配/);
  changeAtlas(ws,pick,false);
  ws.atlas_stage=null;
  restoreFrames(ws);
  assert.equal(ws.atlas_stage.view_versions.length,8);
  assert.equal(atlasHistory(ws,'a','front').selected,pick.revision_id);
  assert.equal(atlasHistory(ws,'b','front').selected,b.selected);
  assert.equal(ws.storyboard_stage,null);
});

test('Storyboard 按镜编辑、稳定镜号、增删排序、字段失效与历史恢复',async t=>{
  const {ws}=await fixture(t);
  for(const shot of ws.storyboard_stage.storyboard_sheet.shots)
    shot.opening_camera={location_id:'room',reference_view_id:'room-front',shot_size:'中景',crop_box:{x:0,y:0,width:640,height:360}};
  const start=openStoryboard(ws);
  const original=structuredClone(ws.storyboard_stage);
  const history=()=>storyboardHistory(ws);
  const change=(body,preview=false)=>changeStoryboard(ws,{...body,base_id:history().base_id,request_id:'r'+history().base_id},preview);
  const originalB=ws.keyframe_stage.results[1].revision_id;
  const shots=()=>ws.storyboard_stage.storyboard_sheet.shots;
  const ids=()=>shots().map(s=>s.shot_id);
  assert.equal(start.revisions.length,1);
  const patch={first_frame:{...shots()[1].first_frame,frame_layout:'靠近左侧栏杆'}};
  const edit={operation:'edit',shot_id:'B',patch,base_id:start.base_id,request_id:'manual'};
  const preview=changeStoryboard(ws,edit,true);
  assert.deepEqual(preview.cameras,[]);
  assert.deepEqual(preview.frames,['B','C']);
  assert.deepEqual(preview.videos,['A','B','C']);
  assert.equal(history().base_id,start.base_id);
  const result=changeStoryboard(ws,edit,false);
  assert.equal(changeStoryboard(ws,edit,false).publication_id,result.publication_id);
  assert.throws(()=>changeStoryboard(ws,{...edit,request_id:'late'},false),/新版本/);
  assert.equal(ws.storyboard_stage.shot_versions.A.version,1);
  assert.equal(ws.storyboard_stage.shot_versions.B.version,2);
  assert.equal(ws.keyframe_stage.results[1].status,'stale');
  assert.equal(ws.keyframe_stage.results[3].status,'succeeded');
  assert.match(ws.storyboard_stage.storyboard_markdown,/靠近左侧栏杆/);
  assert.equal(ws.storyboard_stage.storyboard_results[0].shots[1].first_frame.frame_layout,'靠近左侧栏杆');
  change({operation:'revert_shot',shot_id:'B',restore_id:start.base_id});
  assert.equal(ws.keyframe_stage.all_ready,true);
  assert.equal(ws.keyframe_stage.results[1].revision_id,originalB);
  const insert={operation:'insert',shot_id:'B',new_shot_id:'extra',patch:{grouping_reason:'补镜'}};
  const added=change(insert);
  assert.deepEqual(added.added,['extra']);
  assert.deepEqual(ids(),['A','B','extra','C','D']);
  assert.equal(ws.keyframe_stage.results.find(f=>f.shot_id==='C').status,'stale');
  assert.equal(ws.storyboard_stage.storyboard_sheet.meta.total_shots,5);
  assert.equal(ws.storyboard_stage.storyboard_sheet.meta.estimated_total_duration_seconds,30);
  assert.equal(ws.camera_fallback_stage.all_ready,false);
  assert.throws(()=>change(insert),/镜号/);
  assert.throws(()=>change({...insert,new_shot_id:'../bad'}),/镜号/);
  assert.throws(()=>change({operation:'up',shot_id:'A'}),/同一场次/);
  change({operation:'down',shot_id:'extra'});
  assert.deepEqual(ids(),['A','B','C','extra','D']);
  assert.equal(ws.keyframe_stage.results.find(f=>f.shot_id==='C').status,'succeeded');
  change({operation:'delete',shot_id:'B'});
  assert.deepEqual(ids(),['A','C','extra','D']);
  assert.ok(!ws.camera_fallback_stage.results.some(c=>c.shot_id==='B'));
  assert.ok(!ws.keyframe_stage.results.some(f=>f.shot_id==='B'));
  change({operation:'restore',restore_id:start.base_id});
  assert.deepEqual(ids(),['A','B','C','D']);
  assert.equal(ws.camera_fallback_stage.all_ready,true);
  assert.equal(ws.keyframe_stage.all_ready,true);
  assert.equal(ws.keyframe_stage.results[1].revision_id,originalB);
  assert.equal(ws.storyboard_stage.frame_scope,original.frame_scope);
  assert.deepEqual(ws.storyboard_stage.storyboard_sheet.scenes[0].shots,shots());
});

test('Storyboard 工作台字段级失效、真实再取景、跨进程回滚与复制恢复', {timeout:50000},async t=>{
  const {root,parent}=await atlasFixture(t);
  const get=(stage,id='B')=>stage.results.find(r=>r.shot_id===id);
  const history=(session=sid)=>'storyboards/history?session_id='+session;
  let original,initial,edited,redFrame,redCamera,redVideos;
  await serve(parent,async request=>{
    const opened=await request('storyboards/open',{session_id:sid});
    initial=opened.base_id;
    const b=opened.storyboard_stage.storyboard_sheet.shots[1];
    const videos=await video(request,['A','B','D'],'board-initial');
    original=await request('session/state?session_id='+sid);
    const manual={session_id:sid,base_id:videos.publication_id,operation:'edit',shot_id:'B',request_id:'shot-spec',
      patch:{shot_spec:{...b.shot_spec,camera_movement:'缓慢推近至男孩面部'}}};
    const specImpact=await request('storyboards/impact',manual);
    assert.deepEqual(specImpact.cameras,[]);
    assert.deepEqual(specImpact.frames,[]);
    assert.deepEqual(specImpact.videos,['B']);
    const spec=await request('storyboards/publish',manual);
    assert.equal(get(spec.seedance_stage).status,'stale');
    assert.equal(get(spec.seedance_stage,'A').status,'succeeded');
    assert.equal(spec.storyboard_stage.storyboard_sheet.shots[1].camera_movement,'缓慢推近至男孩面部');
    const back=await request('storyboards/publish',{session_id:sid,operation:'restore',restore_id:initial,
      base_id:spec.publication_id,request_id:'reset-spec'});
    assert.equal(get(back.seedance_stage).revision_id,get(videos).revision_id);
    const move={session_id:sid,operation:'down',shot_id:'B',base_id:back.publication_id};
    const reordered=await request('storyboards/impact',move);
    assert.deepEqual(reordered.order,['A','C','B','D']);
    assert.ok(reordered.videos.includes('A'));
    assert.deepEqual(reordered.cameras,[]);
    const change={session_id:sid,operation:'edit',shot_id:'B',base_id:back.publication_id,request_id:'crop-change',
      patch:{opening_camera:{...b.opening_camera,crop_box:{...b.opening_camera.crop_box,x:80}}}};
    const impact=await request('storyboards/impact',change);
    assert.deepEqual(impact.cameras,['B']);
    assert.deepEqual(impact.frames,['B','C']);
    assert.deepEqual(impact.videos,['A','B']);
    assert.equal((await request(history())).base_id,back.publication_id);
    const picked=await request('storyboards/publish',change);
    edited=picked.publication_id;
    assert.equal(get(picked.camera_fallback_stage).status,'stale');
    assert.equal(get(picked.seedance_stage,'D').status,'succeeded');
    assert.equal((await request('storyboards/publish',change)).publication_id,edited);
    await request('storyboards/publish',{...change,request_id:'late'},409);
    assert.equal(JSON.parse(await readFile(join(root,'05_final_storyboard_sheet.json'))).shots[1].opening_camera.crop_box.x,80);
    const camera=await submit(request,'camera_fallback/shot',{shot_id:'B',request_id:'board-camera'});
    redCamera=get(camera.result).revision_id;
    const frame=await submit(request,'keyframe/shot',{shot_id:'B',request_id:'board-frame',
      model_config:{api_key:'test',model:'offline',api_url:'https://example.invalid/v1/chat/completions',
        image_api_key:'test',image_model:'doubao-seedream-5-0-lite-260128',image_api_url:'https://example.invalid/v1/images/generations'}});
    redFrame=get(frame.result).revision_id;
    redVideos=await video(request,['A','B'],'board-after');
    const db=new StateManager(root,sid);
    try {
      for(const id of [redCamera,redFrame,get(redVideos).revision_id]) {
        const dep=db.getRevision(id).dependencies.find(d=>d.source_key.startsWith('storyboard/'));
        assert.equal(dep.observed_revision,picked.storyboard_stage.shot_versions.B.revision_id);
      }
    } finally { db.close(); }
  });
  await serve(parent,async request=>{
    const h=await request(history());
    assert.equal(h.revisions.length,4);
    const undo={session_id:sid,operation:'restore',restore_id:initial,base_id:h.base_id,request_id:'old-board'};
    const impact=await request('storyboards/impact',undo);
    assert.deepEqual(impact.restored_cameras,['B']);
    assert.deepEqual(impact.restored_frames,['B','C']);
    assert.deepEqual(impact.restored_videos,['A','B']);
    const back=await request('storyboards/publish',undo);
    const db=new StateManager(root,sid);
    try {
      const head=db.openSnapshot();
      assert.equal(head.parent_id,redVideos.publication_id);
      for(const key of ['camera_fallback_stage','keyframe_stage','seedance_stage']) {
        const id=get(original[key]).revision_id;
        assert.equal(get(back[key]).revision_id,id);
        assert.ok(Object.values(head.selections).includes(id));
      }
      assert.equal(back.art_stage.characters[0].revision_id,original.art_stage.characters[0].revision_id);
      assert.equal(back.atlas_stage.manifest_id,original.atlas_stage.manifest_id);
    } finally {db.close();}
  });
  const clone=await copyProject(root,join(parent,'board-copy'));
  await rename(root,join(parent,'removed'));
  await serve(join(parent,'board-copy'),async request=>{
    const session_id=clone.session_id;
    const h=await request(history(session_id));
    const again=await request('storyboards/publish',{session_id,operation:'restore',restore_id:edited,
      base_id:h.base_id,request_id:'again'});
    assert.equal(get(again.camera_fallback_stage).revision_id,redCamera);
    assert.equal(get(again.keyframe_stage).revision_id,redFrame);
    assert.equal(get(again.seedance_stage,'A').revision_id,get(redVideos,'A').revision_id);
    assert.deepEqual(await readFile(get(again.seedance_stage).video.file_path),clipRed);
  });
});

test('Storyboard V2 从生成结果建库，插镜重编动作对白，校验时间轴，重生成复用未改镜头',async t=>{
  const {ws,root}=await fixture(t);
  const {demoModels,demoOutline}=await import('./demo-fixture.mjs');
  const {runDownstreamPipeline}=await import('./pipeline.mjs');
  const result=await runDownstreamPipeline(await demoOutline(),demoModels().models,{runDir:root,media:{enable_keyframe:true}});
  ws.script_stage={script:result.script,action_inputs:result.action_inputs};
  ws.action_stage={node_id:'action_sequence_node_v3',action_inputs:result.action_inputs,
    action_results:result.action_results,all_ready:true};
  ws.storyboard_stage=ws.art_stage=ws.atlas_stage=ws.camera_fallback_stage=ws.keyframe_stage=ws.seedance_stage=null;
  finishAtlas(ws,result.atlas_stage);
  const generated={node_id:'storyboard_node_v2',uses_atlas:true,all_ready:true,
    storyboard_sheet:result.base_storyboard_sheet,storyboard_inputs:result.storyboard_inputs,
    storyboard_results:result.storyboard_results};
  const first=finishStoryboard(ws,structuredClone(generated),'v2-initial');
  const original=first.storyboard_sheet.shots[0],shot_id=original.shot_id;
  assert.deepEqual(original.video_spec,result.base_storyboard_sheet.shots[0].video_spec);
  assert.deepEqual(first.storyboard_results[0].packages,result.storyboard_results[0].packages);
  const edit=(operation,opts,request_id)=>changeStoryboard(ws,{operation,shot_id,base_id:storyboardHistory(ws).base_id,request_id,...opts},false);
  assert.throws(()=>edit('delete',{},'del'),/至少保留/);
  assert.throws(()=>edit('edit',{patch:{shot_spec:{...original.video_spec,duration_sec:9}}},'invalid'),/时间轴|时长/);
  assert.equal(storyboardHistory(ws).revisions.length,1);
  edit('insert',{new_shot_id:'extra',patch:{}},'add');
  const board=ws.storyboard_stage, [a,b]=board.storyboard_sheet.shots;
  assert.equal(a.transition_to_next,'cut');
  assert.equal(b.transition_to_next,'scene_end');
  assert.equal(b.shot_id,'extra');
  const [action]=b.video_spec.action_sequence;
  assert.notEqual(action.action_id,a.video_spec.action_sequence[0].action_id);
  assert.ok(action.action.includes('['+action.dialogues[0].id+']'));
  assert.notEqual(action.dialogues[0].id,a.video_spec.action_sequence[0].dialogues[0].id);
  assert.deepEqual(board.storyboard_results[0].packages.shot_spec.extra,b.video_spec);
  edit('restore',{restore_id:first.publication_id},'restore');
  const before=ws.storyboard_stage.shot_versions[shot_id].revision_id;
  const next=finishStoryboard(ws,structuredClone(generated),'again');
  assert.equal(next.shot_versions[shot_id].revision_id,before);
  assert.equal(next.storyboard_sheet.shots.length,1);
  assert.match(next.storyboard_markdown,/What's the matter/);
  assert.equal(storyboardHistory(ws).revisions.length,4);
  const history=actionHistory(ws,'scene_001','action_001');
  assert.equal(history.revisions.length,1);
  const dialogues=history.revisions[0].action.dialogues;
  dialogues[0].line='Hello!';
  const modified=changeActions(ws,{base_id:history.base_id,operation:'edit',request_id:'change-dialogue',
    scene_id:'scene_001',action_id:'action_001',patch:{dialogues}},false);
  assert.deepEqual(modified.shots,[shot_id]);
  assert.match(ws.storyboard_stage.storyboard_markdown,/Hello!/);
  assert.equal(ws.storyboard_stage.storyboard_results[0].draft,undefined);
});

async function actionFixture(t) {
  const f=await fixture(t);
  const {ws,root}=f;
  const {assembleStoryboardSheet}=await import('./pipeline.mjs');
  const sample=JSON.parse(await readFile(new URL('../seedance生成节点/seedance-node-v2/input.example.json',import.meta.url)));
  const scenes=['scene_001','scene_002'].map(id=>({id,location:{id:'room'}}));
  const action_inputs=[],action_results=[],storyboard_inputs=[],storyboard_results=[];
  for(const {id:scene_id} of scenes) {
    const first={action_id:'action_001',duration_sec:4,action:'两人走进教室。',dialogues:[]};
    const second=structuredClone(sample.shot_spec);
    second.action_sequence[0].action_id='action_002';
    second.action_sequence[1].action_id='action_003';
    const action_sequence=[first,...second.action_sequence.map(({action_id,start_sec,end_sec,action,dialogues})=>
      ({action_id,duration_sec:end_sec-start_sec,action,dialogues}))];
    action_inputs.push({sceneKey:scene_id,scene:{id:scene_id},input:{},lines:second.action_sequence[0].dialogues});
    action_results.push({scene_id,status:'ready',action_sequence,issues:[]});
    storyboard_inputs.push({scene_id,action_output:{[scene_id]:{action_sequence}}});
    const ids=scene_id==='scene_001'?['A','B']:['C','D'];
    const shots=ids.map((shot_id,i)=>({
      shot_id,transition_to_next:i?'scene_end':'cut',
      opening_camera:{location_id:'room',reference_view_id:'room-front',shot_size:'中景',
        composition:{description:'课桌',must_include:[],must_exclude:[],reserved_space:''}},
      first_frame:{content:'两人在教室',characters:[],props:[]},
      shot_spec:i?second:{...second,duration_sec:4,action_sequence:[
        {action_id:first.action_id,action:first.action,dialogues:[],start_sec:0,end_sec:4,performance_direction:''}]}
    }));
    storyboard_results.push({scene_id,shots,status:'ready'});
  }
  ws.script_stage={script:{scenes,packages:{}},action_inputs};
  ws.action_stage={node_id:'action_sequence_node_v3',all_ready:true,action_inputs,action_results};
  ws.storyboard_stage={node_id:'storyboard_node_v2',all_ready:true,storyboard_inputs,storyboard_results,
    storyboard_sheet:assembleStoryboardSheet({script:ws.script_stage.script,action_results,storyboard_results})};
  ws.art_stage=ws.atlas_stage=ws.seedance_stage=null;
  ws.keyframe_stage.results[2]={shot_id:'C',status:'succeeded',...frameFields(join(root,'base.png'))};
  await writeFile(join(root,'workspace_state.json'),JSON.stringify(ws));
  return f;
}

test('动作 V3 两场同号、合镜计时、台词编辑、真实视频请求校验、恢复和复制', {timeout:40000},async t=>{
  const {root,parent}=await actionFixture(t);
  const target={session_id:sid,scene_id:'scene_001',action_id:'action_002'};
  let initial,original,edited;
  await serve(parent,async request=>{
    const open=await request('actions/open',target);
    initial=open.base_id;
    const dialogues=structuredClone(open.revisions[0].action.dialogues);
    dialogues[1].line='Of course!';
    const clips=await video(request,['A','B','C','D'],'actions-video');
    original=await request('session/state?session_id='+sid);
    const cmd={...target,operation:'edit',base_id:clips.publication_id,request_id:'dialogue',patch:{dialogues}};
    for(const patch of [{action:'丢失对白标记'},{duration_sec:2.5},{duration_sec:14},
      {dialogues:[{...dialogues[0],line:'one two three four five six seven eight nine'},dialogues[1]]},
      {dialogues:[dialogues[1],dialogues[0]]}])
      await request('actions/publish',{...cmd,patch},409);
    const impact=await request('actions/impact',cmd);
    assert.deepEqual(impact.shots,['B']);
    assert.deepEqual(impact.cameras,[]);
    assert.deepEqual(impact.frames,[]);
    assert.deepEqual(impact.videos,['B']);
    assert.equal((await request('actions/history?session_id='+sid)).base_id,cmd.base_id);
    const changed=await request('actions/publish',cmd);
    assert.equal((await request('actions/publish',cmd)).publication_id,changed.publication_id);
    await request('actions/publish',{...cmd,request_id:'late'},409);
    assert.equal(changed.seedance_stage.results[1].status,'stale');
    assert.match(changed.storyboard_stage.storyboard_markdown,/Of course!/);
    assert.equal(changed.action_stage.action_inputs[0].lines[1].line,'Yes!');
    const timed=await request('actions/publish',{...cmd,request_id:'retime',base_id:changed.publication_id,patch:{duration_sec:6}});
    edited=timed.publication_id;
    const board=timed.storyboard_stage;
    assert.deepEqual(board.storyboard_results[0].packages.shot_spec.B.action_sequence.map(a=>[a.start_sec,a.end_sec]),[[0,6],[6,8]]);
    assert.equal(board.storyboard_sheet.meta.estimated_total_duration_seconds,22);
    assert.equal(board.storyboard_inputs[0].action_output.scene_001.action_sequence[1].duration_sec,6);
    assert.equal(JSON.parse(await readFile(join(root,'03_actions/001_result.json'))).action_sequence[1].duration_sec,6);
    for(const id of ['A','C','D']) assert.deepEqual(board.shot_versions[id],original.storyboard_stage.shot_versions[id]);
    const versions=stage=>Object.fromEntries(stage.results.map(r=>[r.shot_id,r.revision_id]));
    for(const key of ['camera_fallback_stage','keyframe_stage','seedance_stage'])
      assert.deepEqual(versions(timed[key]),versions(original[key]));
    const db=new StateManager(root,sid);
    try {
      const deps=db.getRevision(board.shot_versions.B.revision_id).dependencies.filter(d=>d.source_key.startsWith('action_sequence/'));
      assert.equal(deps.length,6);
      for(const dep of deps) {
        assert.match(dep.source_key,/scene_001\/action_00[23]$/);
        assert.equal(dep.observed_revision,db.openSnapshot().selections[dep.source_key]);
      }
    } finally {db.close();}
  });
  const copy=await copyProject(root,join(parent,'copy'));
  await serve(join(parent,'copy'),async request=>{
    const session_id=copy.session_id;
    const current=await request('session/state?session_id='+session_id);
    assert.equal(current.action_stage.action_results[0].action_sequence[1].duration_sec,6);
    const undo={...target,session_id,operation:'revert_action',base_id:edited,restore_id:initial,request_id:'undo'};
    assert.deepEqual((await request('actions/impact',undo)).restored_videos,['B']);
    const restored=await request('actions/publish',undo);
    assert.ok(restored.seedance_stage.all_ready);
    assert.deepEqual(restored.storyboard_stage.storyboard_sheet.shots,original.storyboard_stage.storyboard_sheet.shots);
    const movement=await request('actions/publish',{...target,session_id,operation:'edit',base_id:restored.publication_id,
      request_id:'movement',patch:{action:'Mike 走到门边[D01]，John 回答[D02]。'}});
    for(const key of ['shots','cameras','frames','videos']) assert.deepEqual(movement[key],['B']);
    const back=await request('actions/publish',{session_id,operation:'restore',base_id:movement.publication_id,
      request_id:'restore',restore_id:initial});
    assert.ok(back.camera_fallback_stage.all_ready && back.keyframe_stage.all_ready && back.seedance_stage.all_ready);
  });
});

test('动作 V3 分镜前可发布，失败与无变化重跑保持原版，重启从 HEAD 恢复',async t=>{
  const {ws}=await actionFixture(t);
  const initial=ws.action_stage;
  ws.action_stage=ws.storyboard_stage=ws.camera_fallback_stage=ws.keyframe_stage=null;
  finishActions(ws,initial,'first');
  const {base_id}=actionHistory(ws);
  const cmd={operation:'edit',base_id,request_id:'edit',scene_id:'scene_002',action_id:'action_001',patch:{action:'一起跑进教室。'}};
  assert.deepEqual(changeActions(ws,cmd,true).shots,[]);
  const {publication_id}=changeActions(ws,cmd,false);
  assert.throws(()=>changeActions(ws,{...cmd,patch:{action:'不同操作'}},false),/请求 ID/);
  ws.action_stage=initial;
  restoreFrames(ws);
  assert.equal(ws.action_stage.action_results[1].action_sequence[0].action,cmd.patch.action);
  assert.throws(()=>finishActions(ws,{...initial,all_ready:false},'failed'),/完成动作/);
  finishActions(ws,structuredClone(ws.action_stage),'repeat');
  assert.equal(actionHistory(ws).base_id,publication_id);
  finishActions(ws,initial,'rerun');
  assert.deepEqual(ws.action_stage.action_results,initial.action_results);
  assert.equal(actionHistory(ws).revisions.length,3);
});

test('动作 V3 重跑只联动实际引用的机位、连续首帧和尾帧，拒绝误配动作结构',async t=>{
  const {ws,root}=await actionFixture(t);
  const base=join(root,'base.png');
  ws.storyboard_stage.storyboard_sheet.shots[0].transition_to_next='continuous';
  ws.keyframe_stage.results[1].continuity_reference_shot_id='A';
  ws.keyframe_stage.results[1].continuity_reference_image=base;
  ws.seedance_stage={all_ready:true,results:['A','B','C','D'].map(shot_id=>({
    shot_id,mode:shot_id==='A'?'continuous':'cut',status:'succeeded'}))};
  const {base_id}=openActions(ws);
  const original=structuredClone(ws.action_stage);
  const incompatible=structuredClone(original);
  incompatible.action_results[0].action_sequence.pop();
  assert.throws(()=>finishActions(ws,incompatible,'bad'),/动作数量/);
  assert.equal(actionHistory(ws).base_id,base_id);
  const next=structuredClone(original);
  next.action_results[0].action_sequence[0].action='两人走向窗户。';
  finishActions(ws,next,'new');
  const stale=stage=>stage.results.filter(s=>s.status!=='succeeded').map(s=>s.shot_id);
  assert.deepEqual(stale(ws.camera_fallback_stage),['A']);
  assert.deepEqual(stale(ws.keyframe_stage),['A','B']);
  assert.deepEqual(stale(ws.seedance_stage),['A','B']);
  assert.equal(ws.storyboard_stage.shot_versions.D.version,1);
  finishActions(ws,original,'back');
  assert.deepEqual(stale(ws.seedance_stage),[]);
  const impact=changeActions(ws,{base_id:actionHistory(ws).base_id,operation:'edit',scene_id:'scene_001',
    action_id:'action_003',patch:{action:'一起走出教室。'}},true);
  assert.deepEqual(impact.shots,['B']);
  assert.deepEqual(impact.videos,['A','B']);
});

test('动作 V3 手工插镜使用独立编号，分镜回滚保留后续台词和时长修改',async t=>{
  const {ws}=await actionFixture(t);
  const initial=openActions(ws);
  const board=(operation,extra={})=>changeStoryboard(ws,{operation,base_id:actionHistory(ws).base_id,
    shot_id:'A',request_id:'board-'+operation,...extra},false);
  board('delete');
  board('insert',{shot_id:'B',new_shot_id:'copy',patch:{}});
  const shots=()=>ws.storyboard_stage.storyboard_sheet.shots;
  const copy=shots().find(s=>s.shot_id==='copy');
  assert.deepEqual(copy.video_spec.action_sequence.map(a=>a.action_id),['action_004','action_005']);
  const update=(action_id,patch)=>changeActions(ws,{operation:'edit',request_id:'change-'+action_id,
    base_id:actionHistory(ws).base_id,scene_id:'scene_001',action_id,patch},false);
  assert.deepEqual(update('action_001',{duration_sec:5}).shots,[]);
  const dialogues=structuredClone(shots()[0].video_spec.action_sequence[0].dialogues);
  dialogues[0].line='Are you ready?';
  assert.deepEqual(update('action_002',{dialogues}).shots,['B']);
  assert.deepEqual(shots()[1],copy);
  board('restore',{restore_id:initial.base_id});
  assert.equal(shots()[0].duration_seconds,5);
  assert.equal(shots()[1].video_spec.action_sequence[0].dialogues[0].line,'Are you ready?');
  assert.equal(shots()[3].video_spec.action_sequence[0].dialogues[0].line,'Ready?');
});

import { publishPipeline, pipelineBase, openScript, scriptHistory, changeScript, finishScript } from './state/keyframes.mjs';
import { rebuildScript, masterOf } from './state/scripts.mjs';

async function scriptFixture(t) {
  const f=await actionFixture(t);
  const {ws,root}=f;
  const master=JSON.parse(await readFile(new URL('../script_node_v2/examples/result/script.json',import.meta.url)));
  for(const c of master.characters) c.name=c.id;
  master.locations=[{id:'room',name:'教室'},{id:'field',name:'操场'}];
  master.scene_001={location_id:'room',script:'两人走进教室。\nmike: Ready?\njohn: Yes!',estimated_duration_sec:10};
  master.scene_002={...master.scene_001,location_id:'field'};
  ws.script_stage=rebuildScript({node_id:'script_node_v2'},master);
  ws.action_stage.action_inputs=ws.script_stage.action_inputs;
  for(const [i,scene] of ws.storyboard_stage.storyboard_sheet.scenes.entries()) {
    const {characters,props,location,script}=ws.script_stage.script.scenes[i];
    Object.assign(scene,{characters,props,location,script});
    Object.assign(ws.storyboard_stage.storyboard_inputs[i],{location_id:location.id,art_input:ws.script_stage.packages.art_input});
    for(const shot of scene.shots) {
      shot.opening_camera.location_id=location.id;
      shot.opening_camera.reference_view_id=location.id+'-front';
      shot.video_spec.characters.forEach((a,j)=>a.appearance=characters[j].appearance);
    }
  }
  ws.atlas_stage=await matchSceneAtlas({sceneInput:ws.script_stage.packages.scene_input},{runDir:root});
  assert.ok(ws.atlas_stage.all_ready);
  for(const input of ws.storyboard_stage.storyboard_inputs) input.atlas={bindings:ws.atlas_stage.bindings};
  const art={...ws.script_stage.packages.art_input};
  ws.art_stage={all_ready:true,visual_style:art.visual_style,asset_plan:art};
  for(const group of ['characters','props']) ws.art_stage[group]=art[group].map(a=>({...a,status:'succeeded',
    fixed_appearance:a.appearance,image:join(root,'base.png')}));
  ws.keyframe_stage.results[1].frame_references=[{role:'character',id:'mike',image:join(root,'base.png')}];
  await writeFile(join(root,'workspace_state.json'),JSON.stringify(ws));
  return f;
}

test('Script V2 工作台预览、对白局部同步、幂等发布、复制恢复及历史回滚',async t=>{
  const {root,parent}=await scriptFixture(t);
  let initial,changed;
  await serve(parent,async request=>{
    const opened=await request('scripts/open',{session_id:sid});
    initial=opened.base_id;
    const script=opened.revisions[0].master.scene_001.script.replace('Yes!','Of course!');
    await video(request,['A','B','C','D'],'script-video');
    const {base_id}=await request('scripts/history?session_id='+sid);
    const cmd={session_id:sid,operation:'edit',scene_id:'scene_001',base_id,request_id:'script-dialogue',patch:{script}};
    for(const patch of [{location_id:'unknown'},{script:'Nobody: Hello'},{estimated_duration_sec:0},{packages:{}}])
      await request('scripts/publish',{...cmd,patch},409);
    const preview=await request('scripts/impact',cmd);
    assert.deepEqual(preview.dialogues,['scene_001']);
    assert.deepEqual(preview.shots,['B']);
    assert.deepEqual(preview.videos,['B']);
    for(const k of ['art','atlas','actions','frames','cameras','storyboards']) assert.deepEqual(preview[k],[],k);
    assert.equal((await request('scripts/history?session_id='+sid)).base_id,base_id);
    changed=await request('scripts/publish',cmd);
    assert.equal((await request('scripts/publish',cmd)).publication_id,changed.publication_id);
    await request('scripts/publish',{...cmd,request_id:'late'},409);
    assert.equal(changed.action_stage.action_results[0].action_sequence[1].dialogues[1].line,'Of course!');
    assert.equal(changed.action_stage.action_inputs[0].lines[1].line,'Of course!');
    assert.equal(changed.action_stage.action_inputs[1].lines[1].line,'Yes!');
    assert.match(changed.storyboard_stage.storyboard_markdown,/Of course!/);
    assert.equal(changed.atlas_stage.manifest_id,opened.atlas_stage.manifest_id);
    assert.equal(changed.art_stage.characters[0].revision_id,opened.art_stage.characters[0].revision_id);
    for(const file of ['script','delivery_packages/action_input'])
      assert.equal(JSON.parse(await readFile(join(root,'02_script/'+file+'.json'))).scene_001.script,script);
  });
  const clone=await copyProject(root,join(parent,'copy'));
  await serve(join(parent,'copy'),async request=>{
    const session_id=clone.session_id;
    const ws=await request('session/state?session_id='+session_id);
    assert.equal(ws.script_stage.revision_id,changed.script_stage.revision_id);
    const cmd={session_id,operation:'revert_scene',scene_id:'scene_001',base_id:changed.publication_id,
      request_id:'undo-script',restore_id:initial};
    assert.deepEqual((await request('scripts/impact',cmd)).restored_videos,['B']);
    const back=await request('scripts/publish',cmd);
    assert.equal(back.seedance_stage.all_ready,true);
  });
});

test('Script V2 角色外观只撤下对应资产，地点按 ID 复用，回滚按分支找回图片',async t=>{
  const {ws}=await scriptFixture(t);
  const first=openScript(ws);
  const master=first.revisions[0].master;
  const action=ws.action_stage.revision_id;
  const mike=ws.art_stage.characters[0].revision_id,john=ws.art_stage.characters[1].revision_id;
  const room=ws.atlas_stage.view_versions[0].revision_id,field=ws.atlas_stage.view_versions[4].revision_id;
  const edit=(patch,request_id)=>changeScript(ws,{operation:'edit',patch,request_id,base_id:scriptHistory(ws).base_id},false);
  const characters=structuredClone(master.characters);
  characters[0].appearance='红色外套';
  const a=edit({characters},'portrait');
  assert.deepEqual(a.art,['character/mike']);
  assert.deepEqual(a.frames,['B']);
  assert.deepEqual(a.cameras,[]);
  assert.deepEqual(a.actions,[]);
  assert.equal(ws.action_stage.revision_id,action);
  assert.equal(ws.action_stage.action_inputs[0].scene.characters[0].appearance,'红色外套');
  assert.deepEqual(ws.art_stage.pending_assets,['mike']);
  assert.equal(ws.art_stage.downstream_bindings.character_images.mike,undefined);
  assert.equal(ws.art_stage.characters[1].revision_id,john);
  assert.equal(ws.storyboard_stage.storyboard_sheet.shots[0].video_spec.characters[0].appearance,'红色外套');
  const b=edit({locations:[master.locations[0],{id:'field',name:'篮球场'}]},'location');
  assert.deepEqual(b.atlas,['field']);
  assert.deepEqual(b.storyboards,['scene_002']);
  assert.deepEqual(b.cameras,['C','D']);
  assert.equal(ws.atlas_stage.view_versions.length,4);
  assert.equal(ws.atlas_stage.all_ready,false);
  assert.equal(ws.atlas_stage.view_versions[0].revision_id,room);
  assert.ok(ws.action_stage.all_ready);
  restoreFrames(ws);
  assert.equal(ws.storyboard_stage.all_ready,false);
  const c=edit({characters:master.characters},'portrait-back');
  assert.deepEqual(c.restored_art,['character/mike']);
  assert.equal(ws.art_stage.characters[0].revision_id,mike);
  assert.equal(ws.art_stage.all_ready,true);
  assert.deepEqual(c.restored_frames,['B']);
  assert.equal(ws.atlas_stage.all_ready,false);
  const back=edit({locations:master.locations},'location-back');
  assert.deepEqual(back.restored_atlas,['field']);
  assert.equal(ws.atlas_stage.view_versions[4].revision_id,field);
  assert.ok(ws.storyboard_stage.all_ready && ws.keyframe_stage.all_ready);
});

test('Script V2 剧情、时长、对白结构变化只重做受影响场次，同版重跑保留 HEAD',async t=>{
  const {ws}=await scriptFixture(t);
  const {base_id}=openScript(ws);
  const master=masterOf(ws.script_stage);
  finishScript(ws,rebuildScript({},master),'same');
  assert.equal(scriptHistory(ws).base_id,base_id);
  const cmd={base_id,operation:'edit',scene_id:'scene_001',request_id:'plot'};
  for(const patch of [{estimated_duration_sec:12},{script:'mike: Hello!'},{script:master.scene_001.script.replace('Yes!','Yes '.repeat(30))}]) {
    const preview=changeScript(ws,{...cmd,patch},true);
    assert.deepEqual(preview.actions,['scene_001']);
    assert.deepEqual(preview.storyboards,['scene_001']);
  }
  const impact=changeScript(ws,{...cmd,patch:{script:master.scene_001.script.replace('走进','跑进')}},false);
  assert.deepEqual(impact.cameras,['A','B']);
  assert.deepEqual(impact.frames,['A','B']);
  assert.deepEqual(impact.art,[]);
  assert.deepEqual(impact.atlas,[]);
  assert.deepEqual(ws.action_stage.action_results.map(s=>s.status),['stale','ready']);
  const {runActionStage}=await import('./pipeline.mjs');
  let calls=0;
  const result=await runActionStage(ws.script_stage.action_inputs,{complete:()=>{
    calls++;
    return [{action:'两人跑进教室，mike 询问[D01]，john 回答[D02]。',duration_sec:8}];
  }},{reuseScenes:ws.action_stage.action_results});
  assert.equal(calls,1);
  finishActions(ws,{...result,node_id:'action_sequence_node_v3'},'new-actions');
  assert.ok(ws.action_stage.all_ready);
  assert.equal(ws.storyboard_stage.all_ready,false);
  changeScript(ws,{base_id:scriptHistory(ws).base_id,operation:'restore',restore_id:base_id,request_id:'back'},false);
  assert.equal(ws.action_stage.action_results[0].action_sequence.length,3);
  assert.equal(ws.storyboard_stage.storyboard_sheet.pending_scenes,undefined);
  assert.ok(ws.storyboard_stage.all_ready && ws.keyframe_stage.all_ready);
});

test('Script V2 只换场次地点保留图集和动作，分镜重做后回滚找回原镜',async t=>{
  const {ws}=await scriptFixture(t);
  const {base_id}=openScript(ws);
  const {manifest_id}=ws.atlas_stage;
  const old=ws.storyboard_stage.shot_versions.D.revision_id;
  const original=ws.storyboard_stage.storyboard_sheet.shots[0];
  const impact=changeScript(ws,{operation:'edit',scene_id:'scene_001',base_id,request_id:'bind',
    patch:{location_id:'field'}},false);
  assert.deepEqual(impact.actions,[]);
  assert.deepEqual(impact.atlas,[]);
  assert.equal(ws.atlas_stage.manifest_id,manifest_id);
  assert.deepEqual(impact.storyboards,['scene_001']);
  const generated=structuredClone(ws.storyboard_stage);
  generated.all_ready=true;
  delete generated.pending_script;
  generated.storyboard_inputs[0].location_id='field';
  generated.storyboard_sheet.scenes[0].location=ws.script_stage.script.locations[1];
  for(const shot of generated.storyboard_sheet.shots.slice(0,2)) {
    shot.opening_camera.location_id='field';
    shot.opening_camera.reference_view_id='field-front';
  }
  finishStoryboard(ws,generated,'new-location-board');
  assert.equal(ws.storyboard_stage.shot_versions.D.revision_id,old);
  const restore=changeScript(ws,{operation:'restore',restore_id:base_id,
    base_id:scriptHistory(ws).base_id,request_id:'restore-location'},false);
  assert.deepEqual(restore.restored_storyboards,['scene_001']);
  assert.deepEqual(ws.storyboard_stage.storyboard_sheet.shots[0],original);
  assert.equal(ws.storyboard_stage.shot_versions.D.revision_id,old);
  assert.ok(ws.keyframe_stage.all_ready);
});

test('Script V2 美术仅补绘修改的角色，整套图集补配保留无关地点的底图版本',async t=>{
  const {parent}=await scriptFixture(t);
  const plan={characters:[{id:'mike',fixed_appearance:'红色外套',side_and_back_details:'黑帽'}],props:[]};
  await serve(parent,async request=>{
    const start=await request('scripts/open',{session_id:sid});
    const {characters,locations}=start.revisions[0].master;
    characters[0].appearance='红色外套';
    locations[1].name='篮球场';
    await request('scripts/publish',{session_id:sid,operation:'edit',base_id:start.base_id,request_id:'art-and-place',
      patch:{characters,locations}});
    const atlas=await request('node/atlas',{session_id:sid});
    assert.equal(atlas.invalidated,false);
    assert.ok(atlas.atlas_stage.all_ready);
    assert.equal(atlas.atlas_stage.view_versions[0].revision_id,start.atlas_stage.view_versions[0].revision_id);
    const model_config={api_key:'test',model:'offline',api_url:'https://example.invalid/v1/chat/completions',
      image_api_key:'test',image_model:'doubao-seedream-5-0-lite-260128',image_api_url:'https://example.invalid/v1/images/generations'};
    const {result}=await submit(request,'art',{model_config,request_id:'fill-mike'});
    assert.equal(result.summary.total_api_calls,1);
    assert.equal(result.all_ready,true);
    assert.equal(result.characters.find(c=>c.id==='john').revision_id,start.art_stage.characters[1].revision_id);
    assert.equal(result.props[0].revision_id,start.art_stage.props[0].revision_id);
    assert.equal(result.characters.find(c=>c.id==='mike').fixed_appearance,'红色外套');
  },{TEST_ART_PLAN:JSON.stringify(plan)});
});

test('Script V2 首次生成可独立编辑，旧工作台快照按 HEAD 恢复，剧本重跑失败不清空',async t=>{
  const {ws,root,parent}=await scriptFixture(t);
  const {script_input}=await (await import('./demo-fixture.mjs')).demoOutline();
  const start=openScript(ws);
  await writeFile(join(root,'workspace_state.json'),JSON.stringify(ws));
  const command={operation:'edit',scene_id:'scene_001',base_id:start.base_id,request_id:'before-crash',
    patch:{script:ws.script_stage.script.scene_001.script.replace('Ready?','OK?')}};
  changeScript(ws,command,false);
  await serve(parent,async request=>{
    const before=await request('session/state?session_id='+sid);
    assert.equal(before.script_stage.version,2);
    assert.equal(before.action_stage.action_inputs[0].lines[0].line,'OK?');
    const job=await request('node/script',{session_id:sid,script_input,request_id:'failure',
      model_config:{api_key:'test',api_url:'https://example.invalid/v1/chat/completions',model:'offline'}});
    let done;
    for(let i=0;i<200;i++){
      await pause(30);
      done=await request('node/status?session_id='+sid+'&job_id='+job.job_id);
      if(done.status!=='running') break;
    }
    assert.equal(done.status,'failed');
    const after=await request('session/state?session_id='+sid);
    assert.equal(after.script_stage.revision_id,before.script_stage.revision_id);
    assert.equal(after.storyboard_stage.revision_id,before.storyboard_stage.revision_id);
    assert.deepEqual(after.keyframe_stage.results,before.keyframe_stage.results);
  });
  const clean=await fixture(t);
  const initial={session_id:sid,run_dir:clean.root};
  const result=rebuildScript({node_id:'script_node_v2'},start.revisions[0].master);
  finishScript(initial,result,'first');
  const {base_id}=scriptHistory(initial);
  changeScript(initial,{...command,base_id},false);
  assert.equal(initial.script_stage.action_inputs[0].lines[0].line,'OK?');
  assert.equal(initial.action_stage,null);
});

import {openOutline,commitOutline,outlineHistory,restoreOutline,needsScript,recoverOutline} from './state/outlines.mjs';
import {createOutlineSession,stepOutlineTurn} from './pipeline.mjs';
import {turns,mock} from '../outline_node_v2/demo.mjs';

async function outlineFixture(t) {
  const f=await scriptFixture(t),{ws}=f;
  ws.session=createOutlineSession({session_id:sid});
  for(const input of [...turns,{confirm:true}]) ws.session=(await stepOutlineTurn(ws.session,input,mock)).session;
  Object.assign(ws.script_stage,{script_input:ws.session.last_result.script_input,direction_spec:ws.session.last_result.direction_spec});
  return f;
}

async function publishedProject(t) {
  const {ws,root,parent}=await outlineFixture(t);
  ws.turn_count=ws.session.turn_count;
  await writeFile(join(root,'session.json'),JSON.stringify(ws.session));
  await writeFile(join(root,'workspace_state.json'),JSON.stringify(ws));
  const outline=await serve(parent,async request=>{
    const opened=await request('outlines/open',{session_id:sid});
    await video(request,['A','B','C','D'],'acceptance-video');
    return opened.selected;
  });
  const db=new StateManager(root,sid);
  try {
    const nodes=db.all(`SELECT DISTINCT s.node_id FROM publication_members m
      JOIN artifact_slots s ON s.id=m.slot_id WHERE m.publication_id=? ORDER BY s.node_id`,db.head);
    assert.deepEqual(nodes.map(row=>row.node_id),['action_sequence','art_asset','camera_setup','keyframe',
      'outline','scene_atlas','script','seedance','storyboard']);
    return {root,parent,outline,head:db.head,selections:db.openSnapshot().selections,legacyWorkspace:ws};
  } finally {db.close();}
}

test('九节点联合验收：大纲变更后复制，原项目离线时恢复旧定稿和全部已发布视频', {timeout:90000},async t=>{
  const {root,parent,outline,selections}=await publishedProject(t);
  await serve(parent,async request=>{
    const body={session_id:sid,model_config:{api_key:'offline',model:'offline'}};
    const state=await request('session/state?session_id='+sid);
    const n=state.session.turn_count;
    await request('session/turn',{...body,turn_number:n+1,turn_input:{manual_outline_patch:{logline:'两人重新规划周末。'}}});
    await request('session/turn',{...body,turn_number:n+2,turn_input:{confirm:true}});
    const pending=await request('session/state?session_id='+sid);
    assert.equal(pending.script_pending,true);
    assert.equal(pending.seedance_stage,null);
    const dashboard=await request('session/dashboard?session_id='+sid);
    assert.equal(dashboard.nodes.length,9);
    assert.ok(dashboard.nodes.filter(n=>n.id!=='outline').every(n=>n.issues.some(i=>i.includes('大纲已变更'))));
  });
  const dest=join(parent,'copy');
  const clone=await copyProject(root,dest);
  await rename(root,join(parent,'original-offline'));
  const {session_id,run_dir}=clone;
  await serve(dest,async request=>{
    const cmd={session_id,base_id:clone.publication_id,request_id:'restore-all',revision_id:outline,operation:'restore'};
    assert.equal((await request('outlines/impact',cmd)).script,'keep');
    const saved=await request('outlines/publish',cmd);
    assert.notEqual(saved.publication_id,cmd.base_id);
    const db=new StateManager(run_dir,session_id);
    try {
      assert.equal(db.head,saved.publication_id);
      const {outline:newOutline,...after}=db.openSnapshot().selections;
      const {outline:oldOutline,...before}=selections;
      assert.notEqual(newOutline,oldOutline);
      assert.deepEqual(after,before);
    } finally {db.close();}
  },{FAIL_SUBMISSION:'1'});
  await serve(dest,async request=>{
    const state=await request('session/state?session_id='+session_id);
    assert.equal(state.session.session_id,session_id);
    assert.equal(state.seedance_stage.all_ready,true);
    assert.equal(state.seedance_stage.results.length,4);
    for(const shot of state.seedance_stage.results) {
      assert.ok((await realpath(shot.video.file_path)).startsWith(run_dir+sep));
      assert.deepEqual(await readFile(shot.video.file_path),clipBlue);
    }
  });
});

test('架构验收：批量视觉成果同次发布，候选处理失败和过期提交不会改动 HEAD',async t=>{
  const {root}=await fixture(t);
  const {demoModels,demoOutline}=await import('./demo-fixture.mjs');
  const {runDownstreamPipeline}=await import('./pipeline.mjs');
  const result=await runDownstreamPipeline(await demoOutline(),demoModels().models,
    {runDir:join(root,'staging','pipeline','test'),media:{enable_keyframe:true}});
  const {script,script_input,direction_spec,action_inputs,action_results,storyboard_inputs,storyboard_results}=result;
  const stages={
    script_stage:{node_id:'script_node_v2',script,script_input,direction_spec,action_inputs},
    action_stage:{node_id:'action_sequence_node_v3',action_inputs,action_results,all_ready:true},
    storyboard_stage:{node_id:'storyboard_node_v2',uses_atlas:true,storyboard_inputs,storyboard_results,
      all_ready:true,storyboard_sheet:result.base_storyboard_sheet},
    atlas_stage:result.atlas_stage,art_stage:result.art_result,
    camera_fallback_stage:{results:result.media_results.map(m=>m.camera_setup)},
    keyframe_stage:{camera_source:'camera_fallback',results:result.media_results.map(m=>m.keyframe)},
    seedance_stage:null,
  };
  const ws={session_id:sid,run_dir:root};
  const base=pipelineBase(ws);
  const head=publishPipeline(ws,structuredClone(stages),base,'all');
  assert.equal(ws.keyframe_stage.all_ready,true);
  const frame=ws.keyframe_stage.results[0];
  const db=new StateManager(root,sid);
  try {
    assert.equal(db.openSnapshot(head).parent_id,base);
    const deps=db.getRevision(frame.revision_id).dependencies;
    assert.ok(deps.some(d=>d.observed_revision===ws.camera_fallback_stage.results[0].revision_id));
    const invalid=structuredClone(stages);
    invalid.camera_fallback_stage.results[0].camera_base_image=join(root,'absent.png');
    assert.throws(()=>publishPipeline(ws,invalid,head,'invalid'),/ENOENT/);
    assert.throws(()=>publishPipeline(ws,stages,base,'late'),/已更新/);
    assert.equal(db.head,head);
    assert.equal(ws.keyframe_stage.results[0].revision_id,frame.revision_id);
  } finally {db.close();}
});

// 每项均使用全新的临时项目，不改动工作台中的项目。
const stateUrl='session/state?session_id='+sid;
async function checkRecovery({parent,root,head,selections}) {
  const state=await serve(parent,request=>request(stateUrl));
  const db=new StateManager(root,sid);
  try {assert.equal(db.head,head,'原发布应保持不变');} finally {db.close();}
  const actual=[!!state.script_stage?.revision_id,state.keyframe_stage?.results?.length??0,
    state.seedance_stage?.results?.length??0];
  assert.deepEqual(actual,[true,4,4],'应恢复原剧本版本、四张首帧、四个视频');
  const revisions=new Set(Object.values(selections));
  assert.ok(revisions.has(state.script_stage.revision_id));
  for(const result of [...state.keyframe_stage.results,...state.seedance_stage.results])
    assert.ok(revisions.has(result.revision_id));
  assert.equal(state.seedance_stage.all_ready,true);
  const copy=await copyProject(root,join(parent,'recovered-copy'));
  assert.equal(copy.publication_id,head);
  const snapshot=JSON.parse(await readFile(join(copy.run_dir,'workspace_state.json')));
  assert.equal(snapshot.script_stage.revision_id,state.script_stage.revision_id);
}
for(const name of ['session.json','workspace_state.json']) {
  test('架构验收：'+name+' 损坏后仍可从有效 HEAD 打开项目',async t=>{
    const project=await publishedProject(t);
    await writeFile(join(project.root,name),'{');
    await checkRecovery(project);
  });
}
test('架构验收：首次登记前的旧工作台快照不会遮蔽较新的 HEAD',async t=>{
  const project=await publishedProject(t);
  await writeFile(join(project.root,'workspace_state.json'),JSON.stringify(project.legacyWorkspace));
  await checkRecovery(project);
});
test('架构验收：批量重跑失败并重启后仍可使用原版本',async t=>{
  const project=await publishedProject(t);
  await serve(project.parent,async request=>{
    // 离线服务返回不符合剧本格式的响应。
    const job=await request('pipeline/start',{session_id:sid,request_id:'failed-rerun',restart:true,
      model_config:{api_key:'test',model:'offline',api_url:'https://example.invalid/v1/chat/completions'}});
    for(let i=0;i<200;i++) {
      const report=await request('pipeline/status?job_id='+job.job_id);
      if(report.status!=='running') {
        assert.equal(report.status,'failed');
        assert.equal(report.current_stage,'script');
        return;
      }
      await pause(40);
    }
    assert.fail('批量任务超时');
  });
  await checkRecovery(project);
});
test('架构验收：重启确认中断并关闭服务后可离线复制',async t=>{
  const {parent,root,head}=await publishedProject(t);
  const file=join(root,'workspace_state.json');
  const saved=JSON.parse(await readFile(file));
  saved.latest_job={node:'keyframe',job_id:'interrupted-frame',status:'running'};
  await writeFile(file,JSON.stringify(saved));
  const state=await serve(parent,request=>request(stateUrl));
  assert.equal(state.latest_job.status,'interrupted');
  const clone=await copyProject(root,join(parent,'copy'));
  assert.equal(clone.publication_id,head);
});
test('架构验收：视频时长覆盖能在发布快照中区分',async t=>{
  const {parent,root,head}=await publishedProject(t);
  const result=await serve(parent,request=>request('node/seedance/duration',
    {session_id:sid,shot_id:'B',duration_seconds:13}));
  assert.equal(result.durations.B,13);
  assert.equal(result.seedance_stage.results.find(r=>r.shot_id==='B').status,'stale');
  const db=new StateManager(root,sid);
  try {assert.notEqual(db.openSnapshot().overrides_sha,db.openSnapshot(head).overrides_sha);}
  finally {db.close();}
  await writeFile(join(root,'07_video_durations.json'),'{');
  await serve(parent,async request=>{
    const url='node/seedance/prompts?session_id='+sid;
    assert.equal((await request(url)).durations.B,13);
    const cmd={session_id:sid,base_id:result.publication_id,restore_id:head,request_id:'restore-settings'};
    const preview=await request('keyframes/impact',cmd);
    assert.deepEqual(preview.videos,[]);
    assert.equal((await request(url)).durations.B,13);
    const restored=await request('keyframes/publish',cmd);
    assert.equal(restored.seedance_stage.all_ready,true);
    assert.deepEqual((await request(url)).durations,{});
  });
  const state=await serve(parent,request=>request(stateUrl));
  assert.equal(state.seedance_stage.all_ready,true);
});

test('架构验收：同时保存提示词、转场、模式和时长，复制后沿用同一组设置',async t=>{
  const {parent,root}=await publishedProject(t);
  await serve(parent,async request=>{
    await request(stateUrl);
    const body={session_id:sid,shot_id:'B'};
    await Promise.all([
      request('node/seedance/prompt',{...body,prompt:'举起手中的课本'}),
      request('node/seedance/mode',{...body,mode:'cut'}),
      request('node/seedance/duration',{...body,duration_seconds:12}),
      request('node/storyboard/transition',{...body,shot_id:'A',transition:'cut'}),
    ]);
  });
  const dest=join(parent,'settings-copy');
  const copy=await copyProject(root,dest);
  const db=new StateManager(copy.run_dir,copy.session_id);
  try {
    assert.deepEqual(db.readOverrides(),{prompts:{B:'举起手中的课本'},modes:{B:'cut'},
      durations:{B:12},transitions:{A:'cut'}});
  } finally {db.close();}
  await serve(dest,async request=>{
    const state=await request('session/state?session_id='+copy.session_id);
    assert.equal(state.storyboard_stage.storyboard_sheet.shots[0].transition_to_next,'cut');
    const saved=await request('node/seedance/prompts?session_id='+copy.session_id);
    assert.equal(saved.prompts.B,'举起手中的课本');
    assert.equal(saved.modes.B,'cut');
    assert.equal(saved.durations.B,12);
  });
});

test('Outline 多轮修改、确认、输入匹配、回滚和跨版本剧本复用',async t=>{
  const {ws}=await outlineFixture(t);
  const first=openOutline(ws),script=ws.script_stage.revision_id,frame=ws.keyframe_stage.results[0].revision_id;
  const turn=async input=>commitOutline(ws,(await stepOutlineTurn(ws.session,input,mock)).session);
  await turn({manual_outline_patch:{title:'新标题'}});
  assert.equal(ws.session.stage,'ready_to_confirm');
  assert.equal((await turn({confirm:true})).script,'keep');
  assert.equal(ws.script_stage.revision_id,script);
  assert.equal(ws.keyframe_stage.results[0].revision_id,frame);
  await turn({manual_outline_patch:{logline:'两人一起讨论新计划。'}});
  assert.equal((await turn({confirm:true})).script,'regenerate');
  assert.ok(needsScript(ws));
  const command={operation:'restore',base_id:outlineHistory(ws).base_id,revision_id:first.selected,request_id:'back'};
  assert.equal(restoreOutline(ws,command,true).script,'keep');
  assert.ok(needsScript(ws));
  const result=restoreOutline(ws,command,false);
  assert.equal(restoreOutline(ws,command,false).publication_id,result.publication_id);
  assert.throws(()=>restoreOutline(ws,{...command,request_id:'other'},false),/刷新/);
  assert.equal(needsScript(ws),false);
  assert.equal(recoverOutline(ws).turn_count,10);
  assert.equal(outlineHistory(ws).revisions.length,6);
  await turn({manual_outline_patch:{logline:'重新讨论。'}});
  await turn({confirm:true});
  finishScript(ws,{...ws.script_stage,script_input:ws.session.last_result.script_input},'regen');
  assert.equal(needsScript(ws),false);
  assert.equal(restoreOutline(ws,{...command,base_id:outlineHistory(ws).base_id,request_id:'again'},false).script,'restore');
  assert.equal(needsScript(ws),false);
  await turn({manual_outline_patch:{camera_feel:{label:'电影感'}}});
  assert.equal((await turn({confirm:true})).script,'direction');
  assert.equal(ws.script_stage.direction_spec.camera_feel.label,'电影感');
  assert.equal(ws.storyboard_stage.all_ready,false);
});

test('Outline 工作台定稿后再修改、重启、预览、恢复与重试',async t=>{
  const {ws,parent,root}=await outlineFixture(t);
  ws.turn_count=ws.session.turn_count;
  await writeFile(join(root,'session.json'),JSON.stringify(ws.session));
  await writeFile(join(root,'workspace_state.json'),JSON.stringify(ws));
  const body={session_id:sid,model_config:{api_key:'offline',model:'offline'}};
  let first,waiting;
  await serve(parent,async request=>{
    first=await request('outlines/open',body);
    const draft=await request('session/turn',{...body,turn_number:6,turn_input:{manual_outline_patch:{logline:'新故事。'}}});
    waiting=draft.outline_graph;
    assert.ok(waiting.interrupt_id);
    assert.equal(waiting.next_turn,7);
  });
  await serve(parent,async request=>{
    assert.deepEqual((await request('session/state?session_id='+sid)).outline_graph,waiting);
    const confirm={...body,turn_number:7,turn_input:{confirm:true}};
    const accepted=await request('session/turn',confirm);
    assert.equal(accepted.outline_graph.thread_id,waiting.thread_id);
    assert.equal(accepted.outline_graph.status,'confirmed');
    assert.equal((await request('session/turn',confirm)).session.turn_count,7);
    assert.equal((await request('session/turn',{...confirm,turn_number:8})).session.turn_count,7);
    const pending=await request('session/state?session_id='+sid);
    assert.ok(pending.script_pending);
    assert.equal(pending.script_stage,null);
  });
  await serve(parent,async request=>{
    const history=await request('outlines/history?session_id='+sid);
    assert.equal(history.revisions.length,3);
    const cmd={session_id:sid,operation:'restore',revision_id:first.selected,base_id:history.base_id,request_id:'restore-outline'};
    assert.equal((await request('outlines/impact',cmd)).script,'keep');
    const result=await request('outlines/publish',cmd);
    assert.equal((await request('outlines/publish',cmd)).publication_id,result.publication_id);
    const restored=await request('session/state?session_id='+sid);
    assert.equal(restored.session.turn_count,8);
    assert.ok(restored.script_stage.revision_id);
    assert.ok(restored.keyframe_stage.results[0].revision_id);
  });
});

test('Outline 新项目首轮自动登记，重复提交与历史草稿分支',async t=>{
  const parent=await mkdtemp(join(tmpdir(),'outline-first-'));
  t.after(()=>rm(parent,{recursive:true,force:true}));
  const reply=mock.complete({input:{turn_number:1}});
  await serve(parent,async request=>{
    const model_config={api_key:'offline',model:'offline',api_url:'https://example.invalid/v1/chat/completions'};
    const body={session_id:sid,model_config,...turns[0]};
    await request('session/start',body);
    await request('session/start',body);
    const first=await request('outlines/history?session_id='+sid);
    assert.equal(first.revisions.length,1);
    const turn={session_id:sid,model_config,turn_number:2,turn_input:{manual_outline_patch:{title:'修订'}}};
    await request('session/turn',turn);
    await request('session/turn',{...turn,turn_input:{confirm:true}},409);
    const next=await request('outlines/history?session_id='+sid);
    const cmd={session_id:sid,operation:'restore',base_id:next.base_id,revision_id:first.selected,request_id:'draft'};
    await request('outlines/publish',cmd);
    const branch=await request('session/turn',{...turn,turn_number:4,turn_input:{manual_outline_patch:{title:'另一个标题'}}});
    assert.equal(branch.session.draft_outline.title,'另一个标题');
    assert.equal(branch.option_groups.length,2);
    assert.equal((await request('outlines/history?session_id='+sid)).revisions.length,4);
  },{TEST_ART_PLAN:JSON.stringify(reply)});
});

test('断点续跑：Seedance 已受理时强制结束进程，恢复只轮询一次原任务',async t=>{
  const {root,parent}=await fixture(t);
  const TASK_LOG=join(parent,'video.log');
  const args={session_id:sid,shot_ids:['B']};
  await serve(parent,async request=>{
    const review=await request('node/seedance',{...args,dry_run:true});
    await request('node/seedance',{...args,approved_review_id:review.review_id,request_id:'before-crash'});
    for(let i=0;i<100;i++) {
      if((await readFile(TASK_LOG,'utf8').catch(()=>'')).includes('GET ')) return;
      await pause(30);
    }
    assert.fail('未开始轮询');
  },{TASK_LOG,HOLD_POLL:'1'});
  await serve(parent,async request=>{
    const {tasks}=await request('seedance/tasks?session_id='+sid);
    assert.equal(tasks.length,1);
    assert.equal(tasks[0].status,'submitted');
    const snapshot=await request('session/dashboard?session_id='+sid);
    assert.equal(snapshot.requests[0].remote_id,tasks[0].remote_id);
    assert.equal(snapshot.requests[0].matches_input,true);
    assert.equal(snapshot.tasks[0].blocked,undefined);
    const result=await video(request,['B'],'after-crash');
    assert.equal(result.results.find(r=>r.shot_id==='B').task_id,tasks[0].remote_id);
    assert.deepEqual((await request('seedance/tasks?session_id='+sid)).tasks,[]);
  },{TASK_LOG});
  const log=await readFile(TASK_LOG,'utf8');
  assert.equal(log.match(/POST /g)?.length,1);
  assert.equal(log.match(/GET /g)?.length,2);
  const db=new StateManager(root,sid);
  try {assert.equal(db.one('SELECT status FROM external_tasks').status,'published');} finally {db.close();}
});

test('断点续跑：提交回执丢失后换请求 ID 也不会重发，人工绑定后只续查',async t=>{
  const {parent}=await fixture(t);
  const TASK_LOG=join(parent,'video.log');
  async function attempt(request,key) {
    const args={session_id:sid,shot_ids:['B']};
    const review=await request('node/seedance',{...args,dry_run:true});
    const job=await request('node/seedance',{...args,approved_review_id:review.review_id,request_id:key});
    for(let i=0;i<120;i++) {
      const result=await request('node/status?session_id='+sid+'&job_id='+job.job_id);
      if(result.status!=='running') return result;
      await pause(30);
    }
    assert.fail('超时');
  }
  let interrupt_id;
  await serve(parent,async request=>{
    const lost=await attempt(request,'lost');
    assert.equal(lost.status,'failed');
    assert.equal(lost.events.find(e=>e.type==='graph_step').status,'needs_input');
    assert.equal(lost.waiting.items[0].kind,'verify_receipt');
    interrupt_id=lost.waiting.items[0].interrupt_id;
    assert.ok(interrupt_id);
  },{TASK_LOG,DROP_RECEIPT:'1'});
  await serve(parent,async request=>{
    const blocked=await attempt(request,'different-id');
    assert.equal(blocked.status,'failed');
    assert.equal(blocked.errors[0].code,'SUBMISSION_UNKNOWN');
    assert.equal(blocked.waiting.items[0].interrupt_id,interrupt_id);
    const preview=await request('node/seedance',{session_id:sid,shot_ids:['B'],dry_run:true});
    assert.equal(preview.shots[0].recovery.interrupt_id,interrupt_id);
    assert.match(blocked.error,/重复付费/);
    const {tasks:[task]}=await request('seedance/tasks?session_id='+sid);
    assert.equal(task.status,'unknown');
    const snapshot=await request('session/dashboard?session_id='+sid);
    assert.equal(snapshot.requests[0].id,task.id);
    assert.match(snapshot.tasks[0].blocked,/核对/);
    const cmd={session_id:sid,id:task.id,shot_id:'B',operation:'attach',remote_id:'found-22'};
    await request('seedance/resolve',cmd,409);
    await request('seedance/resolve',{...cmd,remote_id:'',confirmed:true,interrupt_id},409);
    await request('seedance/resolve',{...cmd,confirmed:true,interrupt_id:'expired'},409);
    await request('seedance/resolve',{...cmd,confirmed:true,interrupt_id});
    await request('seedance/resolve',{...cmd,confirmed:true,interrupt_id},409);
    assert.equal((await attempt(request,'recover')).status,'completed');
  },{TASK_LOG});
  const log=await readFile(TASK_LOG,'utf8');
  assert.equal(log.match(/POST /g)?.length,1);
  assert.match(log,/GET .*found-22/);
});

test('断点续跑：两镜并行提交，首镜已发布时中断，整批重试只查未完成镜头',async t=>{
  const {root,parent}=await fixture(t);
  const TASK_LOG=join(parent,'video.log');
  const args={session_id:sid,shot_ids:['A','B']};
  await serve(parent,async request=>{
    const review=await request('node/seedance',{...args,dry_run:true});
    await request('node/seedance',{...args,approved_review_id:review.review_id,request_id:'batch'});
    const db=new StateManager(root,sid);
    try {
      for(let i=0;i<200;i++) {
        const rows=db.all('SELECT status FROM external_tasks ORDER BY status');
        if(rows.map(r=>r.status).join(',')==='published,submitted') return;
        await pause(30);
      }
      assert.fail('第一镜未发布');
    } finally {db.close();}
  },{TASK_LOG,HOLD_SECOND:'1'});
  await serve(parent,async request=>{
    const review=await request('node/seedance',{...args,dry_run:true});
    assert.equal(review.shots.filter(s=>s.recovery?.remote_id).length,1);
    const result=await video(request,args.shot_ids,'resume-batch');
    assert.equal(result.results.filter(r=>args.shot_ids.includes(r.shot_id) && r.status==='succeeded').length,2);
    assert.deepEqual((await request('seedance/tasks?session_id='+sid)).tasks,[]);
  },{TASK_LOG});
  const log=await readFile(TASK_LOG,'utf8');
  assert.equal(log.match(/POST /g)?.length,2,log);
  assert.equal(log.match(/GET .*?-1/g)?.length,1,log);
});

test('状态管理：九节点只读快照按镜头标明失效字段，恢复后清除提示',async t=>{
  const {parent,head,root,selections}=await publishedProject(t);
  const url='session/dashboard?session_id='+sid;
  const clips=s=>s.nodes.find(n=>n.id==='seedance').items;
  await serve(parent,async request=>{
    const first=await request(url);
    assert.equal(first.head,head);
    assert.equal(first.nodes.length,9);
    assert.ok(first.nodes.every(n=>n.items.length>0));
    assert.deepEqual(Object.fromEntries(first.nodes.flatMap(n=>n.items.map(i=>[i.slot_id,i.revision_id]))),selections);
    assert.ok(!JSON.stringify(first).includes(root));
    assert.ok(!JSON.stringify(first).includes('offline-video-key'));
    const changed=await request('node/seedance/duration',{session_id:sid,shot_id:'B',duration_seconds:13});
    const current=await request(url);
    assert.equal(current.head,changed.publication_id);
    const [invalid]=clips(current).filter(i=>i.issue);
    assert.deepEqual(invalid.entities,['B']);
    assert.match(invalid.issue,/时长/);
    // 自动提示词也包含执行时长，因此两项最终输入同时变化。
    assert.deepEqual(invalid.dependencies.filter(d=>d.changed).map(d=>d.selector).sort(),['duration','prompt']);
    assert.equal(clips(current).filter(i=>i.issue).length,1);
    const input=invalid.dependencies.find(d=>d.selector==='first_frame');
    assert.ok(input.active);
    assert.equal(input.observed_revision,selections[input.source_key]);
    const cmd={session_id:sid,base_id:current.head,restore_id:head,request_id:'dashboard-restore'};
    await request('keyframes/publish',cmd);
    const restored=await request(url);
    assert.ok(clips(restored).every(i=>!i.issue && !i.dependencies.some(d=>d.changed)));
    assert.deepEqual(clips(restored).map(i=>i.revision_id),clips(first).map(i=>i.revision_id));
  });
});

test('视频审核跨进程等待，取消、退回、过期和重复批准均不会重复付费',async t=>{
  const {parent}=await fixture(t);
  const TASK_LOG=join(parent,'review.log');
  const args={session_id:sid,shot_ids:['B']};
  const preview=request=>request('node/seedance',{...args,dry_run:true});
  const approve=(request,review_id,request_id,status)=>request('node/seedance',
    {...args,approved_review_id:review_id,request_id},status);
  let saved;
  await serve(parent,async request=>{
    for(const decision of ['cancel','revise']){
      const {review_id}=await preview(request);
      const closed=await request('seedance/review',{session_id:sid,review_id,decision});
      assert.equal(closed.decision,decision);
      await approve(request,review_id,'closed-'+decision,409);
    }
    const stale=await preview(request);
    await request('node/seedance/duration',{session_id:sid,shot_id:'B',duration_seconds:13});
    await approve(request,stale.review_id,'stale',409);
    saved=await preview(request);
    assert.notEqual(saved.review_id,stale.review_id);
    assert.equal((await request('session/state?session_id='+sid)).pending_review.review_id,saved.review_id);
  },{TASK_LOG});
  await serve(parent,async request=>{
    const ws=await request('session/state?session_id='+sid);
    assert.deepEqual(ws.pending_review,saved.review);
    const current=await request('node/seedance',{...args,dry_run:true,resume_review_id:saved.review_id});
    assert.equal(current.review.interrupt_id,saved.review.interrupt_id);
    assert.equal(await readFile(TASK_LOG,'utf8').catch(()=>''),'');
    const job=await submit(request,'seedance',{...args,request_id:'approved',approved_review_id:saved.review_id});
    assert.equal(job.review_thread,saved.review.thread_id);
    assert.equal((await approve(request,saved.review_id,'approved')).job_id,job.job_id);
    await approve(request,saved.review_id,'duplicate',409);
    assert.equal((await request('session/state?session_id='+sid)).pending_review,undefined);
  },{TASK_LOG});
  assert.equal((await readFile(TASK_LOG,'utf8')).match(/POST /g)?.length,1);
});

test('增量计划只读，B 时长变化只审核 B，旧计划失效，回滚零提交',async t=>{
  const {parent,head}=await publishedProject(t);
  const TASK_LOG=join(parent,'incremental.log');
  await serve(parent,async request=>{
    const input={session_id:sid,include_visual:true};
    const preview=()=>request('pipeline/plan',input);
    const execute=(p,status=200)=>request('pipeline/start',{...input,mode:'continue',turn_number:p.turn_number,
      plan_id:p.plan_id,base_id:p.base_id,request_id:'apply-'+p.plan_id},status);
    const original=await preview();
    assert.equal(original.base_id,head);
    assert.deepEqual(await preview(),original);
    assert.deepEqual(original.items.filter(row=>row.decision!=='reuse'),[]);
    const change=await request('node/seedance/duration',{session_id:sid,shot_id:'B',duration_seconds:13});
    await execute(original,409);
    const p=await preview();
    assert.deepEqual(p.review_shot_ids,['B']);
    assert.deepEqual(p.items.filter(i=>i.decision!=='reuse').map(i=>[i.node,i.shot_id,i.fields]),[['seedance','B',['duration','prompt']]]);
    const start=await execute(p);
    let job;
    for(let i=0;i<100;i++){
      await pause(40);
      job=await request('pipeline/status?session_id='+sid+'&job_id='+start.job_id);
      if(job.status!=='running')break;
    }
    assert.equal(job.status,'completed',job.error);
    assert.deepEqual(job.result.review_shot_ids,['B']);
    assert.equal(job.remaining_plan.base_id,change.publication_id);
    assert.ok(!job.events.some(e=>e.type==='stage_start'));
    await request('keyframes/publish',{session_id:sid,base_id:change.publication_id,restore_id:head,request_id:'restore-settings'});
    assert.deepEqual((await preview()).items.filter(row=>row.decision!=='reuse'),[]);
    assert.equal(await readFile(TASK_LOG,'utf8').catch(()=>''),'');
  },{TASK_LOG});
});

test('增量计划按实际视频尾帧传播，切镜不牵连 A，资源丢失时禁止复用',async t=>{
  const {parent,root}=await publishedProject(t);
  const ws={session_id:sid,...JSON.parse(await readFile(join(root,'workspace_state.json')))};
  generate(ws,'red-candidate');
  const [redFrame]=frameHistory(ws,'B').revisions;
  await serve(parent,async request=>{
    const preview=()=>request('pipeline/plan',{session_id:sid});
    const mode=value=>request('node/seedance/mode',{session_id:sid,shot_id:'A',mode:value});
    await mode('continuous');
    const before=await video(request,['A'],'continuous-a');
    assert.deepEqual((await preview()).review_shot_ids,[]);
    await request('keyframes/publish',{session_id:sid,shot_id:'B',base_id:before.publication_id,
      revision_id:redFrame.id,request_id:'pick-red'});
    const changed=await preview();
    assert.deepEqual(changed.review_shot_ids,['A','B']);
    const a=changed.items.find(i=>i.node==='seedance' && i.shot_id==='A');
    assert.equal(a.tail_shot_id,'B');
    assert.deepEqual(a.fields,['last_frame']);
    await mode('cut');
    const cut=await preview();
    assert.deepEqual(cut.review_shot_ids,['B']);
    assert.equal(cut.items.find(i=>i.node==='seedance' && i.shot_id==='A').decision,'reuse');
    const path=before.results.find(i=>i.shot_id==='D').video.file_path;
    await rename(path,path+'.offline');
    const missing=await preview();
    assert.ok(missing.review_shot_ids.includes('D'));
    assert.match(missing.items.find(i=>i.node==='seedance' && i.shot_id==='D').reason,/缺失/);
    assert.equal(missing.base_id,cut.base_id);
  },{TEST_TASK_PREFIX:'second-'});
});

test('增量执行基准跟随自身发布，其他写入即使基于最新版本也会中断旧任务',async t=>{
  const {root}=await fixture(t);
  const db=new StateManager(root,sid);
  try {
    const publish=requestId=>db.publish({requestId,baseId:db.head});
    let resume;
    const barrier=new Promise(resolve=>{resume=resolve;});
    const running=withPublicationBase(root,db.head,async()=>{
      publish('first');
      publish('second');
      await barrier;
      assert.throws(()=>publish('unexpected'),/重新预览/);
    });
    const external=publish('other');
    resume();
    await running;
    assert.equal(db.head,external.publicationId);
  } finally {db.close();}
});

test('增量恢复匹配的已发布视频，预览保留 HEAD，确认后零提交',async t=>{
  const {parent,root,selections}=await publishedProject(t);
  const TASK_LOG=join(parent,'reuse.log');
  const slot=Object.keys(selections).find(key=>key.startsWith('seedance/') && key.endsWith('/B'));
  const db=new StateManager(root,sid);
  try {
    const {publicationId}=db.publish({baseId:db.head,changes:{[slot]:null},requestId:'clear-b'});
    await serve(parent,async request=>{
      const p=await request('pipeline/plan',{session_id:sid});
      assert.equal(p.history_count,1);
      assert.equal(p.items.find(i=>i.historical)?.revision_id,selections[slot]);
      assert.equal(p.estimate.generation_calls,0);
      assert.equal(p.estimate.video_submissions,0);
      assert.equal(db.head,publicationId);
      assert.equal(db.openSnapshot().selections[slot],undefined);
      const start=await request('pipeline/start',{session_id:sid,include_visual:true,turn_number:p.turn_number,
        plan_id:p.plan_id,base_id:p.base_id,mode:'continue',request_id:'reuse-b'});
      let job;
      for(let i=0;i<100;i++){
        await pause(40);
        job=await request('pipeline/status?session_id='+sid+'&job_id='+start.job_id);
        if(job.status!=='running')break;
      }
      assert.equal(job.status,'completed',job.error);
      assert.equal(job.remaining_plan.history_count,0);
      assert.deepEqual(job.result.review_shot_ids,[]);
      assert.deepEqual(db.openSnapshot().selections,selections);
      assert.equal(await readFile(TASK_LOG,'utf8').catch(()=>''),'');
    },{TASK_LOG});
  } finally {db.close();}
});

test('增量复核按内容比较，首帧版本变化但像素文件相同时保留视频',async t=>{
  const {parent,root,selections}=await publishedProject(t);
  const ws={session_id:sid,...JSON.parse(await readFile(join(root,'workspace_state.json')))};
  const prepared=prepareFrames(ws);
  const shot={shot_id:'B',status:'succeeded',...frameFields(join(root,'base.png'))};
  const frame=finishFrames(ws,prepared,{...ws.keyframe_stage,shot_attempts:[shot]},{requestId:'same-b'});
  const old=node=>Object.entries(selections).find(([key])=>key.startsWith(node+'/') && key.endsWith('/B'))[1];
  assert.notEqual(frame.results.find(f=>f.shot_id==='B').revision_id,old('keyframe'));
  await serve(parent,async request=>{
    const plan=await request('pipeline/plan',{session_id:sid});
    assert.deepEqual(plan.items.filter(i=>i.decision!=='reuse'),[]);
    assert.equal(plan.items.find(i=>i.node==='seedance' && i.shot_id==='B').revision_id,old('seedance'));
  });
});

test('三个入口共用四镜增量计划，批量和 CLI 无密钥复用，保留视频与发布版本',async t=>{
  const {root,parent,head}=await publishedProject(t);
  const TASK_LOG=join(parent,'batch-increment.log');
  const cli=(...args)=>execFileSync(process.execPath,['cli.mjs','--project',root,...args],{
    cwd:import.meta.dirname,encoding:'utf8',env:{...process.env,WORKFLOW_ENABLE_MEDIA:'1',SEEDANCE_PROTOCOL:'newapi_video',
      SEEDANCE_TRANSCODE_DELIVERY:'false',AGENT_NODE_LOG_DISABLE:'1',LANGSMITH_TRACING:'false',LANGCHAIN_TRACING_V2:'false'}});
  await serve(parent,async request=>{
    const body={session_id:sid,include_visual:true,mode:'batch'};
    const old=await request('pipeline/plan',body);
    assert.equal(old.base_id,head);
    const edited=await request('node/seedance/duration',{session_id:sid,shot_id:'B',duration_seconds:13});
    await request('pipeline/start',{...body,request_id:'old',plan_id:old.plan_id},409);
    const web=await request('pipeline/plan',{session_id:sid,include_visual:true});
    const batch=await request('pipeline/plan',body);
    const local=JSON.parse(cli('--plan'));
    assert.deepEqual(batch,web);
    assert.deepEqual(local,web);
    assert.deepEqual(batch.review_shot_ids,['B']);
    const start=await request('pipeline/start',{...body,plan_id:local.plan_id,request_id:'reuse'});
    let job;
    for(let i=0;i<100;i++){
      await pause(40);
      job=await request('pipeline/status?session_id='+sid+'&job_id='+start.job_id);
      if(job.status!=='running')break;
    }
    assert.equal(job.status,'completed',job.error);
    assert.deepEqual(job.result.review_shot_ids,['B']);
    assert.equal(job.result.publication_id,edited.publication_id);
    assert.equal(job.result.media_results.length,4);
    assert.deepEqual(job.remaining_plan,web);
    assert.match(cli('--plan-id',batch.plan_id),/等待视频审核：B（未提交视频）/);
    assert.deepEqual(JSON.parse(cli('--plan')),web);
    assert.equal(await readFile(TASK_LOG,'utf8').catch(()=>''),'');
  },{TASK_LOG});
});

test('增量依赖只复核改配图集的地点，保留其他场次和逐镜版本',async t=>{
  const {projectPlan}=await import('./incremental-plan.mjs');
  const {loadVideoOptions}=await import('./seedance-plan.mjs');
  const {ws,root}=await outlineFixture(t);
  ws.storyboard_stage.uses_atlas=true;
  openScript(ws);
  const matched=ws.atlas_stage.matched.find(m=>m.location_id==='room');
  const alternate=matched.candidates.find(id=>id!==matched.atlas_id);
  assert.ok(alternate);
  const atlas_by_location={room:alternate};
  const settings={visual:true,transitions:{},video:await loadVideoOptions(root),options:{scene_atlas:{atlas_by_location}}};
  const before=projectPlan(ws,settings);
  assert.deepEqual(before.items.find(i=>i.node==='atlas').location_ids,['room']);
  assert.deepEqual(before.items.filter(i=>i.node==='storyboard').map(i=>i.decision),['recheck','reuse']);
  assert.deepEqual(before.items.filter(i=>i.node==='camera' && i.decision==='recheck').map(i=>i.shot_id),['A','B']);
  const ids=ws.storyboard_stage.shot_versions;
  const versions=ws.atlas_stage.view_versions.filter(v=>v.location_id==='field').map(v=>v.revision_id);
  const replacement=await matchSceneAtlas({sceneInput:ws.script_stage.packages.scene_input},
    {style:'auto',runDir:root,atlasByLocation:atlas_by_location});
  finishAtlas(ws,replacement,{},['room']);
  assert.deepEqual(ws.atlas_stage.view_versions.filter(v=>v.location_id==='field').map(v=>v.revision_id),versions);
  assert.equal(ws.storyboard_stage.shot_versions.D.revision_id,ids.D.revision_id);
  const after=projectPlan(ws,settings);
  assert.equal(after.items.find(i=>i.node==='atlas').decision,'reuse');
  assert.deepEqual(after.items.filter(i=>i.node==='storyboard').map(i=>i.decision),['run','reuse']);
});


function clipDecision({review},ids,request_id,changes={}) {
  return {session_id:sid,request_id,review_id:review.review_id,interrupt_id:review.interrupt_id,
    decision:'approve',clips:ids.map(shot_id=>({shot_id,revision_id:review.items.find(c=>c.shot_id===shot_id)?.revision_id})),
    ...changes};
}

test('成片交付按全部分镜检查，缺一镜仅预览，补齐并审核才导出，旧链接与损坏缓存失效',async t=>{
  const {parent,root,ws}=await fixture(t);
  ws.seedance_stage=null;
  prepareFrames(ws);
  await writeFile(join(root,'workspace_state.json'),JSON.stringify(ws));
  const TASK_LOG=join(parent,'delivery-requests.log');
  await serve(parent,async(request,media)=>{
    const cut=(mode,delivery_id,status)=>request('node/cut',{session_id:sid,mode,delivery_id},status);
    const empty=await cut('preview');
    assert.equal(empty.status,'blocked');
    assert.equal(empty.file_path,undefined);
    assert.deepEqual(empty.missing_shot_ids,['A','B','C','D']);
    await cut('unknown',undefined,400);
    const shot_ids=['D','A','C'];
    const preview=await request('node/seedance',{session_id:sid,shot_ids,dry_run:true});
    const job=await submit(request,'seedance',{request_id:'three',shot_ids,approved_review_id:preview.review_id});
    assert.equal(job.result.all_ready,false);
    assert.equal(job.delivery.status,'partial');
    assert.equal(job.delivery.review.status,'waiting');
    assert.deepEqual(job.delivery.review.pending_shot_ids,['A','C','D']);
    assert.ok(job.delivery.review.interrupt_id);
    assert.deepEqual(job.delivery.missing_shot_ids,['B']);
    assert.equal(job.events.filter(e=>e.type==='delivery_check').length,1);
    const partial=await cut('preview');
    assert.equal(partial.review.interrupt_id,job.delivery.review.interrupt_id);
    assert.equal(partial.engine,'langgraph');
    assert.deepEqual(partial.shot_ids,['A','C','D']);
    assert.equal(partial.issues[0].index,2);
    assert.match(partial.file_path,/preview-/);
    const rejected=await cut('export',partial.delivery_id,409);
    assert.deepEqual(rejected.delivery.missing_shot_ids,['B']);
    assert.equal(rejected.file_path,undefined);
    const before=await readFile(TASK_LOG,'utf8');
    const watched=await media(partial.file_path);
    assert.equal(watched.status,206);
    assert.equal((await watched.arrayBuffer()).byteLength,16);
    assert.equal(await readFile(TASK_LOG,'utf8'),before);
    const approved=await request('node/cut/review',clipDecision(partial,['A','C','D'],'approve-partial'));
    assert.equal(approved.exportable,false);
    await cut('export',partial.delivery_id,409);
    await video(request,['B'],'fill-b');
    const paid=await readFile(TASK_LOG,'utf8');
    await cut('export',partial.delivery_id,409);
    const check=await cut('check');
    assert.equal(check.complete,true);
    assert.equal(check.exportable,false);
    assert.equal(check.status,'pending_review');
    assert.deepEqual(check.review.pending_shot_ids,['B']);
    assert.deepEqual(check.review.approved_shot_ids,['A','C','D']);
    await cut('export',check.delivery_id,409);
    const ready=await request('node/cut/review',clipDecision(check,['B'],'approve-b'));
    assert.equal(ready.exportable,true);
    assert.equal(ready.review.status,'approved');
    assert.equal(ready.review.interrupt_id,undefined);
    assert.equal(check.file_path,undefined);
    const [a,b]=await Promise.all([cut('export',check.delivery_id),cut('export',check.delivery_id)]);
    assert.equal(a.status,'delivered');
    assert.deepEqual(a.shot_ids,['A','B','C','D']);
    assert.equal(a.file_path,b.file_path);
    const manifest=JSON.parse(await readFile(a.file_path.replace(/mp4$/,'json')));
    assert.deepEqual(manifest.clips.map(c=>c.shot_id),a.shot_ids);
    assert.ok(manifest.clips.every(c=>c.revision_id && c.video_sha && c.input_fingerprint));
    assert.equal(manifest.approval_id,ready.approval_id);
    assert.ok(manifest.review.items.every(c=>c.status==='approved' && c.reviewed_at));
    assert.equal((await media(a.file_path)).status,206);
    await writeFile(a.file_path,'damaged');
    assert.equal((await media(a.file_path)).status,409);
    assert.equal((await cut('export')).file_path,a.file_path);
    assert.equal((await media(a.file_path)).status,206);
    await request('node/seedance/duration',{session_id:sid,shot_id:'B',duration_seconds:13});
    const edited=await cut('preview');
    assert.deepEqual(edited.stale_shot_ids,['B']);
    assert.deepEqual(edited.shot_ids,['A','C','D']);
    await cut('export',undefined,409);
    assert.equal((await media(a.file_path)).status,409);
    assert.equal(await readFile(TASK_LOG,'utf8'),paid);
  },{TASK_LOG});
});

test('成片交付绑定已采用的视频版本和顺序，恢复原选择后可以复用原成片',async t=>{
  const {parent,head}=await publishedProject(t);
  let first;
  await serve(parent,async(request,media)=>{
    const cut=(mode,delivery_id,status)=>request('node/cut',{session_id:sid,mode,delivery_id},status);
    const waiting=await cut('check');
    await request('node/cut/review',clipDecision(waiting,waiting.shot_ids,'approve-current'));
    first=await cut('export');
    assert.equal(first.base_id,head);
    const a=await request('videos/history?session_id='+sid+'&shot_id=A');
    assert.equal(a.base_id,head);
    const updated=await video(request,['A'],'new-a');
    const check=await cut('check');
    assert.equal(check.complete,true);
    assert.equal(check.exportable,false);
    assert.deepEqual(check.review.pending_shot_ids,['A']);
    assert.deepEqual(check.review.approved_shot_ids,['B','C','D']);
    assert.notEqual(check.delivery_id,first.delivery_id);
    assert.equal((await media(first.file_path)).status,409);
    await cut('export',first.delivery_id,409);
    const back=await request('videos/publish',{session_id:sid,base_id:updated.publication_id,shot_id:'A',
      revision_id:a.selected,request_id:'restore-a'});
    assert.equal((await cut('export')).file_path,first.file_path);
    const moved=await request('storyboards/publish',{session_id:sid,operation:'down',shot_id:'A',
      base_id:back.publication_id,request_id:'move-a'});
    const changed=await cut('check');
    assert.deepEqual(changed.expected_shot_ids,['B','A','C','D']);
    assert.notEqual(changed.delivery_id,first.delivery_id);
    assert.equal((await media(first.file_path)).status,409);
    await request('storyboards/publish',{session_id:sid,operation:'restore',restore_id:head,
      base_id:moved.publication_id,request_id:'restore-order'});
    assert.equal((await cut('check')).delivery_id,first.delivery_id);
  },{TEST_TASK_PREFIX:'replacement-'});
  await serve(parent,async(request,media)=>{
    assert.equal((await media(first.file_path)).status,206);
    assert.equal((await request('node/cut',{session_id:sid,mode:'export'})).file_path,first.file_path);
  });
});

test('视频人工审核跨进程恢复，批量原子通过、退回修改和撤销交付都不触发生成',async t=>{
  const {parent,root,head}=await publishedProject(t);
  const TASK_LOG=join(parent,'review.log');
  await writeFile(TASK_LOG,'');
  const cut=(request,mode='check',status)=>request('node/cut',{session_id:sid,mode},status);
  const review=(request,body,status)=>request('node/cut/review',body,status);
  const revise={decision:'reject',target:'prompt',reason:'手指与道具重叠'};
  let waiting,first,returned,receipt;
  await serve(parent,async request=>{
    waiting=await cut(request,'preview');
    assert.equal(waiting.review.status,'waiting');
    assert.ok(waiting.review.thread_id.startsWith('video-review/'));
    const state=await request('session/state?session_id='+sid);
    assert.equal(state.pending_review,undefined);
    assert.equal(state.pending_video_review.interrupt_id,waiting.review.interrupt_id);
    await request('node/cut',{session_id:sid,mode:'export',approved:true,exportable:true,review:waiting.review},409);
    await request('node/cut',{session_id:sid,mode:'review'},400);
    await review(request,clipDecision(waiting,[],'empty'),400);
    await review(request,clipDecision(waiting,['A','A'],'duplicate'),400);
    await review(request,clipDecision(waiting,['A','C'],'reject-all',revise),400);
    await review(request,clipDecision(waiting,['A'],'bad-target',{...revise,target:'auto'}),400);
    await review(request,clipDecision(waiting,['A'],'bad-interrupt',{interrupt_id:'other-tab'}),409);
    const invalid=clipDecision(waiting,['A','B'],'bad-version');
    invalid.clips[1].revision_id=invalid.clips[0].revision_id;
    await review(request,invalid,409);
    assert.deepEqual((await cut(request)).review,waiting.review);
    receipt=clipDecision(waiting,['A'],'first');
    first=await review(request,receipt);
    assert.deepEqual(first.review.approved_shot_ids,['A']);
    assert.notEqual(first.review.interrupt_id,waiting.review.interrupt_id);
    assert.equal(first.review.thread_id,waiting.review.thread_id);
    await review(request,clipDecision(waiting,['B'],'stale'),409);
    await review(request,{...receipt,...revise},409);
    returned=await review(request,clipDecision(first,['C'],'return-c',revise));
    assert.deepEqual(returned.review.rejected_shot_ids,['C']);
    assert.equal(returned.status,'rejected');
    assert.equal(returned.exportable,false);
  },{TASK_LOG});
  await serve(parent,async(request,media)=>{
    const restored=await cut(request);
    assert.deepEqual(restored.review,returned.review);
    const item=restored.review.items.find(c=>c.shot_id==='C');
    assert.equal(item.target,'prompt');
    assert.equal(item.reason,revise.reason);
    const history=await request('videos/history?session_id='+sid+'&shot_id=C');
    assert.equal(history.revisions[0].review_status,'rejected');
    assert.equal(history.revisions[0].review_reason,revise.reason);
    const dashboard=await request('session/dashboard?session_id='+sid);
    const statuses=dashboard.nodes.find(n=>n.id==='seedance').items.map(row=>row.review_status);
    assert.deepEqual(statuses,['approved','pending_review','rejected','pending_review']);
    assert.equal((await media(waiting.file_path)).status,206);
    const replay=await review(request,receipt);
    assert.equal(replay.replayed,true);
    assert.deepEqual(replay.review,restored.review);
    await review(request,clipDecision(restored,['B','C','D'],'no-sweep'),409);
    const batch=clipDecision(restored,['B','D'],'batch');
    const [left,right]=await Promise.all([review(request,batch),review(request,batch)]);
    assert.equal(Number(left.replayed)+Number(right.replayed),1);
    assert.deepEqual(left.review,right.review);
    assert.deepEqual(left.review.approved_shot_ids,['A','B','D']);
    assert.deepEqual(left.review.pending_shot_ids,[]);
    assert.equal(left.review.status,'waiting');
    await cut(request,'export',409);
    const done=await review(request,clipDecision(left,['C'],'reconsider'));
    assert.equal(done.exportable,true);
    assert.equal((await request('session/state?session_id='+sid)).pending_video_review,undefined);
    const film=await cut(request,'export');
    assert.equal((await media(film.file_path)).status,206);
    const undo=await review(request,clipDecision(done,['A'],'undo',revise));
    assert.equal(undo.review.status,'waiting');
    assert.deepEqual(undo.review.rejected_shot_ids,['A']);
    assert.equal((await media(film.file_path)).status,409);
    await cut(request,'export',409);
    const reconsidered=await review(request,clipDecision(undo,['A'],'reapprove'));
    assert.notEqual(reconsidered.approval_id,done.approval_id);
    assert.equal((await media(film.file_path)).status,409);
    assert.equal((await cut(request,'export')).status,'delivered');
  },{TASK_LOG});
  assert.equal(await readFile(TASK_LOG,'utf8'),'');
  const store=new StateManager(root,sid);
  try {
    assert.equal(store.head,head);
    assert.equal(store.one("SELECT count(*) n FROM receipts WHERE command=?",'video-review/'+sid).n,6);
  } finally {store.close();}
});

test('视频人工审核从业务回执重建中断，退回后重生成同内容也待审，新项目副本不继承批准',async t=>{
  const {parent,root}=await publishedProject(t);
  const check=(request,session_id=sid)=>request('node/cut',{session_id,mode:'check'});
  const decide=(request,body,status)=>request('node/cut/review',body,status);
  const returned=await serve(parent,async request=>{
    const waiting=await check(request);
    const done=await decide(request,clipDecision(waiting,['B','C','D'],'three'));
    return decide(request,clipDecision(done,['A'],'revise',{decision:'reject',target:'video',reason:'动作跳帧'}));
  });
  const {SQLiteCheckpointer}=await import('./state/checkpointer.mjs');
  const saver=new SQLiteCheckpointer(root);
  try {await saver.deleteThread(returned.review.thread_id);} finally {saver.close();}
  await serve(parent,async request=>{
    const restored=await check(request);
    assert.deepEqual(restored.review.items,returned.review.items);
    assert.ok(restored.review.interrupt_id);
    assert.notEqual(restored.review.interrupt_id,returned.review.interrupt_id);
    await decide(request,clipDecision(returned,['A'],'lost-interrupt'),409);
    const old=clipDecision(restored,['A'],'stale-version');
    await video(request,['A'],'redo-rejected');
    const updated=await check(request);
    assert.equal(updated.review.items[0].video_sha,restored.review.items[0].video_sha);
    assert.notEqual(updated.review.items[0].revision_id,restored.review.items[0].revision_id);
    assert.deepEqual(updated.review.pending_shot_ids,['A']);
    assert.deepEqual(updated.review.approved_shot_ids,['B','C','D']);
    assert.equal(updated.review.items[0].reason,undefined);
    await decide(request,old,409);
    await request('node/cut',{session_id:sid,mode:'export'},409);
    const done=await decide(request,clipDecision(updated,['A'],'approve-new'));
    assert.equal(done.exportable,true);
  },{TEST_TASK_PREFIX:'revised-'});
  const clone=await copyProject(root,parent);
  await serve(parent,async request=>{
    assert.equal((await check(request)).exportable,true);
    const fresh=await check(request,clone.session_id);
    assert.equal(fresh.complete,true);
    assert.equal(fresh.exportable,false);
    assert.deepEqual(fresh.review.pending_shot_ids,['A','B','C','D']);
    await request('node/cut',{session_id:clone.session_id,mode:'export'},409);
    const read=()=>request('session/state?session_id='+clone.session_id);
    const current=await read();
    assert.equal(current.pending_video_review.interrupt_id,fresh.review.interrupt_id);
    const files=new Set(current.seedance_stage.results.map(i=>i.video.file_path));
    for(const file of files) await rename(file,file+'.unavailable');
    const blocked=await check(request,clone.session_id);
    assert.equal(blocked.review.status,'unavailable');
    assert.equal((await read()).pending_video_review,undefined);
    for(const file of files) await rename(file+'.unavailable',file);
    const resumed=await check(request,clone.session_id);
    assert.equal(resumed.review.interrupt_id,fresh.review.interrupt_id);
    assert.deepEqual((await read()).pending_video_review.pending_shot_ids,['A','B','C','D']);
  });
});

test('正式成片在拼接期间遇到撤回时停止发布，不留下正式文件',async t=>{
  const {runWorkflow}=await import('./workflow-service.mjs');
  const {loadVideoOptions,seedanceConfig}=await import('./seedance-plan.mjs');
  const {readdir}=await import('node:fs/promises');
  const {parent,root}=await publishedProject(t);
  await serve(parent,async request=>{
    const ws=await request('session/state?session_id='+sid);
    const check=await request('node/cut',{session_id:sid,mode:'check'});
    const ready=await request('node/cut/review',clipDecision(check,check.shot_ids,'approve-all'));
    const video=await loadVideoOptions(root,undefined,{...seedanceConfig(),protocol:'newapi_video',
      model:ws.seedance_stage.results[0].model,transcode_delivery:false});
    let count=0;
    const settings=async()=>{
      if(++count===2) {
        // 在拼接完成、正式路径尚未发布时，由另一窗口撤回本镜。
        await request('node/cut/review',clipDecision(ready,['B'],'reject-while-cutting',
          {decision:'reject',target:'keyframe'}));
      }
      return {visual:true,video,transitions:{}};
    };
    await assert.rejects(runWorkflow(ws,null,{delivery:{mode:'export',settings,delivery_id:ready.delivery_id}}),
      e=>e.statusCode===409);
    assert.equal(count,2);
    assert.deepEqual(await readdir(join(root,'07_final')),[]);
    const pending=await request('node/cut',{session_id:sid,mode:'check'});
    assert.deepEqual(pending.review.rejected_shot_ids,['B']);
  });
});

test('成片检查拒绝重复镜号、重复片段和无版本证明的旧视频',async t=>{
  const {inspectDelivery}=await import('./final-video.mjs');
  const {ws}=await fixture(t);
  const shots=ws.storyboard_stage.storyboard_sheet.shots;
  shots.push({...shots[0]});
  ws.seedance_stage.results.push({...ws.seedance_stage.results[1]});
  const {report}=await inspectDelivery({view:ws,pending:new Set(),base_id:null});
  assert.equal(report.complete,false);
  assert.deepEqual(report.duplicate_shot_ids,['A','B']);
  assert.deepEqual(report.stale_shot_ids,['C','D']);
  assert.deepEqual(report.shot_ids,[]);
});

test('导演工具区分历史命中与当前发布，预检不采用旧片段也不建立审核',async t=>{
  const {parent,root,selections}=await publishedProject(t);
  const db=new StateManager(root,sid);
  const slot=Object.keys(selections).find(k=>k.startsWith('seedance/') && k.endsWith('/B'));
  const TASK_LOG=join(parent,'director-reuse.log');
  try {
    const {publicationId}=db.publish({baseId:db.head,changes:{[slot]:null},requestId:'clear-b'});
    await serve(parent,async request=>{
      const plan=await request('director/state?session_id='+sid+'&view=plan&node=seedance');
      assert.equal(plan.version_source,'publication');
      const b=plan.items.find(i=>i.shot_id==='B');
      assert.equal(b.decision,'review');
      assert.equal(b.historical_revision_id,selections[slot]);
      const preview=await request('director/tools/call',{session_id:sid,name:'generate_video',args:{shot_ids:['B']}});
      assert.equal(preview.decision,'blocked');
      assert.match(preview.reason,/历史版本/);
      assert.equal((await request('session/state?session_id='+sid)).pending_review,undefined);
      assert.equal(db.head,publicationId);
      assert.equal(db.openSnapshot().selections[slot],undefined);
      assert.equal(await readFile(TASK_LOG,'utf8').catch(()=>''),'');
    },{TASK_LOG});
  } finally {db.close();}
});

test('导演工具识别旧项目，视频提交未知时只展示核对事项，重启后禁止重新提交',async t=>{
  const {parent}=await fixture(t);
  const TASK_LOG=join(parent,'director-no-retry.log');
  const body={session_id:sid,shot_ids:['B']};
  await serve(parent,async request=>{
    const legacy=await request('director/state?session_id='+sid);
    assert.equal(legacy.version_source,'snapshot_only');
    assert.equal(legacy.video.exportable,false);
    assert.equal(legacy.counts.shots,4);
    const {review_id}=await request('node/seedance',{...body,dry_run:true});
    const job=await request('node/seedance',{...body,approved_review_id:review_id,request_id:'lost-by-human'});
    let status;
    for(let i=0;i<100;i++) {
      status=await request('node/status?session_id='+sid+'&job_id='+job.job_id);
      if(status.status!=='running')break;
      await pause(25);
    }
    assert.equal(status.errors[0].code,'SUBMISSION_UNKNOWN');
  },{TASK_LOG,DROP_RECEIPT:'1'});
  await serve(parent,async request=>{
    const state=await request('director/state?session_id='+sid+'&view=jobs');
    assert.equal(state.unresolved[0].shot_id,'B');
    assert.equal(state.unresolved[0].accepted,false);
    assert.equal(state.items[0].needs_attention[0].kind,'verify_receipt');
    assert.doesNotMatch(JSON.stringify(state),/interrupt_id|input_fingerprint|remote_id/);
    const args={shot_ids:['B'],regenerate:true};
    const call={name:'generate_video',session_id:sid,args};
    const check=await request('director/tools/call',call);
    assert.equal(check.decision,'blocked');
    assert.match(check.reason,/回执/);
    await request('director/tools/call',{...call,args:{...args,mode:'execute',request_id:'director-retry',state_id:state.state_id}},409);
    assert.equal((await readFile(TASK_LOG,'utf8')).trim().split('\n').length,1);
  },{TASK_LOG});
});
