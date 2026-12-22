import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {createOutlineSession,stepOutlineTurn} from './pipeline.mjs';
import {cases} from '../interaction_agent_node_v1/integration/cases.mjs';
import {snapshot} from '../interaction_agent_node_v1/integration/regression/replay.mjs';

const {samples}=await snapshot();
const [html,source]=await Promise.all(['index.html','creative.js'].map(file=>
  readFile(new URL('./ui/'+file,import.meta.url),'utf8')));

async function mount(id) {
  const handlers={},opens=[],inputs=[],errors=[];
  const elements=new Map([...(html+source).matchAll(/\bid="(\w+)"/g)].map(([,id])=>[id,{
    id,value:'',checked:false,focus(){this.focused=true;},showModal(){this.open=true;},close(){this.open=false;}
  }]));
  const $=id=>{assert.ok(elements.has(id),'页面缺少 '+id);return elements.get(id);};
  const document={addEventListener:(type,fn)=>handlers[type]=fn,querySelectorAll:()=>[]};
  const create=runInNewContext(source+'\ncreateCreativePanel',{document});
  const state={session:createOutlineSession()};
  let index=0;
  const interactionModel={complete:()=>structuredClone(samples[id].interactions[index++].reply)};
  async function submit({turn_input,turn_number}) {
    assert.equal(turn_number,state.session.turn_count+1);
    const input=structuredClone(turn_input);
    inputs.push(input);
    const response=await stepOutlineTurn(state.session,input,{interactionModel});
    state.latestTurn=response;
    state.session=response.session;
    return response;
  }
  for(const turn of cases[id].turns)
    await submit({turn_number:state.session.turn_count+1,turn_input:typeof turn==='string'?{user_text:turn}:turn});
  const panel=create({state,$,escapeHtml:String,submitOutline:submit,showError:e=>errors.push(e),
    switchView:view=>opens.push(view)});
  const click=(creative,index)=>handlers.click({target:{closest:()=>({dataset:{creative,index}})}});
  return {state,panel,$,click,inputs,opens,errors,select:style=>handlers.change({target:{id:'creativeStyle',value:style}})};
}

test('工作台输入确认大纲时引导选择制作画风，未发送的意见不会被清空或擅自批准',async()=>{
  const {state,panel,$,inputs,opens,errors,select}=await mount('ad');
  $('userInput').value='确认大纲！';
  await panel.send();
  assert.deepEqual(opens,['outline']);
  assert.equal(inputs.length,3);
  assert.equal($('userInput').value,'');
  assert.match(panel.preview(true),/请选择画风/);
  panel.lock(false);
  assert.equal($('btnConfirmOutline').disabled,true);
  select(samples.ad.style);
  assert.equal($('btnConfirmOutline').disabled,false);
  $('userInput').value='再改一下结尾';
  await panel.confirm();
  assert.match(errors[0],/未发送/);
  assert.equal(inputs.length,3);
  $('userInput').value='';
  await panel.confirm();
  assert.deepEqual(state.latestTurn.script_input,samples.ad.packet);
  assert.equal(inputs.at(-1).base_turn,3);
});

test('工作台按段同步用户修订后的锁定原句，保留动作和重复问句，重新确认才可交付',async()=>{
  const {state,panel,$,click,inputs}=await mount('lesson');
  await panel.send('确认大纲');
  const approved=state.latestTurn;
  assert.deepEqual(approved.script_input,samples.lesson.packet);
  await click('lines',0);
  assert.equal($('creativeLines').open,true);
  const lines=$('creativeLinesText');
  lines.value=lines.value.replace("It's a bell.","It's a little bell.");
  await $('saveCreativeLines').onclick();
  assert.equal($('creativeLines').open,false);
  assert.equal(state.latestTurn.script_input,undefined);
  assert.match(panel.preview(),/将第 2 段对白同步为锁定原句/);
  await click('syncLines',1);
  assert.equal(inputs.at(-1).scope_beat,'b2');
  const expected=structuredClone(approved.draft_outline.story_beats);
  expected[1].dialogue_slots[0].text="It's a little bell.";
  assert.deepEqual(state.latestTurn.draft_outline.story_beats,expected);
  assert.equal(state.latestTurn.stage,'ready_to_confirm');
  assert(!state.latestTurn.script_input);
  await panel.confirm();
  assert.equal(state.latestTurn.script_input.story_beats[1].dialogue_slots[0].text,"It's a little bell.");
});
