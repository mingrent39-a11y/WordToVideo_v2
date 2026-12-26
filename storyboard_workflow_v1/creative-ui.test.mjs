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

const chatRounds=runInNewContext(source+'\noutlineChatRounds');

test('聊天记录展示全部轮次，保留旧追问和选项，当前追问只出现一次',()=>{
  const messages=Array.from({length:15},(_,i)=>({
    turn:i+1,user:'想法'+i,reply:'答复'+i,follow_up:{question:'还想补充什么？',options:['时长','画风']}
  }));
  const history=messages.flatMap(m=>[
    {turn:m.turn,role:'user',user_text:m.user},
    {turn:m.turn,role:'assistant',assistant_reply:m.reply}
  ]);
  const rounds=chatRounds({history,node_state:{messages}},{turn_number:15,guidance:{question:'还想补充什么？'}});
  assert.equal(rounds.length,15);
  assert.equal(rounds[0].user,'想法0');
  assert.match(rounds[0].reply,/还想补充什么？[\s\S]*时长.*画风/);
  assert.equal(rounds.at(-1).reply,'答复14\n\n还想补充什么？');
  assert.equal(chatRounds({history})[0].reply,'答复0');
  assert.equal(chatRounds({node_state:{messages}}).length,15);
});

test('恢复大纲后按项目轮次显示原始对话，后续追问不会覆盖旧消息',()=>{
  const history=[
    {turn:1,role:'user',source_text:'素材',selected_options:[{label:'科普'}],user_text:'拍影子'},
    {turn:1,role:'assistant',assistant_reply:'第一轮'},
    {turn:2,role:'assistant',assistant_reply:'已修改',follow_up:{question:'旧追问'}},
    {turn:3,role:'system',event:'恢复第 1 轮大纲'},
    {turn:4,role:'assistant',assistant_reply:'已修改',follow_up:{question:'新追问'}}
  ];
  const messages=[{turn:1,reply:'第一轮'},{turn:2,reply:'已修改',follow_up:{question:'新追问'}}];
  const rounds=chatRounds({history,node_state:{messages}},{turn_number:4});
  assert.equal(rounds[0].user,'素材\n科普\n拍影子');
  assert.equal(rounds[1].reply,'已修改\n\n旧追问');
  assert.equal(rounds[2].event,'恢复第 1 轮大纲');
  assert.equal(rounds[3].reply,'已修改\n\n新追问');
});

async function mount(id,count=cases[id].turns.length) {
  const handlers={},opens=[],inputs=[],errors=[];
  const elements=new Map([...(html+source).matchAll(/\bid="(\w+)"/g)].map(([,id])=>[id,{
    id,value:'',style:{},checked:false,focus(){this.focused=true;},showModal(){this.open=true;},close(){this.open=false;}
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
  for(const turn of cases[id].turns.slice(0,count))
    await submit({turn_number:state.session.turn_count+1,turn_input:typeof turn==='string'?{user_text:turn}:turn});
  const panel=create({state,$,escapeHtml:String,submitOutline:submit,showError:e=>errors.push(e),
    switchView:view=>opens.push(view)});
  const click=(creative,index)=>handlers.click({target:{closest:()=>({dataset:{creative,index}})}});
  return {state,panel,$,click,inputs,opens,errors,select:style=>handlers.change({target:{id:'creativeStyle',value:style}})};
}

test('审稿页展示原始禁令、已落实的约束和场景待补选提示',async()=>{
  const {panel}=await mount('repair');
  const view=panel.preview(true);
  assert.match(view,/用户要求 · 2 \/ 2 已对应/);
  assert.match(view,/第 1 轮 · 也不要照片/);
  assert.match(view,/第 1 轮 · 不要车站/);
  assert.match(view,/分镜前需补选/);
});

test('点击生成第一版大纲直接出稿，聊天不再显示重复确认和字段清单',async()=>{
  const {state,panel,$,click}=await mount('science',2);
  assert.equal(state.session.draft_outline.story_beats.length,0);
  await click('compose');
  const latest=state.latestTurn;
  assert.equal(latest.phase,'drafted');
  assert.equal(latest.draft_outline.story_beats.length,4);
  assert.notEqual(latest.stage,'confirmed');
  const rounds=chatRounds(state.session,latest);
  assert.equal(rounds.length,3);
  assert.equal(rounds.at(-1).user,'生成第一版大纲');
  assert.equal(rounds.at(-1).reply,'第一版大纲已生成，可以查看或继续修改。');
  assert.equal(rounds.at(-1).changes,'');
  panel.guide();
  assert.doesNotMatch($('optionsPanel').innerHTML,/生成第一版大纲|你可以回复|data-creative="suggest"/);
  assert.match($('optionsPanel').innerHTML,/审阅全稿/);
});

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
