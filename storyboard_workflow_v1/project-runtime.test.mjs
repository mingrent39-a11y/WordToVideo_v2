import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {cliProject} from './cli-project.mjs';
import {demoModels,demoOutline} from './demo-fixture.mjs';
import {intervention} from './project-runtime.mjs';
import {runWorkflow,startLocalWorkflow} from './workflow-service.mjs';
import {executeVideoShots,videoConcurrency} from './video-graph.mjs';
import {startWorkbenchJob} from './workbench-job.mjs';
import {NodeResult,adaptNode,jobFailureStatus,visualResult} from './node-result.mjs';
import {NodeFailure} from '../shared/node-issue.mjs';

async function project(t){
  const runDir=await mkdtemp(join(tmpdir(),'wtv-run-'));
  t.after(()=>rm(runDir,{recursive:true,force:true}));
  return runDir;
}

test('断点续跑：工作台拒绝缺失的数据库或线程，避免续跑变成重新提交',async t=>{
  const run_dir=await project(t);
  const ws={run_dir,session:{stage:'confirmed',turn_count:2},workflow_job:{
    job_id:'old',status:'interrupted',include_visual:true,turn_number:2,graph_thread:'workbench/old',
    pending_steps:{scene:'job123'},
  }};
  const resume=()=>startWorkbenchJob(ws,{turn_number:2,resume_from:'old',request_id:'new',include_visual:true},{});
  await assert.rejects(resume,{statusCode:409,message:/缺少工作流检查点/});
  new DatabaseSync(join(run_dir,'checkpoints.sqlite')).close();
  await assert.rejects(resume,{statusCode:409,message:/找不到匹配的检查点/});
  assert.equal(ws.workflow_job.job_id,'old');
});

test('架构验收：大纲交互的 NodeResult 只交付轮次和阶段，恢复同一等待点',async t=>{
  const root=await project(t);
  const session={session_id:'demo',turn_count:0,stage:'init'};
  const steps=[],results=[];
  const turn=stage=>runWorkflow(null,null,{outline:{root,session,input:{text:'测试输入'},
    execute:async()=>({session:{...session,turn_count:session.turn_count+1,stage,history:['不应进入回执']}})},
    onNodeResult:r=>results.push(NodeResult.parse(r)),onEvent:e=>steps.push(e)});
  const first=await turn('collecting');
  assert.equal(first.outline_graph.status,'waiting');
  Object.assign(session,first.session);
  const second=await turn('confirmed');
  assert.equal(second.outline_graph.thread_id,first.outline_graph.thread_id);
  assert.equal(second.outline_graph.status,'confirmed');
  assert.deepEqual(results.map(r=>r.data),[{turn:1,stage:'collecting'},{turn:2,stage:'confirmed'}]);
  assert.ok(steps.every(e=>e.node==='outline' && e.status==='done' && !e.data));
});

test('架构验收：视频审核通过后必须交付可定位的任务回执',async()=>{
  const execute=data=>adaptNode('seedance','receipt',()=>({data}),{})({});
  await assert.rejects(execute({scope:'shot'}),{code:'DELIVERY_INVALID'});
  const task={scope:'shots',job_id:'job-1'};
  assert.deepEqual((await execute(task)).receipt.data,task);
});

test('断点续跑：CLI 等待补图后可再次核验，同一输入不会重复剧本和动作请求',async t=>{
  const runDir=await project(t);
  const input=await demoOutline(),{models,calls}=demoModels();
  const media={scene_atlas_by_location:{classroom:'bad-atlas'}};
  let previous;
  for(let i=0;i<2;i++){
    await assert.rejects(cliProject(input,{runDir,media,models}),error=>{
      assert.equal(error.waiting.items[0].kind,'select_atlas',error.message);
      assert.notEqual(error.waiting.interrupt_id,previous);
      previous=error.waiting.interrupt_id;
      return true;
    });
  }
  assert.equal(calls.script,1);
  assert.equal(calls.action,1);
  const db=new DatabaseSync(join(runDir,'checkpoints.sqlite'),{readOnly:true});
  try{
    const records=db.prepare("SELECT DISTINCT thread FROM checkpoints WHERE thread LIKE 'correction/%'").all();
    assert.equal(records.length,1);
  }finally{db.close();}
  const result=await cliProject(input,{runDir,models});
  assert.equal(result.visual_all_ready,true);
});

