import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdtemp,readdir,readFile,rm} from 'node:fs/promises';
import {basename,join} from 'node:path';
import {tmpdir} from 'node:os';
import {classroomExample} from './example.mjs';
import {runTurn,inspectScriptHandoff,buildScriptInput} from './node.mjs';
import {saveSession,loadSession,exportOutline} from './storage.mjs';
import {runCli} from './cli.mjs';

const installed=existsSync(new URL('../script_node_v2/input.mjs',import.meta.url));
const fixture=name=>new URL('../script_node_v2/examples/creative/'+name+'.json',import.meta.url);
const json=async path=>JSON.parse(await readFile(path,'utf8'));
const run=installed?test:test.skip;
const patch=async(s,patch)=>(await runTurn(s,{patch})).session;
const approve=s=>runTurn(s,{approve:true});
const send=(s,style_id,revision=s.revision)=>runTurn(s,{script_handoff:{revision,settings:style_id?{style_id}:{}}});
const template=()=>({brief:{language:'中文',dialogue_mode:'none',target_duration_sec:12,max_subtitle_hanzi:10},outline:{
  title:'水珠',logline:'水珠逐渐汇合，展现布料的防泼水效果。',visual_style:'柔和的斜侧光，能看清纤维。',
  story_beats:{upsert:[{id:'b1',summary:'小水珠落在织物上，彼此靠近。',duration_sec:5,entity_ids:['cloth'],narration:'两颗水珠相遇。'},
    {id:'b2',summary:'汇成大水珠，沿斜面滚走。',duration_sec:7,entity_ids:['cloth'],subtitle:'轻松滚落'}]},
  props:{upsert:[{id:'cloth',name:'布样',description:'蓝灰色的细纹织物。'}]},
  constraints:{upsert:[{id:'k1',beat_id:'b2',text:'结尾字幕为「轻松滚落」',required_text:'轻松滚落'}]}
}});
async function temporary(t) {
  const dir=await mkdtemp(join(tmpdir(),'script-handoff-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}
async function fromOutline({brief,outline,locked_dialogue}) {
  const {session}=await runTurn(null,{sources:[{kind:'dialogue',
    text:locked_dialogue.map(l=>l.speaker+': '+l.text).join('\n')}]});
  return patch(session,{brief,outline:Object.fromEntries(Object.entries(outline)
    .map(([k,v])=>[k,Array.isArray(v)?{upsert:v}:v]))});
}

test('确认不依赖联网或剧本模型。缺少 V3 协议时仍支持独立大纲',async()=>{
  const draft=await classroomExample();
  const result=await runTurn(draft,'确认大纲！',{complete:()=>assert.fail('确认不应调用模型')});
  assert.equal(result.readiness.stage,'approved');
  assert.equal(result.script_handoff.available,installed);
  assert.equal(result.workflow_input,undefined);
  assert.equal(result.session.delivery,undefined);
  if (installed) assert.equal(result.script_input.schema_version,3);
  else {
    assert.equal(result.script_input,undefined);
    assert.match(result.reply,/未找到剧本/);
  }
});

run('未确认、伪造确认、混合操作和过期版本均不能交付',async()=>{
  const draft=await classroomExample();
  assert.equal((await inspectScriptHandoff(draft)).ready,false);
  await assert.rejects(buildScriptInput(draft),/确认/);
  await assert.rejects(send(draft),/确认/);
  await assert.rejects(buildScriptInput({...draft,approved_revision:draft.revision}),/确认/);
  await assert.rejects(runTurn(draft,{approve:true,script_handoff:{revision:draft.revision}}),/分别提交/);
  const {session:s}=await approve(draft);
  await assert.rejects(send(s,null,0),/版本/);
  await assert.rejects(runTurn(s,{base_turn:s.turn_number-1,script_handoff:{revision:s.revision}}),/会话已变化/);
  await assert.rejects(buildScriptInput(s,{workflow:true}),/不允许/);
  await assert.rejects(send(s,'made_up'),/画风/);
  const pending=buildScriptInput(s);
  s.draft.outline.story_beats[0].summary='不应出现在包里';
  assert.deepEqual((await pending).story_beats,draft.draft.outline.story_beats);
  await assert.rejects(buildScriptInput(s),/版本记录/);
});

run('确认时交付一次，继续讨论不重复，原句、绑定、身份及完整稿件隔离',async()=>{
  const s=await classroomExample();
  const {script_input:p,session:approved}=await approve(s);
  const {validateScriptInput}=await import('../script_node_v2/input.mjs');
  validateScriptInput(p);
  assert.equal(p.schema_version,3);
  assert.deepEqual(p.story_beats,s.draft.outline.story_beats);
  assert.equal(p.logline,s.draft.outline.logline);
  assert.equal(p.creative_brief.camera_feel,s.draft.outline.camera_feel);
  assert.deepEqual(p.constraints,s.draft.outline.constraints);
  assert.deepEqual(p.timing,{mode:'exact',target_duration_sec:18});
  assert.deepEqual(p.locked_dialogue.map(l=>l.id),p.story_beats.flatMap(b=>b.line_ids));
  assert.deepEqual(p.locked_dialogue.map(l=>l.speaker),['c1','c2','c1']);
  assert.deepEqual(p.locked_dialogue.map(l=>l.text),s.draft.locked_dialogue.map(l=>l.text));
  for (const key of ['messages','preferences','versions','sources','session_id','outline','direction_spec','suggestions','workflow_input'])
    assert.ok(!Object.hasOwn(p,key),key);
  assert.ok(!JSON.stringify(p).includes('课堂原句'));
  const next=await runTurn(approved,'只聊聊结尾',{complete:()=>({intent:'discuss',reply:'保留现有动作。'})});
  assert.equal(next.script_input,undefined);
  assert.deepEqual(await buildScriptInput(next.session),p);
  const old=structuredClone(approved);
  delete old.script_delivery;
  assert.deepEqual(await buildScriptInput(old),p);
  p.story_beats[0].summary='外部编辑';
  assert.deepEqual(approved.draft,s.draft);
  const revised=await runTurn(approved,{source_edit:{source_id:'s1',text:s.sources[0].text.replace('the star','the red star')}});
  assert.equal(revised.session.script_delivery,undefined);
  await assert.rejects(buildScriptInput(revised.session),/确认/);
  const again=await approve(revised.session);
  assert.equal(again.script_input.locked_dialogue[1].text,'Look at the red star.');
  assert.equal(again.script_input.locked_dialogue[1].id,'s1_l2');
});

run('自由画风仅补制作映射，无演员和地点也能交付。改稿及恢复都须重新确认',async t=>{
  const source=await patch(null,template());
  const first=await approve(source);
  assert.equal(first.script_input,undefined);
  assert(first.script_handoff.needs_style);
  assert.equal(first.readiness.stage,'approved');
  assert.equal((await inspectScriptHandoff(first.session,{style_id:'minimal_soft'})).ready,true);
  await assert.rejects(buildScriptInput(first.session),/画风/);
  const {session:s,script_input:p}=await send(first.session,'minimal_soft');
  assert.deepEqual(s.draft,source.draft);
  assert.equal(s.revision,source.revision);
  assert.equal(p.visual_style.style_id,'minimal_soft');
  assert.equal(p.creative_brief.visual_style,source.draft.outline.visual_style);
  assert.deepEqual(p.characters,[]);
  assert.deepEqual(p.locations,[]);
  assert.deepEqual(p.story_beats,source.draft.outline.story_beats);
  assert.deepEqual(p.dialogue_policy,{mode:'none',language:'zh-CN',allow_subtitles:true,allow_narration:true,max_subtitle_hanzi:10});
  const root=await temporary(t);
  await saveSession(root,s);
  assert.deepEqual(await buildScriptInput(await loadSession(root)),p);
  const edited=await patch(s,{outline:{title:'水相逢'}});
  assert.equal(edited.script_delivery,undefined);
  await assert.rejects(buildScriptInput(edited),/确认/);
  const second=await approve(edited);
  assert.equal(second.script_input.visual_style.style_id,'minimal_soft');
  assert.equal(second.script_input.creative_brief.title,'水相逢');
  const restored=await runTurn(second.session,{restore:{revision:source.revision}});
  await assert.rejects(buildScriptInput(restored.session),/确认/);
  assert.deepEqual((await approve(restored.session)).script_input,p);
  const restyled=await approve(await patch(s,{outline:{visual_style:'手绘复古海报'}}));
  assert(restyled.script_handoff.needs_style);
  assert.equal(restyled.script_input,undefined);
});

run('长稿、中文对白和多场拆分的交付可在剧本节点离线回放',async()=>{
  const {prepareScriptInput,runScript}=await import('../script_node_v2/node.mjs');
  for (const [name,output,seconds,scenes] of [['clock','clock_response',300,8],['outline','model_output',20,4]]) {
    const doc=await json(fixture(name));
    assert.ok(doc.outline.story_beats.map(b=>b.summary).join('').length>150);
    const result=await approve(await fromOutline(doc));
    const packet=JSON.parse(JSON.stringify(result.script_input));
    assert.deepEqual(packet,prepareScriptInput(doc));
    if (name==='clock') assert.deepEqual(packet,await json(new URL('./examples/clock/script_input.json',import.meta.url)));
    const script=await runScript(packet,{complete:({input})=>{
      assert.deepEqual(input,packet);
      return json(fixture(output));
    }});
    assert.equal(script.seconds,seconds);
    assert.equal(script.outline_review.beats.length,doc.outline.story_beats.length);
    assert.equal(Object.keys(script.script).filter(k=>k.startsWith('scene_')).length,scenes);
    assert.deepEqual(script.warnings,[]);
    assert.deepEqual(Object.keys(script.packages),['action_input','art_input','scene_input']);
  }
});

run('保留老稿中明示的秒数、字幕和旁白，控制原始梗概长度，不截断全文',async()=>{
  const draft=await patch(null,{brief:{target_duration_sec:12},outline:{visual_style:'flat_vector',logline:'云过山头。',
    story_beats:{upsert:[{id:'b1',summary:'0–5 秒 云影投在山上。\n旁白：“云来了。”'},
      {id:'b2',summary:'5–12 秒 云散。\n字幕：“天晴了。”'}]}}});
  const {script_input:p}=await approve(draft);
  assert.deepEqual(p.story_beats.map(b=>b.duration_sec),[5,7]);
  assert.equal(p.story_beats[0].narration,'云来了。');
  assert.equal(p.story_beats[1].subtitle,'天晴了。');
  assert.equal(p.story_beats[1].summary,draft.draft.outline.story_beats[1].summary);
  assert.equal(draft.draft.outline.story_beats[0].duration_sec,undefined);
  const long=await approve(await patch(draft,{outline:{logline:'长'.repeat(151)}}));
  assert.equal(long.script_input,undefined);
  assert.equal(long.readiness.stage,'approved');
  assert.match(long.script_handoff.issues.join(' '),/logline.*150/);
  const unsupported=await approve(await patch(draft,{brief:{dialogue_mode:'allowed',language:'未知'}}));
  assert.equal(unsupported.script_input,undefined);
  assert.match(unsupported.reply,/对白.*语言|指定中文/);
});

run('原文中说话人无法匹配时保留确认记录并单独阻止剧本输入',async()=>{
  const s=await patch(await classroomExample(),{outline:{characters:{upsert:[{id:'c1',name:'改了名'}]}}});
  const approved=await approve(s);
  assert.equal(approved.readiness.stage,'approved');
  assert.equal(approved.script_handoff.ready,false);
  assert.equal(approved.script_input,undefined);
  await assert.rejects(buildScriptInput(approved.session),/说话人.*Mia/);
});

run('CLI 可跨进程确认并导出单独的 script_input.json，导出草稿不含剧本包',async t=>{
  const root=await temporary(t);
  const s=await patch(null,template());
  await saveSession(root,s);
  const out=[];
  const call=message=>runCli(['--session',root,'--message',message],{write:v=>out.push(v)});
  const exports=join(root,'exports');
  const files=async session=>readdir(await exportOutline(session,exports));
  assert.deepEqual((await files(s)).sort(),['outline.json','outline.md']);
  const confirmed=await call('/approve');
  assert.deepEqual((await files(confirmed)).sort(),['outline.json','outline.md']);
  await call('/check flat_vector');
  assert.equal(JSON.parse(out.at(-1)).ready,true);
  const ready=await call('/script v1 flat_vector');
  const file=out.at(-1).split('保存到 ').at(-1);
  assert.equal(basename(file),'script_input.json');
  assert.deepEqual(await json(file),await buildScriptInput(ready));
  assert.deepEqual((await files(ready)).sort(),['outline.json','outline.md','script_input.json']);
  await assert.rejects(call('/script v2'),/版本/);
});
