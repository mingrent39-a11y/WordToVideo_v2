import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {runTurn,createSession,inspectReadiness,buildScriptInput,inspectScriptHandoff} from './node.mjs';
import {turnMode} from './conversation.mjs';
import {markdown} from './storage.mjs';
import {cases} from './integration/cases.mjs';

const installed=existsSync(new URL('../script_node_v2/input.mjs',import.meta.url));
const receiver=installed?test:test.skip;
const example=async id=>JSON.parse(await readFile(new URL('./integration/evidence/'+id+'.json',import.meta.url),'utf8'));
const patch=()=>({
  brief:{dialogue_mode:'allowed',language:'中文口语',dialogue_count:1},
  outline:{title:'门外',logline:'阿宁发现一封旧信。',visual_style:'柔和的水彩绘本质感，保留纸纹。',
    characters:{upsert:[{id:'a',name:'阿宁',description:'年轻木匠。'},{id:'b',name:'阿晴',description:'收信人。仅在末段中文旁白中提及，不出镜。'}]},
    story_beats:{upsert:[
      {id:'b1',summary:'阿宁拾起旧信。',dialogue_slots:[],action_order:['拾起旧信']},
      {id:'b2',summary:'阿宁打开信封，找到相片。',dialogue_slots:[{speaker_id:'a',text:'是你。'}],reveal_terms:['相片'],narration:'这是阿晴寄回的信。'}
    ]}
  }
});
const draft=async (p=patch())=>runTurn(null,{patch:p});
const manual=({brief,outline})=>({brief,outline:Object.fromEntries(Object.entries(outline)
  .map(([k,v])=>[k,Array.isArray(v)?{upsert:v}:v]))});

test('原始八组创作的澄清与起稿轮次均被正确识别，动作顺序不同于推迟写稿',()=>{
  for (const [id,spec] of Object.entries(cases)) {
    const modes=spec.turns.map(t=>turnMode(createSession(),t.user_text??t).mode);
    assert.equal(modes.indexOf('compose'),['science','canal','archive'].includes(id)?2:1,id);
  }
  for (const msg of ['请按刚才聊的直接生成完整大纲。','先靠近灯，再回到原位。请直接生成完整大纲。','先看旧印，再叠合，最后才说名字。请直接生成完整大纲。'])
    assert.equal(turnMode(createSession(),msg).mode,'compose',msg);
  for (const msg of ['刚才你就直接生成大纲了，为什么？','先和我聊清楚，再生成大纲','听我说完再写，先聊聊。','主角说「直接生成大纲」，先不动笔。','等我确认以后再写大纲','先确定人物再出一版大纲'])
    assert.equal(turnMode(createSession(),msg).mode,'clarify',msg);
});

receiver('预检映射清楚的语言、画风与人物权限。原始创作说明和对白安排完整保留',async()=>{
  const result=await draft();
  const {session,script_preflight:pre}=result;
  assert.equal(pre.preflight_ok,true,pre.issues.join('/'));
  assert.equal(pre.ready,false);
  assert.equal(pre.preview.dialogue_policy.language,'zh-CN');
  assert.equal(pre.preview.dialogue_policy.exact_lines,1);
  assert.equal(pre.settings.style_id,'watercolor_picture_book');
  assert.deepEqual(pre.preview.mentioned_only,['阿晴']);
  assert.equal(result.script_input,undefined);
  await assert.rejects(buildScriptInput(session),/确认/);
  const {script_input:p}=await runTurn(session,{approve:true,script_settings:{}});
  assert.deepEqual(p.story_beats,session.draft.outline.story_beats);
  assert.equal(p.creative_brief.language,'中文口语');
  assert.equal(p.characters[1].visibility,'mentioned_only');
  assert.equal(session.draft.outline.characters[1].visibility,undefined);
  for (const label of ['全片对白句数','发言顺序','首次揭示','动作顺序']) assert.match(markdown(session),new RegExp(label));
});

