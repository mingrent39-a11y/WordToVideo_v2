import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {system,assemble,runScript,saveScript,buildPackages} from './node.mjs';
import {schemas,validate} from './contracts.mjs';
import {createModel} from './gateway.mjs';
import {demo} from '../outline_node_v2/demo.mjs';

const json = async path=>JSON.parse(await readFile(new URL(path,import.meta.url),'utf8'));
const sample = await json('../outline_node_v2/examples/packages/script_input.json');
const output = await json('./examples/model_output.json');
const scene = output.scene_001;
const lines = scene.script.split('\n\n');
const edited = script=>({...output,scene_001:{...scene,script}});

test('大纲定稿到剧本母版、三个交付包，单次调用',async()=>{
  const {packages:{script_input}} = await demo();
  assert.deepEqual(script_input,sample);
  let calls=0;
  const result=await runScript(sample,{complete:args=>{
    calls++; assert.deepEqual(args,{system,input:sample});return JSON.stringify(output);
  }});
  assert.equal(calls,1);
  assert.deepEqual(result.script,await json('./examples/result/script.json'));
  assert.deepEqual(Object.keys(result.packages).sort(),['action_input','art_input','scene_input']);
  for (const [key,value] of Object.entries(result.packages)) {
    assert.deepEqual(value,await json('./examples/result/delivery_packages/'+key+'.json'));
  }
  assert.deepEqual(result.packages.action_input,{logline:sample.logline,scene_001:{script:scene.script,estimated_duration_sec:scene.estimated_duration_sec}});
  assert.deepEqual(result.packages.scene_input,{visual_style:sample.visual_style,locations:output.locations});
  assert.deepEqual(result.warnings,[]);
});

