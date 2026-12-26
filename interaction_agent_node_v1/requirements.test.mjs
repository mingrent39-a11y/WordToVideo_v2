import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runTurn,inspectReadiness,buildScriptInput,validateSession} from './node.mjs';
import {validateDraft,auditDraft} from './contracts.mjs';
import {markdown} from './storage.mjs';
import {prepareScriptInput} from '../script_node_v2/node.mjs';
import {isSilent} from '../shared/creative-fields.mjs';

const source=JSON.parse(await readFile(new URL('../docs/outline-example-bookmark.json',import.meta.url)));
const writer=answer=>({complete:({input})=>structuredClone(typeof answer==='function'?answer(input):answer)});
const note=(quote,extra={})=>({topic:'展示方式',kind:'preference',summary:quote,quote,strength:'must',...extra});
const discuss=notes=>writer({intent:'discuss',reply:'记下了。',notes});
const draft=()=>({brief:{theme:'物件演示',dialogue_mode:'none',target_duration_sec:8,language:'中文'},
  outline:{title:'折叠灯',visual_style:'3d动漫',logline:'折叠灯在桌面上展开。',
    locations:{upsert:[{id:'room',name:'图书馆'}]},
    story_beats:{upsert:[{id:'b1',summary:'折叠灯收在桌面上。',duration_sec:4},
      {id:'b2',summary:'折叠灯沿转轴慢慢打开。',duration_sec:4}]}}});
const edit=(patch,extra={})=>writer({intent:'edit',reply:'已起草。',patch,...extra});
const active=(s,quote)=>s.requirement_checks.find(c=>c.quote===quote && c.status!=='superseded');

test('字幕和旁白禁令可指向明确的零上限，非零和无关限制仍拒绝',async()=>{
  const q='不要翻译、旁白或字幕';
  const {session}=await runTurn(null,q,discuss([note(q,{kind:'rejection'})]));
  const id=active(session,q).id;
  const compose=(value,targets)=>{
    const patch=draft();
    patch.brief.max_subtitle_hanzi=value;
    patch.brief.max_narration_hanzi=0;
    patch.outline.constraints={upsert:[{id:'k1',kind:'text',text:q}]};
    return runTurn(session,'请生成大纲',edit(patch,{requirement_links:[{id,targets}]}));
  };
  const fields=['brief.max_narration_hanzi','brief.max_subtitle_hanzi','outline.constraints[k1]'];
  const result=await compose(0,fields);
  assert.deepEqual(active(result.session,q).targets,fields);
  await assert.rejects(compose(8,fields),/超出修改范围/);
  await assert.rejects(compose(0,['brief.theme']),/超出修改范围/);
  const other='不要翻译';
  const original=await runTurn(null,other,discuss([note(other,{kind:'rejection'})]));
  const patch=draft();
  patch.brief.max_narration_hanzi=0;
  await assert.rejects(runTurn(original.session,'请生成大纲',edit(patch,{requirement_links:[
    {id:active(original.session,other).id,targets:['brief.max_narration_hanzi']}
  ]})),/超出修改范围/);
});

test('澄清时只有真实用户原话，起稿时按稳定编号对应旧要求，交付只含大纲字段',async()=>{
  const quote='一定要看清转轴';
  const first=await runTurn(null,quote,discuss([note(quote),note('红围巾',{topic:'编造'})]));
  const row=active(first.session,quote);
  assert.equal(row.status,'unmapped');
  assert.equal(first.session.revision,0);
  assert(!active(first.session,'红围巾'));
  const compose=await runTurn(first.session,'请直接生成第一版大纲',writer(input=>{
    assert.equal(input.requirement_checks.find(c=>c.quote===quote).id,row.id);
    return {intent:'edit',reply:'已起草。',patch:draft(),
      requirement_links:[{id:row.id,targets:['outline.story_beats[b2]']}]};
  }));
  const check=active(compose.session,quote);
  assert.equal(check.source_turn,1);
  assert.equal(check.status,'mapped');
  assert.deepEqual(compose.session.versions.at(-1).requirement_checks.find(c=>c.id===check.id),check);
  assert(compose.readiness.can_approve,JSON.stringify(compose.readiness.issues));
  const approved=await runTurn(compose.session,{approve:true,script_settings:{style_id:'3d_animation'}});
  const packet=await buildScriptInput(approved.session);
  assert.equal(packet.schema_version,3);
  assert(!('requirement_checks' in packet));
  assert(!JSON.stringify(packet).includes(quote));
  const chat=await runTurn(approved.session,{user_text:'如果换成蓝色会怎样？',discuss_only:true},
    discuss([note('换成蓝色',{topic:'颜色'})]));
  assert(!active(chat.session,'换成蓝色'));
  assert.deepEqual(await buildScriptInput(chat.session),packet);
  assert.deepEqual(chat.session.versions,approved.session.versions);
  assert.equal(chat.session.approved_revision,approved.session.revision);
});