receiver('自由、混合、否定画风不能猜测或提前确认，预检不隐藏语言问题',async()=>{
  for (const style of ['冷白纸雕','不要用水彩绘本','扁平矢量插画或水彩绘本','3D动漫风除外']) {
    const p=patch();
    p.outline.visual_style=style;
    const {session,script_preflight:r}=await draft(p);
    assert(r.needs_style,style);
    assert.equal(r.settings.style_id,null);
    assert.equal(r.preview.visual_style,null);
    await assert.rejects(runTurn(session,{approve:true,script_settings:{}}),/画风/);
    await assert.rejects(runTurn(session,{approve:true,script_settings:{style_id:'missing'}}),/画风/);
    assert.equal(session.approved_revision,null);
    const done=await runTurn(session,{approve:true,script_settings:{style_id:'flat_vector'}});
    assert.equal(done.script_input.visual_style.style_id,'flat_vector');
    assert.equal(done.script_input.creative_brief.visual_style,style);
  }
  const p=patch();
  p.outline.visual_style='冷白纸雕';
  p.brief.language='日语';
  const {session,script_preflight:r}=await draft(p);
  assert(r.needs_style && r.issues.some(s=>s.includes('中英双语')));
  assert(!r.preview);
  await assert.rejects(runTurn(session,{approve:true,script_settings:{style_id:'minimal_soft'}}),/中英双语/);
  await assert.rejects(runTurn(session,{script_settings:{}}),/确认/);
  assert.equal(session.revision,1);
});

receiver('清晰文本可推断仅提及，不能覆盖冲突的明确权限，或让禁用角色发言',async()=>{
  const p=patch();
  const actor=p.outline.characters.upsert[1];
  actor.visibility='on_screen';
  const r=await draft(p);
  assert.match(r.script_preflight.issues.join('/'),/出镜权限/);
  await assert.rejects(runTurn(r.session,{approve:true,script_settings:{}}),/出镜权限/);
  delete actor.visibility;
  actor.description='收信人。';
  p.outline.constraints={upsert:[{id:'k1',text:'阿晴全程不出镜，也不发声。'}]};
  assert.deepEqual((await draft(p)).script_preflight.preview.mentioned_only,['阿晴']);
  p.outline.story_beats.upsert[1].dialogue_slots[0].speaker_id='b';
  assert.match((await draft(p)).script_preflight.issues.join('/'),/说话人/);
  p.outline.constraints.upsert[0].text='阿晴第一段不出镜。';
  actor.description='不出现其他人。';
  assert.deepEqual((await draft(p)).script_preflight.preview.mentioned_only,[]);
});

test('回放上次真实广告，局部改稿不得静默改标题，点选同步后保留旧版且必须重新批准',async()=>{
  const {previous,doc}=await example('ad');
  const start=await draft(manual(previous));
  const next=await runTurn(start.session,{patch:manual(doc)});
  assert.equal(next.readiness.can_approve,false);
  const old=next.readiness.findings.find(f=>f.code==='stale_copy');
  assert.deepEqual(old.paths,['title','logline']);
  assert.equal(next.session.draft.outline.title,doc.outline.title);
  await assert.rejects(runTurn(next.session,{approve:true}),/旧文案/);
  await assert.rejects(runTurn(next.session,{sync_copies:1}),/版本/);
  const synced=await runTurn(next.session,{sync_copies:2});
  assert(synced.readiness.can_approve);
  assert.equal(synced.session.revision,3);
  assert.deepEqual(synced.changes.map(c=>c.field),['title','logline']);
  assert(!JSON.stringify(synced.session.draft).includes(old.old));
  assert(JSON.stringify(synced.session.versions[1]).includes(old.old));
  assert(!synced.script_input);
  const restored=await runTurn(synced.session,{restore:{revision:1}});
  assert.deepEqual(restored.readiness.issues,[]);
  assert.deepEqual(restored.session.draft,start.session.draft);
});

test('回放真实修伞稿，重复放下剪刀被拦截，补入拿起动作后解除',async()=>{
  const {doc}=await example('repair');
  const broken=await draft(manual(doc));
  assert.match(broken.readiness.issues.join('/'),/放下剪刀/);
  const b=doc.outline.story_beats[2];
  const fix={id:b.id,summary:b.summary.replace('放下剪刀','重新拿起剪刀，剪去线头后放下剪刀')};
  const valid=await runTurn(broken.session,{patch:{outline:{story_beats:{upsert:[fix]}}}});
  assert(!valid.readiness.issues.some(i=>i.includes('放下剪刀')));
  assert.equal(valid.changes.length,1);
});

test('局部无旁白不能误伤其他段。精确位置的违规仍然阻止确认',async()=>{
  const p=patch();
  p.outline.constraints={upsert:[{id:'k1',text:'开场部分禁止旁白。',beat_id:'b1'}]};
  const {session}=await draft(p);
  assert.deepEqual(inspectReadiness(session).issues,[]);
  p.outline.story_beats.upsert[0].narration='开场。';
  assert.match((await draft(p)).readiness.issues.join('/'),/旁白/);
  p.outline.constraints.upsert[0]={id:'k1',text:'第一、二段禁止旁白。'};
  assert.equal((await draft(p)).readiness.findings.filter(f=>f.code==='forbidden_narration').length,2);
  const old=await example('archive-cues');
  assert.deepEqual((await draft(manual(old.doc))).readiness.issues,[]);
});

