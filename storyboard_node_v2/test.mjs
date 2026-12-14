import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {assemble,buildPackages,prepareInput,runStoryboard,saveStoryboard,schemas,system,validateInput} from './node.mjs';
import {createModel} from './gateway.mjs';

const read=async file=>JSON.parse(await readFile(new URL(file,import.meta.url),'utf8'));
const input=await prepareInput(await read('examples/input.json'));
const draft=await read('examples/model_output.json');
const original=input.action_output.scene_001.action_sequence;

test('六条 Action 回放，三份包逐镜对应，多人台词原样保留',async()=>{
  const {storyboard,packages}=assemble(input,draft);
  assert.deepEqual(storyboard,await read('examples/replay/storyboard.json'));
  assert.equal(storyboard.shots.length,6);
  assert.equal(storyboard.shots.reduce((n,s)=>n+s.shot_spec.duration_sec,0),60);
  for(const [i,shot] of storyboard.shots.entries()){
    for(const key of Object.keys(packages)) assert.deepEqual(packages[key][shot.shot_id],shot[key]);
    const a=shot.shot_spec.action_sequence[0];
    assert.deepEqual(a.dialogues,original[i].dialogues);
    assert.equal(a.action,original[i].action);
    assert.equal(a.start_sec,0);
    assert.equal(a.end_sec,original[i].duration_sec);
  }
  assert.deepEqual(storyboard.shots[0].first_frame.characters.map(c=>c.name),['mike']);
  assert.deepEqual(storyboard.shots[0].shot_spec.characters.map(c=>c.id),['mike','chen_jie']);
  assert.equal(storyboard.shots[2].shot_spec.action_sequence[0].dialogues.length,2);
  assert.equal(draft.shots[0].shot_spec.duration_sec,undefined);
});

test('合镜时长上限 15 秒，下一镜从零开始，2 秒有效',()=>{
  const d=structuredClone(draft),source=structuredClone(input);
  const actions=source.action_output.scene_001.action_sequence;
  actions[1].duration_sec=8;
  actions[5].duration_sec=2;
  const [removed]=d.shots.splice(1,1);
  d.shots[0].shot_spec.action_sequence.push(...removed.shot_spec.action_sequence);
  const {shots}=assemble(source,d).storyboard;
  assert.deepEqual(shots[0].shot_spec.action_sequence.map(a=>[a.start_sec,a.end_sec]),[[0,7],[7,15]]);
  assert.equal(shots[1].shot_spec.action_sequence[0].start_sec,0);
  assert.equal(shots.at(-1).shot_spec.duration_sec,2);
  assert.throws(()=>assemble(input,d),/超过 15/);
});

for(const [name,change,expected] of [
  ['漏拍',s=>s.splice(1,1),/动作顺序/],
  ['重复',s=>s[1].shot_spec.action_sequence[0].action_id='action_001',/动作顺序/],
  ['篡改台词',s=>s[0].shot_spec.action_sequence[0].dialogues=[],/禁止字段/],
  ['跨动作引用',s=>s[0].shot_spec.action_sequence[0].performance_direction='[D02]',/其他台词/],
  ['伪造外观',s=>s[0].shot_spec.characters[0].appearance='改写',/禁止字段/],
  ['错误地点',s=>s[0].opening_camera.location_id='corridor',/图集/],
  ['未知视图',s=>s[0].opening_camera.reference_view_id='foo',/图集/],
  ['互斥约束',s=>s[0].opening_camera.composition.must_exclude=['相邻课桌的桌面中央'],/矛盾/],
  ['换图强接',s=>s[2].opening_camera.reference_view_id='classroom-front',/continuous/],
  ['末镜标错',s=>s.at(-1).transition_to_next='cut',/scene_end/],
  ['首帧角色超出整镜',s=>s[0].shot_spec.characters.shift(),/首帧人物/],
  ['未知人物',s=>s[0].shot_spec.characters.push({id:'oliver'}),/未知人物/],
  ['首帧缺姿态',s=>delete s[0].first_frame.characters[0].pose,/pose/],
  ['旧版多余字段',s=>s[0].opening_camera.yaw_deg=0,/禁止字段/]
]) test(name,()=>{
  const d=structuredClone(draft);
  change(d.shots);
  assert.throws(()=>assemble(input,d),expected);
});