test('断点续跑：未知回执需要人工核对，普通重试不会再发请求',async t=>{
  const runDir=await project(t),input=await demoOutline();
  const {models}=demoModels();
  let calls=0;
  models.scriptModel.complete=()=>{calls++;throw new NodeFailure('SUBMISSION_UNKNOWN','需要核对供应商记录');};
  await assert.rejects(cliProject(input,{runDir,models}),error=>{
    assert.equal(error.waiting.items[0].kind,'verify_receipt');
    return true;
  });
  await assert.rejects(cliProject(input,{runDir,models}),/核对供应商/);
  assert.equal(calls,1);
});

test('待人工处理只传问题类型与范围，普通限流仍由重试图处理',()=>{
  const row={shot_id:'s1',status:'needs_reframe',issue:'需要扩大取景'};
  const {errors}=visualResult({all_ready:false,results:[row]});
  const item=intervention('keyframe',errors[0]);
  assert.equal(item.kind,'adjust_frame');
  assert.equal(intervention('keyframe',{code:'USER_INPUT_REQUIRED'}).kind,'review_frame');
  assert.equal(item.shot_id,'s1');
  assert.equal(intervention('script',{code:'RATE_LIMITED'}),undefined);
  assert.equal(intervention('action',{code:'AUTH_FAILED'}).kind,'configure_model');
  assert.ok(!JSON.stringify(item).includes(row.issue));
  const ok={shot_id:'s2',status:'succeeded'};
  const result={results:[row,ok]};
  assert.equal(jobFailureStatus({result},errors),'partial');
  assert.equal(jobFailureStatus({result:{...result,shot_attempts:[row]}},errors),'needs_input');
});

for(const concurrency of [1,2])test('视频提交和查询分别遵守并发上限 '+concurrency+'，没有遗漏或重发',async()=>{
  assert.equal(videoConcurrency(20),8);
  const plan={shots:Array.from({length:9},(_,i)=>({shot_id:'s'+i,input:{}}))};
  const sent=[],queried=[];
  let active=0,peak=0,checks=0;
  const invoke=async(list,id)=>{
    peak=Math.max(peak,++active);
    await new Promise(resolve=>setTimeout(resolve,5));
    active--;
    list.push(id);
  };
  const result=await executeVideoShots({
    concurrency,plan,makeNode:async({shot_id:id})=>({node:{
      async submit(){await invoke(sent,id);return {status:'submitted',task_id:id};},
      async poll(){assert.equal(sent.length,plan.shots.length);await invoke(queried,id);return {status:'generated',task_id:id};},
      async deliver(){return {status:'succeeded',task_id:id,video:id};},
    }}),
    validate:()=>{},onShot:()=>{},checkDelivery:()=>{checks++;return {complete:true};},
  });
  const ids=plan.shots.map(row=>row.shot_id);
  assert.deepEqual(sent.sort(),ids);
  assert.deepEqual(queried.sort(),ids);
  assert.equal(peak,concurrency);
  assert.equal(result.summary.succeeded,ids.length);
  assert.equal(checks,1);
});

test('视频子图先登记所有请求，逐镜校验隔离失败，只汇总一次并保留部分交付状态',async()=>{
  const events=[],published=[],submitted=[];
  const plan={shots:['A','B','C'].map(shot_id=>({shot_id,input:{shot_id}}))};
  let checks=0;
  const result=await executeVideoShots({
    plan,
    makeNode:async ({shot_id:id})=>({remoteId:id==='B'?'old':undefined,node:{
      async submit(){
        if(id==='A')await new Promise(r=>setTimeout(r,10));
        submitted.push(id);
        return {status:'submitted',task_id:id};
      },
      async poll(task){
        assert.equal(submitted.length,2);
        assert.equal(task,id==='B'?'old':id);
        return {status:'generated',task_id:task};
      },
      async deliver(task){return {status:'succeeded',task_id:task,video:'clip-'+id};},
    }}),
    async validate(row){if(row.shot_id==='A')throw Error('未通过视频校验');},
    async onShot({phase,result}){
      if(phase==='done' && result.status==='succeeded')published.push(result.shot_id);
    },
    async checkDelivery(){checks++;return {complete:published.length===3};},
  });
  assert.deepEqual(submitted.sort(),['A','C']);
  assert.equal(checks,1);
  assert.deepEqual(published.sort(),['B','C']);
  assert.equal(result.delivery.complete,false);
  assert.equal(result.status,'partial');
  assert.deepEqual(result.shots.map(s=>s.status),['failed','succeeded','succeeded']);
  const done=Promise.withResolvers();
  const job={job_id:'video',events};
  const task={job,response:{job_id:job.job_id},run(){
    Object.assign(job,{result,error:'本次仅部分成功',errors:[result.shots[0].error]});
  }};
  await startLocalWorkflow({node:'seedance',scope:'shots'},{seedance:()=>task},()=>done.resolve());
  await done.promise;
  assert.equal(events.at(-1).status,'partial');
});