test('真实适配器的修订自动通读全稿，只采纳有可核对原文的冲突，不越权修改',async()=>{
  const {session}=await draft();
  const calls=[];
  const edit={intent:'edit',reply:'只改第二段。',patch:{outline:{story_beats:{upsert:[{id:'b2',summary:'阿宁从未拾起旧信，却已经看到了相片。'}]}}}};
  const model={reviewEdits:true,complete({input}){
    calls.push(input);
    if (input.task==='review') return {summary:'事件相互冲突。',findings:[
      {kind:'conflict',evidence:['阿宁拾起旧信。','阿宁从未拾起旧信'],issue:'拾信经历不一致。',fix:'按首段衔接。'},
      {kind:'conflict',evidence:['不存在的旧版'],issue:'伪造引文',fix:'不应保留'}
    ]};
    return edit;
  }};
  const next=await runTurn(session,'只改第二段，让她未曾拾起信。',model);
  assert.equal(calls.length,2);
  assert.deepEqual(calls[1].recent_edit.fields,['story_beats[b2]']);
  assert.equal(next.session.review.turn,next.session.turn_number);
  assert.equal(next.session.review.omitted,1);
  assert.equal(next.readiness.can_approve,false);
  assert.deepEqual(next.session.draft.outline.story_beats[0],session.draft.outline.story_beats[0]);
  await assert.rejects(runTurn(next.session,{approve:true}),/拾信经历/);
  const retry=await runTurn(session,'只改第二段。',{reviewEdits:true,complete:({input})=>input.task?'bad json':edit});
  assert.match(retry.reply,/审阅未完成/);
  assert.equal(retry.session.revision,2);
  if (installed) assert(!('script_input' in await inspectScriptHandoff(next.session)));
});

test('标题省略末尾句号也需同步，短语作为其他词的一部分时不误改',async()=>{
  const p=patch();
  p.outline.title='品牌，陪你去远方';
  p.outline.logline='短片以「品牌，陪你去远方」收尾。';
  p.outline.story_beats.upsert[1].subtitle='品牌，陪你去远方。';
  const start=await draft(p);
  const updated=await runTurn(start.session,{patch:{outline:{story_beats:{upsert:[{id:'b2',subtitle:'品牌，一起出发。'}]}}}});
  const synced=await runTurn(updated.session,{sync_copies:updated.session.revision});
  assert.equal(synced.session.draft.outline.title,'品牌，一起出发');
  assert.equal(synced.session.draft.outline.logline,'短片以「品牌，一起出发」收尾。');
  assert.equal(synced.session.draft.outline.story_beats[1].subtitle,'品牌，一起出发。');
  assert(synced.readiness.can_approve);
  assert.equal(synced.session.approved_revision,null);
});

test('改写段落却忘记同步原动作会引导修正，明确更新过顺序的近义改写只提示核对',async()=>{
  const start=await draft();
  const change=beat=>runTurn(start.session,{patch:{outline:{story_beats:{upsert:[{id:'b1',...beat}]}}}});
  const broken=await change({summary:'阿宁走到门边，没有碰桌上的信。'});
  assert(!broken.readiness.can_approve);
  assert.equal(broken.readiness.findings.find(f=>f.code==='old_action').severity,'error');
  const corrected=await change({summary:'阿宁走到门边。',action_order:['走到门边']});
  assert(corrected.readiness.can_approve);
  const revised=await change({summary:'阿宁走到门边，弯腰拾起一封旧信。',action_order:['走到门边','拾起旧信']});
  assert(revised.readiness.can_approve);
  assert.equal(revised.readiness.findings.find(f=>f.code==='old_action').severity,'warning');
});

test('只在首稿空集合中兼容模型给出的完整列表，既有段落不能用数组隐式删除',async()=>{
  const model={correctInvalidOutput:true,complete:()=>({intent:'edit',reply:'写好了。',patch:{
    brief:{dialogue_mode:'none'},outline:{title:'雨声',visual_style:'水彩绘本',logline:'雨点落在叶子上。',
    characters:[],props:[],story_beats:[{id:'b1',summary:'雨滴落下。',subtitle:''}]}
  }})};
  const result=await runTurn(null,'请直接生成一部雨声短片的大纲。',model);
  assert.equal(result.session.draft.outline.story_beats[0].subtitle,null);
  assert.equal(result.session.revision,1);
  await assert.rejects(runTurn(result.session,'改成冬天。',model),/应为对象/);
  await assert.rejects(runTurn(result.session,{patch:{outline:{story_beats:[]}}}),/应为对象/);
  assert.equal(result.session.draft.outline.story_beats.length,1);
});

