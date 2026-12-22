import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';

const [html,source]=await Promise.all(['index.html','director.js'].map(file=>readFile(new URL('./ui/'+file,import.meta.url),'utf8')));
const sid='outline-00000001';
const request={goal:'只处理第二镜',mode:'plan',max_steps:2,max_decisions:4};
const task={request,run_id:'first',status:'running',history:[],answers:[],used:0,decisions:0,plan:[],message:'读取项目',
  revision:0,can_message:true,messages:[{role:'user',kind:'goal',text:request.goal}]};
const waiting=(kind,patch={})=>({...task,status:'waiting',interrupt_id:'pause',waiting:{kind},...patch});

async function mount(initial={status:'idle'}) {
  const calls=[],opened=[];
  let status=initial,tick;
  class Element {
    value='';checked=false;dataset={};children=[];
    replaceChildren(...items){this.children=items;}
    append(...items){this.children.push(...items);}
    focus(){}
    click(){this.onclick();}
    showModal(){this.open=true;}
    close(){this.open=false;}
    reset(){}
  }
  class Option extends Element {
    constructor(label,value) {super();this.label=label;this.value=value;}
  }
  const elements=new Map([...html.matchAll(/\bid="(\w+)"/g)].map(([,id])=>[id,new Element()]));
  const $=id=>{assert.ok(elements.has(id),'页面缺少 '+id);return elements.get(id);};
  $('directorForm').elements={directorMode:{value:'plan'}};
  $('directorSteps').value='2';
  $('directorDecisions').value='4';
  const controller=runInNewContext(source+'\nmountDirector',{document:{createElement:()=>new Element()},Option,
    crypto,clearTimeout(){tick=undefined;},setTimeout(fn){tick=fn;}});
  const responses=[];
  await controller({$,state:{storyboardResult:{storyboard_sheet:{shots:[{shot_id:'B'}]}}},session_id:sid,
    refreshProject:async()=>opened.push('refresh'),openWork:kind=>opened.push(kind),
    requestJson:async(url,options)=>{
      if(!options) {
        assert.equal(url,'/api/director/status?session_id='+sid);
        return status;
      }
      calls.push({url,body:JSON.parse(options.body)});
      const reply=responses.shift();
      if(reply instanceof Error)throw reply;
      status=reply;
      return reply;
    }});
  return {$,calls,opened,responses,
    submit:()=>$('directorForm').onsubmit({preventDefault(){}}),
    resume:()=>$('directorResume').onclick(),
    send:message=>{
      $('directorAnswer').value=message;
      $('directorAnswer').oninput();
      return $('directorSend').onclick();
    },
    reload:row=>{status=row;return $('directorReload').onclick();},
    async poll(row){status=row;await tick();}};
}

test('导演决策图工作台从指定单镜到展示计划、用户确认、恢复后展示实际路径',async()=>{
  const f=await mount();
  const {$}=f;
  assert.match(html,/value="plan" checked/);
  assert.doesNotMatch(source,/innerHTML|insertAdjacentHTML/);
  assert.equal($('directorForm').hidden,false);
  $('directorGoal').value=request.goal;
  $('directorScope').value=JSON.stringify({shot_ids:['B']});
  f.responses.push(task);
  await f.submit();
  assert.deepEqual(f.calls[0],{url:'/api/director/start',body:{...request,scope:{shot_ids:['B']},
    allow_regenerate:false,session_id:sid,request_id:f.calls[0].body.request_id}});
  const step={tool:'generate_keyframe',args:{shot_ids:['B']},purpose:'补齐首帧'};
  await f.poll(waiting('plan',{message:'核对目标',plan:[step]}));
  assert.match($('directorStepsList').children[0].children[0].textContent,/首帧.*B/);
  assert.equal(f.calls.length,1);
  f.responses.push(task);
  await f.resume();
  assert.equal(f.calls[1].body.action,'confirm');
  assert.equal(f.calls[1].body.interrupt_id,'pause');
  assert.notEqual(f.calls[1].body.request_id,f.calls[0].body.request_id);
  await f.poll({...task,status:'completed',used:1,history:[{...step,status:'completed'}]});
  assert.equal($('directorResume').hidden,true);
  assert.match($('directorTrailSteps').children[0].textContent,/首帧.*B.*已完成/);
});

test('导演决策图工作台只读启动不带制作权限，丢失响应后重试沿用原请求号',async()=>{
  const f=await mount();
  const {$}=f;
  $('directorGoal').value='检查项目';
  $('directorForm').elements.directorMode.value='discuss';
  $('directorRegenerate').checked=true;
  $('directorModes').onchange();
  assert.equal($('directorRegenerate').disabled,true);
  f.responses.push(Error('offline'),task);
  await f.submit();
  assert.equal($('directorReload').hidden,false);
  await f.submit();
  assert.deepEqual(f.calls[1],f.calls[0]);
  assert.equal(f.calls[0].body.allow_regenerate,undefined);
  assert.equal(f.calls[0].body.mode,'discuss');
});

