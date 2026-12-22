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
    assert.equal(args.input.conversation_history.length,calls-1);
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

const corridorDraft=()=>{
  const d=structuredClone(base);
  d.locations=[{id:'corridor',name:'走廊',type:'corridor',visibility:'on_screen'}];
  delete d.visual_style;
  return d;
};
const proposeStyle={complete:()=>({updates:corridorDraft(),option_groups:[],
  assistant_reply:'走廊可用3d动漫风，是否采用？',
  proposal:{field:'visual_style',label:'3d动漫风',value:{style_id:'3d_animation',label:'3d动漫风'}}})};

test('单项提议跨存档保留，简短确认直接应用，审阅和定稿独立',async()=>{
  const first=await runTurn(null,{source_text},proposeStyle);
  assert.equal(first.session.draft.visual_style.style_id,null);
  for(const user_text of ['确认采用','采用','确认','就按这个来！']){
    const next=await runTurn(JSON.parse(JSON.stringify(first.session)),{user_text});
    assert.equal(next.session.draft.visual_style.style_id,'3d_animation');
    assert.equal(next.session.provenance.visual_style,'user');
    assert.equal(next.session.proposal,undefined);
    assert.equal(next.can_confirm,true);
    assert.equal(next.packages,null);
    assert.equal(next.session.memory.recent.at(-1).selections.visual_style,'3d动漫风');
  }
});

test('追问和否决保留上下文，旧提议不会被下次确认误用',async()=>{
  const first=await runTurn(null,{source_text},proposeStyle);
  const second=await runTurn(first.session,{user_text:'先不采用，为什么只有这个？'},{complete({input}){
    assert.equal(input.pending_proposal.label,'3d动漫风');
    assert.equal(input.previous_reply,first.session.assistant_reply);
    return {updates:{},assistant_reply:'走廊只有这一套资源，需要调整地点吗？',option_groups:[]};
  }});
  assert.equal(second.session.proposal,undefined);
  const third=await runTurn(second.session,{user_text:'确认'},{complete({input}){
    assert.equal(input.pending_proposal,null);
    assert.equal(input.conversation_history.at(-1).user_text,'先不采用，为什么只有这个？');
    return {updates:{},assistant_reply:'想换到哪里？',option_groups:[]};
  }});
  assert.equal(third.session.draft.visual_style.style_id,null);
});

test('跨轮修改和恢复可引用实际变更，用户原话不进入系统指令',async()=>{
  let r=await runTurn(null,{source_text},once(base));
  r=await runTurn(r.session,{manual_outline_patch:{camera_feel:{label:'缓慢推进'}}});
  r=await runTurn(r.session,{user_text:'镜头改回之前的，其余照旧'},{complete({system,input}){
    assert.match(system,/审阅中/);
    assert.ok(!system.includes(input.user_text));
    const change=input.conversation_history.at(-1).changes.find(c=>c.field==='camera_feel.label');
    assert.equal(change.after,'缓慢推进');
    return {updates:{camera_feel:{label:change.before}},assistant_reply:'已恢复。',option_groups:[]};
  }});
  assert.deepEqual(r.session.draft,base);
});

test('长会话保留开场偏好和最新记录，不污染其他会话',async()=>{
  let r=await runTurn(null,{source_text,user_text:'喜欢冷色调'},once(base));
  for(let i=0;i<30;i++)r=await runTurn(r.session,{user_text:'讨论'+i},once({}));
  assert.equal(r.session.memory.recent.length,8);
  assert.equal(r.session.memory.earlier.length,16);
  assert.equal(r.session.memory.earlier[0].user_text,'喜欢冷色调');
  assert.equal(r.session.memory.recent.at(-1).user_text,'讨论29');
  assert.equal((await runTurn(null,{source_text},once(base))).session.memory.recent.length,1);
});

test('接受建议后继续引导下一项，建议可用于画风以外的字段',async()=>{
  const draft=corridorDraft();
  delete draft.camera_feel;
  const first=await runTurn(null,{source_text},{complete:()=>({updates:draft,assistant_reply:'要用平稳自然吗？',
    proposal:{field:'camera_feel',label:'平稳自然',value:{label:'平稳自然'}},option_groups:[]})});
  const next=await runTurn(first.session,{user_text:'好'},{complete({input}){
    assert.equal(input.accepted_selection.camera_feel,'平稳自然');
    assert.equal(input.pending_proposal,null);
    assert.deepEqual(input.missing,['visual_style']);
    return {...proposeStyle.complete(),updates:{}};
  }});
  assert.equal((await runTurn(next.session,{user_text:'采用'})).can_confirm,true);
});