receiver('不出现画面文字不等于信封不出镜，显式全片不出镜的对象单独处理',async()=>{
  const p=patch();
  p.outline.props={upsert:[{id:'p1',name:'信封',description:'浅色信封，结尾添上一朵手绘雨云，不出现可读文字。'},
    {id:'p2',name:'旧书',description:'全片不出镜。'}]};
  const {script_preflight:pre}=await draft(p);
  assert.deepEqual(pre.preview.mentioned_only,['阿晴','旧书']);
  assert(!pre.preview.mentioned_only.includes('信封'));
});

receiver('预检后，跨句语言、动作、首次揭示安排原样进入 V3，无法匹配的先决动作会阻止交付',async()=>{
  const p=patch();
  const b=p.outline.story_beats.upsert[1];
  b.action_order=['打开信封'];
  b.dialogue_slots[0].language='中文';
  b.dialogue_slots[0].after_action=b.reveal_after='打开信封';
  const res=await draft(p);
  assert(res.script_preflight.preflight_ok,res.script_preflight.issues.join('/'));
  assert.deepEqual((await runTurn(res.session,{approve:true,script_settings:{}})).script_input.story_beats[1],b);
  b.action_order=['打开纸袋'];
  assert.match((await draft(p)).script_preflight.issues.join('/'),/先决动作/);
});

test('格式里既写总时长又写单段时长，二者分开检查',async()=>{
  const p=patch();
  p.brief.target_duration_sec=20;
  for (const b of p.outline.story_beats.upsert) b.duration_sec=10;
  for (const format of ['20秒故事片，两段，每段10秒','两段各 10 秒，共 20 秒','10秒×2段，共20秒']) {
    p.brief.format=format;
    assert.deepEqual((await draft(p)).readiness.issues,[],format);
  }
  p.brief.format='30秒故事片，每段10秒';
  assert.match((await draft(p)).readiness.issues.join('/'),/30 秒/);
});

test('同段正文引用旧字幕时，只同步作者明确指定的原句，跨段和标题仍待确认',async()=>{
  const p=patch();
  const old='书页，站稳了。',next='书页，展开吧。';
  p.outline.title='书页，站稳了';
  p.outline.constraints={upsert:[{id:'k1',text:'结尾字幕要求逐字显示「'+old+'」',required_text:old,beat_id:'b2'}]};
  Object.assign(p.outline.story_beats.upsert[1],{summary:'旁边的旧书立在桌上。出现字幕「'+old+'」。',subtitle:old});
  const {session}=await draft(p);
  const model={complete:()=>({intent:'edit',reply:'更新末段。',patch:{outline:{
    story_beats:{upsert:[{id:'b2',subtitle:next}]},
    constraints:{upsert:[{id:'k1',text:'结尾字幕要求逐字显示「'+next+'」',required_text:next,beat_id:'b2'}]}
  }}})};
  const edited=await runTurn(session,'只改结尾，把字幕替换成「'+next+'」，创作限制也同步替换。',model);
  assert.deepEqual(edited.changes.map(c=>c.field),['story_beats[b2]','constraints[k1]']);
  assert(edited.session.draft.outline.story_beats[1].summary.includes(next));
  assert.equal(edited.session.draft.outline.title,'书页，站稳了');
  const synced=await runTurn(edited.session,{sync_copies:2});
  assert.equal(synced.session.draft.outline.title,'书页，展开吧');
  assert(synced.readiness.can_approve);
});

test('改写删掉后文沿用的前置动作，隔一版仍须处理，改用同义动作或同步结果后恢复',async()=>{
  const p=patch();
  p.outline.story_beats.upsert[0].summary='阿宁剪开信封一角。';
  delete p.outline.story_beats.upsert[0].action_order;
  p.outline.story_beats.upsert[1].summary='阿宁把被剪开的信封递出去，相片滑出来。';
  const {session}=await draft(p);
  const edit=(s,summary,id='b1')=>runTurn(s,{patch:{outline:{story_beats:{upsert:[{id,summary}]}}}});
  const gap=await edit(session,'阿宁准备剪开信封一角，却停住了。');
  assert.equal(gap.readiness.can_approve,false);
  assert.equal(gap.readiness.findings.find(f=>f.code==='lost_transition').previous_beat_id,'b1');
  await assert.rejects(runTurn(gap.session,{approve:true}),/剪开/);
  const later=await runTurn(gap.session,{patch:{outline:{title:'另一封信'}}});
  assert.match(later.readiness.issues.join('/'),/剪开/);
  assert((await edit(later.session,'阿宁划开信封一角。')).readiness.can_approve);
  assert((await edit(gap.session,'阿宁把完整的信封递出去，相片仍在口袋里。','b2')).readiness.can_approve);
  const initial=structuredClone(p);
  initial.outline.story_beats.upsert[0].summary='阿宁手里有个旧信封。';
  assert((await draft(initial)).readiness.can_approve,'首稿无已删除的前提');
});