test('导演决策图工作台刷新只读等待点，跳转人工审核不会提交或伪造审核回执',async()=>{
  for(const kind of ['outline','frame_review','video_review']) {
    const f=await mount(waiting(kind));
    const {$}=f;
    assert.equal($('directorOpenWork').hidden,false);
    await $('directorOpenWork').onclick();
    assert.deepEqual(f.opened,['refresh',kind]);
    assert.equal(f.calls.length,0);
    f.responses.push(task);
    await f.resume();
    assert.deepEqual(Object.keys(f.calls[0].body).sort(),['action','interrupt_id','request_id','run_id','session_id']);
    assert.equal(f.calls[0].body.action,'continue');
  }
});

test('导演决策图工作台保留输入草稿，改计划与确认互斥，聊天历史按纯文本渲染',async()=>{
  const f=await mount(task);
  const {$}=f;
  $('directorAnswer').value='先不做首帧';
  const old={role:'assistant',kind:'plan',text:'原计划',steps:[
    {tool:'generate_keyframe',args:{shot_ids:['B']},purpose:'补齐首帧'},
  ]};
  await f.poll(waiting('plan',{messages:[...task.messages,old],message:old.text,plan:old.steps}));
  assert.equal($('directorAnswer').value,'先不做首帧');
  assert.equal($('directorResume').disabled,true);
  await f.resume();
  assert.equal(f.calls.length,0);
  const replies=[...task.messages,old,{role:'user',kind:'message',text:'先不做首帧'}];
  f.responses.push({...task,pending:{text:'先不做首帧'},can_message:false,messages:[...task.messages,old]});
  await f.send('先不做首帧');
  assert.deepEqual(f.calls[0],{url:'/api/director/message',body:{session_id:sid,run_id:'first',
    request_id:f.calls[0].body.request_id,revision:0,interrupt_id:'pause',message:'先不做首帧',mode:'plan'}});
  assert.equal($('directorPlan').hidden,true);
  assert.equal($('directorAnswerBox').hidden,true);
  assert.equal($('directorAnswer').value,'');
  const text='<img src="x" onerror="alert(1)">先处理机位';
  await f.poll({...task,status:'completed',revision:1,message:text,messages:[...replies,{role:'assistant',text}]});
  const log=$('directorConversation').children;
  assert.equal(log.length,4);
  assert.match(log[1].children[2].textContent,/当时的计划.*首帧.*B/);
  assert.equal(log[3].children[1].textContent,text);
  assert.equal($('directorAnswerBox').hidden,false);
  assert.equal($('directorNew').hidden,false);
  assert.equal($('directorResume').hidden,true);
  await $('directorNew').onclick();
  assert.equal($('directorBack').hidden,false);
  $('directorBack').onclick();
  assert.equal($('directorReport').hidden,false);
});

test('导演决策图工作台支持只读追问、切换为先确认计划和发送中断重试',async()=>{
  const f=await mount({...task,status:'completed',request:{...request,mode:'discuss'},revision:3});
  const {$}=f;
  assert.equal($('directorReplyMode').value,'discuss');
  $('directorReplyMode').value='plan';
  f.responses.push(Error('offline'),{...task,revision:4});
  await f.send('按刚才说的做');
  assert.equal($('directorAnswer').value,'按刚才说的做');
  await f.send('按刚才说的做');
  assert.deepEqual(f.calls[0],f.calls[1]);
  assert.equal(f.calls[0].body.revision,3);
  assert.equal(f.calls[0].body.mode,'plan');
  assert.equal(f.calls[0].body.interrupt_id,undefined);
  await f.poll(waiting('question',{revision:4}));
  assert.equal($('directorResume').hidden,true);
  f.responses.push({...task,revision:5});
  await f.send('B');
  assert.equal(f.calls[2].body.message,'B');
  assert.equal(f.calls[2].body.interrupt_id,'pause');
  await f.poll({...task,status:'limit',can_message:false,decisions:4});
  assert.equal($('directorAnswerBox').hidden,true);
  assert.match($('directorHelp').textContent,/上限/);
});

test('导演决策图工作台重读状态只清除已收到的留言，不覆盖后来输入的新草稿',async()=>{
  for(const next of ['请修改','追加的意见']) {
    const f=await mount({...task,status:'completed'});
    f.responses.push(Error('lost'));
    await f.send('请修改');
    f.$('directorAnswer').value=next;
    await f.reload({...task,status:'completed',revision:1,message_request_id:f.calls[0].body.request_id});
    assert.equal(f.$('directorAnswer').value,next==='请修改'?'':next);
    assert.equal(f.calls.length,1);
  }
});
