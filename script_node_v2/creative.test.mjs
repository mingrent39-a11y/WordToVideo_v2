import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {prepareScriptInput,validateScriptInput,runScript,assemble,saveScript,buildPackages,system,creativeSystem} from './node.mjs';
import {creativeSchemas,validate} from './contracts.mjs';
import {validateScriptInput as checkV2} from '../outline_node_v2/contracts.mjs';
import {prepareActionInput} from '../action_sequence_node_v3/input.mjs';
import {collectArtInput} from '../art_asset_node_v1/prompt.mjs';
import {validateInput as checkScene} from '../scene_atlas_node_v2/node.mjs';

const cwd=fileURLToPath(new URL('./',import.meta.url));
const json=async path=>JSON.parse(await readFile(join(cwd,path),'utf8'));
const input=await json('examples/creative/script_input.json');
const doc=await json('examples/creative/outline.json');
const output=await json('examples/creative/model_output.json');
const product=await json('examples/creative/product.json');
const legacy=await json('../outline_node_v2/examples/packages/script_input.json');
const legacyOutput=await json('examples/model_output.json');
const change=(value,edit)=>{const copy=structuredClone(value);edit(copy);return copy;};
const alterInput=edit=>change(input,edit);
const alterOutput=edit=>change(output,edit);
const cli=(...args)=>promisify(execFile)(process.execPath,['cli.mjs',...args],{cwd});
async function temporary(t) {
  const root=await mkdtemp(join(tmpdir(),'script-creative-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  return join(root,'result');
}

test('新增协议与磁盘一致，未改变上游 V2 校验器',async()=>{
  for (const [name,schema] of Object.entries(creativeSchemas)) {
    const {$schema,title,...disk}=await json('schemas/'+name+'.schema.json');
    assert.equal(title,name);
    assert.deepEqual(disk,schema);
  }
  assert.throws(()=>checkV2(input));
  assert.throws(()=>checkV2({...legacy,characters:[]}));
  assert.deepEqual(prepareScriptInput(legacy),legacy);
  assert.throws(()=>validateScriptInput({...legacy,unrelated:true}),/禁止字段/);
  assert.throws(()=>validateScriptInput({...legacy,story_beats:[]}),/缺少|不合规/);
  assert.throws(()=>validateScriptInput({...input,schema_version:8}),/版本|schema_version/);
  assert.throws(()=>validate('creative_script_input',{...input,schema_version:8}),/schema_version/);
  assert.throws(()=>validateScriptInput({...input,logline:'长'.repeat(151)}),/150.*story_beats/);
  validateScriptInput(alterInput(x=>delete x.schema_version));
});

test('V2 模型请求、英文限制、估时警告、返回结构维持原行为',async()=>{
  const sample={...legacy,target_duration_range:{min_sec:10,max_sec:20}};
  const result=await runScript(sample,{complete:args=>{
    assert.deepEqual(args,{system,input:sample});
    return legacyOutput;
  }});
  assert.equal(result.warnings.length,1);
  assert.ok(!Object.hasOwn(result,'outline_review'));
  const cn=change(legacyOutput,x=>x.scene_001.script+='\nMike: 你好！');
  assert.throws(()=>assemble(legacy,cn),/英文/);
  assert.throws(()=>assemble(legacy,change(legacyOutput,x=>x.scene_001.beat_id='b1')),/禁止字段/);
});

test('独立大纲与 V3 等价，保留超 150 字的分段全文，不向模型发送会话信息',async()=>{
  const source={...structuredClone(doc),issues:[],warnings:['不传模型'],metrics:{private:'内部信息'}};
  const snapshot=structuredClone(source);
  assert.ok(input.story_beats.map(b=>b.summary).join('').length>150);
  assert.deepEqual(prepareScriptInput(source),input);
  let calls=0;
  const result=await runScript(source,{complete(args){
    calls++;
    assert.equal(args.system,creativeSystem);
    assert.doesNotMatch(args.system,/小学英语|儿童视角与想象游戏/);
    assert.deepEqual(args.input,input);
    assert.equal(args.input.logline,doc.outline.logline);
    assert.equal(args.input.locked_dialogue[0].speaker,'xiaoman');
    args.input.story_beats.reverse();
    return JSON.stringify(output);
  }});
  assert.equal(calls,1);
  assert.deepEqual(source,snapshot);
  assert.deepEqual(result,assemble(input,output));
  assert.deepEqual(result,assemble(doc,output));
  assert.ok(output.scene_001.beat_id);
});

test('独立大纲只从白名单导入，画风须可映射，不能静默丢失长描述',()=>{
  const source=change(doc,x=>{
    x.outline.visual_style='长篇自由画风'.repeat(50);
    x.outline.characters[0].description='她的长篇人物背景。'.repeat(24);
  });
  assert.throws(()=>prepareScriptInput(source),/style-id/);
  const packet=prepareScriptInput(source,{style_id:'flat_vector'});
  assert.equal(packet.visual_style.style_id,'flat_vector');
  assert.equal(packet.visual_style.details,null);
  assert.equal(packet.creative_brief.visual_style,source.outline.visual_style);
  assert.equal(packet.characters[0].description,source.outline.characters[0].description);
  assert.equal(packet.characters[0].role,null);
  assert.throws(()=>prepareScriptInput(input,{style_id:'flat_vector'}),/仅用于/);
  assert.throws(()=>prepareScriptInput({...doc,history:['private']}),/禁止字段/);
  assert.throws(()=>prepareScriptInput({...doc,issues:['目标冲突']}),/目标冲突/);
  assert.throws(()=>prepareScriptInput(change(doc,x=>x.outline.open_questions.push({id:'q1',text:'待定'}))),/待定/);
  assert.throws(()=>prepareScriptInput(change(doc,x=>x.locked_dialogue[0].speaker='他')),/说话人/);
  assert.throws(()=>prepareScriptInput(change(doc,x=>x.outline.characters.push({...x.outline.characters[0],id:'other'}))),/唯一确定/);
});

test('一段可拆成多场，核对记录保留时间轴及旁白字幕，母版和三个旧包不夹带字段',()=>{
  const {script,packages,outline_review:review,seconds,warnings}=assemble(input,output);
  assert.equal(seconds,20);
  assert.deepEqual(warnings,[]);
  assert.deepEqual(review.beats.map(b=>[b.id,b.start_sec,b.end_sec,b.scene_ids]),[
    ['b1',0,5,['scene_001']],['b2',5,13,['scene_002','scene_003']],['b3',13,20,['scene_004']]
  ]);
  assert.equal(review.total_duration_sec,seconds);
  assert.equal(review.beats[1].narration,input.story_beats[1].narration);
  assert.equal(review.beats[2].subtitle,input.story_beats[2].subtitle);
  assert.deepEqual(Object.keys(packages),['action_input','art_input','scene_input']);
  assert.deepEqual(buildPackages(script),packages);
  validate('script',script);
  for (const [name,data] of Object.entries(packages)) validate(name,data);
  for (const data of [script,packages]) {
    const encoded=JSON.stringify(data);
    for(const key of ['beat_id','story_beats','narration','subtitle','timing','creative_brief','dialogue_policy','outline_review',
      input.story_beats[1].narration,input.story_beats[2].subtitle]) assert.ok(!encoded.includes(key),key);
  }
  const jobs=prepareActionInput(packages.action_input);
  assert.deepEqual(jobs.flatMap(x=>x.lines.map(l=>l.line)),['你还回来吗？','欢迎回来！']);
  assert.equal(collectArtInput(packages.art_input).characters.length,1);
  checkScene(packages.scene_input);
  for (const {sceneKey} of jobs) {
    assert.deepEqual(Object.keys(packages.action_input[sceneKey]).sort(),['estimated_duration_sec','script']);
    assert.deepEqual(Object.keys(script[sceneKey]).sort(),['estimated_duration_sec','location_id','script']);
  }
});

test('校验错误在请求前返回 INVALID_INPUT，ID 和引用不能错配',async()=>{
  let calls=0;
  for (const edit of [
    x=>delete x.creative_brief, x=>delete x.timing, x=>delete x.dialogue_policy,
    x=>x.logline='长'.repeat(151), x=>x.story_beats=[],
    x=>x.story_beats[0].summary=' ', x=>x.story_beats[1].id='b1',
    x=>x.story_beats[0].entity_ids=['missing'],x=>x.story_beats[0].entity_ids=['beach','beach'],
    x=>x.story_beats[1].line_ids=['s1_l1'],x=>x.story_beats[0].line_ids=['L99'],
    x=>delete x.story_beats[0].line_ids,x=>x.locked_dialogue[0].speaker='unknown',
    x=>x.locked_dialogue[0].text='两行\n原文',x=>x.constraints[1].beat_id='unknown',
    x=>x.characters[0].visibility='mentioned_only',x=>x.dialogue_policy.mode='none',
    x=>x.dialogue_policy.mode='unknown',x=>x.dialogue_policy.language='unsupported',
    x=>x.dialogue_policy.allow_subtitles=false, x=>x.dialogue_policy.allow_narration=false,
    x=>x.dialogue_policy.max_subtitle_hanzi=5,x=>x.dialogue_policy.max_narration_hanzi=3,
    x=>x.story_beats[0].duration_sec=1.5,x=>x.timing.target_duration_sec=19,
    x=>x.target_duration_range={min_sec:21,max_sec:25},x=>delete x.timing.target_duration_sec,
    x=>x.timing={mode:'range'},x=>x.timing={mode:'flexible',target_duration_sec:20},
    x=>x.timing={mode:'other'},x=>x.story_beats[0].unexpected='no'
  ]) {
    await assert.rejects(runScript(alterInput(edit),{complete(){calls++;}}),{nodeCode:'INVALID_INPUT'},String(edit));
  }
  assert.equal(calls,0);
});

test('未知、缺失、乱序段落，挪用时长或改动指定地点均不发布，旧回放开关无效',async()=>{
  for (const edit of [
    x=>delete x.scene_001.beat_id, x=>x.scene_001.beat_id='b2',
    x=>x.scene_003.beat_id='b1', x=>x.scene_002.beat_id='bx',x=>delete x.scene_004,
    x=>x.scene_003.beat_id='b3',x=>x.scene_004.estimated_duration_sec++,
    x=>{x.scene_001.estimated_duration_sec++;x.scene_003.estimated_duration_sec--;},
    x=>delete x.scene_001.location_id,x=>x.scene_001.location_id='lost',
    x=>{x.locations.push({id:'house',name:'小屋'});x.scene_002.location_id='house';},
    x=>x.visibility_changes=[],x=>x.scene_001.subtitle='多余文字'
  ]) {
    let calls=0;
    await assert.rejects(runScript(input,{complete(){calls++;return alterOutput(edit);}},{legacyReplay:true}),
      {nodeCode:'MODEL_OUTPUT_INVALID'},String(edit));
    assert.equal(calls,1);
  }
});

test('锁定原句逐字核对且归属指定段落。仅保留原句时禁止任何新增对白',()=>{
  const moved=alterOutput(x=>{
    x.scene_001.script=x.scene_001.script.split('\n')[0];
    x.scene_002.script+='\n小满: 你还回来吗？';
  });
  assert.throws(()=>assemble(input,moved),/s1_l1.*b1/);
  const changed=alterOutput(x=>x.scene_001.script=x.scene_001.script.replace('吗？','吗?'));
  assert.throws(()=>assemble(input,changed),/原文台词/);
  const locked=alterInput(x=>x.dialogue_policy.mode='locked_only');
  assert.throws(()=>assemble(locked,output),/只允许锁定/);
  const only=alterOutput(x=>x.scene_004.script='小满笑了，海浪越过椅背。');
  assemble(locked,only);
  const words=alterOutput(x=>x.scene_002.script+='\n小满: Hello!');
  assert.throws(()=>assemble(locked,words),/只允许锁定/);
  const again=alterOutput(x=>x.scene_002.script+='\n小满: 你还回来吗？');
  assert.throws(()=>assemble(input,again),/重复/);
});

test('新包兼容旧资产、L01 原句与时长区间，按语言仅限制新增台词',()=>{
  const packet={...legacy,creative_brief:{theme:'两位同学一起解决问题'},
    story_beats:[{id:'B01',summary:'两人商量项目方案。',line_ids:['L01','L02']}],
    dialogue_policy:{mode:'allowed',language:'en',allow_narration:false,allow_subtitles:false},timing:{mode:'range'}};
  const response=change(legacyOutput,x=>x.scene_001.beat_id='B01');
  assert.deepEqual(assemble(packet,response).packages,assemble(legacy,legacyOutput).packages);
  const en=alterInput(x=>x.dialogue_policy.language='en');
  const english=alterOutput(x=>x.scene_004.script=x.scene_004.script.replace('欢迎回来！','Welcome back!'));
  assemble(en,english); // 原句仍为中文
  assert.throws(()=>assemble(input,english),/语言/);
  assert.throws(()=>assemble(en,output),/语言/);
  const mixed=alterInput(x=>x.dialogue_policy.language='zh-en');
  assemble(mixed,output);
  assemble(mixed,english);
  assemble(mixed,alterOutput(x=>x.scene_004.script+='\n小满: Hello，你好！'));
  assert.throws(()=>assemble(mixed,alterOutput(x=>x.scene_004.script+='\n小满: 123')),/语言/);
});

test('允许未分配的秒数，但精确总时长、区间和已分配时长必须同时满足',()=>{
  const partial=alterInput(x=>delete x.story_beats[2].duration_sec);
  assemble(partial,output);
  const longer=alterOutput(x=>x.scene_004.estimated_duration_sec+=2);
  assert.throws(()=>assemble(partial,longer),/全片合计/);
  assert.throws(()=>validateScriptInput({...partial,timing:{mode:'exact',target_duration_sec:13}}),/时长/);
  const ranged={...partial,timing:{mode:'range'},target_duration_range:{min_sec:19,max_sec:21}};
  assemble(ranged,output);
  assert.throws(()=>assemble(ranged,longer),/超出/);
  assert.throws(()=>validateScriptInput({...ranged,target_duration_range:{min_sec:21,max_sec:19}}),/递增/);
  assert.throws(()=>validateScriptInput({...ranged,timing:{mode:'flexible'}}),/区间/);
  const loose={...partial,timing:{mode:'flexible'}};
  assert.equal(assemble(loose,longer).seconds,22);
  assert.throws(()=>assemble(loose,alterOutput(x=>x.scene_001.estimated_duration_sec=1)),/b1/);
});

test('按段核查指定原文，旁白按全片、字幕按行计汉字',()=>{
  const packet=alterInput(x=>{
    x.story_beats[0].subtitle='等海水回来\n准备好了吗？';
    x.constraints.push({id:'k3',text:'保留原文',beat_id:'b1',required_text:'你还回来吗？'});
    x.constraints.push({id:'k4',text:'保留旁白',beat_id:'b2',required_text:'等了半天。'});
  });
  assemble(packet,output);
  assert.throws(()=>assemble(change(packet,x=>x.constraints[2].beat_id='b2'),output),/缺少约束 k3/);
  assert.throws(()=>assemble(change(packet,x=>x.constraints[2].required_text='退潮后'),output),/k3/);
  assert.throws(()=>validateScriptInput(change(packet,x=>x.story_beats[1].subtitle='一二三四五六七八九')),/字幕/);
  assert.throws(()=>validateScriptInput(change(packet,x=>x.story_beats[0].narration='一二三四五六七八九十')),/旁白/);
  assert.throws(()=>validateScriptInput(change(packet,x=>x.dialogue_policy.max_subtitle_hanzi=0)),/禁止字幕/);
  assert.throws(()=>validateScriptInput(change(packet,x=>x.dialogue_policy.max_narration_hanzi=0)),/禁止旁白/);
});

test('无对白模式禁止加词，不能把临时旁白、字幕或对白塞进叙述',()=>{
  const silent=alterInput(x=>{
    x.dialogue_policy.mode='none';
    x.locked_dialogue=[];
    delete x.story_beats[0].line_ids;
  });
  const body=alterOutput(x=>{
    x.scene_001.script='小满来到海边。';
    x.scene_004.script='小满笑了。';
  });
  assemble(silent,body);
  for (const line of ['小满: 你好！','小满: Hi!', '小满说“你好”。','小满笑了。小满: 你好！','“你还回来吗？”','【旁白】海浪。','字幕: 欢迎','旁白：海浪。','Voice-over: hello']) {
    assert.throws(()=>assemble(silent,change(body,x=>x.scene_001.script+='\n'+line)),undefined,line);
  }
});

test('无人物短片不虚构演员，交付包可由原动作、美术和场景入口读取',async t=>{
  const model=await json('examples/creative/product_response.json');
  const result=await runScript(product,{complete:()=>model});
  assert.equal(result.seconds,12);
  assert.deepEqual(result.script.characters,[]);
  assert.deepEqual(result.packages.art_input.characters,[]);
  assert.deepEqual(collectArtInput(result.packages.art_input).characters,[]);
  assert.deepEqual(prepareActionInput(result.packages.action_input).flatMap(j=>j.lines),[]);
  checkScene(result.packages.scene_input);
  const dir=await temporary(t);
  await saveScript(result.script,dir,result.outline_review);
  assert.deepEqual(JSON.parse(await readFile(join(dir,'script.json'),'utf8')),result.script);
  assert.throws(()=>assemble(product,change(model,x=>x.characters.push(output.characters[0]))),/非出场/);
  assert.throws(()=>assemble(product,change(model,x=>x.scene_001.script+='\n主持人: 看！')),/未知说话人/);
  assert.throws(()=>assemble(input,alterOutput(x=>x.characters=[])),/缺少出场人物/);
});

test('CLI 离线预检和回放均支持独立大纲。只在交付目录之外保存核对记录',async t=>{
  const dir=await temporary(t);
  const file='examples/creative/outline.json', raw='examples/creative/model_output.json';
  assert.deepEqual(JSON.parse((await cli(file,'--check')).stdout),input);
  const run=await cli(file,'--replay',raw,dir);
  assert.equal(JSON.parse(run.stdout).seconds,20);
  assert.deepEqual((await readdir(dir)).sort(),['delivery_packages','outline_review.json','script.json']);
  assert.deepEqual((await readdir(join(dir,'delivery_packages'))).sort(),['action_input.json','art_input.json','scene_input.json']);
  const expected=assemble(input,output);
  assert.deepEqual(JSON.parse(await readFile(join(dir,'outline_review.json'),'utf8')),expected.outline_review);
  for (const [key,packet] of Object.entries(expected.packages)) {
    assert.deepEqual(JSON.parse(await readFile(join(dir,'delivery_packages',key+'.json'),'utf8')),packet);
  }
  await assert.rejects(cli(file,'--replay',raw,dir),/已存在/);
  const invalid=await temporary(t);
  await assert.rejects(cli(file,'--replay','examples/model_output.json',invalid),/beat_id/);
  await assert.rejects(readdir(invalid),{code:'ENOENT'});
});

test('300 秒长稿保留完整七段、跨地点拆场与五句原文，交付按场次呈现',async()=>{
  const source=await json('examples/creative/clock.json');
  const raw=await json('examples/creative/clock_response.json');
  const {script,packages,outline_review,warnings}=assemble(source,raw);
  assert.equal(script.logline,source.outline.logline);
  assert.equal(prepareScriptInput(source).visual_style.style_id,'watercolor_picture_book');
  assert.deepEqual(outline_review.beats.map(b=>b.duration_sec),[30,45,40,75,45,45,20]);
  assert.deepEqual(outline_review.beats.map(b=>b.summary),source.outline.story_beats.map(b=>b.summary));
  assert.deepEqual(outline_review.beats[3].scene_ids.map(k=>[script[k].location_id,script[k].estimated_duration_sec]),
    [['tower',40],['station',35]]);
  assert.deepEqual(warnings,[]);
  const jobs=prepareActionInput(packages.action_input);
  assert.equal(jobs.length,8);
  assert.deepEqual(jobs.flatMap(x=>x.lines.map(l=>[l.speaker,l.line])),source.locked_dialogue.map(l=>[l.speaker,l.text]));
  assert.equal(collectArtInput(packages.art_input).characters.length,2);
  checkScene(packages.scene_input);
  assert.throws(()=>assemble(source,change(raw,x=>x.scene_004.location_id='station')),/缺少指定出镜地点/);
  assert.throws(()=>prepareScriptInput(change(source,x=>x.outline.story_beats[3].line_ids.reverse())),/乱序/);
  assert.throws(()=>prepareScriptInput(change(source,x=>x.outline.story_beats[3].duration_sec=1)),/多地点拆场/);
});

test('独立导出件包含旧包时保留制作映射和完整段落，拒绝附带的过期角色或原句',()=>{
  const old=structuredClone(legacy);
  old.logline='旧版拼接过的短文';
  const bundle={script_input:old,direction_spec:{},outline:{
    title:'班级项目',logline:'同学们商量项目。',visual_style:'自定义暖色',camera_feel:null,
    brief:{dialogue_mode:'locked_only',language:'英文',target_duration_sec:22},
    characters:old.characters.map(({id,name})=>({id,name})),locations:[{id:'classroom',name:'教室'}],props:[],
    locked_dialogue:old.locked_dialogue.map(({text},i)=>({id:'s1_l'+(i+1),speaker:old.characters[i].name,text})),
    story_beats:[{id:'b1',summary:'两人在教室讨论。',line_ids:['s1_l1','s1_l2'],duration_sec:22}]
  }};
  const packet=prepareScriptInput(bundle);
  assert.equal(packet.logline,bundle.outline.logline);
  assert.deepEqual(packet.story_beats,bundle.outline.story_beats);
  assert.deepEqual(packet.relationships,legacy.relationships);
  assert.deepEqual(packet.visual_style,legacy.visual_style);
  assert.equal(packet.locations[0].type,'classroom');
  assert.equal(packet.locked_dialogue[1].speaker,'john');
  assert.throws(()=>prepareScriptInput(change(bundle,x=>x.outline.characters[1].name='Tom')),/不一致/);
  assert.throws(()=>prepareScriptInput(change(bundle,x=>x.outline.characters.pop())),/数量不一致/);
  assert.throws(()=>prepareScriptInput(change(bundle,x=>x.outline.locked_dialogue[0].text+='!')),/原句|台词/);
});
