import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runTurn,buildDownstreamPackages,savePackages,sourceLines} from './node.mjs';
import {check,packages} from './contracts.mjs';
import {demo,mock,turns,source_text} from './demo.mjs';

const once = (updates,option_groups=[])=>({complete:()=>({updates,option_groups,assistant_reply:'请审阅。'})});
const base = (await demo()).session.draft;

test('单次调用，未选设定不入草稿，定稿不调用模型',async()=>{
  let r, calls=0;
  const model={complete(args){
    calls++;
    assert.equal('conversation_history' in args.input,false);
    assert.equal('source_lines' in args.input,calls===1);
    return JSON.stringify(mock.complete(args));
  }};
  for (const input of turns) {
    r=await runTurn(r?.session,input,model);
    assert.equal(r.packages,null);
    if(calls===1){
      assert.deepEqual(r.session.draft.locations,[]);
      assert.throws(()=>buildDownstreamPackages(r.session));
      await assert.rejects(runTurn(r.session,{confirm:true}));
    }
  }
  assert.ok(r.can_confirm);
  r=await runTurn(r.session,{confirm:true},model);
  assert.equal(calls,3);
  assert.deepEqual(Object.keys(r.packages).sort(),['direction_spec','script_input']);
  assert.deepEqual(r.packages.script_input.locked_dialogue.map(x=>x.text),["What's the matter?","I'm worried about our school project."]);
  await assert.rejects(runTurn(r.session,{},model));
});