test('缺少美术外观时保留草稿，补齐后复用，禁止半包',()=>{
  const pending=assemble({...input,art_result:undefined},draft);
  assert.equal(pending.status,'needs_input');
  assert.equal(pending.packages,undefined);
  assert.match(pending.issues[0],/mike/);
  assert.equal(assemble(input,pending.draft).status,'ready');
});

test('上游校验先于请求',async()=>{
  for (const [change,re] of [
    [i=>i.atlas.bindings.classroom.pop(),/四个/],
    [i=>i.action_output.scene_001.action_sequence[0].duration_sec=16,/超过/],
    [i=>i.action_output.scene_001.action_sequence[2].dialogues.reverse(),/标记/],
    [i=>i.direction_spec={},/缺少/]
  ]) {
    const source=structuredClone(input);
    change(source);
    assert.throws(()=>validateInput(source),re);
  }
});

test('真实四图编码，模拟 HTTP，格式错误仅重试一次，消息不含本机路径',async()=>{
  let calls=0;
  const model=createModel({STORYBOARD_API_URL:'https://example.invalid/chat',STORYBOARD_API_KEY:'fake',STORYBOARD_MODEL:'test'},
    async (_,req)=>{
      const {messages}=JSON.parse(req.body);
      assert.equal(messages[0].content,system);
      const parts=messages[1].content;
      assert.equal(parts.length,9);
      assert.ok(!parts[0].text.includes(input.atlas.bindings.classroom[0].image));
      for (const [i,v] of input.atlas.bindings.classroom.entries()) {
        assert.ok(parts[1+i*2].text.endsWith(v.id));
        const url=parts[2+i*2].image_url.url;
        assert.ok(url.startsWith('data:image/png;base64,'));
        assert.ok(Buffer.from(url.split(',')[1],'base64').equals(await readFile(v.image)));
      }
      if (calls) assert.match(messages.at(-1).content,/校验失败/);
      return Response.json({choices:[{message:{content:calls++?JSON.stringify(draft):'{}'}}]});
    });
  assert.equal((await runStoryboard(input,model)).attempts,2);
  assert.equal(calls,2);
});

