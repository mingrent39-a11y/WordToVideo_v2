import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {fixedFraming,frameTextExclusions,renderFrameConstraints} from '../../shared/scene-guards.mjs';
import {runCameraFallbackStage} from '../visual-stages.mjs';
import {prepareKeyframe} from '../../keyframe_node_v1/prompt.mjs';
import {normalizeKeyframeInput} from '../../keyframe_node_v1/handoff.mjs';
import {materialize,splitBoard} from '../state/storyboards.mjs';
import {assembleStoryboardSheet} from '../pipeline.mjs';

test('画风补充说明允许 null，非空的错误类型仍被拒绝',async()=>{
  const sample=JSON.parse(await readFile(new URL('../../keyframe_node_v1/input.example.json',import.meta.url),'utf8'));
  const input=normalizeKeyframeInput(sample);
  const prepare=details=>prepareKeyframe({...input,visual_style:{label:'3d动漫风',details}});
  assert.deepEqual(prepare(null).visual_style,{label:'3d动漫风',details:''});
  assert.throws(()=>prepare({}),/visual_style.details/);
});

for(const aspect_ratio of ['9:16','1:1','16:9',undefined]){
  test('工作台分镜存取保留逐场画幅与首帧限制 '+(aspect_ratio??'旧版'),()=>{
    const scenes=['scene_001','scene_002'].map((id,i)=>({
      id,location:{id:'l1',name:'教室'},script:'查看信封。',
      ...(aspect_ratio&&{scene_context:{scene_id:id,aspect_ratio,
        conceal_terms:i?[]:['卡片'],constraints:[{kind:'visibility',text:'只出现两名学生。'}]}}),
    }));
    const results=scenes.map(({id})=>({scene_id:id,shots:[{shot_id:id+'_shot_001',
      transition_to_next:'scene_end',first_frame:{content:'桌上的信封。'},opening_camera:{shot_size:'近景'},
      shot_spec:{duration_sec:6,characters:[],action_sequence:[{
        action_id:'action_001',action:'查看信封。',start_sec:0,end_sec:6,dialogues:[],
      }]}}]}));
    const sheet=assembleStoryboardSheet({script:{packages:true,scenes},action_results:[],storyboard_results:results});
    const board={storyboard_sheet:sheet,storyboard_results:results,
      storyboard_inputs:scenes.map(({id,scene_context})=>({scene_id:id,scene_context})).reverse()};
    const restored=materialize({storyboard_stage:board},splitBoard(board)).storyboard_sheet;
    for(const [i,shot] of restored.shots.entries()){
      assert.equal(shot.aspect_ratio,aspect_ratio);
      assert.equal(restored.scenes[i].shots[0].aspect_ratio,aspect_ratio);
      assert.deepEqual(shot.frame_constraints,sheet.shots[i].frame_constraints);
      assert.deepEqual(shot.video_locks,sheet.shots[i].video_locks);
      if(aspect_ratio)assert.deepEqual(shot.frame_constraints.conceal_terms,i?[]:['卡片']);
    }
  });
}

