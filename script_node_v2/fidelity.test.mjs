import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {assemble,runScript,saveScript,validateScriptInput} from './node.mjs';
import {createModel} from './gateway.mjs';

const json=async path=>JSON.parse(await readFile(new URL(path+'.json',import.meta.url),'utf8'));
const input=await json('./examples/creative/script_input');
const original=await json('./examples/creative/model_output');
const key='scene_003';
const altered=structuredClone(original);
altered[key].script+='她收起了实物椅子。';
const corrected={edits:[{scene_id:key,script:original[key].script}]};
const pass=()=>({beats:input.story_beats.map(b=>({
  beat_id:b.id,evidence:Object.values(original).find(s=>s.beat_id===b.id).script.slice(0,9),issues:[]
}))});
const fail=()=>{
  const report=pass();
  report.beats[1].issues.push({scene_ids:[key],problem:'文中出现实物椅子',fix:'删去收起实物椅子的动作'});
  return report;
};
function mock(...responses) {
  const calls=[];
  return {calls,reviewFidelity:true,complete({input,system}){
    assert(system.length>10);
    calls.push(structuredClone(input));
    const response=responses.shift();
    assert(response,'意外的模型调用');
    return typeof response==='function'?response(input):structuredClone(response);
  }};
}
const withPlan=()=>{
  const p=structuredClone(input);
  p.dialogue_policy.exact_lines=2;
  const [a,b,c]=p.story_beats;
  a.dialogue_slots=[{speaker_id:'xiaoman'}];
  b.dialogue_slots=[];
  b.action_order=['挪开脚','水线刚好挨到'];
  b.forbidden_terms=['站起来'];
  c.dialogue_slots=[{speaker_id:'xiaoman',text:'欢迎回来！'}];
  c.reveal_terms=['泡沫'];
  return p;
};

test('真实网关默认逐段审阅 V3，发送同一份完整大纲，累计用量，旧包不触发新请求',async()=>{
  const calls=[];
  const gate=createModel({SCRIPT_API_URL:'https://example.invalid',SCRIPT_API_KEY:'test',SCRIPT_MODEL:'test'},
    async (_,options)=>{
      const {messages}=JSON.parse(options.body);
      calls.push(JSON.parse(messages[1].content));
      return Response.json({usage:{prompt_tokens:2,completion_tokens:3},
        choices:[{message:{content:JSON.stringify(calls.length===1?original:pass())}}]});
    });
  const result=await runScript(input,gate);
  const {delivered_cues,...review}=calls[1];
  assert.deepEqual([calls[0],review],[input,{task:'review_script',outline:input,candidate:original}]);
  assert.equal(delivered_cues[0].narration,input.story_beats[1].narration);
  assert.equal(delivered_cues[1].subtitle,input.story_beats[2].subtitle);
  assert.deepEqual(gate.usage,{input:4,output:6});
  assert.equal(result.fidelity_review.passed,true);
  assert.deepEqual(result.packages,assemble(input,original).packages);
  const old=mock(await json('./examples/model_output'));
  const out=await runScript(await json('../outline_node_v2/examples/packages/script_input'),old,{fidelity:true});
  assert.equal(old.calls.length,1);
  assert(!('fidelity_review' in out));
});