test('模型请求补充信息不重试，落盘不覆盖已有目录',async t=>{
  const root=await mkdtemp(join(tmpdir(),'storyboard-v2-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const result=await runStoryboard(input,{complete:()=>({status:'needs_input',issues:['缺场景'],shots:[]})});
  assert.equal(result.attempts,1);
  const dir=join(root,'out');
  await saveStoryboard(result,dir);
  assert.deepEqual((await readdir(dir)).sort(),['model_output.json','result.json']);
  await assert.rejects(saveStoryboard(assemble(input,draft),dir),/已存在/);
});

test('导出协议与运行时一致',async()=>{
  for (const [name,schema] of Object.entries(schemas)) {
    const {$schema,title,...saved}=await read('schemas/'+name+'.schema.json');
    assert.deepEqual(saved,schema);
  }
});

test('即使提供美术外观，首帧道具也只交付 item 和 state',()=>{
  const source=structuredClone(input);
  source.art_result.props=[{id:'project_plan',fixed_appearance:'白纸，蓝色表格线'}];
  const result=assemble(source,draft);
  const frame=result.packages.first_frame.scene_001_shot_001;
  assert.deepEqual(frame.props,draft.shots[0].first_frame.props);
  assert.deepEqual(frame.props,result.storyboard.shots[0].first_frame.props);
  for (const prop of frame.props) assert.deepEqual(Object.keys(prop).sort(),['item','state']);
  assert.equal(result.draft.shots[0].first_frame.props[0].appearance,undefined);
  for (const change of [f=>f.reference_roles=[],f=>f.props[0].appearance='自填']) {
    const d=structuredClone(draft);
    change(d.shots[0].first_frame);
    assert.throws(()=>assemble(input,d),/禁止字段/);
  }
});

test('旧 V2 草稿回放合并视线和道具位置',()=>{
  const old=structuredClone(draft);
  old.shots[0].first_frame={frame_layout:'左侧独坐',characters:[
    {id:'mike',position:'桌后',pose:'坐姿',gaze:'看纸面'}
  ],props:[{item:'笔',position:'右手旁',state:'平放'}]};
  const frame=assemble(input,old).storyboard.shots[0].first_frame;
  assert.deepEqual(frame.characters,[{name:'mike',position:'桌后',pose:'坐姿。看纸面'}]);
  assert.equal(frame.props[0].state,'右手旁。平放');
});

test('保存按当前母版重拆三包，忽略旧包并拒绝重复镜号',async t=>{
  const root=await mkdtemp(join(tmpdir(),'storyboard-master-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const result=assemble(input,draft);
  const [first,second]=result.storyboard.shots;
  first.first_frame.content='桌前独坐，画面右侧留空。';
  first.opening_camera.composition.description='桌面横贯下方。';
  first.shot_spec.camera_movement='固定机位。';
  const dir=join(root,'ready');
  await saveStoryboard(result,dir);
  const load=async file=>JSON.parse(await readFile(join(dir,file+'.json'),'utf8'));
  assert.deepEqual(await load('storyboard'),result.storyboard);
  for(const key of ['opening_camera','first_frame','shot_spec']){
    const packet=await load('delivery_packages/'+key);
    assert.deepEqual(packet[first.shot_id],first[key]);
    assert.notDeepEqual(packet[first.shot_id],result.packages[key][first.shot_id]);
  }
  second.shot_id=first.shot_id;
  await assert.rejects(saveStoryboard(result,join(root,'invalid')),/母版镜号重复/);
  assert.deepEqual(await readdir(root),['ready']);
});

test('拆包阻止人工修改产生的非法时间轴、人物、转场和动作冲突',()=>{
  for(const [mutate,reason] of [
    [(s,a)=>a.end_sec=99,/时间轴/],
    [(s,a)=>a.start_sec=1,/时间轴/],
    [s=>s.shot_spec.duration_sec=8,/时长/],
    [s=>s.shot_spec.duration_sec=16,/整数/],
    [s=>s.transition_to_next='scene_end',/末镜/],
    [s=>s.shot_spec.characters=[],/首帧人物/],
    [(s,a)=>a.action_id='action_002',/动作 ID重复/],
    [(s,a)=>a.performance_direction='[D99]',/其他台词/]
  ]){
    const {storyboard}=assemble(input,draft);
    const s=storyboard.shots[0];
    mutate(s,s.shot_spec.action_sequence[0]);
    assert.throws(()=>buildPackages(storyboard),reason);
  }
});

test('网关默认 JSON 对象，严格模式使用同一份草稿协议，兼容文本模式',async()=>{
  const env={STORYBOARD_API_URL:'https://example.invalid/chat',STORYBOARD_API_KEY:'fake',STORYBOARD_MODEL:'test'};
  for(const format of [undefined,'json_schema','text']){
    const model=createModel({...env,STORYBOARD_V2_RESPONSE_FORMAT:format},async(_,req)=>{
      const {response_format:f}=JSON.parse(req.body);
      if(format==='json_schema'){
        assert.equal(f.type,format);
        assert.equal(f.json_schema.strict,true);
        assert.deepEqual(f.json_schema.schema,schemas.model_output);
      }else assert.deepEqual(f,format==='text'?undefined:{type:'json_object'});
      return Response.json({choices:[{message:{content:JSON.stringify(draft)}}]});
    });
    assert.equal((await runStoryboard(input,model)).status,'ready');
  }
  assert.throws(()=>createModel({...env,STORYBOARD_V2_RESPONSE_FORMAT:'typo'}),/无效/);
});