test('协议文件与代码一致',async()=>{
  for (const [name,schema] of Object.entries(schemas)) {
    const {$schema,title,...disk}=await json('./schemas/'+name+'.schema.json');
    assert.deepEqual(disk,schema);
  }
});
test('输入错误不调模型，响应错误不重试',async()=>{
  let calls=0;
  const model={complete(){calls++;return 'bad';}};
  await assert.rejects(runScript({...sample,relationships:null},model));
  await assert.rejects(runScript({...sample,characters:[]},model));
  assert.equal(calls,0);
  await assert.rejects(runScript(sample,model),SyntaxError);
  assert.equal(calls,1);
});
test('拒绝旧协议、额外字段、缺场、非整数时长、无正文',()=>{
  for (const patch of [{content:[]},{scenes:[]},{warnings:[]},{scene_003:scene},{scene_001:{...scene,location_id:'unknown'}},
    {scene_001:{...scene,estimated_duration_sec:0.5}},{locations:[{...output.locations[0],time_of_day:null}]},
    {scene_001:{...scene,script:' '}}]) assert.throws(()=>assemble(sample,{...output,...patch}));
  assert.throws(()=>buildPackages({...assemble(sample,output).script,relationships:[]}));
});
test('跨场台词顺序、重复句、时长提示独立于交付包',()=>{
  const input=structuredClone(sample);
  input.locked_dialogue.push({...input.locked_dialogue[0],id:'L03'});
  assert.throws(()=>assemble(input,output),/L03/);
  const second={location_id:'classroom',script:lines[1],estimated_duration_sec:10};
  const result=assemble(input,{scene_002:second,...output});
  assert.equal(result.seconds,32);
  assert.equal(result.warnings.length,1);
  assert.deepEqual(Object.keys(result.packages.action_input),['logline','scene_001','scene_002']);
});
test('原文不得删除、改写、换人、重复或乱序',()=>{
  for (const text of [lines[1],lines[1].replace('?','.')+'\n'+lines[2],lines[1].replace('Mike','John')+'\n'+lines[2],
    scene.script+'\n'+lines[1],lines[2]+'\n'+lines[1]]) assert.throws(()=>assemble(sample,edited(text)),/原文/);
});
test('既有原句可提及群体，新增剧情不能添加群演和未知说话人',()=>{
  for (const line of ['周围的人鼓掌。','有人走来。','Amy: Hi!','Mike：Hello!']) {
    assert.throws(()=>assemble(sample,edited(scene.script+'\n'+line)));
  }
  const input=structuredClone(sample);
  input.locked_dialogue[0].text='大家好！';
  assemble(input,edited(scene.script.replace("What's the matter?",'大家好！')));
});
test('合并外貌及服饰，禁止仅提及人物出场',()=>{
  const input=structuredClone(sample);
  input.characters.push({...input.characters[0],id:'amy',name:'Amy',visibility:'mentioned_only'});
  Object.assign(input.characters[0],{costume:'蓝衣',accessories:['眼镜']});
  const result=assemble(input,output);
  assert.equal(result.script.characters[0].appearance,output.characters[0].appearance+'；蓝衣；眼镜');
  assert.equal(result.script.characters.length,2);
  assert.throws(()=>assemble(input,edited(scene.script+'\nAmy 鼓掌。')),/仅提及/);
});
test('道具与地点不得重命名、重复、新 ID 绕过出镜限制',()=>{
  const input=structuredClone(sample);
  input.props=[{...output.props[0],visibility:'mentioned_only',needs_reference_image:null}];
  assert.throws(()=>assemble(input,output));
  assert.throws(()=>assemble(input,{...output,props:[{...output.props[0],id:'new_book'}]}));
  assert.throws(()=>assemble(sample,{...output,locations:[...output.locations,...output.locations]}));
  assert.throws(()=>assemble(sample,{...output,locations:[{id:'classroom',name:'操场'}]}));
});
test('输出目录不覆盖，打包后互相隔离',async t=>{
  const root=await mkdtemp(join(tmpdir(),'script-v2-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const dir=join(root,'out');
  const {script,packages}=assemble(sample,output);
  packages.action_input.scene_001.script='changed';
  assert.equal(script.scene_001.script,scene.script);
  await saveScript(script,dir);
  assert.equal((await readdir(join(dir,'delivery_packages'))).length,3);
  await assert.rejects(saveScript(script,dir),/已存在/);
});
test('模拟 HTTPS 网关，检测截断',async()=>{
  const env={SCRIPT_API_KEY:'test',SCRIPT_MODEL:'demo',SCRIPT_API_URL:'https://example.invalid'};
  const model=createModel(env,async(url,{body})=>{
    assert.equal(JSON.parse(body).messages[0].content,system);
    return Response.json({choices:[{finish_reason:'length'}]});
  });
  await assert.rejects(runScript(sample,model),/截断/);
});

test('新增地点、出镜角色、无台词的剧情段落',()=>{
  const input={...sample,locked_dialogue:[]};
  const locations=[{id:'park',name:'公园'}];
  const result=assemble(input,{characters:[output.characters[0]],locations,props:[],scene_001:{location_id:'park',script:'Mike 在公园完成了练习。',estimated_duration_sec:16}});
  assert.deepEqual(result.packages.scene_input.locations,locations);
  assert.deepEqual(result.packages.art_input.characters.map(c=>c.id),['mike']);
  assert.deepEqual(result.packages.art_input.props,[]);
});

test('六份历史大纲接口回放，按原文模拟正文',async()=>{
  let total=0;
  for (const id of ['01','02','03','04','05','06']) {
    const input=await json('../outline_node_v2/stress/round2/results/'+id+'/packages/script_input.json');
    const locations=input.locations.filter(l=>l.visibility==='on_screen').map(({id,name})=>({id,name}));
    const text=input.locked_dialogue.map(l=>input.characters.find(c=>c.id===l.speaker).name+': '+l.text).join('\n\n');
    const characters=[...new Set(input.locked_dialogue.map(l=>l.speaker))].map(id=>({...output.characters[0],id}));
    const {packages}=assemble(input,{characters,locations,props:[],scene_001:{location_id:locations[0].id,script:text,estimated_duration_sec:input.target_duration_range.min_sec}});
    assert.equal(packages.action_input.scene_001.script,text);
    assert.ok(packages.art_input.characters.every(c=>input.characters.some(p=>p.id===c.id && p.visibility==='on_screen')));
    total+=input.locked_dialogue.length;
  }
  assert.equal(total,49);
});

function withRestrictions() {
  const input=structuredClone(sample);
  input.characters.push({...input.characters[0],id:'oliver',name:'Oliver',visibility:'mentioned_only'});
  input.props.push({id:'robot',name:'机器人',visibility:'mentioned_only',appearance:null,story_function:'作品',needs_reference_image:null});
  return input;
}
const plusLine=line=>edited(scene.script+'\n\n'+line);

test('仅提及姓名可用于文字、话题、计划，含糊情况须审阅',()=>{
  const input=withRestrictions();
  for (const line of ['Mike 在纸上写下 Oliver 的名字。','John 准备明天帮助 Oliver。','Mike 想起 Oliver 说过的话。','Mike 提到了 Oliver。']) {
    const result=assemble(input,plusLine(line));
    assert.deepEqual(result.warnings,[]);
    assert.deepEqual(result.script.characters.map(c=>c.id),['mike','john']);
  }
  assert.match(assemble(input,plusLine('Mike 的安排与 Oliver 有关。')).warnings.join(),/待审阅.*Oliver/);
});
test('实际出场、声音、接物、影像与无权限发言仍拒绝',()=>{
  for (const line of ['Oliver 从门口走进来。','Oliver 接过足球。','远处传来 Oliver 的声音。','画面中出现 Oliver 的身影。','Mike 提到 Oliver，Oliver 走进教室。','Mike 把记录本递给 Oliver。','Oliver: Hello!']) {
    assert.throws(()=>assemble(withRestrictions(),plusLine(line)),/仅提及人物|未知说话人/,line);
  }
});
test('仅提及道具错误登记自动过滤，保留审计记录和原始回答',()=>{
  const raw=plusLine('Mike 在纸上写下做机器人。');
  raw.props=[...raw.props,{id:'robot',name:'机器人',appearance:null,story_function:'讨论制作'}];
  const result=assemble(withRestrictions(),raw);
  assert.deepEqual(result.script.props,output.props);
  assert.deepEqual(result.packages.art_input.props,output.props);
  assert.equal(raw.props.length,2);
  assert.match(result.warnings.join(),/已排除.*robot/);
});
test('仅提及道具即使没有登记也不得实物出镜',()=>{
  for(const text of ['Mike 拿出机器人。','Mike 把机器人交给 John。','机器人摆在桌上。','Mike 从计划表旁拿起机器人。']){
    assert.throws(()=>assemble(withRestrictions(),plusLine(text)),/道具实际出镜/);
  }
  assert.deepEqual(assemble(withRestrictions(),plusLine('Mike 计划明天购买机器人。')).warnings,[]);
  assert.match(assemble(withRestrictions(),plusLine('故事和机器人有关。')).warnings.join(),/待审阅/);
});
test('反查漏项，确定的上游道具补回，未知道具只提示',()=>{
  const input=withRestrictions();
  input.props.push({id:'bag',name:'书包',story_function:'携带记录本',appearance:'蓝色',visibility:'on_screen',needs_reference_image:null});
  const raw=plusLine('Mike 放下笔，将计划表收进书包。');
  const {warnings,packages}=assemble(input,raw);
  assert.deepEqual(packages.art_input.props.at(-1),{id:'bag',name:'书包',story_function:'携带记录本',appearance:'蓝色'});
  assert.match(warnings.join(),/漏登记道具 笔/);
  assert.match(warnings.join(),/已从上游补回出镜道具 书包/);
});

test('按 ID 补全人物，保留大纲已指定的字段和服饰',()=>{
  const input=structuredClone(sample);
  Object.assign(input.characters[0],{age:0,gender:'女',role:'学生'});
  Object.assign(input.characters[1],{appearance:'黑色短发',costume:'白衬衫',accessories:['眼镜']});
  const {script,packages}=assemble(input,{...output,characters:output.characters.toReversed()});
  assert.deepEqual(script.characters,[
    {id:'mike',name:'Mike',role:'学生',age:0,gender:'female',appearance:output.characters[0].appearance},
    {id:'john',name:'John',role:null,age:10,gender:'male',appearance:'黑色短发；白衬衫；眼镜'}
  ]);
  assert.deepEqual(packages.art_input.characters,script.characters);
  assert.equal(input.characters[0].appearance,null);
});
test('拒绝漏写、重复、越权和无效人物设定',()=>{
  const [a,b]=output.characters;
  for (const characters of [[a],[a,b,a],[a,b,{...a,id:'oliver'}],[a,b,{...a,id:'unknown'}]]) {
    assert.throws(()=>assemble(withRestrictions(),{...output,characters}),/人物设定/);
  }
  for (const patch of [{age:null},{age:-1},{age:10.5},{gender:null},{gender:'未知'},{appearance:null},{appearance:'   '},{appearance:'待定'}]) {
    assert.throws(()=>assemble(sample,{...output,characters:[{...a,...patch},b]}));
  }
  const {script}=assemble(sample,output);
  script.characters[0].age=null;
  assert.throws(()=>buildPackages(script),/age/);
});
test('美术规划请求完整接收剧本生成的人物设定',async()=>{
  const {previewArtAssets}=await import('../art_asset_node_v1/node.mjs');
  const result=assemble(sample,output);
  const payload=JSON.parse(previewArtAssets(result).planner_messages[1].content);
  assert.deepEqual(payload.characters,output.characters.map((p,i)=>({...p,name:sample.characters[i].name,role:null})));
});

test('模型响应、母版、美术交付只接受小写二选一，历史包在读取时转换',async()=>{
  const {previewArtAssets}=await import('../art_asset_node_v1/node.mjs');
  const {script,packages:{art_input}}=assemble(sample,output);
  for(const [type,packet] of Object.entries({model_output:output,script,art_input})){
    const copy=structuredClone(packet);
    for(const gender of ['male','female']){
      copy.characters[0].gender=gender;
      assert.doesNotThrow(()=>validate(type,copy));
    }
    for(const gender of ['男','女','Male','other','',null]){
      copy.characters[0].gender=gender;
      assert.throws(()=>validate(type,copy),/gender/);
    }
  }
  art_input.characters[0].gender='女';
  art_input.characters[1].gender=null;
  const payload=JSON.parse(previewArtAssets(art_input).planner_messages[1].content);
  assert.deepEqual(payload.characters.map(c=>c.gender),['female',null]);
  const input=structuredClone(sample);
  input.characters[0].gender='未知';
  assert.throws(()=>assemble(input,output),/gender/);
});

test('仅提及人物保留在原文对白中，留座动作由现场人物完成',()=>{
  const input=withRestrictions();
  input.locked_dialogue.push({id:'L03',speaker:'mike',text:'Oliver can sit here.'});
  const raw=plusLine('Mike: Oliver can sit here.\n\nJohn 收起记录本，腾出身旁的座位。');
  const {script,warnings}=assemble(input,raw);
  assert.deepEqual(warnings,[]);
  assert.deepEqual(script.characters.map(c=>c.id),['mike','john']);
  assert.throws(()=>assemble(input,edited(raw.scene_001.script+'\n\nOliver 坐在 John 身旁。')),/仅提及人物/);
});

test('剧本按原 ID 调整想象段落出镜，保留大纲和三个下游协议',async()=>{
  const {scriptStage}=await import('../storyboard_workflow_v1/updated-nodes.mjs');
  const input=withRestrictions();
  input.locations.push({...input.locations[0],id:'yard',name:'操场',type:null,visibility:'mentioned_only'});
  const original=structuredClone(input);
  const changes=['oliver','yard','robot'].map(id=>({id,visibility:'on_screen'}));
  const raw={...output,visibility_changes:changes,
    characters:[...output.characters,{...output.characters[0],id:'oliver'}],
    locations:[...output.locations,{id:'yard',name:'操场'}],
    props:[...output.props,{id:'robot',name:'机器人',appearance:null,story_function:'接力'}],
    scene_002:{location_id:'yard',script:'在 Mike 想象的操场上，Oliver 抱着机器人跑过终点。',estimated_duration_sec:5},
    scene_003:{location_id:'classroom',script:'回到教室，Mike 和 John 约好试一试。',estimated_duration_sec:3}};
  const result=await scriptStage({script_input:input},{complete:async()=>raw},{});
  assert.deepEqual(input,original);
  assert.deepEqual(result.visibility_changes,changes);
  assert.deepEqual(result.scene_plan.map(s=>s.location.id),['classroom','yard','classroom']);
  assert.equal(result.packages.art_input.characters.at(-1).id,'oliver');
  assert.equal(result.packages.art_input.props.at(-1).id,'robot');
  assert.deepEqual(result.packages.action_input.scene_002,{script:raw.scene_002.script,estimated_duration_sec:5});
  assert.equal(result.action_inputs[1].lines.length,0);
  assert.throws(()=>assemble(input,{...raw,visibility_changes:[]}),/出镜权限/);
});

test('允许撤下非说话人物，拒绝未知、重复、非法及与成稿不符的调整',()=>{
  const input=withRestrictions();
  input.characters.at(-1).visibility='on_screen';
  const down={id:'oliver',visibility:'mentioned_only'};
  const apply=(...visibility_changes)=>assemble(input,{...output,visibility_changes});
  assert.deepEqual(apply(down).visibility_changes,[down]);
  assert.throws(()=>apply({...down,id:'mike'}),/说话人/);
  assert.throws(()=>apply({...down,id:'missing'}),/未知/);
  assert.throws(()=>apply(down,down),/重复/);
  assert.throws(()=>apply({...down,visibility:'hidden'}),/visibility/);
  assert.throws(()=>apply({id:'robot',visibility:'on_screen'}),/不一致/);
  assert.throws(()=>assemble(input,{...plusLine('Oliver 跑过终点。'),visibility_changes:[down]}),/仅提及人物/);
});

test('教室与音乐教室按 ID 绑定，不从旁白或对白推断地点', async () => {
  const {scriptStage}=await import('../storyboard_workflow_v1/updated-nodes.mjs');
  const raw={...output,locations:[...output.locations,{id:'music_room',name:'音乐教室'}],
    scene_002:{location_id:'music_room',script:'Mike 在音乐教室里想起教室的黑板。',estimated_duration_sec:3}};
  const result=await scriptStage({script_input:sample},{complete:async()=>raw},{});
  assert.deepEqual(result.scene_plan.map(s=>s.location.id),['classroom','music_room']);
  assert.equal(result.script.scene_002.location_id,'music_room');
  assert.ok(!Object.hasOwn(result.packages.action_input.scene_002,'location_id'));
  const legacy=structuredClone(raw);
  delete legacy.scene_002.location_id;
  assert.throws(()=>assemble(sample,legacy),/location_id/);
  assert.throws(()=>assemble(sample,legacy,{legacyReplay:true}),/无法唯一确定/);
  const old=structuredClone(output);
  delete old.scene_001.location_id;
  assert.equal(assemble(sample,old,{legacyReplay:true}).script.scene_001.location_id,'classroom');
});