test('硬要求未对应或原目标改写后禁止批准，可用实际字段重新对应',async()=>{
  const q='一定要看清转轴';
  const {session}=await runTurn(null,q,discuss([note(q)]));
  const compose=await runTurn(session,'生成第一版大纲',edit(draft()));
  const row=active(compose.session,q);
  assert.equal(row.status,'unmapped');
  assert(!compose.readiness.can_approve);
  await assert.rejects(runTurn(compose.session,{approve:true}),/转轴/);
  const links=[{id:row.id,targets:['outline.story_beats[b2]']}];
  const patch=summary=>({outline:{story_beats:{upsert:[{id:'b2',summary}]}}});
  const resolved=await runTurn(compose.session,'请补上这个动作',edit(patch('转轴清楚可见，灯臂向上旋转。'),{requirement_links:links}));
  assert.equal(active(resolved.session,q).status,'mapped');
  const changed=await runTurn(resolved.session,{patch:patch('镜头切向墙壁。')});
  assert.equal(active(changed.session,q).status,'unmapped');
  assert.equal(inspectReadiness(changed.session).can_approve,false);
  assert.equal(resolved.session.versions.at(-1).requirement_checks.find(c=>c.id===row.id).status,'mapped');
  await assert.rejects(runTurn(compose.session,'修改第二段',edit(patch('转轴逐步打开。'),{
    requirement_links:[{id:row.id,targets:['outline.constraints[ghost]']}]})),/不存在|超出/);
  await assert.rejects(runTurn(session,'生成第一版大纲',edit(draft(),{
    requirement_links:[{id:'fake',targets:['brief.theme']}]})),/编号不存在/);
});

test('被漏掉的明确禁令写进可见约束，用户明确撤销时只移除原样的自动补项',async()=>{
  const first=await runTurn(null,'不要照片。',discuss([]));
  const compose=await runTurn(first.session,'生成第一版大纲',edit(draft()));
  const row=active(compose.session,'不要照片');
  assert.equal(row.status,'mapped');
  assert.equal(row.strength,'must');
  assert.deepEqual(row.targets,['outline.constraints['+row.id+']']);
  assert.equal(compose.session.draft.outline.constraints[0].text,'不要照片');
  assert.match(compose.reply,/补入创作限制/);
  const next=await runTurn(compose.session,'取消照片限制，改成新标题',edit({outline:{title:'光'}},{
    notes:[note('取消照片限制',{topic:row.topic,kind:'forget'})]}));
  assert.equal(next.session.requirement_checks.find(c=>c.id===row.id).status,'superseded');
  assert.deepEqual(next.session.draft.outline.constraints,[]);
  assert.equal(compose.session.draft.outline.constraints.length,1);
  const scoped=await runTurn(null,'第一段不要照片。',discuss([note('不要照片',{kind:'rejection'})]));
  const second=await runTurn(scoped.session,'生成第一版大纲',edit(draft()));
  assert.deepEqual(second.session.draft.outline.constraints,[]);
  assert.equal(active(second.session,'不要照片').status,'unmapped');
});