test('旧工作台会话可恢复历史，走廊画风短答无需再次请求模型',async()=>{
  const {restoreMemory}=await import('./context.mjs');
  const {session}=await runTurn(null,{source_text},once(corridorDraft()));
  delete session.memory;
  session.assistant_reply='当前走廊场景仅有“3d动漫风”可用；请确认采用，或先调整出镜地点。';
  const restored=restoreMemory(session,[
    {turn:1,role:'user',user_text:'地点用走廊'},
    {turn:1,role:'assistant',assistant_reply:session.assistant_reply}
  ]);
  const next=await runTurn(restored,{user_text:'确认采用'});
  assert.equal(next.session.memory.recent[0].user_text,'地点用走廊');
  assert.equal(next.session.draft.visual_style.style_id,'3d_animation');
  assert.ok(next.can_confirm);
  assert.equal(session.memory,undefined);
});

test('按钮含义和候选顺序保留到下一轮，危险或无效提议无法应用',async()=>{
  const first=await runTurn(null,turns[0],mock);
  const second=await runTurn(first.session,turns[1],mock);
  const [opening,choice]=second.session.memory.recent;
  assert.deepEqual(opening.offered[1].labels,['教室','走廊']);
  assert.deepEqual(choice.selections,{locations:'教室',relationships:'同学'});
  const bad=proposeStyle.complete();
  bad.proposal.value={style_id:'minimal_soft',label:'极简自然光'};
  await assert.rejects(runTurn(null,{source_text},{complete:()=>bad}),/提议不可用/);
});

const answer=(extra={})=>({updates:{},intent:'advance',assistant_reply:'请审阅。',option_groups:[],...extra});
const respond=extra=>({complete:()=>answer(extra)});
const unfinished=async()=>{
  const draft=corridorDraft();
  delete draft.camera_feel;
  delete draft.target_duration_range;
  return (await runTurn(null,{source_text},once(draft))).session;
};

test('整体委托主动完成草稿，不重问制作参数、不改既有决定、不自动定稿',async()=>{
  const state=await unfinished();
  const r=await runTurn(state,{user_text:'剩下的你决定'},{complete({input}){
    assert.equal(input.agent.delegate_remaining,true);
    return answer({updates:{title:'不该换掉标题'},option_groups:mock.complete({input:{turn_number:3}}).option_groups});
  }});
  assert.equal(r.session.draft.title,state.draft.title);
  assert.equal(r.session.draft.visual_style.style_id,'3d_animation');
  assert.equal(r.session.draft.camera_feel.label,'平稳自然');
  assert.ok(r.session.draft.target_duration_range.max_sec>0);
  assert.equal(r.session.option_groups.length,0);
  assert.equal(r.can_confirm,true);
  assert.equal(r.packages,null);
  assert.equal(r.session.memory.recent.at(-1).decisions.length,3);
});

test('连续查询就绪图集和原文，只在最终输出应用修改',async()=>{
  const s=await unfinished();
  let calls=0;
  const r=await runTurn(s,{user_text:'查查课文，走廊和教室可以用同一个画风吗？'},{complete({input}){
    calls++;
    const {tools_left,tool_results}=input.agent;
    if(tools_left===2)return JSON.stringify({tool_call:{name:'resources',scenes:['corridor','classroom']}});
    assert.deepEqual(tool_results[0].result.styles.map(x=>x.style_id),['3d_animation']);
    if(tools_left===1)return {tool_call:{name:'source',line:2}};
    assert.match(tool_results[1].result[0].text,/John/);
    return answer({intent:'discuss',assistant_reply:'都可以用3d动漫风。',updates:{pacing:'快速'},defaults:{camera_feel:{label:'平稳'}}});
  }});
  assert.equal(calls,3);
  assert.deepEqual(r.session.draft,s.draft);
  assert.equal(r.session.assistant_reply,'都可以用3d动漫风。');
});