test('压测 03 全程固定近景三段只取景一次，逐镜保留裁剪文件，单镜补跑不漂移',async t=>{
  const runDir=await mkdtemp(join(tmpdir(),'fixed-camera-'));
  t.after(()=>rm(runDir,{recursive:true,force:true}));
  const reply=JSON.parse(await readFile(new URL('./outline-responses/03.json',import.meta.url),'utf8'));
  const constraints=reply.patch.outline.constraints.upsert;
  const rule=constraints.find(c=>c.text.includes('机位全程'));
  assert.ok(fixedFraming({constraints}));
  for (const text of ['固定机位为主，结尾平移','全片机位向前移动但不变焦','全片不要固定机位，不变焦','每场固定近景，机位不动不变焦']) {
    assert.equal(fixedFraming({constraints:[{kind:'style',text}]}),false,text);
  }
  assert.equal(fixedFraming({constraints:[{...rule,beat_id:'b1'}]}),false);
  const scenes=['scene_001','scene_002','scene_003'].map(id=>({id,location:{id:'classroom',name:'教室'},
    scene_context:{scene_id:id,aspect_ratio:'9:16',constraints}}));
  const results=scenes.map(({id})=>({scene_id:id,shots:[{shot_id:id+'_shot_001',
    transition_to_next:'scene_end',first_frame:{content:'桌上计时器。'},
    opening_camera:{location_id:'classroom',reference_view_id:'classroom-front',shot_size:'近景',composition:{description:'空出顶部'}},
    shot_spec:{duration_sec:4,characters:[],action_sequence:[{action_id:'action_001',action:'静置。',start_sec:0,end_sec:4,dialogues:[]}]}}]}));
  const board={storyboard_sheet:assembleStoryboardSheet({script:{packages:true,scenes},action_results:[],storyboard_results:results}),
    storyboard_results:results,storyboard_inputs:scenes.map(({id,scene_context})=>({scene_id:id,scene_context})).reverse()};
  const {shots}=materialize({storyboard_stage:board},splitBoard(board)).storyboard_sheet;
  assert.ok(shots.every(s=>s.fixed_framing));
  for(const shot of shots){
    assert.deepEqual(shot.frame_text_exclusions,['字幕','数字','品牌字样','logo','文字标识']);
    const guard=renderFrameConstraints(shot);
    assert.ok(guard.rules.some(text=>text.includes('画面中不出现字幕、数字、品牌字样、logo、文字标识')));
    assert.ok(guard.rules.some(text=>text.includes('同一固定机位')));
    assert.deepEqual(guard.conceal_terms,shot.frame_constraints.conceal_terms);
  }
  const atlas={sceneFile:fileURLToPath(new URL('../../scene_atlas_node_v2/examples/scene_package/scene.json',import.meta.url))};
  let calls=0;
  const vision=async({input:{source_size:{width,height}}})=>{
    const left=330+(++calls)*5;
    return {match_level:'exact',unmet_constraints:[],anchors:[{name:'桌面',bbox:[400,500,520,650]}],
      crop_box:[left,100,left+Math.round(800*height*9/(width*16)),900],reason:'容纳主体与上方空间'};
  };
  const full=await runCameraFallbackStage(shots,atlas,{runDir,vision});
  assert.ok(full.all_ready,full.results[0].issue);
  assert.equal(calls,1);
  assert.equal(new Set(full.results.map(r=>r.camera_base_image)).size,3);
  const first=full.results[0];
  for(const row of full.results){
    assert.deepEqual(row.meta.crop_box,first.meta.crop_box);
    assert.deepEqual(await readFile(row.camera_base_image),await readFile(first.camera_base_image));
  }
  const onlyShotIds=new Set([shots[1].shot_id]);
  const one=await runCameraFallbackStage(shots,atlas,{runDir,vision,onlyShotIds,previous:full});
  assert.equal(calls,1);
  assert.deepEqual(one.results[0].meta.crop_box,first.meta.crop_box);
  const conflict=structuredClone(shots);
  conflict[1].opening_camera.shot_size='全景';
  await assert.rejects(runCameraFallbackStage(conflict,atlas,{runDir,vision}),/定稿要求全程固定机位/);
  assert.equal(calls,1);
  const free=await runCameraFallbackStage(shots.map(({fixed_framing,...s})=>s),atlas,{runDir,vision});
  assert.ok(free.all_ready);
  assert.equal(calls,4);
});

test('纯画面禁令才传入首帧，字幕文案、对白、例外和不完整的并列项不带入生图',()=>{
  const extract=(text,extra={})=>frameTextExclusions({constraints:[{kind:'text',text,...extra}]});
  assert.deepEqual(extract('不要翻译、旁白或字幕。全片不出现任何屏幕文字。仅保留英文原声。'),['屏幕文字']);
  for(const text of ['每段恰好一条中文字幕，字幕不超过8个汉字。','画面中不出现「城市」二字。',
    '全程不出现数字，但允许商标。','不出现数字、提示牌或字幕','林乔说「全片不出现数字。」'])
    assert.deepEqual(extract(text),[]);
  assert.deepEqual(extract('全片不出现数字。',{required_text:'全片不出现数字。'}),[]);
});
