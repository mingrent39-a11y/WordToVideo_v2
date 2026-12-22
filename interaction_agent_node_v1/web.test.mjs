import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {webServer} from './server.mjs';
import {dialogue} from './demo.mjs';

async function setup(t,model) {
  const root=await mkdtemp(join(tmpdir(),'lingao-http-'));
  const server=webServer({root,model});
  t.after(async()=>{
    server.closeAllConnections();
    server.close();
    await rm(root,{recursive:true,force:true});
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const get=(path,opts={})=>fetch(origin+path,opts);
  const post=(path,data,headers={})=>get(path,{method:'POST',body:JSON.stringify(data),
    headers:{'Content-Type':'application/json',origin,...headers}});
  const create=async(data={})=>(await post('/api/sessions',data)).json();
  const path=s=>'/api/sessions/'+s.session_id;
  const send=(s,data)=>post(path(s)+'/turn',{base_turn:s.turn_number,base_revision:s.revision,...data});
  return {get,post,create,path,send};
}

test('网页只开放界面文件和本机会话接口，未配置模型也能离线查看、恢复和导出示例',async t=>{
  const {get,post,create,path,send}=await setup(t);
  for (const asset of ['/','/style.css','/app.js','/history.mjs','/mark.svg','/hills.svg','/plane.svg']) {
    const res=await get(asset);
    assert.equal(res.status,200);
    assert.ok((await res.text()).length);
  }
  for (const blocked of ['/.env','/node.mjs','/runs/default/session.json','/api/sessions/not-an-id']) {
    assert.equal((await get(blocked)).status,404);
  }
  assert.equal((await post('/api/sessions',{}, {origin:'http://example.invalid'})).status,403);
  assert.equal((await post('/api/sessions',{}, {'content-type':'text/plain'})).status,415);
  const s=await create({example:true});
  assert.equal(s.turn_number,5);
  assert.equal(s.revision,2);
  assert.equal(s.readiness.stage,'review');
  const previous=await (await get(path(s)+'/version/1')).json();
  assert.notEqual(previous.outline.story_beats[0].summary,s.draft.outline.story_beats[0].summary);
  const restored=await (await send(s,{restore:{revision:1}})).json();
  assert.deepEqual(restored.draft.outline,previous.outline);
  assert.equal(restored.revision,3);
  const approved=await (await send(restored,{approve:true})).json();
  assert.equal(approved.readiness.stage,'approved');
  const md=await get(path(s)+'/export.md');
  assert.match(md.headers.get('content-disposition'),/outline-v3.md/);
  assert.match(await md.text(),/那盏旧台灯[\s\S]*已确认/);
  const json=await (await get(path(s)+'/export.json')).json();
  assert.equal(json.stage,'approved');
  assert.equal(json.messages,undefined);
  assert.equal(json.packages,undefined);
});

test('网页保存引导上下文，刷新不增加模型请求，短答更新记忆，另一个项目保持独立',async t=>{
  let calls=0;
  const {get,create,path,send}=await setup(t,{complete({input}) {
    calls++;
    assert(input.discuss_only);
    if (calls===1) return {intent:'discuss',reply:'可以把月食拍成一场探案。',
      follow_up:{field:'audience',question:'主要给多大的孩子看？',options:['幼儿园','小学生']}};
    assert.equal(input.guidance.previous.question,'主要给多大的孩子看？');
    assert.equal(input.user_text,'小学生');
    return {intent:'discuss',reply:'可以准备篮球、乒乓球和手电筒来演示。'};
  }});
  const original=await create();
  const other=await create();
  assert.equal(original.guidance,null);
  const first=await (await send(original,{user_text:'我想讲讲月食的原理，给孩子看。',discuss_only:true})).json();
  assert.equal(first.guidance.field,'audience');
  assert.equal(first.guidance.question,'主要给多大的孩子看？');
  assert.deepEqual(first.memory.known,first.guidance.known);
  assert.deepEqual(first.draft,original.draft);
  const loaded=await (await get(path(first))).json();
  assert.deepEqual(first,loaded);
  assert.equal(calls,1);
  const next=await (await send(loaded,{user_text:'小学生',discuss_only:true})).json();
  assert.equal(next.revision,0);
  assert.equal(next.guidance.field,'duration');
  assert.equal(next.memory.known.find(k=>k.field==='audience').value,'小学生');
  assert.equal(next.messages[0].follow_up.question,first.guidance.question);
  assert.deepEqual(await (await get(path(other))).json(),other);
  assert.equal((await send(next,{user_text:'伪造',guidance:{field:'approve'}})).status,400);
  assert.equal(calls,2);
});

test('浏览器多轮对话按轮次保存，刷新、跨会话隔离、过期请求及失败保护',async t=>{
  const {get,create,path,send}=await setup(t,{complete({input}) {
    if (input.turn_number>5) return '非法模型答复';
    return dialogue[input.turn_number-1][1];
  }});
  let s=await create();
  const other=await create();
  for (const [i,[user_text]] of dialogue.slice(0,5).entries()) {
    const res=await send(s,{user_text,...(i===2?{discuss_only:true}:{}),...(i===4?{scope_beat:'b1'}:{})});
    assert.equal(res.status,200);
    const next=await res.json();
    assert.equal(next.revision,[0,0,0,1,2][i]);
    assert.deepEqual(await (await get(path(s))).json(),next);
    assert.equal((await send(s,{user_text})).status,409);
    s=next;
  }
  assert.equal((await send(s,{user_text:'继续'})).status,400);
  assert.equal((await send(s,{patch:{outline:{title:'未授权'}}})).status,400);
  assert.deepEqual(await (await get(path(s))).json(),s);
  assert.deepEqual(await (await get(path(other))).json(),other);
  assert.equal((await (await get('/api/sessions')).json()).sessions.length,2);
});

test('材料导入只保存当前用户输入的正文，校验锁定原句与材料格式',async t=>{
  const {create,send}=await setup(t);
  const s=await create();
  const src={kind:'dialogue',name:'台词.txt',text:'甲: 你好！'};
  const next=await (await send(s,{sources:[src]})).json();
  assert.equal(next.draft.locked_dialogue[0].text,'你好！');
  assert.equal(next.sources[0].text,undefined);
  assert.equal((await send(next,{sources:[{...src,text:'没有发言人'}]})).status,400);
  assert.equal((await send(next,{approve:true})).status,400);
});

test('请求处理中刷新可见忙碌状态，重复请求只调用一次模型',async t=>{
  let count=0;
  const entered=Promise.withResolvers(),gate=Promise.withResolvers();
  const {create,get,path,send}=await setup(t,{complete:async()=>{
    count++;entered.resolve();await gate.promise;return dialogue[0][1];
  }});
  const s=await create();
  const first=send(s,{user_text:'想做个短片'});
  await entered.promise;
  try {
    assert.equal((await (await get(path(s))).json()).busy,true);
    assert.equal((await send(s,{user_text:'再试一次'})).status,409);
    assert.equal(count,1);
  } finally { gate.resolve(); }
  assert.equal((await first).status,200);
  assert.equal((await (await get(path(s))).json()).busy,false);
});

test('网页离线示例可审稿、预检，需单独交付后才能下载，两次交付互不串包',async t=>{
  let calls=0;
  const {get,post,create,path,send}=await setup(t,{complete({input}){
    calls++;
    assert.equal(input.task,'review');
    return {summary:'三段结构清楚。',findings:[]};
  }});
  const s=await create({example:'classroom'});
  const workflow=path(s)+'/workflow.json';
  const check=(state,settings={})=>post(path(s)+'/handoff',{base_turn:state.turn_number,base_revision:state.revision,settings});
  assert.equal((await get(workflow)).status,409);
  assert.equal((await (await check(s)).json()).report.ready,false);
  assert.equal((await send(s,{confirm_handoff:{revision:1}})).status,400);
  const source=await (await get(path(s)+'/source/s1')).json();
  assert.match(source.text,/Look at the star/);
  assert.equal(s.sources[0].text,undefined);
  const reviewed=await (await send(s,{review:true})).json();
  assert.equal(calls,1);
  assert.equal(reviewed.revision,s.revision);
  assert.equal(reviewed.readiness.review.summary,'三段结构清楚。');
  const approved=await (await send(reviewed,{approve:true})).json();
  assert.equal((await get(workflow)).status,409);
  assert.equal((await check(s)).status,409);
  const {report,resources}=await (await check(approved)).json();
  if (!resources.available) {
    assert.equal(report.ready,false);
    return;
  }
  assert(report.ready);
  assert.equal(report.preview.length,149);
  assert.equal((await (await check(approved,{scene_types:{loc1:'kitchen'}})).json()).report.ready,false);
  const result=await (await send(approved,{confirm_handoff:{revision:1,settings:report.settings}})).json();
  const res=await get(workflow);
  assert.match(res.headers.get('content-disposition'),/workflow-v1\.json/);
  const output=await res.json();
  assert.deepEqual(Object.keys(output).sort(),['direction_spec','outline','script_input']);
  assert.equal(output.script_input.locked_dialogue.length,3);
  assert.deepEqual(result.delivery.settings,report.settings);
  assert.equal((await get(workflow+'?turn='+result.turn_number)).status,200);
  const latest=await (await send(result,{confirm_handoff:{revision:1,settings:{camera_feel:'平静'}}})).json();
  assert.equal((await get(workflow+'?turn='+result.turn_number)).status,409);
  assert.equal((await (await get(workflow)).json()).direction_spec.camera_feel.label,'平静');
  const revised=await (await send(latest,{source_edit:{source_id:'s1',text:source.text.replace('the star','the red star')}})).json();
  assert.equal(revised.revision,2);
  assert.equal(revised.delivery.revision,1);
  assert(revised.readiness.can_approve);
  assert.equal((await (await get(workflow)).json()).script_input.locked_dialogue[1].text,'Look at the star.');
  assert.equal(calls,1);
});

test('只讨论时保留可溯源偏好，网页明确移除后重开不再生效',async t=>{
  const {get,create,path,send}=await setup(t,{complete(){return {intent:'discuss',reply:'先试试不出现车站的三个方向。'};}});
  const s=await create();
  const next=await (await send(s,{user_text:'我不想用车站。',discuss_only:true})).json();
  assert.equal(next.memory.preferences[0].quote,'我不想用车站');
  const forgotten=await (await send(next,{forget_preference:next.memory.preferences[0].topic})).json();
  assert.equal(forgotten.memory.preferences.length,0);
  assert.equal(forgotten.revision,0);
  assert.deepEqual(await (await get(path(s))).json(),forgotten);
});


test('网页默认先沟通，确认前可反复改需求，刷新后只有本项目的起稿确认能创建第一版',async t=>{
  const modes=[];
  const note=(topic,quote)=>({topic,quote,summary:quote,kind:'preference'});
  const draft={intent:'edit',reply:'第一版已写好。',patch:{
    brief:{theme:'月食的原理',audience:'小学生',target_duration_sec:45},
    outline:{title:'月亮去哪儿了',logline:'用台灯和两个球解释影子怎样落在月球上。',
      story_beats:{upsert:[{id:'b1',summary:'让球体进入地球的影子。',duration_sec:45}]}}}};
  const {get,create,path,send}=await setup(t,{complete({input}){
    const {creation_mode:mode,user_text:user,discuss_only}=input;
    modes.push(mode);
    assert.equal(discuss_only,mode==='clarify');
    if (mode==='compose') return draft;
    if (user==='给孩子讲讲月食的原理。') return {...draft,notes:[note('主题','月食的原理')]};
    const notes=user.includes('改成45秒')?[note('片长','改成45秒')]:[];
    return {intent:'discuss',reply:'可以用一盏台灯和两个球做直观演示。',notes};
  }});
  const initial=await create();
  assert.equal(initial.phase,'exploring');
  const sendText=async(s,user_text,extra={})=>{
    const res=await send(s,{user_text,...extra});
    assert.equal(res.status,200);
    return res.json();
  };
  let s=initial;
  for (const [n,user] of ['给孩子讲讲月食的原理。','小学生。','30秒','不要出现真人。','改成45秒。','不需要配乐。','画面用纸艺定格。'].entries()) {
    s=await sendText(s,user);
    assert.equal(s.phase,n<2?'exploring':'confirming');
    assert.equal(s.revision,0);
    assert.deepEqual(s.draft,initial.draft);
    assert.equal(s.approved_revision,null);
    assert.equal(s.versions.length,0);
    assert(!s.messages.at(-1).reply.includes('已写好'));
  }
  assert.match(s.guidance.summary,/时长 · 45秒/);
  assert.match(s.guidance.summary,/创作限制 · 不要出现真人/);
  assert(!s.guidance.summary.includes('30秒'));
  assert.deepEqual(s.memory.extra.map(x=>x.value),['不要出现真人']);
  const loaded=await (await get(path(s))).json();
  assert.deepEqual(loaded,s);
  const other=await sendText(await create(),'可以');
  assert.equal(other.revision,0);
  const drafted=await sendText(loaded,'可以。');
  assert.equal(drafted.phase,'drafted');
  assert.equal(drafted.revision,1);
  assert.equal(drafted.approved_revision,null);
  assert.equal(drafted.draft.brief.target_duration_sec,45);
  assert.equal((await send(s,{user_text:'可以。'})).status,409);
  const direct=await sendText(await create(),'直接生成大纲，给小学生讲月食的原理，45秒。');
  assert.equal(direct.phase,'drafted');
  assert.equal(direct.revision,1);
  assert.equal(direct.turn_number,1);
  assert.deepEqual(modes,[...Array(8).fill('clarify'),'compose','compose']);
});

test('V3 只能下载已确认的当前稿，补选画风后旧链接失效，编辑后禁止下载',async t=>{
  const {get,post,create,path,send}=await setup(t,{complete:()=>assert.fail('交付不应发起模型请求')});
  const draft=await create({example:'classroom'});
  const link=path(draft)+'/script_input.json';
  const check=(s,settings={})=>post(path(s)+'/script-handoff',{base_turn:s.turn_number,base_revision:s.revision,settings});
  assert.equal(draft.script_handoff,null);
  assert.equal((await get(link)).status,409);
  const preview=await (await check(draft)).json();
  assert.equal(preview.report.ready,false);
  assert.equal(preview.script_input,undefined);
  const first=await (await send(draft,{approve:true})).json();
  if (!first.script_handoff.available) {
    assert.equal(first.script_handoff.ready,false);
    return;
  }
  assert.equal(first.script_handoff.ready,true);
  assert.equal(first.delivery,null);
  assert.equal((await get(path(draft)+'/workflow.json')).status,409);
  assert.equal((await check(draft)).status,409);
  const versioned=s=>link+'?revision='+s.revision+'&turn='+s.script_handoff.turn;
  const download=await get(versioned(first));
  assert.equal(download.status,200);
  assert.match(download.headers.get('content-disposition'),/attachment; filename="script_input.json"/);
  const packet=await download.json();
  assert.deepEqual(packet.story_beats,first.draft.outline.story_beats);
  assert.equal(packet.schema_version,3);
  assert.equal(packet.direction_spec,undefined);
  assert.equal(packet.session,undefined);
  assert.equal(packet.script_input,undefined);
  const shot={script_handoff:{revision:first.revision,settings:{style_id:'flat_vector'}}};
  const next=await (await send(first,shot)).json();
  assert.equal((await send(first,shot)).status,409);
  assert.equal((await get(versioned(first))).status,409);
  assert.equal((await get(versioned(next))).status,200);
  assert.equal((await (await get(link)).json()).visual_style.style_id,'flat_vector');
  assert.deepEqual(next.draft,first.draft);
  assert.deepEqual((await (await get(path(next))).json()).script_handoff,next.script_handoff);
  const raw=await (await get(path(next)+'/source/s1')).json();
  const revised=await (await send(next,{source_edit:{source_id:'s1',text:raw.text.replace('the star','the red star')}})).json();
  assert.equal(revised.script_handoff,null);
  assert.equal((await get(link)).status,409);
  assert.equal((await get(versioned(next))).status,409);
  assert.equal((await send(revised,shot)).status,400);
  const approved=await (await send(revised,{approve:true})).json();
  assert.equal((await get(versioned(next))).status,409);
  const latest=await (await get(versioned(approved))).json();
  assert.equal(latest.locked_dialogue[1].text,'Look at the red star.');
  assert.equal(latest.visual_style.style_id,'flat_vector');
});

test('自由画风在确认后单独补选，检查不会保存设置或更改另一会话',async t=>{
  const {get,post,create,path,send}=await setup(t);
  const a=await create({example:true}),b=await create({example:true});
  const confirmed=await (await send(a,{approve:true})).json();
  const link=path(a)+'/script_input.json';
  assert.equal((await get(link)).status,409);
  if (!confirmed.script_handoff.available) return;
  assert.ok(confirmed.script_handoff.needs_style);
  const settings={style_id:'minimal_soft'};
  const check=await post(path(a)+'/script-handoff',{base_revision:confirmed.revision,base_turn:confirmed.turn_number,settings});
  assert.equal((await check.json()).report.ready,true);
  assert.equal((await get(link)).status,409);
  assert.equal((await send(confirmed,{script_handoff:{revision:a.revision,settings:{style_id:'nonexistent'}}})).status,400);
  const saved=await (await send(confirmed,{script_handoff:{revision:a.revision,settings}})).json();
  assert.equal(saved.script_handoff.ready,true);
  const packet=await (await get(link)).json();
  assert.equal(packet.timing.target_duration_sec,30);
  assert.equal(packet.dialogue_policy.mode,'none');
  assert.equal(packet.visual_style.style_id,settings.style_id);
  assert.deepEqual(packet.locations,[]);
  assert.deepEqual((await (await get(path(a)+'/export.json')).json()).outline,a.draft.outline);
  assert.equal((await get(path(b)+'/script_input.json')).status,409);
  assert.deepEqual(await (await get(path(b))).json(),b);
});

test('网页确认前可预检与选择制作画风，非法选择不会消耗版本，下载仍需明确确认',async t=>{
  const {get,create,path,post,send}=await setup(t,{complete:()=>assert.fail('预检不调用模型')});
  const initial=await create({example:true});
  const pre=initial.script_preflight;
  if (!pre.available) return;
  assert(pre.needs_style && !pre.ready && !pre.approved);
  assert.equal(pre.preview.visual_style,null);
  const settings={style_id:'watercolor_picture_book'};
  const checked=await (await post(path(initial)+'/script-handoff',{base_turn:initial.turn_number,
    base_revision:initial.revision,settings})).json();
  assert(checked.report.preflight_ok && !checked.report.ready);
  assert.equal(checked.script_input,undefined);
  assert.equal((await send(initial,{approve:true,script_settings:{style_id:'unknown'}})).status,400);
  assert.deepEqual(await (await get(path(initial))).json(),initial);
  const link=path(initial)+'/script_input.json';
  assert.equal((await get(link)).status,409);
  const saved=await (await send(initial,{approve:true,script_settings:settings})).json();
  assert(saved.script_handoff.ready);
  assert.equal(saved.script_preflight,null);
  assert.equal(saved.delivery,null);
  assert.deepEqual(saved.draft,initial.draft);
  const packet=await (await get(link)).json();
  assert.equal(packet.visual_style.style_id,settings.style_id);
  assert.equal(packet.creative_brief.visual_style,initial.draft.outline.visual_style);
  assert.equal((await send(initial,{approve:true,script_settings:settings})).status,409);
});