test('恢复会话时重新核验要求出处和目标，旧项目可以没有核对记录',async()=>{
  const first=await runTurn(null,'不要照片。不要太慢。',discuss([]));
  const {session}=await runTurn(first.session,'生成第一版大纲',edit(draft()));
  assert.deepEqual(session.draft.outline.constraints.map(r=>r.text),['不要照片']);
  const copy=structuredClone(session);
  delete copy.requirement_checks;
  delete copy.versions[0].requirement_checks;
  assert.doesNotThrow(()=>validateSession(copy));
  for(const mutate of [
    s=>s.requirement_checks[0].source_turn=2,
    s=>s.versions[0].requirement_checks[0].quote='凭空补的要求',
    s=>s.versions[0].requirement_checks[0].targets=['outline.constraints[missing]'],
    s=>s.requirement_checks.push(s.requirement_checks[0])
  ]) {
    const invalid=structuredClone(session);
    mutate(invalid);
    assert.throws(()=>validateSession(invalid),/要求/);
  }
});

test('时长硬冲突不能用另一字段遮盖，明确改口后旧要求可追溯',async()=>{
  const initial=await runTurn(null,'10秒',discuss([note('10秒',{topic:'时长'})]));
  const compose=await runTurn(initial.session,'生成第一版大纲',edit(draft()));
  assert.equal(active(compose.session,'10秒').status,'conflict');
  assert(!compose.readiness.can_approve);
  const revise=await runTurn(compose.session,'改为8秒，并把标题换成光',edit({outline:{title:'光'}},{
    notes:[note('改为8秒',{topic:'时长',targets:['brief.target_duration_sec']})]}));
  assert.equal(active(revise.session,'改为8秒').status,'mapped');
  assert.equal(revise.session.requirement_checks.find(c=>c.quote==='10秒').status,'superseded');
  assert(revise.readiness.can_approve,JSON.stringify(revise.readiness.issues));
});

test('新制作字段兼容 V3 和旧草稿，静音和无对白独立校验，导出中显示段落目的和范围',async()=>{
  const copy=()=>structuredClone(source);
  const packet=prepareScriptInput(copy(),{style_id:'3d_animation'});
  assert.deepEqual(packet.production_settings,{aspect_ratio:'16:9',audio_mode:'silent'});
  assert.equal(packet.story_beats[1].purpose,source.outline.story_beats[1].purpose);
  assert.equal(packet.constraints[3].kind,'visibility');
  assert.deepEqual(packet.constraints[3].entity_ids,['bookmark','book']);
  const old=copy();
  delete old.brief.audio_mode;
  delete old.brief.aspect_ratio;
  assert(isSilent(old));
  old.outline.constraints=old.outline.constraints.filter(c=>c.kind!=='audio');
  assert.equal(isSilent(old),false);
  assert(!('production_settings' in prepareScriptInput(old,{style_id:'3d_animation'})));
  for(const change of [d=>d.brief.aspect_ratio='2:3',d=>d.brief.audio_mode='none',
    d=>d.outline.story_beats[0].purpose=' ',d=>d.outline.constraints[0].kind='unknown',
    d=>d.outline.constraints[0].entity_ids=['missing'],d=>d.outline.constraints[0].entity_ids=['book','book']]){
    const d=copy();change(d);
    assert.throws(()=>validateDraft(d));
    assert.throws(()=>prepareScriptInput(d,{style_id:'3d_animation'}));
  }
  const conflict=copy();
  conflict.brief.audio_mode='auto';
  assert(auditDraft(conflict).findings.some(f=>f.code==='audio_conflict'));
  assert.throws(()=>prepareScriptInput(conflict,{style_id:'3d_animation'}),/静音限制/);
  conflict.brief.audio_mode='silent';
  conflict.outline.story_beats[1].narration='旁白';
  assert(auditDraft(conflict).findings.some(f=>f.code==='audio_conflict'));
  assert.throws(()=>prepareScriptInput(conflict,{style_id:'3d_animation'}));
  const {brief,outline}=copy();
  brief.aspect_ratio='9:16';
  for(const [key,value] of Object.entries(outline))if(Array.isArray(value)){
    if(value.length)outline[key]={upsert:value};
    else delete outline[key];
  }
  const {session}=await runTurn(null,{patch:{brief,outline}});
  const s=validateSession(session);
  const text=markdown(s);
  for(const phrase of ['画幅','9:16','全片静音','段落目的','第 2 段 · 蓝色书签、精装书'])assert(text.includes(phrase),phrase);
  assert(!text.includes('undefined'));
});