test('剧本包完整继承视觉与场景要求，导演包独立',async()=>{
  const draft=structuredClone(base);
  draft.directorial_constraints=['全程只在教室'];
  draft.characters[0].appearance='棕色短发';
  Object.assign(draft.characters[0],{costume:'短袖',accessories:['眼镜'],age:10,gender:'男'});
  draft.visual_style.details='柔和色彩';
  draft.locations[0].time_of_day='上午';
  draft.locations[0].requirements=['黑板'];
  draft.props=[{id:'book',name:'课本',visibility:'on_screen',story_function:'讨论作业',appearance:'蓝色封面',needs_reference_image:false}];
  const first=await runTurn(null,{source_text},once(draft));
  const {packages:p}=await runTurn(first.session,{confirm:true});
  assert.deepEqual(Object.keys(p.direction_spec),['camera_feel','pacing','directorial_constraints']);
  for(const key of ['characters','props','locations','visual_style','target_duration_range','logline','directorial_constraints']){
    assert.deepEqual(p.script_input[key],draft[key]);
  }
  assert.throws(()=>check(packages.script_input,{...p.script_input,visual_style:undefined}));
  assert.throws(()=>check(packages.script_input,{...p.script_input,locations:[{id:'room',name:'教室'}]}));
  for(const [key,schema] of Object.entries(packages)){
    const disk=JSON.parse(await readFile(new URL('./schemas/'+key+'.schema.json',import.meta.url)));
    const {$schema,title,...rest}=disk;
    assert.deepEqual(rest,schema);
    assert.throws(()=>check(schema,{...p[key],story_beats:[]}));
  }
  assert.throws(()=>check(packages.direction_spec,{...p.direction_spec,target_duration_range:base.target_duration_range}));
});
test('非法输出一次失败，不重试或修改原会话',async()=>{
  const first=await runTurn(null,turns[0],mock);
  const original=structuredClone(first.session);
  for(const bad of [{story_beats:[]},{locked_dialogue:[]},{characters:[{id:'x',name:'X',personality:'热情'}]},
    {characters:[{name:'Mike',id:'someone'}]},{target_duration_range:{min_sec:30,max_sec:5}},
    {visual_style:{style_id:'3d',label:'3D',extra:1}}]){
    let count=0;
    await assert.rejects(runTurn(first.session,{user_text:'调整一下'},{complete(){count++;return once(bad).complete();}}));
    assert.equal(count,1);
    assert.deepEqual(first.session,original);
  }
  await assert.rejects(runTurn(first.session,{source_text:'替换'},mock));
  await assert.rejects(runTurn(first.session,{selected_options:{locations:99}},mock));
});
test('保留原文、引号、标点、重复句，未标注行须明确绑定',async()=>{
  const text='After school.\r\nMike： “Hi！”\r\n\r\nJohn: Hi,  Mike.\nMike: “Hi！”\nOK.';
  assert.equal(sourceLines(text).length,5);
  assert.ok((await runTurn(null,{source_text:text},once(base))).missing.includes('bindings'));
  const r=await runTurn(null,{source_text:text},once({...base,bindings:[{line:1,speaker:'narrator'},{line:6,speaker:'john'}]}));
  assert.equal(r.session.source_text,text);
  assert.equal(r.narration.length,1);
  assert.deepEqual(r.locked_dialogue.map(x=>x.text),['“Hi！”','Hi,  Mike.','“Hi！”','OK.']);
  await assert.rejects(runTurn(null,{source_text:text},once({...base,bindings:[{line:2,speaker:'john'}]})));
});
test('两个交付文件独立发布，不覆盖已发布内容',async t=>{
  const root=await mkdtemp(join(tmpdir(),'outline-v2-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const {session,packages:p}=await demo();
  const out=join(root,'packets');
  await savePackages(session,out);
  assert.deepEqual((await readdir(out)).sort(),['direction_spec.json','script_input.json']);
  for(const [k,v] of Object.entries(p)) assert.deepEqual(JSON.parse(await readFile(join(out,k+'.json'))),v);
  await assert.rejects(savePackages(session,out));
});

test('网关单次请求和用量记录，仅使用模拟传输',async()=>{
  const {createModel}=await import('./gateway.mjs');
  let calls=0;
  const m=createModel({OUTLINE_API_KEY:'test',OUTLINE_MODEL:'test',OUTLINE_API_URL:'https://example.invalid',OUTLINE_FIRST_MAX_TOKENS:'1800'},
    async(_,options)=>{
      calls++;
      const request=JSON.parse(options.body);
      assert.equal(request.messages.length,2);
      assert.equal(request.max_tokens,1800);
      return Response.json({choices:[{message:{content:JSON.stringify(mock.complete({input:{turn_number:1}}))}}],usage:{completion_tokens:123}});
    });
  await runTurn(null,turns[0],m);
  assert.equal(calls,1);
  assert.equal(m.usage.output,123);
});

import {createSession,assetInputs,relationsFor} from './node.mjs';
import {draftSchema} from './contracts.mjs';

test('篇2原失败响应回放：字段从 null 更新为学生，保留既有信息',async()=>{
  const log=async id=>JSON.parse(await readFile(new URL('./stress/results/02/'+id+'.json',import.meta.url)));
  const first=await log('1797075421431'),failed=await log('1797075497104');
  const draft=JSON.parse(first.raw).updates;
  for(const person of draft.characters)person.visibility='on_screen';
  draft.characters[0].costume='蓝色上衣';
  const locations={field:'locations',title:'地点',options:[
    {label:'教室',value:[{id:'classroom',name:'教室',type:'classroom',visibility:'on_screen'}]},
    {label:'客厅',value:[{id:'room',name:'客厅',type:'living_room',visibility:'on_screen'}]}]};
  const r=await runTurn(null,first.input,once(draft,[locations]));
  assert.deepEqual(r.session.draft.characters.map(c=>c.role),[null,null,null]);
  const next=await runTurn(r.session,failed.input,{complete:()=>failed.raw});
  assert.equal(next.changes.filter(x=>x.field.endsWith('.role') && x.before===null && x.after==='学生').length,3);
  assert.deepEqual(next.session.draft.characters.map(c=>c.role),['学生','学生','学生']);
  assert.equal(next.session.draft.characters[0].costume,'蓝色上衣');
  assert.equal(next.session.draft.visual_style.style_id,'3d_animation');
  assert.equal(next.session.draft.locations[0].type,'classroom');
  const done=await runTurn(next.session,{selected_options:{camera_feel:0,target_duration_range:0}});
  assert.ok(done.can_confirm);
  const changed=await runTurn(done.session,{user_text:'只把镜头风格改为平稳'},once({camera_feel:{label:'平稳'}}));
  assert.equal(changed.session.draft.camera_feel.label,'平稳');
  assert.deepEqual(changed.locked_dialogue,done.locked_dialogue);
  const bad=JSON.parse(failed.raw).updates.characters.slice(0,2);
  await assert.rejects(runTurn(r.session,failed.input,once({characters:bad})),/丢失实体/);
  assert.equal(r.session.draft.characters.length,3);
});

test('固定结构可空，不把空壳当作已完成；已知但无图集的组合不能发布',async()=>{
  const s=createSession(source_text);
  check(draftSchema,s.draft);
  assert.deepEqual(s.draft.camera_feel,{label:null,details:null});
  const missing=await runTurn(null,{source_text},once({}));
  assert.ok(!missing.can_confirm);
  const bad=await runTurn(null,{source_text},once({...base,visual_style:{style_id:'minimal_soft',label:'极简自然光'},
    locations:[{id:'hall',name:'走廊',type:'corridor',visibility:'on_screen'}]}));
  assert.ok(bad.resource_issues.length);
  assert.equal(bad.session.draft.visual_style.style_id,'minimal_soft');
  await assert.rejects(runTurn(bad.session,{confirm:true}));
  const ok=await runTurn(bad.session,{manual_outline_patch:{visual_style:base.visual_style}});
  assert.ok(ok.can_confirm);
  await assert.rejects(runTurn(null,{source_text},once({...base,visual_style:{style_id:'warm_3d',label:'3D'}})));
});

test('仅提及保留在剧本，转交时过滤，关系按方向读取，未确定阻止发布',async()=>{
  const d=structuredClone(base);
  d.characters.push({id:'teacher',name:'Ms. Li',visibility:'mentioned_only'});
  d.relationships.push({subject_id:'teacher',relation:'teacher_of',object_id:'mike'});
  d.locations.push({id:'center',name:'儿童中心',visibility:'mentioned_only'});
  d.props=[{id:'ball',name:'足球',visibility:'undetermined'}];
  const r=await runTurn(null,{source_text},once(d));
  assert.ok(r.missing.includes('props'));
  const next=await runTurn(r.session,{manual_outline_patch:{props:[{id:'ball',visibility:'mentioned_only'}]}});
  const p=(await runTurn(next.session,{confirm:true})).packages;
  const a=assetInputs(p.script_input);
  assert.equal(p.script_input.props.length,1);
  assert.equal(a.art_input.props.length,0);
  assert.equal(a.art_input.characters.length,2);
  assert.equal(a.scene_atlas_input.locations.length,1);
  assert.ok(relationsFor(p.script_input,'mike').some(x=>x.relation==='student_of'));
  assert.deepEqual(p.direction_spec,{camera_feel:{label:'自然纪实',details:null},pacing:null,directorial_constraints:[]});
  await assert.rejects(runTurn(next.session,{manual_outline_patch:{relationships:[...d.relationships,{subject_id:'john',relation:'classmate_of',object_id:'mike'}]}}),/重复/);
  await assert.rejects(runTurn(next.session,{remove_ids:['mike']}),/说话人/);
  const removed=await runTurn(next.session,{remove_ids:['ball']});
  assert.deepEqual(removed.session.draft.props,[]);
});
