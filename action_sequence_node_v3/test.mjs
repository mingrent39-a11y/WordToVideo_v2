import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {demo} from '../outline_node_v2/demo.mjs';
import {project,packages} from '../outline_node_v2/contracts.mjs';
import {runScript,validateScriptInput,assemble} from '../script_node_v2/node.mjs';
import {schemas} from '../script_node_v2/contracts.mjs';
import {prepareActionInput,validateActionInput} from './input.mjs';

const read = path=>readFileSync(new URL(path,import.meta.url),'utf8');
const json = path=>JSON.parse(read(path));
const sample = json('../script_node_v2/examples/result/delivery_packages/action_input.json');
const scene = sample.scene_001;

test('大纲定稿 → 剧本模型 → Action 全剧包 → 单场模型示例',async()=>{
  const {packages:{script_input}} = await demo();
  const {packages:{action_input}} = await runScript(script_input,{complete({input}){
    assert.deepEqual(input,script_input);
    return json('../script_node_v2/examples/model_output.json');
  }});
  assert.deepEqual(action_input,sample);
  const [job] = prepareActionInput(action_input);
  const example = read('prompts/system.txt').split('模型输入示例（程序已标注台词）')[1].split('计时示范')[0];
  assert.deepEqual(job.input,JSON.parse(example));
  assert.deepEqual(job.lines.map(x=>x.speaker),['Mike','John','Mike']);
  assert.deepEqual(action_input,sample);
});

test('大纲发布与剧本入口同步拦截字段缺失、旧格式与无效引用',async()=>{
  const {packages:{script_input:packet}} = await demo();
  for (const key of packages.script_input.required) {
    const copy = structuredClone(packet);
    delete copy[key];
    assert.throws(()=>validateScriptInput(copy),new RegExp(key));
  }
  assert.throws(()=>validateScriptInput({...packet,direction_spec:{}}),/direction_spec/);
  for (const change of [
    x=>x.characters[0].visibility='undetermined',
    x=>x.characters[0].visibility='mentioned_only',
    x=>x.characters[1].name=' MIKE ',
    x=>x.characters[1].age='10',
    x=>x.locations[0].type=null,
    x=>x.locations[0].visibility='mentioned_only',
    x=>x.relationships[0].object_id=x.relationships[0].subject_id,
    x=>x.relationships.push(x.relationships[0]),
    x=>x.locked_dialogue[1].id=x.locked_dialogue[0].id,
    x=>x.target_duration_range.max_sec=x.target_duration_range.min_sec
  ]) {
    const x=structuredClone(packet);
    change(x);
    assert.throws(()=>project(x,x.locked_dialogue));
    assert.throws(()=>validateScriptInput(x));
  }
});

test('拒绝母版、旧协议、空场、漏场、错误时长和额外字段',()=>{
  for (const key of schemas.action_input.required) {
    const copy=structuredClone(sample);
    delete copy[key];
    assert.throws(()=>prepareActionInput(copy),new RegExp(key));
  }
  for (const bad of [null,[],json('../script_node_v2/examples/result/script.json'),
    {...sample,logline:null},{...sample,scenes:[scene]},{...sample,scene_003:scene},
    {...sample,scene_01:scene},{...sample,scene_002:null}]) {
    assert.throws(()=>prepareActionInput(bad));
  }
  for (const bad of [{script:'剧情'},{estimated_duration_sec:4},{...scene,script:' '},
    {...scene,script:['剧情']},{...scene,location_id:'hall'},
    ...[null,0,1.5,'10'].map(estimated_duration_sec=>({...scene,estimated_duration_sec}))]) {
    assert.throws(()=>prepareActionInput({...sample,scene_002:bad}),/scene_002/);
  }
});

test('场次按数字排序，保留原场号、换行和原句，编号按场重置，无对白也可交付',()=>{
  const second = {script:'Miss White: Hi,  Mike!\r\n\r\nMike 点头。',estimated_duration_sec:3};
  const packet = {scene_003:{...scene,script:'Mike 离开。'},scene_002:second,...sample};
  assert.deepEqual(validateActionInput(packet),['scene_001','scene_002','scene_003']);
  const [,job,last]=prepareActionInput(packet);
  assert.deepEqual(job.input,{logline:packet.logline,scene_002:{...second,script:'[D01] '+second.script}});
  assert.deepEqual(job.lines,[{id:'D01',speaker:'Miss White',line:'Hi,  Mike!'}]);
  assert.deepEqual(last.lines,[]);
});

test('两批六篇正式包回放，逐场比对已有 Action 压测请求和台词索引',()=>{
  for (const id of ['01','02','03','04','05','06']) {
    const outline=json('../outline_node_v2/stress/round2/results/'+id+'/packages/script_input.json');
    for (const batch of ['batch-1797100849832','batch-1797102537764']) {
      const root='../script_node_v2/stress/';
      const src=root+batch+'/'+id+'/';
      assert.deepEqual(json(src+'input.json'),outline);
      const old=batch==='batch-1797100849832';
      const published=old?root+'recheck-visibility/'+id+'/':src+'result/';
      // 历史模型响应尚无人物设定，补入测试数据后回放原始场次。
      const characters=json(published+'script.json').characters.map(({id})=>({id,age:10,gender:'male',appearance:'短发'}));
      const {packages:{action_input}}=assemble(outline,{characters,...json(src+'raw.txt')},{legacyReplay:true});
      assert.deepEqual(action_input,json(published+'delivery_packages/action_input.json'));
      const jobs=prepareActionInput(action_input);
      assert.ok(jobs.length);
      if (!old) continue;
      const dst='stress/batch-1797101584698/'+id+'/';
      assert.deepEqual(action_input,json(dst+'action_input.json'));
      for (const {sceneKey,input,lines} of jobs) {
        assert.deepEqual(input,json(dst+sceneKey+'.input.json'));
        assert.deepEqual(lines,json(dst+sceneKey+'.lines.json'));
      }
    }
  }
});

test('压测缺少正式包时即使存在原始回答也停止',()=>{
  const runner=fileURLToPath(new URL('stress/run.mjs',import.meta.url));
  const result=spawnSync(process.execPath,[runner,'--check','batch-1797100849832'],{encoding:'utf8'});
  assert.equal(result.status,1);
  assert.match(result.stderr,/01\/action_input.json 无法交付/);
});