test('首稿同级列表错嵌一层时无损归位，若同级已有内容或出现未知键则拒绝',async()=>{
  const fresh=()=>({intent:'edit',reply:'完成。',patch:patch()});
  const response=fresh(),o=response.patch.outline;
  o.story_beats.characters=o.characters;
  delete o.characters;
  const write=()=>runTurn(null,'直接生成一版关于旧信的大纲。',{correctInvalidOutput:true,complete:()=>structuredClone(response)});
  const first=await write();
  assert.equal(first.session.draft.outline.characters.length,2);
  assert.equal(first.session.draft.outline.story_beats.length,2);
  o.characters={upsert:[]};
  await assert.rejects(write(),/characters/);
  delete o.characters;
  o.story_beats.secret={upsert:[]};
  await assert.rejects(write(),/secret/);
});

test('局部审阅只附带改动段落旧摘要，旧稿引文不能拦下新稿',async()=>{
  const {session}=await draft();
  let recent;
  const model={reviewEdits:true,complete:({input})=>{
    if (input.task!=='review') return {intent:'edit',reply:'已改。',patch:{outline:{story_beats:{upsert:[{id:'b1',summary:'阿宁拾起旧信，吹去灰尘。'}]}}}};
    recent=input.recent_edit;
    return {summary:'一致。',findings:[{kind:'conflict',evidence:['阿宁拾起旧信。','打开信封'],issue:'读了旧稿。',fix:'无须改动。'}]};
  }};
  const result=await runTurn(session,'只改第一段，拾起旧信后吹去灰尘。',model);
  assert.deepEqual(recent.previous_beats,[{id:'b1',summary:'阿宁拾起旧信。'}]);
  assert(result.readiness.can_approve);
  assert.equal(result.session.review.findings[0].kind,'advice');
});

test('后段才揭晓的词若出现在片名中提示核对，不越权改名或阻止确认',async()=>{
  const p=patch();
  p.outline.title='最后一张相片';
  const r=await draft(p);
  const found=r.readiness.findings.find(f=>f.code==='title_spoiler');
  assert.equal(found.severity,'warning');
  assert.equal(r.session.draft.outline.title,p.outline.title);
  assert(r.readiness.can_approve);
  assert(r.script_preflight.warnings.some(w=>w.includes('相片')));
  const fixed=await runTurn(r.session,{patch:{outline:{title:'一封旧信'}}});
  assert(!fixed.readiness.findings.some(f=>f.code==='title_spoiler'));
});

test('旧字幕残留在道具、旁白和对白时全部列出，同步标题时不误伤引号以外的普通用词',async()=>{
  const p=patch();
  p.outline.title='「回家吧」和回家吧台';
  p.outline.props={upsert:[{id:'card',name:'名片',description:'印着「回家吧」。'}]};
  const b=p.outline.story_beats.upsert[1];
  b.subtitle=b.narration=b.dialogue_slots[0].text='回家吧。';
  const old=await draft(p);
  const edited=await runTurn(old.session,{patch:{outline:{story_beats:{upsert:[{id:'b2',subtitle:'启程吧。'}]}}}});
  const paths=edited.readiness.findings.filter(f=>f.code==='stale_copy').flatMap(f=>f.paths);
  assert.deepEqual(paths.sort(),['props[card].description','story_beats[b2].dialogue_slots[0]','story_beats[b2].narration','title'].sort());
  const synced=await runTurn(edited.session,{sync_copies:2});
  assert.equal(synced.session.draft.outline.title,'「启程吧」和回家吧台');
  assert.equal(synced.session.draft.outline.props[0].description,'印着「回家吧」。');
  assert(!synced.readiness.can_approve);
});

test('恢复原始完整故事后放弃的前提动作不污染恢复稿',async()=>{
  const p=patch();
  p.outline.story_beats.upsert[1].summary='阿宁拿起被剪开的信封，看着相片。';
  const first=await draft(p);
  const next=await runTurn(first.session,{patch:{outline:{story_beats:{upsert:[{id:'b1',summary:'阿宁拾起旧信，剪开信封。'}]}}}});
  const restored=await runTurn(next.session,{restore:{revision:1}});
  assert.deepEqual(restored.readiness.findings,first.readiness.findings);
});
