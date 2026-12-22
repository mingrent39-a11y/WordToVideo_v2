import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {validateScriptInput} from '../script_node_v2/input.mjs';
import {normalizeDirectionSpec,validateSource} from '../storyboard_workflow_v1/compat/storyboard/input.mjs';
import {createStoryboard} from '../storyboard_workflow_v1/compat/storyboard/node.mjs';
import {packages,check,fields} from './contracts.mjs';
import {system,runTurn} from './node.mjs';
import {registry} from './registry.mjs';
import {demo,source_text,turns,mock} from './demo.mjs';

const read=path=>readFile(new URL(path,import.meta.url),'utf8');
const json=async path=>JSON.parse(await read(path));
const context=await json('../storyboard_workflow_v1/compat/storyboard/input.example.json');
const sample=await json('../storyboard_workflow_v1/compat/storyboard/output.example.json');
const capture=async direction_spec=>{
  let captured;
  await createStoryboard({...context,direction_spec},{complete:async args=>{
    captured=args;
    return structuredClone({status:'ready',issues:[],...sample});
  }});
  assert.ok(captured,'分镜模型未收到输入');
  return captured;
};

test('大纲候选示例与固定地点协议一致，剧本提示词覆盖上游字段',async()=>{
  const example=JSON.parse(system.split('\n').find(line=>line.startsWith('{"updates":')));
  for(const group of example.option_groups)for(const o of group.options)check(fields[group.field],o.value);
  const prompt=await read('../script_node_v2/prompts/system.txt');
  for(const key of [...packages.script_input.required,'subject_id','object_id','visibility','mentioned_only','on_screen']){
    assert.ok(prompt.includes(key),'剧本提示词缺少 '+key);
  }
  const {packages:{script_input}}=await demo();
  validateScriptInput(script_input);
  const {relationships,...invalid}=script_input;
  assert.throws(()=>validateScriptInput(invalid),/relationships/);
});

test('分镜模型接收完整导演包，允许空说明和空节奏，拒绝混用旧协议',async()=>{
  const {packages:{direction_spec:d}}=await demo();
  const {input,system:prompt}=await capture(d);
  assert.deepEqual(input.direction_spec,d);
  for(const key of packages.direction_spec.required)assert.ok(prompt.includes(key));
  assert.ok(!prompt.includes('target_duration_range'));
  for(const invalid of [{...d,pacing:3},{...d,directorial_constraints:null},
    {...d,camera_feel:{label:'自然'}},{...d,target_duration_range:{min_sec:3,max_sec:5}}]){
    assert.ok(validateSource({...context,direction_spec:invalid}).length);
  }
});

test('旧版时长只在兼容入口处理，不传给模型，不更改原对象',async()=>{
  const legacy={camera_feel:{label:'自然',details:'平稳'},target_duration_range:{min_sec:60,max_sec:90}};
  const {input}=await capture(legacy);
  assert.deepEqual(input.direction_spec,{camera_feel:legacy.camera_feel,pacing:null,directorial_constraints:[]});
  assert.equal(legacy.target_duration_range.max_sec,90);
  assert.throws(()=>normalizeDirectionSpec({...legacy,target_duration_range:null}));
});


// 从实际字段定义生成用于对照的紧凑声明，避免另写一张接口表。
function declaration(schema,key=''){
  if(schema.type==='array')return '['+declaration(schema.items)+']';
  if(schema.type==='object'){
    return '{'+Object.entries(schema.properties).map(([k,v])=>{
      if(['id','name','visibility','subject_id','relation','object_id'].includes(k))return k;
      return k+':'+declaration(v,k);
    }).join(',')+'}';
  }
  const nullable=Array.isArray(schema.type)&&schema.type.includes('null');
  const type=nullable?schema.type[0]:schema.type;
  const value={style_id:'画风键',type:'场景键',speaker:'人物ID或narrator'}[key]
    ?? (type==='integer'?(schema.minimum===0?'非负整数':'正整数')
      :type==='boolean'?'布尔值':schema.maxLength);
  return value+(nullable?'?':'');
}

test('大纲提示词中的内部字段表与程序定义一致',()=>{
  const section=system.split('# 05 ')[1].split('# 06 ')[0];
  const actual=section.split('\n').filter(line=>/^[a-z_]+: /.test(line)).sort();
  assert.deepEqual(actual,Object.entries(fields).map(([k,v])=>k+': '+declaration(v)).sort());
  for(const word of [...registry.relations,...fields.characters.items.properties.visibility.enum]){
    assert.ok(system.includes(word),'缺少枚举说明 '+word);
  }
});

test('大纲提示词中的候选项和增量覆盖示例可由实际 runTurn 执行',async()=>{
  const examples=system.split('\n').filter(line=>line.startsWith('{"updates":')).map(line=>JSON.parse(line));
  assert.equal(examples.length,2);
  const initial=await runTurn(null,turns[0],mock);
  const prior=structuredClone(initial.session);
  prior.option_groups=[];
  const selection=await runTurn(prior,{}, {complete:()=>examples[0]});
  assert.deepEqual(selection.session.option_groups,examples[0].option_groups);
  const draft=(await demo()).session.draft;
  draft.characters[0].costume='蓝色上衣';
  const ready=await runTurn(null,{source_text,manual_outline_patch:draft});
  const edited=await runTurn(ready.session,{user_text:'两人都是学生。'},{complete:()=>examples[1]});
  assert.deepEqual(edited.session.draft.characters.map(c=>c.role),['学生','学生']);
  assert.equal(edited.session.draft.characters[0].costume,'蓝色上衣');
  assert.deepEqual(edited.locked_dialogue,ready.locked_dialogue);
  assert.equal(edited.can_confirm,true);
});