test('语义偏差只允许改被点名的场次，复审每一段，审阅文件隔离于三个交付包',async t=>{
  const model=mock(altered,fail(),args=>{
    assert.deepEqual(args.editable_scene_ids,[key]);
    args.outline.story_beats.length=0;
    args.candidate.scene_001.script='越权';
    return corrected;
  },pass());
  const out=await runScript(input,model);
  assert.deepEqual(model.calls.map(r=>r.task),[undefined,'review_script','repair_script','review_script']);
  assert.deepEqual(model.calls.at(-1).candidate,original);
  assert.deepEqual(out.script,assemble(input,original).script);
  assert.deepEqual(out.fidelity_review.repairs,[{editable_scene_ids:[key],scene_ids:[key]}]);
  const root=await mkdtemp(join(tmpdir(),'script-fidelity-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const dir=join(root,'output');
  await saveScript(out.script,dir,out.outline_review,out.fidelity_review);
  assert.deepEqual((await readdir(join(dir,'delivery_packages'))).sort(),['action_input.json','art_input.json','scene_input.json']);
  assert.deepEqual(JSON.parse(await readFile(join(dir,'fidelity_review.json'),'utf8')),out.fidelity_review);
  assert(!JSON.stringify(out.packages).includes('fidelity_review'));
});

test('漏段、引文不实、跨段场号、越权模型指令、无问题清单均不能当审阅通过',async()=>{
  for (const mutate of [
    r=>r.beats.pop(),r=>r.beats.reverse(),r=>r.beats[0].evidence='另一份稿里的原文',
    r=>r.beats[1].issues[0].scene_ids=['scene_004'],r=>r.passed=true,r=>delete r.beats[0].issues
  ]) {
    const invalid=fail();
    mutate(invalid);
    const model=mock(original,invalid,invalid);
    await assert.rejects(runScript(input,model),e=>e.nodeCode==='MODEL_OUTPUT_INVALID' && !e.fidelity_review.passed);
    assert.equal(model.calls.length,3);
    assert(model.calls.at(-1).correction);
  }
  const correctedReview=mock(original,'bad JSON',pass());
  const result=await runScript(input,correctedReview);
  assert.equal(result.fidelity_review.rounds[0].kind,'invalid_review');
  assert.equal(result.fidelity_review.passed,true);
});

test('非法补丁一律原子拒绝，不能改场号、时长、地点或重复提交同一正文',async()=>{
  for (const edits of [
    [],[{scene_id:'scene_002',script:'其他场'}],[{scene_id:key,script:'重写',estimated_duration_sec:1}],
    [{scene_id:key,script:'重写',location_id:'wrong'}],[{scene_id:key,script:' '}],
    [{scene_id:key,script:altered[key].script}], [...corrected.edits,...corrected.edits]
  ]) {
    const model=mock(altered,fail(),{edits});
    await assert.rejects(runScript(input,model),e=>e.fidelity_review.repairs.length===0 && /修订/.test(e.message));
    assert.equal(model.calls.length,3);
  }
  const timing=structuredClone(original);
  timing[key].estimated_duration_sec++;
  const model=mock(timing);
  await assert.rejects(runScript(input,model),/场次合计/);
  assert.equal(model.calls.length,1);
});

test('修订后再次校验硬限制，同场最多两轮修订，仍有问题时无交付结果',async()=>{
  const bad={edits:[{scene_id:key,script:'旁白：我来解释。'}]};
  const model=mock(altered,fail(),bad,corrected,fail());
  await assert.rejects(runScript(input,model),e=>{
    assert.match(e.message,/两轮定向修订/);
    assert.deepEqual(e.fidelity_review.rounds.map(r=>r.kind),['review','validation','review']);
    assert.equal(e.fidelity_review.repairs.length,2);
    return e.nodeCode==='MODEL_OUTPUT_INVALID' && !e.fidelity_review.passed;
  });
  assert.equal(model.calls.length,5);
  const alwaysWrong=mock(altered,fail(),corrected,fail(),{edits:[{scene_id:key,script:altered[key].script}]},fail());
  await assert.rejects(runScript(input,alwaysWrong),/两轮/);
  assert.equal(alwaysWrong.calls.length,6);
});

function issueAt(scene_id) {
  const review=pass();
  review.beats.find(b=>b.beat_id===original[scene_id].beat_id).issues.push({
    scene_ids:[scene_id],problem:'场尾多出无关动作',fix:'去掉场尾的无关动作'
  });
  return review;
}
const editAt=(scene_id,suffix='')=>({edits:[{scene_id,script:original[scene_id].script+suffix}]});

test('不同场次的晚报问题仍能修复，漏改场次不会因复审漏报而消失',async()=>{
  const draft=structuredClone(original);
  for(const k of ['scene_001','scene_002','scene_004']) draft[k].script+='\n又起风了。';
  const first=issueAt('scene_001');
  first.beats[2]=issueAt('scene_004').beats[2];
  const model=mock(draft,first,editAt('scene_001'),issueAt('scene_002'),editAt('scene_002'),pass(),args=>{
    assert.deepEqual(args.editable_scene_ids,['scene_004']);
    return editAt('scene_004');
  },pass());
  const out=await runScript(input,model);
  assert.deepEqual(out.fidelity_review.repairs.map(r=>r.scene_ids),[['scene_001'],['scene_002'],['scene_004']]);
  assert.equal(model.calls[5].pending_issues[0].scene_ids[0],'scene_004');
  assert.deepEqual(model.calls.at(-1).candidate,original);
  assert.equal(out.fidelity_review.rounds.length,4);
});

test('全片模型修订有上限，轮换场号也不能无限修订或跳过最终审核',async()=>{
  const responses=[original];
  for(const k of ['scene_001','scene_002','scene_003','scene_004'])
    responses.push(issueAt(k),editAt(k,'\n风掠过水面。'));
  const model=mock(...responses,issueAt('scene_001'));
  await assert.rejects(runScript(input,model),e=>{
    assert.equal(e.fidelity_review.repairs.length,4);
    return !e.fidelity_review.passed && /全片模型修订达到上限.*scene_001/.test(e.message);
  });
  assert.equal(model.calls.length,10);
});

test('只露局部不能擅自指派跨段角色，首次审核即合并；合法提及、明确点名和旧包台词不误拦',async()=>{
  const p=structuredClone(input);
  p.constraints=p.constraints.filter(c=>c.id!=='k1');
  p.characters.push({...p.characters[0],id:'captain',name:'船长'});
  p.story_beats[0].entity_ids.push('captain');
  p.story_beats[1].summary+='一双靴子踩过湿沙。';
  const draft=structuredClone(original);
  draft.characters.push({...draft.characters[0],id:'captain',age:46});
  draft.scene_001.script+='\n船长挥手。';
  draft[key].script+='船长登上礁石，靴子踩过湿沙。';
  assert.throws(()=>assemble(p,draft),e=>e.scene_ids?.join()===key && /船长/.test(e.message));
  const model=mock(draft,pass(),args=>{
    assert.deepEqual(args.editable_scene_ids,[key]);
    assert.match(args.issues[0].problem,/船长/);
    return editAt(key,'一双靴子踩过湿沙。');
  },pass());
  const result=await runScript(p,model);
  assert.equal(result.fidelity_review.passed,true);
  assert.deepEqual(model.calls[1].pending_issues[0].scene_ids,[key]);
  assert.equal(model.calls.at(-1).pending_issues,undefined);
  assert.equal(result.script.scene_001.script,draft.scene_001.script);
  assert.doesNotMatch(result.script[key].script,/船长/);
  const mention=structuredClone(draft);
  mention[key].script=original[key].script+'小满提起船长的名字。';
  assemble(p,mention);
  p.story_beats[1].summary+='船长登上礁石。';
  p.story_beats[0].entity_ids=['beach','captain'];
  p.story_beats[0].summary='退潮，女孩发问。';
  assemble(p,draft);
});

test('硬性原句错位只修提前发言的场，不改本来正确的场次',async()=>{
  const raw=structuredClone(original);
  raw[key].script+='\n小满: 你还回来吗？';
  const model=mock(raw,corrected,pass());
  const out=await runScript(input,model);
  assert.equal(model.calls[1].task,'repair_script');
  assert.deepEqual(model.calls[1].editable_scene_ids,[key]);
  assert.deepEqual(out.script,assemble(input,original).script);
});

test('逐段数量、发言者、指定原句、无对白段、动作跨场顺序、首揭与禁用词均硬校验',()=>{
  const p=withPlan();
  const result=assemble(p,original);
  assert.deepEqual(result.packages,assemble(input,original).packages);
  const extra=structuredClone(original);
  extra[key].script+='\n小满: 真好。';
  assert.throws(()=>assemble(p,extra),/对白应为 0 行/);
  const wrong=structuredClone(original);
  wrong.scene_004.script=wrong.scene_004.script.replace('欢迎回来！','你好呀！');
  assert.throws(()=>assemble(p,wrong),/说话人或原文不符/);
  const reversed=withPlan();
  reversed.story_beats[1].action_order.reverse();
  assert.throws(()=>assemble(reversed,original),/关键动作/);
  const spoiler=structuredClone(original);
  spoiler.scene_001.script+='\n泡沫出现。';
  assert.throws(()=>assemble(p,spoiler),/提前揭示/);
  const omitted=structuredClone(original);
  omitted.scene_004.script=omitted.scene_004.script.replace('泡沫','浪花');
  assert.throws(()=>assemble(p,omitted),/首次揭示/);
  const banned=structuredClone(original);
  banned[key].script+='她站起来。';
  assert.throws(()=>assemble(p,banned),/禁用内容/);
  const other={...p.characters[0],id:'oldzhou',name:'老周'};
  p.characters.push(other);
  p.story_beats[2].dialogue_slots[0].speaker_id=other.id;
  assert.throws(()=>assemble(p,original),/说话人/);
});

test('矛盾的总数、说话人权限、锁句与字面要求在生成前就拒绝',()=>{
  for (const mutate of [
    p=>p.dialogue_policy.exact_lines=3,p=>p.story_beats[0].dialogue_slots=[],
    p=>p.story_beats[2].dialogue_slots[0].speaker_id='missing',
    p=>p.story_beats[0].dialogue_slots[0].text='偷换了原句',
    p=>p.story_beats[1].forbidden_terms=['挪开脚'],p=>p.story_beats[1].narration='泡沫出现了。',
    p=>p.story_beats[1].reveal_terms=['泡沫'],
    p=>p.constraints.push({id:'bad',text:'全片共三行对白。'})
  ]) {
    const p=withPlan();
    mutate(p);
    assert.throws(()=>validateScriptInput(p));
  }
});

test('兼容无新字段的中文数量约束，不能将增补一句或旁白行数误当全片对白总数',()=>{
  for (const [text,ok] of [['全片对白共两句。',true],['全片共三行对白。',false],
    ['全片仅一句对白。',false],['全片对白 2 行。',true],['每段恰好一行台词。',false],
    ['全片另外加一句中文对白。',true],['全片共一句旁白。',true]]) {
    const p=structuredClone(input);
    p.constraints.push({id:'k3',text});
    if (ok) assemble(p,original);
    else assert.throws(()=>assemble(p,original),/对白/);
  }
});

test('旁白字幕不能重复塞进叙述正文，全部违规场一次定位',()=>{
  const repeated=structuredClone(original);
  repeated.scene_002.script+='\n一把椅子，等了半天。';
  repeated.scene_004.script+='\n给大海留个座';
  assert.throws(()=>assemble(input,repeated),e=>{
    assert.deepEqual(e.scene_ids,['scene_002','scene_004']);
    return /旁白或字幕/.test(e.message);
  });
});

test('同段先动作再说话或揭底，跨场与 Windows 换行位置也正确，否定动作不算完成',()=>{
  const p=withPlan();
  const first=p.story_beats[0],middle=p.story_beats[1];
  first.action_order=['蹲在礁石旁'];
  first.dialogue_slots[0].after_action='蹲在礁石旁';
  middle.reveal_terms=['第一条椅腿'];
  middle.reveal_after='挪开脚';
  const raw=structuredClone(original);
  raw.scene_001.script=raw.scene_001.script.replaceAll('\n','\r\n');
  assemble(p,raw);
  const reversed=structuredClone(raw);
  reversed.scene_001.script=reversed.scene_001.script.split('\r\n').reverse().join('\r\n');
  assert.throws(()=>assemble(p,reversed),/之后说出/);
  const spoiler=structuredClone(raw);
  spoiler.scene_002.script='第一条椅腿露了出来。'+spoiler.scene_002.script;
  assert.throws(()=>assemble(p,spoiler),/必须先/);
  const denied=structuredClone(raw);
  denied.scene_002.script=denied.scene_002.script.replace('挪开脚','没有挪开脚');
  assert.throws(()=>assemble(p,denied),/关键动作/);
  middle.reveal_after='不存在的动作';
  assert.throws(()=>validateScriptInput(p),/先决动作/);
  middle.reveal_after='挪开脚';
  middle.narration='第一条椅腿。';
  assert.throws(()=>validateScriptInput(p),/段内时点/);
});

test('双语作品把新增句的语言与发言人分开核对，原句不受全片新增对白语言影响',()=>{
  const p=withPlan();
  p.dialogue_policy.language='中英双语';
  p.story_beats[2].dialogue_slots=[{speaker_id:'xiaoman',language:'中文口语'}];
  assemble(p,original);
  const raw=structuredClone(original);
  raw.scene_004.script=raw.scene_004.script.replace('欢迎回来！','Welcome back!');
  assert.throws(()=>assemble(p,raw),/应使用 中文口语/);
  p.story_beats[2].dialogue_slots[0].text='Welcome back!';
  assert.throws(()=>validateScriptInput(p),/单句语言/);
  delete p.story_beats[2].dialogue_slots[0].language;
  p.dialogue_policy.language='中文';
  assert.throws(()=>validateScriptInput(p),/创作语言/);
  p.dialogue_policy.language='英文';
  assemble(p,raw);
});

test('全片最后一句指定发言人可以从旧限制读取，不能把口头约束与结构化安排分开执行',()=>{
  const p=structuredClone(input);
  p.characters.push({...p.characters[0],id:'older',name:'老周'});
  p.constraints.push({id:'k3',text:'全片共两行对白，最后一句由老周说。'});
  assert.throws(()=>assemble(p,original),/应由 老周/);
  const fixed=withPlan();
  fixed.characters=p.characters;
  fixed.constraints=p.constraints;
  assert.throws(()=>validateScriptInput(fixed),/指定说话人/);
});

test('独立文案逐字重复时只移除对应段落完整行，不交给模型重写，不影响其他场次',async()=>{
  const raw=structuredClone(original);
  raw.scene_003.script+='\n'+input.story_beats[1].narration;
  const out=await runScript(input,mock(raw,pass()));
  assert.equal(out.fidelity_review.repairs[0].method,'remove_duplicate_cue');
  assert.deepEqual(out.script,assemble(input,original).script);
  assert.deepEqual(out.outline_review.beats[1].narration,input.story_beats[1].narration);
  const other=structuredClone(original);
  other.scene_003.script+='她想到一把椅子，等了半天。海水来了。';
  const model=mock(other,corrected,pass());
  await runScript(input,model);
  assert.equal(model.calls[1].task,'repair_script');
  const wrong=fail();
  wrong.beats[1].issues[0]={scene_ids:[key],problem:'缺少旁白',fix:'请加入一把椅子，等了半天。'};
  const review=mock(original,wrong,pass());
  await runScript(input,review);
  assert.equal(review.calls[2].task,'review_script');
  assert.match(review.calls[2].correction,/旁白/);
});

test('仅允许在旁白点名的人物不写回动作或字幕，旁白出现次数在交付前验证',()=>{
  const p=structuredClone(input);
  p.characters.push({...p.characters[0],id:'friend',name:'小春',visibility:'mentioned_only',description:'只在中文旁白中提及一次，不出镜。'});
  p.story_beats[1].narration='小春在远方。';
  assemble(p,original);
  const raw=structuredClone(original);
  raw.scene_003.script+='\n小春的名字被提及时，大海依然平静。';
  assert.throws(()=>assemble(p,raw),/只能在旁白/);
  p.story_beats[2].subtitle='小春';
  assert.throws(()=>validateScriptInput(p),/只能在旁白/);
  p.story_beats[2].subtitle=null;
  p.story_beats[1].narration='小春，小春。';
  assert.throws(()=>validateScriptInput(p),/提及一次/);
});

test('格式重试只限一次，损坏初稿没有可编辑的场次，不会混入新稿或跳过审阅',async()=>{
  const bad=JSON.stringify(original).slice(0,-1);
  const model=mock(bad,original,pass());
  const out=await runScript(input,model);
  assert.equal(out.fidelity_review.rounds[0].kind,'invalid_write');
  assert.deepEqual(model.calls[0],model.calls[1]);
  assert.equal(model.calls[2].task,'review_script');
  await assert.rejects(runScript(input,mock(bad,original,'bad json')),e=>!e.fidelity_review.passed);
  await assert.rejects(runScript(input,mock(bad,bad)),e=>!e.fidelity_review.passed);
});

test('同一次列出所有缺动作的段落，不能让其他段落进入修订范围',async()=>{
  const p=withPlan();
  p.story_beats[2].action_order=['小满往旁边让了让'];
  const raw=structuredClone(original);
  raw.scene_002.script=raw.scene_002.script.replace('挪开脚','停住脚');
  raw.scene_004.script=raw.scene_004.script.replace('小满往旁边让了让','小满静静看着');
  const model=mock(raw,{edits:['scene_002','scene_004'].map(scene_id=>({scene_id,script:original[scene_id].script}))},pass());
  await runScript(p,model);
  assert.equal(model.calls[1].issues.length,2);
  assert.deepEqual(model.calls[1].editable_scene_ids,['scene_002','scene_003','scene_004']);
  assert.deepEqual(model.calls[1].preserve.at(-1).phrases,['泡沫']);
});

test('允许同时返回授权范围内未变化的场次，修订记录只算真改动，整批原样返回仍拒绝',async()=>{
  const r=fail();
  r.beats[1].issues[0].scene_ids=['scene_002',key];
  const same={scene_id:'scene_002',script:original.scene_002.script};
  const fixed=await runScript(input,mock(altered,r,{edits:[same,...corrected.edits]},pass()));
  assert.deepEqual(fixed.fidelity_review.repairs[0].scene_ids,[key]);
  await assert.rejects(runScript(input,mock(altered,r,{edits:[same]})),/没有改变/);
});

test('仅移除独立文案或句末明确显示的完整文案，保留同一行有效动作、原始对白和非独立片段',async()=>{
  const {withoutCue}=await import('./cue-lines.mjs');
  const c=[{name:'小满'}],beat={subtitle:'向海出发。'};
  const action='海浪涌上沙滩。';
  for (const end of ['画面末段显出「向海出发。」','\n字幕：向海出发。','\n向海出发。','屏幕上浮现“向海出发。”。']) {
    assert.equal(withoutCue(action+end,beat,c),action,end);
  }
  for (const end of ['画面保持，出现字幕：向海出发。','画面保持，出现字幕：\n向海出发。','画面保持；字幕显示“向海出发。”']) {
    assert.equal(withoutCue(action+end,beat,c),action+'画面保持。',end);
  }
  for (const end of ['小满: 向海出发。','动作结束，阿姨想起向海出发。','小满: 继续，出现字幕：向海出发。','向海出发。','有人默念向海出发。','画面显示「向海出发。」海水渐退。','小满: 说好了。字幕：向海出发。']) {
    assert.equal(withoutCue(end,beat,c),undefined,end);
  }
});

test('明确全片静音时定位额外音效，仅无对白、保留环境声或否定描述不误判',async()=>{
  const product=await json('./examples/creative/product');
  const good=await json('./examples/creative/product_response');
  const raw=structuredClone(good);
  const k='scene_002';
  raw[k].script+='水滴发出轻微的碰响。';
  assert.throws(()=>assemble(product,raw),e=>e.scene_ids?.join()===k && /静音/.test(e.message));
  const silent=structuredClone(good);
  silent[k].script+='水滴没有发出任何声音。';
  assemble(product,silent);
  product.creative_brief.format='无对白产品演示';
  assemble(product,raw);
  product.creative_brief.format='无声短片，允许保留环境声。';
  assemble(product,raw);
  product.creative_brief.format='全片静音，不允许加入音效';
  assert.throws(()=>assemble(product,raw),/静音/);
});

test('有逐段发言计划时一次补齐多场缺失换行，不改任何台词或叙述，再整稿审阅',async()=>{
  const p=withPlan(),raw=structuredClone(original);
  for (const k of ['scene_001','scene_004']) raw[k].script=raw[k].script.replace('\n\n小满: ','小满: ');
  assert.throws(()=>assemble(p,raw),e=>e.scene_ids?.length===2 && /对白独立/.test(e.message));
  const model=mock(raw,pass());
  const out=await runScript(p,model);
  assert.deepEqual(out.fidelity_review.repairs[0],{
    editable_scene_ids:['scene_001','scene_004'],scene_ids:['scene_001','scene_004'],method:'insert_dialogue_break'
  });
  for (const k of ['scene_001','scene_004']) assert.equal(out.script[k].script.replace('\n小满: ','小满: '),raw[k].script);
  assert.deepEqual(model.calls.map(t=>t.task),[undefined,'review_script']);
  assert.throws(()=>assemble(input,raw),e=>e.scene_ids?.length===2 && !e.dialogue_breaks);
  raw.scene_004.script=raw.scene_004.script.replace('欢迎回来！','欢迎回来。');
  assert.throws(()=>assemble(p,raw),e=>e.scene_ids?.length===2 && !e.dialogue_breaks);
});

test('未指定逐句安排时将混排对白与另一段动作缺失一起定位，留一轮给语义修订',async()=>{
  const p=withPlan(),raw=structuredClone(original);
  delete p.story_beats[0].dialogue_slots;
  raw.scene_001.script=raw.scene_001.script.replace('\n\n小满: ','小满: ');
  raw.scene_002.script=raw.scene_002.script.replace('挪开脚','停住脚');
  const model=mock(raw,{edits:['scene_001','scene_002'].map(scene_id=>({scene_id,script:original[scene_id].script}))},pass());
  const output=await runScript(p,model);
  assert.equal(output.fidelity_review.repairs.length,1);
  assert.equal(model.calls[1].issues.length,2);
  assert.deepEqual(model.calls[1].editable_scene_ids,['scene_001','scene_002','scene_003']);
  assert.deepEqual(output.fidelity_review.repairs[0].scene_ids,['scene_001','scene_002']);
  const ambiguous=structuredClone(original);
  ambiguous.scene_001.script='小满坐下。小满: 你还回来吗？小满低头。';
  assert.throws(()=>assemble(withPlan(),ambiguous),e=>!e.dialogue_breaks && /独立成行/.test(e.message));
});

test('审阅和修订网关拒绝、超时、限流保留请求失败原因，不计为内容不合规或重试',async()=>{
  for (const [error,nodeCode] of [
    [Error('模型网关 HTTP 403'),'AUTH_FAILED'],[Error('模型网关 HTTP 429'),'RATE_LIMITED'],
    [Object.assign(Error('已超时'),{name:'TimeoutError'}),'SERVICE_UNAVAILABLE']
  ]) {
    const model=mock(original,()=>{throw error});
    await assert.rejects(runScript(input,model),e=>e.nodeCode===nodeCode && !e.fidelity_review.passed);
    assert.equal(model.calls.length,2);
  }
  const m=mock(altered,fail(),()=>{throw Error('模型网关 HTTP 502');});
  await assert.rejects(runScript(input,m),e=>e.nodeCode==='SERVICE_UNAVAILABLE' &&
    e.fidelity_review.rounds.length===1 && !e.fidelity_review.repairs.length);
  assert.equal(m.calls.length,3);
});