test('话题检索找回窗口外证据，偏好需要原话支持，可以主动撤销',async()=>{
  const note={field:'camera_feel',topic:'运镜',kind:'rejection',summary:'避免手持',quote:'手持让我晕'};
  let r=await runTurn(await unfinished(),{user_text:'手持让我晕'},respond({intent:'discuss',notes:[note,{...note,topic:'瞎猜',quote:'未说过'}]}));
  for(let i=0;i<28;i++)r=await runTurn(r.session,{user_text:'讨论'+i},respond({intent:'discuss'}));
  r=await runTurn(JSON.parse(JSON.stringify(r.session)),{user_text:'我当时为什么不要手持？'},{complete({input}){
    assert.equal(input.agent.preferences.length,1);
    assert.ok(input.agent.recalled.some(row=>row.user_text==='手持让我晕'));
    if(input.agent.tools_left===2)return {tool_call:{name:'recall',query:'第2轮'}};
    assert.equal(input.agent.tool_results[0].result[0].turn,2);
    return answer({intent:'discuss',assistant_reply:'当时你说手持会晕。'});
  }});
  r=await runTurn(r.session,{user_text:'取消运镜偏好'},respond({intent:'discuss',notes:[{...note,kind:'forget',quote:'取消运镜偏好'}]}));
  assert.deepEqual(r.session.memory.notes,[]);
});

test('无歧义时自动采用唯一画风，人物归属有歧义仍要问',async()=>{
  const s=await unfinished();
  const r=await runTurn(s,{user_text:'继续'},respond({defaults:{camera_feel:{label:'自然'},target_duration_range:{min_sec:20,max_sec:35}}}));
  assert.ok(r.can_confirm);
  const text=source_text+'\nHello!';
  const first=await runTurn(null,{source_text:text},once(corridorDraft()));
  const next=await runTurn(first.session,{user_text:'其他你来决定'},respond({updates:{bindings:[{line:3,speaker:'mike'}]}}));
  assert.ok(next.missing.includes('bindings'));
  assert.match(next.session.assistant_reply,/第3行/);
  assert.equal(next.can_confirm,false);
});

test('工具预算、未知工具和越权写入不影响原会话',async()=>{
  const s=await unfinished(), before=structuredClone(s);
  let calls=0;
  await assert.rejects(runTurn(s,{user_text:'查一下'},{complete(){calls++;return {tool_call:{name:'resources'}};}}),/查询次数/);
  assert.equal(calls,3);
  await assert.rejects(runTurn(s,{user_text:'查一下'},{complete:()=>({tool_call:{name:'publish'}})}),/不合规/);
  await assert.rejects(runTurn(s,{user_text:'看看'},respond({defaults:{bindings:[]}})),/禁止字段/);
  assert.deepEqual(s,before);
});

test('局部委托不扩展到其他制作项，保留模型给出的具体理由',async()=>{
  const reply='这段对白靠表情传达情绪，我先用固定镜头，让观众看清人物反应。';
  const r=await runTurn(await unfinished(),{user_text:'镜头你决定'},respond({assistant_reply:reply,
    defaults:{camera_feel:{label:'固定镜头'},target_duration_range:{min_sec:10,max_sec:20}}}));
  assert.equal(r.session.draft.camera_feel.label,'固定镜头');
  assert.equal(r.session.draft.visual_style.style_id,null);
  assert.equal(r.session.draft.target_duration_range.min_sec,null);
  assert.equal(r.session.assistant_reply,reply);
});

test('不采用不兼容的画风和已明确否决的镜头',async()=>{
  const s=await unfinished();
  const first=await runTurn(s,{user_text:'不要手持'},respond({intent:'discuss',
    notes:[{field:'camera_feel',topic:'运镜',kind:'rejection',summary:'不要手持',quote:'不要手持'}]}));
  const next=await runTurn(first.session,{user_text:'剩下的你决定'},respond({
    defaults:{camera_feel:{label:'手持'},visual_style:'minimal_soft'}}));
  assert.equal(next.session.draft.visual_style.style_id,null);
  assert.equal(next.session.draft.camera_feel.label,null);
  assert.equal(next.can_confirm,false);
});

test('整体委托时允许安排可用地点，移除非必要的待选关系',async()=>{
  const first=await runTurn(null,turns[0],mock);
  const next=await runTurn(first.session,{user_text:'剩下的你决定'},respond({
    updates:{locations:corridorDraft().locations}}));
  assert.deepEqual(next.session.draft.relationships,[]);
  assert.equal(next.session.draft.locations[0].type,'corridor');
  assert.equal(next.can_confirm,true);
});
