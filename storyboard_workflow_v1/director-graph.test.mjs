import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {createDirectorRuntime} from './director-runtime.mjs';
import {createDirectorTools} from './director-tools.mjs';
import {createDirectorModel,inspectWorkflowConfig} from './gateway.mjs';

const sid='outline-0000abcd';
const inspect=(view,extra={})=>({action:'inspect',tool:'get_project_state',args:{view,...extra},purpose:'查看项目资料'});
const step=(name,args={})=>({tool:'generate_'+name,args,purpose:'处理'+name});
const plan=(...steps)=>({action:'plan',message:'按当前制作进度处理',steps});
const finish=message=>({action:'finish',message});
const keyframe=step('keyframe',{shot_ids:['B']});
const camera=step('camera',{shot_ids:['B']});
const scene=step('action',{scene_id:'scene_001'});
async function fixture(t,replies,handler,limits={}) {
  const root=await mkdtemp(join(tmpdir(),'wtv-agent-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const calls=[],writes=[],inputs=[];
  const project={session_id:sid,state_id:'0'.repeat(64),jobs:[],turn_number:3,outline:{stage:'confirmed'},
    video:{awaiting_confirmation:[],approved_shot_ids:[]},counts:{shots:2}};
  const change=()=>project.state_id=String(Number(project.state_id[0])+1).repeat(64);
  const call=async({name,args})=>{
    calls.push({name,args});
    if(name==='get_project_state')return {...project,view:args.view??'overview',
      ...(args.view==='shots' && {items:[{shot_id:'A'},{shot_id:'B'}]})};
    if(args.state_id && args.state_id!==project.state_id) throw Object.assign(Error('版本已变化'),{statusCode:409});
    if(args.mode==='execute')writes.push({name,args});
    const value=await handler?.({name,args,project,change});
    if(value)return value;
    if(args.mode==='preview')return {state_id:project.state_id,decision:'run',target:{shot_ids:args.shot_ids}};
    if(name==='get_job_status'){change();return {job_id:args.job_id,status:'completed'};}
    return {status:'running',job_id:'job-'+writes.length};
  };
  const model=()=>createDirectorModel({DIRECTOR_API_KEY:'fake-private-key',DIRECTOR_MODEL:'director-offline',
    DIRECTOR_API_URL:'https://offline.invalid/v1/chat/completions'}, {},async (url,options)=>{
    assert.equal(String(url),'https://offline.invalid/v1/chat/completions');
    assert.equal(options.headers.authorization,'Bearer fake-private-key');
    const data=JSON.parse(options.body);
    assert.equal(data.model,'director-offline');
    assert.equal(data.response_format.type,'json_object');
    assert.doesNotMatch(options.body,/fake-private-key|approved_review_id|interrupt_id/);
    const input=JSON.parse(data.messages[1].content);
    inputs.push(input);
    const reply=replies.shift();
    if(!reply) throw Error('多余的导演请求');
    const value=typeof reply==='function'?await reply(input):reply;
    return Response.json({choices:[{message:{content:typeof value==='string'?value:JSON.stringify(value)}}]});
  });
  const build=()=>createDirectorRuntime({workspace:async()=>({run_dir:root,session_id:sid}),
    tools:id=>createDirectorTools({session_id:id,call}),model,pollMs:3,waitMs:200,...limits});
  let agent=build();
  const invoke=(action,args)=>agent(action,{session_id:sid,...args});
  const start=(args={})=>invoke('start',{request_id:randomUUID(),goal:'完成所选镜头',...args});
  const resume=(row,action='confirm',extra={})=>invoke('resume',{run_id:row.run_id,interrupt_id:row.interrupt_id,
    action,request_id:randomUUID(),...extra});
  const message=(row,message,extra={})=>invoke('message',{run_id:row.run_id,interrupt_id:row.interrupt_id,
    revision:row.revision,request_id:randomUUID(),message,...extra});
  const wait=async({run_id})=>{
    for(let i=0;i<200;i++){
      const row=await invoke('status',{run_id});
      if(!['running','stopping'].includes(row.status))return row;
      await delay(8);
    }
    throw Error('导演任务超时');
  };
  return {start,resume,message,invoke,wait,calls,writes,inputs,project,change,root,restart(){agent=build();}};
}

test('导演决策图多轮追问保留上下文，从讨论转到新计划，重启后按最新项目执行',async t=>{
  const f=await fixture(t,[finish('第二镜是 B。'),finish('它缺机位。'),plan(camera,keyframe),plan(camera),finish('机位已完成。')]);
  const first=await f.wait(await f.start({mode:'discuss',goal:'第二镜是哪一个？'}));
  f.restart();
  f.change();
  f.project.counts.shots=3;
  const second=await f.wait(await f.message(first,'它还缺什么？'));
  assert.equal(second.status,'completed',JSON.stringify(second));
  assert.equal(second.run_id,first.run_id);
  assert.equal(second.request.mode,'discuss');
  assert.equal(f.inputs[1].project.counts.shots,3);
  assert.deepEqual(f.inputs[1].messages.map(m=>m.text),['第二镜是哪一个？','第二镜是 B。','它还缺什么？']);
  assert.deepEqual(second.messages.map(m=>m.role),['user','assistant','user','assistant']);
  const order=await f.wait(await f.message(second,'先补它的机位和首帧',{mode:'plan'}));
  assert.equal(order.waiting?.kind,'plan',JSON.stringify(order));
  assert.equal(order.plan.length,2);
  f.restart();
  const request_id=randomUUID();
  const next=await f.wait(await f.message(order,'去掉第二项，只做机位。',{request_id}));
  assert.equal(next.waiting?.kind,'plan',JSON.stringify(next));
  assert.equal(next.message_request_id,request_id);
  assert.equal(next.plan.length,1);
  assert.notEqual(order.interrupt_id,next.interrupt_id);
  assert.deepEqual(f.inputs[3].remaining_plan,[]);
  assert.deepEqual(f.inputs[3].messages.at(-2).steps[1].args.shot_ids,['B']);
  assert.equal(f.inputs[3].messages.at(-1).text,'去掉第二项，只做机位。');
  assert.equal((await f.message(order,'去掉第二项，只做机位。',{request_id})).replayed,true);
  await assert.rejects(f.message(order,'重新指定',{request_id}),{statusCode:409});
  await assert.rejects(f.message(order,'旧窗口'),{statusCode:409});
  await assert.rejects(f.resume(order),{statusCode:409});
  assert.equal(f.writes.length,0);
  const done=await f.wait(await f.resume(next));
  assert.equal(done.status,'completed',JSON.stringify(done));
  assert.deepEqual(f.writes.map(w=>w.name),['generate_camera']);
  assert.equal(done.decisions,5);
  assert.equal(done.revision,3);
  assert.equal(done.messages.at(-2).kind,'confirm');
  assert.equal(done.messages.at(-1).text,'机位已完成。');
  assert.equal(done.history[0].revision,3);
});

test('导演决策图长对话保留原目标、最近反馈和预算，模型看不到早期敏感内容',async t=>{
  const f=await fixture(t,[...Array.from({length:5},(_,i)=>finish('建议'+i+'。'.repeat(5400))),
    {action:'ask',message:'选择哪个？'},plan(camera),finish('已完成')]);
  let row=await f.wait(await f.start({goal:'先核对机位',max_decisions:8}));
  for(let i=0;i<5;i++) {
    const message='第'+i+'轮 token=fake-private-key '+'请说明。'.repeat(1200);
    row=await f.wait(await f.message(row,message));
  }
  assert.equal(row.waiting.kind,'question');
  f.restart();
  const planRow=await f.wait(await f.message(row,'只要 B，不做 A'));
  const done=await f.wait(await f.resume(planRow));
  const last=f.inputs.at(-1);
  assert.equal(last.goal,'先核对机位');
  assert.equal(last.latest_request,'只要 B，不做 A');
  assert.equal(last.answers[0].answer,last.latest_request);
  assert.equal(last.messages.at(-1).kind,'confirm');
  assert.ok(JSON.stringify(last.messages).length<18100);
  assert.ok(done.messages.length>last.messages.length);
  assert.equal(done.can_message,false);
  assert.doesNotMatch(JSON.stringify(done),/fake-private-key/);
  assert.equal(done.used,1);
  assert.equal(done.decisions,8);
});

test('导演决策图方案等确认时项目已变化，同一对话可重读版本后重新授权',async t=>{
  const f=await fixture(t,[plan(camera),plan(camera),finish('已完成')]);
  const first=await f.wait(await f.start());
  const changed=f.change();
  const stale=await f.wait(await f.resume(first));
  assert.equal(stale.status,'blocked');
  assert.equal(f.writes.length,0);
  const next=await f.wait(await f.message(stale,'按我刚编辑过的版本继续'));
  assert.equal(next.waiting?.kind,'plan',JSON.stringify(next));
  assert.equal(next.run_id,first.run_id);
  assert.notEqual(next.interrupt_id,first.interrupt_id);
  assert.equal(f.writes.length,0);
  const done=await f.wait(await f.resume(next));
  assert.equal(done.status,'completed');
  assert.equal(f.writes[0].args.state_id,changed);
  assert.ok(done.messages.some(m=>m.kind==='blocked' && m.text===stale.message));
});

test('导演决策图执行中留言在安全边界重规划，丢弃过期推理，已受理任务只等原结果',async t=>{
  for(const stage of ['decide','preview','execute','job']) {
    const reached=Promise.withResolvers(),release=Promise.withResolvers();
    const hold=()=>{reached.resolve();return release.promise;};
    const f=await fixture(t,[async()=>{if(stage==='decide')await hold();return plan(camera,keyframe);},
      plan(scene),finish('本场动作完成。')],async({name,args})=>{
      if(name===camera.tool && args.mode===stage || name==='get_job_status' && stage==='job')await hold();
    });
    const start=await f.start({mode:'execute'});
    await reached.promise;
    const request_id=randomUUID(),feedback='首帧先不做，改做第一场动作';
    try {
      const pending=await f.message(start,feedback,{request_id});
      assert.equal(pending.pending.text,feedback);
      assert.equal(pending.can_message,false);
      assert.equal((await f.message(start,feedback,{request_id})).replayed,true);
      await assert.rejects(f.message(start,'另一个窗口的修改'),{statusCode:409});
    } finally {release.resolve();}
    const revised=await f.wait(start);
    const submitted=['execute','job'].includes(stage);
    assert.equal(revised.waiting?.kind,'plan',JSON.stringify(revised));
    assert.equal(revised.request.mode,'plan');
    assert.equal(revised.plan[0].tool,scene.tool);
    assert.equal(revised.used,Number(submitted));
    assert.equal(revised.pending,null);
    assert.equal(f.inputs.length,2);
    assert.equal(f.inputs[1].messages.at(-1).text,feedback);
    assert.equal(f.inputs[1].history.length,Number(submitted));
    assert.equal(f.inputs[1].remaining.steps,9-Number(submitted));
    assert.deepEqual(f.inputs[1].remaining_plan,[]);
    assert.equal(f.writes.length,Number(submitted));
    const done=await f.wait(await f.resume(revised));
    assert.equal(done.status,'completed',JSON.stringify(done));
    assert.deepEqual(f.writes.map(w=>w.name),submitted?[camera.tool,scene.tool]:[scene.tool]);
  }
});

test('导演决策图反馈作废原计划剩余授权，保持范围、重做开关、累计额度和原任务号',async t=>{
  let waiting=true;
  const f=await fixture(t,[plan(camera,keyframe),plan(keyframe),finish('完成'),plan(camera),plan(camera)],
    ({name,args})=>{
      if(name==='get_job_status' && waiting)return {job_id:args.job_id,status:'running'};
    },{waitMs:0});
  const first=await f.wait(await f.start({scope:{shot_ids:['B']},max_steps:2,max_decisions:5}));
  const job=await f.wait(await f.resume(first));
  assert.equal(job.waiting?.kind,'job');
  const still=await f.wait(await f.message(job,'首帧等我再看一眼'));
  assert.equal(still.waiting?.kind,'job',JSON.stringify(still));
  assert.equal(still.job_id,job.job_id);
  assert.equal(f.inputs.length,1);
  waiting=false;
  const revised=await f.wait(await f.resume(still,'continue'));
  assert.equal(revised.waiting?.kind,'plan');
  assert.equal(f.writes.length,1);
  assert.deepEqual(f.inputs.at(-1).scope,{shot_ids:['B']});
  assert.equal(f.inputs.at(-1).allow_regenerate,false);
  assert.equal(f.inputs.at(-1).history[0].job_id,job.job_id);
  assert.equal(f.inputs.at(-1).history[0].revision,0);
  const done=await f.wait(await f.resume(revised));
  assert.equal(done.used,2);
  assert.deepEqual(done.history.map(item=>item.revision),[0,1]);
  const limit=await f.wait(await f.message(done,'还有吗？'));
  assert.equal(limit.error,'LIMIT_REACHED',JSON.stringify(limit));
  assert.equal(limit.used,2);
  assert.equal(limit.decisions,4);
  assert.equal(limit.can_message,false);
  await assert.rejects(f.message(limit,'重置额度'),{statusCode:409});
  assert.equal(f.writes.length,2);
});

test('导演决策图聊天同意不能代签预审与逐镜审核，已确认的原任务只会提交一次',async t=>{
  const f=await fixture(t,[plan(step('video',{shot_ids:['B']})),finish('完成审核')],({args})=>{
    if(args.mode==='execute')return {status:'waiting',waiting_for:'frame_review',review_ref:'receipt',shots:[{shot_id:'B'}]};
  });
  const initial=await f.wait(await f.start({mode:'execute'}));
  f.project.video.frame_decision={ref:'receipt',status:'waiting'};
  f.project.video.awaiting_confirmation=['B'];
  const frames=await f.wait(await f.message(initial,'同意，替我提交'));
  assert.equal(frames.waiting?.kind,'frame_review',JSON.stringify(frames));
  f.project.video.frame_decision={ref:'receipt',status:'approve',job_status:'completed'};
  f.project.video.awaiting_confirmation=[];
  f.project.video.pending_shot_ids=['B'];
  const clips=await f.wait(await f.resume(frames,'continue'));
  const again=await f.wait(await f.message(clips,'全部同意，导出吧'));
  assert.equal(again.waiting?.kind,'video_review');
  assert.equal(again.history[0].status,'waiting');
  assert.equal(f.inputs.length,1);
  f.project.video.pending_shot_ids=[];
  f.project.video.approved_shot_ids=['B'];
  const done=await f.wait(await f.resume(again,'continue'));
  assert.equal(done.status,'completed');
  assert.equal(f.writes.length,1);
  assert.equal(done.history[0].status,'approved');
  assert.equal(f.inputs.length,2);
  assert.equal(f.inputs[1].messages.filter(m=>m.role==='user').length,3);
});

test('导演决策图人工审核期间允许只读讨论，回答后仍须审核，退回后追问不把历史改为通过',async t=>{
  const f=await fixture(t,[plan(step('video',{shot_ids:['B']})),inspect('shots'),finish('本次只核对镜头 B。'),
    finish('已退回，请先修改首帧。')],({args,project})=>{
    if(args.mode!=='execute')return;
    project.video.frame_decision={ref:'receipt',status:'waiting'};
    project.video.awaiting_confirmation=['B'];
    return {status:'waiting',waiting_for:'frame_review',review_ref:'receipt',shots:[{shot_id:'B'}]};
  });
  const waiting=await f.wait(await f.start({mode:'execute'}));
  const answer=await f.wait(await f.message(waiting,'这次审核哪一个镜头？',{mode:'discuss'}));
  assert.equal(answer.waiting?.kind,'frame_review',JSON.stringify(answer));
  assert.match(answer.message,/只核对镜头 B/);
  assert.equal(f.inputs[1].waiting_for,'frame_review');
  assert.equal(f.inputs[2].observations[0].data.items[1].shot_id,'B');
  assert.equal(answer.history[0].status,'waiting');
  const retry=await f.wait(await f.resume(answer,'continue'));
  assert.equal(retry.waiting.kind,'frame_review');
  assert.equal(f.inputs.length,3);
  f.project.video.awaiting_confirmation=[];
  f.project.video.frame_decision.status='cancel';
  const blocked=await f.wait(await f.resume(retry,'continue'));
  assert.equal(blocked.error,'HUMAN_REVIEW');
  const next=await f.wait(await f.message(blocked,'刚才我退回了，怎么改？'));
  assert.equal(next.status,'completed');
  assert.equal(next.history[0].status,'blocked');
  assert.equal(f.writes.length,1);
});

test('导演决策图用户修改制作输入后原镜可重新预检，复用不扣额度，指定重做须再次确认',async t=>{
  const redo=step('camera',{shot_ids:['B'],regenerate:true});
  const f=await fixture(t,[plan(camera),finish('机位已就绪'),plan(camera),finish('沿用机位'),plan(redo),finish('已更新')],
    ({name,args,project})=>{
      if(name===camera.tool && args.mode==='preview' && !args.regenerate && project.counts.cameras)
        return {state_id:project.state_id,target:{shot_ids:args.shot_ids},decision:'reuse'};
      if(name===camera.tool && args.mode==='execute')project.counts.cameras=1;
    });
  const one=await f.wait(await f.start({mode:'execute',allow_regenerate:true}));
  const two=await f.wait(await f.message(one,'确认一下刚才的机位是否还要做'));
  assert.equal(two.used,1);
  assert.equal(two.history.at(-1).status,'skipped');
  f.change();
  const three=await f.wait(await f.message(two,'我改了机位要求，重新做一次 B'));
  assert.equal(three.waiting?.kind,'plan');
  assert.equal(f.writes.length,1);
  const final=await f.wait(await f.resume(three));
  assert.equal(final.status,'completed');
  assert.equal(final.used,2);
  assert.equal(f.writes[1].args.regenerate,true);
  assert.notEqual(f.writes[0].args.state_id,f.writes[1].args.state_id);
  assert.notEqual(f.writes[0].args.request_id,f.writes[1].args.request_id);
});

test('导演决策图消息不能扩大权限或覆盖其他项目与等待点，旧任务只能读取',async t=>{
  const other=step('camera',{shot_ids:['A']});
  const f=await fixture(t,[plan(camera),plan(other),plan(other),finish('新话题')]);
  const first=await f.wait(await f.start({scope:{shot_ids:['B']}}));
  for(const extra of [{mode:'execute'},{scope:{shot_ids:['A']}},{max_steps:10},{allow_regenerate:true},
    {request_id:'../secret'},{message:' '},{message:'长'.repeat(6001)},{revision:-1},{action:'confirm'}])
    await assert.rejects(f.message(first,'修改计划',extra),{statusCode:400});
  for(const extra of [{run_id:randomUUID()},{interrupt_id:undefined},{interrupt_id:'bogus'},{revision:1}])
    await assert.rejects(f.message(first,'修改计划',extra),{statusCode:409});
  const blocked=await f.wait(await f.message(first,'改到 A'));
  assert.equal(blocked.error,'INVALID_DECISION');
  assert.equal(f.writes.length,0);
  const fresh=await f.wait(await f.start({goal:'从头讨论'}));
  assert.notEqual(fresh.run_id,first.run_id);
  assert.equal(fresh.messages.length,2);
  await assert.rejects(f.message(blocked,'继续之前的'),{statusCode:409});
  const archived=await f.invoke('status',{run_id:first.run_id});
  assert.equal(archived.revision,1);
  assert.equal(archived.can_message,false);
});

test('导演决策图通过真实网关协议按需查询和回答，全程零生成',async t=>{
  const f=await fixture(t,[inspect('shots'),finish('第二镜是 B。')]);
  const done=await f.wait(await f.start({mode:'discuss',goal:'第二镜是哪个？'}));
  assert.equal(done.status,'completed',JSON.stringify(done));
  assert.equal(done.message,'第二镜是 B。');
  assert.equal(f.inputs[1].observations[0].data.items[1].shot_id,'B');
  assert.equal(f.writes.length,0);
  assert.equal(done.used,0);
  assert.equal(done.decisions,2);
  assert.ok(!(await readFile(join(f.root,'.director','checkpoints.sqlite'))).includes('fake-private-key'));
  await assert.rejects(readFile(join(f.root,'checkpoints.sqlite')),{code:'ENOENT'});
});

test('导演决策图等待用户确认，恢复后逐步读取最新项目，计划变动需重新确认',async t=>{
  const f=await fixture(t,[plan(camera,keyframe),plan(keyframe),plan(scene),finish('完成')]);
  const first=await f.wait(await f.start());
  assert.equal(first.waiting?.kind,'plan',JSON.stringify(first));
  assert.equal(first.plan.length,2);
  assert.equal(f.writes.length,0);
  f.restart();
  await assert.rejects(f.resume(first,'continue'),{statusCode:409});
  const next=await f.wait(await f.resume(first));
  assert.deepEqual(f.writes.map(c=>c.name),['generate_camera','generate_keyframe'],JSON.stringify(next));
  assert.equal(next.waiting.kind,'plan');
  assert.equal(f.inputs[1].history[0].status,'completed');
  assert.equal(f.writes[1].args.state_id,'1'.repeat(64));
  await assert.rejects(f.resume(first),{statusCode:409});
  const done=await f.wait(await f.resume(next));
  assert.equal(done.status,'completed',JSON.stringify(done));
  assert.equal(done.used,3);
  assert.equal(new Set(f.writes.map(c=>c.args.request_id)).size,3);
});

test('导演决策图自动执行按用户限定的镜头规划，等异步任务结束才请求下一次推理',async t=>{
  let polls=0;
  const f=await fixture(t,[inspect('shots'),plan(keyframe),finish('完成 B')],({name,args})=>{
    if(name==='get_job_status' && ++polls<3)return {job_id:args.job_id,status:'running'};
  });
  const done=await f.wait(await f.start({scope:{shot_ids:['B']},mode:'execute'}));
  assert.equal(done.status,'completed',JSON.stringify(done));
  assert.equal(polls,3);
  assert.deepEqual(f.writes.map(c=>c.args.shot_ids),[['B']]);
  assert.equal(f.inputs.at(-1).history.at(-1).status,'completed');
  assert.equal(done.job_id,null);
  assert.equal(done.history.at(-1).job_id,'job-1');
});

test('导演决策图从澄清中断恢复，不重复投递问题和旧请求',async t=>{
  const f=await fixture(t,[{action:'ask',message:'请指定镜头'},finish('明白')]);
  const request_id=randomUUID();
  const first=await f.wait(await f.start({request_id}));
  assert.equal(first.waiting.kind,'question');
  assert.equal((await f.start({request_id})).replayed,true);
  await assert.rejects(f.start({request_id,goal:'修改目标'}),{statusCode:409});
  await assert.rejects(f.start(),{statusCode:409});
  const answer={answer:'B',request_id:randomUUID()};
  const done=await f.wait(await f.resume(first,'answer',answer));
  assert.equal(done.status,'completed');
  assert.equal((await f.resume(first,'answer',answer)).replayed,true);
  assert.equal(f.inputs.at(-1).answers.at(-1).answer,'B');
  assert.equal(f.inputs.length,2);
});

test('导演决策图只给模型一次修正机会，对越权、假审批和跨项目调用全部拒绝',async t=>{
  const invalid=[
    plan(step('keyframe',{shot_ids:['A']})),plan(step('keyframe',{all:true})),
    plan(step('keyframe',{shot_ids:['B'],regenerate:true})),plan(step('keyframe',{shot_ids:['B'],mode:'execute'})),
    plan(step('video',{shot_ids:['B'],approve:true})),plan(step('video',{shot_ids:['B'],review_id:'fake'})),
    plan(step('outline',{user_text:'确认最终定稿'})),plan(step('script',{session_id:'outline-00000000'})),
    plan(step('script',{model_config:{model:'fake'}})),plan(step('script',{request_id:'mine'})),
    plan(step('script',{state_id:'0'.repeat(64)})),plan(step('unknown')),plan(keyframe,keyframe),
    plan(step('video',{shot_ids:['B']}),keyframe),
    {...inspect('shots'),args:{session_id:sid}},'not-json',
  ];
  for(const value of invalid) {
    const f=await fixture(t,[value,value]);
    const row=await f.wait(await f.start({mode:'execute',scope:{shot_ids:['B']}}));
    assert.equal(row.error,'INVALID_DECISION',JSON.stringify(row));
    assert.equal(row.decisions,2);
    assert.ok(f.inputs[1].feedback);
    assert.equal(f.writes.length,0);
    assert.deepEqual(f.calls.map(c=>c.name),['get_project_state']);
  }
});

test('导演决策图只读讨论拒绝生成，可在项目运行中查进度；不接受请求体夹带原始执行参数',async t=>{
  const f=await fixture(t,[plan(keyframe),finish('当前已有任务进行中。')]);
  f.project.jobs=[{job_id:'busy',status:'running'}];
  for(const bad of [{mode:'raw'},{goal:' '},{max_decisions:25},{max_steps:0},{allow_regenerate:'true'},
    {scope:{shot_ids:['B','B']}},{scope:{scene_id:'s',shot_ids:['B']}},{scope:{all:true}},{tool:'generate_script'},
    {session_id:'../project'},{request_id:'a/b'},{api_key:'secret'}]) await assert.rejects(f.start(bad),{statusCode:400});
  const done=await f.wait(await f.start({mode:'discuss'}));
  assert.equal(done.status,'completed');
  assert.match(f.inputs[1].feedback,/查询/);
  assert.equal(f.writes.length,0);
  assert.equal(f.inputs[1].project.jobs[0].status,'running');
});

test('导演决策图按预检反馈补齐上游，再根据最新状态选择目标，复用不占业务额度',async t=>{
  let ready=false;
  const f=await fixture(t,[plan(keyframe),plan(camera),plan(keyframe),plan(step('atlas')),finish('已补齐机位并完成首帧。')],
    ({name,args,project})=>{
      if(name==='generate_keyframe' && !ready)
        return {state_id:project.state_id,decision:'blocked',can_replan:true,reason:'请先完成所选镜头的机位'};
      if(name==='generate_camera' && args.mode==='execute')ready=true;
      if(name==='generate_atlas')return {state_id:project.state_id,decision:'reuse',target:{scope:'node'}};
    });
  const row=await f.wait(await f.start({mode:'execute'}));
  assert.equal(row.status,'completed',JSON.stringify(row));
  assert.match(f.inputs[1].feedback,/机位/);
  assert.deepEqual(f.writes.map(c=>c.name),['generate_camera','generate_keyframe']);
  assert.deepEqual(row.history.map(c=>c.status),['completed','completed','skipped']);
  assert.equal(row.used,2);
});

test('导演决策图受业务步数、推理次数和重复选镜保护，不会因模型循环重复提交',async t=>{
  const options={mode:'execute'};
  const cases=[
    {replies:[inspect('shots'),plan(camera)],limits:{max_decisions:1},used:0,code:'LIMIT_REACHED'},
    {replies:[plan(camera),plan(keyframe)],limits:{max_steps:1},used:1,code:'LIMIT_REACHED'},
    {replies:[plan(camera,keyframe),plan(camera,keyframe)],limits:{max_steps:1},used:0,code:'INVALID_DECISION'},
    {replies:[plan(camera),plan(camera)],used:1,code:'REPEATED_STEP'},
    {replies:[plan(camera),plan(step('camera',{shot_ids:['A','B'],regenerate:true}))],
      limits:{allow_regenerate:true},used:1,code:'REPEATED_STEP'},
    {replies:[plan(step('camera',{shot_ids:['A','B']})),plan(step('camera',{shot_ids:['B','A'],regenerate:false}))],
      used:1,code:'REPEATED_STEP'},
    {replies:[inspect('shots'),inspect('shots'),inspect('shots')],used:0,code:'INVALID_DECISION'},
  ];
  for(const {replies,limits,used,code} of cases){
    const f=await fixture(t,replies);
    const done=await f.wait(await f.start({...options,...limits}));
    assert.equal(done.error,code,JSON.stringify(done));
    assert.equal(f.writes.length,used);
    assert.ok(done.decisions<=done.request.max_decisions);
  }
});

test('导演决策图生成前后各自等待人工判断，工作台繁忙不会冲掉逐镜审核',async t=>{
  const f=await fixture(t,[plan(step('video',{shot_ids:['B']})),finish('完成')],({args})=>{
    if(args.mode==='execute')return {status:'waiting',waiting_for:'frame_review',review_ref:'receipt',shots:[{shot_id:'B'}]};
  });
  const frames=await f.wait(await f.start({mode:'execute'}));
  assert.equal(frames.waiting.kind,'frame_review');
  f.project.video.frame_decision={status:'approve',ref:'receipt',job_status:'completed'};
  f.project.jobs=[{status:'running'}];
  const busy=await f.wait(await f.resume(frames,'continue'));
  assert.equal(busy.waiting.kind,'busy');
  f.project.jobs=[];
  f.project.video.pending_shot_ids=['B'];
  const review=await f.wait(await f.resume(busy,'continue'));
  assert.equal(review.waiting.kind,'video_review');
  assert.equal(f.inputs.length,1);
  f.project.video.pending_shot_ids=[];
  f.project.video.approved_shot_ids=['B'];
  const done=await f.wait(await f.resume(review,'continue'));
  assert.equal(done.status,'completed',JSON.stringify(done));
  assert.equal(f.writes.length,1);
  assert.equal(f.inputs.length,2);
});

test('导演决策图视频提交后失败，即便旧版本已通过，也不能当作本次成功',async t=>{
  const f=await fixture(t,[plan(step('video',{shot_ids:['B'],regenerate:true}))],({args})=>{
    if(args.mode==='execute')return {status:'waiting',waiting_for:'frame_review',review_ref:'retry',shots:[{shot_id:'B'}]};
  });
  const row=await f.wait(await f.start({mode:'execute',allow_regenerate:true}));
  f.project.video.frame_decision={status:'approve',ref:'retry',job_status:'failed'};
  f.project.video.approved_shot_ids=['B'];
  const done=await f.wait(await f.resume(row,'continue'));
  assert.equal(done.error,'HUMAN_REVIEW');
  assert.equal(f.inputs.length,1);
  assert.equal(f.writes.length,1);
});

test('导演决策图长任务恢复只查原任务，人工退回、失败、未知任务均不继续生成',async t=>{
  for(const status of ['completed','interrupted','failed','unknown']){
    let waiting=true;
    const f=await fixture(t,[plan(camera),finish('完成')],({name,args})=>{
      if(name==='get_job_status')return {job_id:status==='unknown' && !waiting?'another':args.job_id,
        status:waiting?'running':status,error:waiting || status==='completed'?undefined:'需要人工核对'};
    },{waitMs:0});
    const first=await f.wait(await f.start({mode:'execute'}));
    assert.equal(first.waiting?.kind,'job');
    assert.ok(first.job_id);
    waiting=false;
    f.restart();
    const done=await f.wait(await f.resume(first,'continue'));
    assert.equal(done.status,['completed','failed'].includes(status)?status:'blocked',JSON.stringify(done));
    assert.equal(f.writes.length,1);
    assert.equal(f.inputs.length,status==='completed'?2:1);
  }
});

test('导演决策图网关错误、空配置、未知付费回执都停止，不尝试下一个工具',async t=>{
  const missing=await fixture(t,[],undefined,{model:()=>createDirectorModel({})});
  const started=await missing.start();
  assert.equal(started.status,'running');
  const failure=await missing.wait(started);
  assert.equal(failure.error,'CONFIG_INVALID',JSON.stringify(failure));
  let attempts=0;
  const broken=await fixture(t,[],undefined,{model:()=>createDirectorModel({
    WORKFLOW_API_KEY:'hidden-director-key',WORKFLOW_MODEL:'demo',WORKFLOW_API_URL:'https://offline.invalid/'
  },{},async()=>{
    attempts++;
    return Response.json({error:{message:'denied hidden-director-key'}},{status:401});
  })});
  const failed=await broken.wait(await broken.start());
  assert.equal(failed.status,'failed');
  assert.equal(failed.error,'AUTH_FAILED');
  assert.doesNotMatch(JSON.stringify(failed),/hidden-director-key/);
  assert.equal(attempts,1);
  const f=await fixture(t,[plan(camera),plan(keyframe)],({args,project})=>{
    if(args.mode==='preview')return {state_id:project.state_id,decision:'blocked',reason:'付费请求回执未确认'};
  });
  const blocked=await f.wait(await f.start({mode:'execute'}));
  assert.equal(blocked.status,'blocked');
  assert.match(blocked.message,/付费/);
  assert.equal(f.inputs.length,1);
  assert.equal(f.writes.length,0);
});

test('导演决策图停止正在推理的任务后不再生成，停止已受理任务后不追加新操作',async t=>{
  for(const stage of ['model','job']){
    const reached=Promise.withResolvers(),resume=Promise.withResolvers();
    const hold=()=>{reached.resolve();return resume.promise;};
    const f=await fixture(t,[async()=>{if(stage==='model')await hold();return plan(camera);},plan(keyframe)],
      async ({name})=>{if(name==='get_job_status' && stage==='job')await hold();});
    const first=await f.start({mode:'execute'});
    await reached.promise;
    const {run_id}=first;
    assert.equal((await f.invoke('cancel',{run_id})).status,'stopping');
    resume.resolve();
    const stopped=await f.wait(first);
    assert.equal(stopped.status,'cancelled');
    assert.equal((await f.invoke('cancel',{run_id})).status,'cancelled');
    assert.equal(f.inputs.length,1);
    assert.equal(f.writes.length,stage==='model'?0:1);
  }
});

test('导演决策图自动模式修改已有大纲也要展示实际输入，定稿始终交给用户',async t=>{
  const command=plan(step('outline',{user_text:'将地点改为教室'}));
  const f=await fixture(t,[command,finish('已更新')],({args,project})=>{
    if(args.mode==='execute') {
      project.outline.stage='ready_to_confirm';
      return {status:'waiting',waiting_for:'outline',turn_number:project.turn_number};
    }
  });
  const first=await f.wait(await f.start({mode:'execute'}));
  assert.equal(first.waiting.kind,'plan');
  assert.equal(first.plan[0].args.user_text,'将地点改为教室');
  assert.equal(f.writes.length,0);
  const pending=await f.wait(await f.resume(first));
  assert.equal(pending.waiting.kind,'outline');
  const still=await f.wait(await f.resume(pending,'continue'));
  assert.equal(still.waiting.kind,'outline');
  assert.equal(f.inputs.length,1);
  f.project.outline.stage='confirmed';
  const done=await f.wait(await f.resume(still,'continue'));
  assert.equal(done.status,'completed');
  assert.equal(f.writes.length,1);
});

test('导演决策图请求使用工作台文本配置，兼容纯文本 JSON 与独立导演模型',async()=>{
  const config=inspectWorkflowConfig({DIRECTOR_MODEL:'agent-text',DIRECTOR_API_KEY:'fake-key'});
  assert.equal(config.director.configured,true);
  assert.equal(config.director.model,'agent-text');
  assert.ok(!JSON.stringify(config).includes('fake-key'));
  assert.throws(()=>createDirectorModel({DIRECTOR_MODEL:'demo',DIRECTOR_API_KEY:'x',DIRECTOR_API_URL:'http://example.invalid/'}),/HTTPS/);
  const client=createDirectorModel({WORKFLOW_API_KEY:'abc',WORKFLOW_MODEL:'general',
    WORKFLOW_API_URL:'https://offline.invalid/v1/chat/completions',DIRECTOR_RESPONSE_FORMAT:'text'},
    {director_model:'director'},async (url,options)=>{
      assert.equal(String(url),'https://offline.invalid/v1/chat/completions');
      assert.equal(options.headers.authorization,'Bearer abc');
      const data=JSON.parse(options.body);
      assert.equal(data.model,'director');
      assert.equal(data.response_format,undefined);
      return Response.json({choices:[{message:{content:'{"action":"finish","message":"OK"}'}}]});
    });
  assert.deepEqual(JSON.parse(await client.complete({system:'test',input:{}})),finish('OK'));
});
