import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {conflict,hash,storeObject} from './manager.mjs';
import {withStore} from './runs.mjs';
import {trackVideoTransport} from '../../shared/model-usage.mjs';

const provider=config=>'seedance/'+hash(JSON.stringify([config.protocol,config.tasks_url,config.status_url]));
const lookup=`SELECT t.*,o.target_key AS shot_id,r.target_json,r.base_id,e.input_fingerprint
  FROM external_tasks t JOIN operations o ON o.id=t.operation_id JOIN runs r ON r.id=o.run_id
  JOIN executions e ON e.operation_id=o.id WHERE o.node_id='seedance'`;
const unresolved="('submitting','unknown','submitted')";
const digest=value=>hash(JSON.stringify(value));

export function pendingTasks(ws) {
  if(!existsSync(join(ws.run_dir,'state.sqlite'))) return [];
  return withStore(ws,db=>readPendingTasks(db.db));
}

// 状态页在同一份只读业务快照内联合查询版本和任务。
export function readPendingTasks(db) {
  return db.prepare(lookup+' AND t.status IN '+unresolved+' ORDER BY t.rowid DESC').all().map(row=>({
    id:row.id,shot_id:row.shot_id,status:row.status,remote_id:row.remote_id,base_id:row.base_id,
    input_fingerprint:row.input_fingerprint,
  }));
}

export function validateResolution(body) {
  if(body.confirmed!==true) throw conflict('请先核对供应商任务记录');
  if(body.operation==='not_accepted')return;
  if(body.operation!=='attach' || typeof body.remote_id!=='string' || !/^[\w-][\w.:-]{0,254}$/.test(body.remote_id))
    throw conflict('请提供已核对的任务编号或确认未受理');
}

// 没有供应商回执时必须先核对。绑定 ID 只允许续查，不能借此绕过出片前的人工审核。
export function resolveTask(ws,body,config) {
  return withStore(ws,db=>db.transaction(()=>{
    const row=db.one(lookup+' AND t.id=?',body.id);
    if(!row || row.provider!==provider(config) || row.shot_id!==body.shot_id ||
        !['submitting','unknown'].includes(row.status) || row.remote_id) throw conflict('该任务不可人工核对');
    validateResolution(body);
    if(body.operation==='not_accepted') {
      db.settleTask(row.id,'rejected');
    } else {
      db.run("UPDATE external_tasks SET remote_id=? WHERE id=?",body.remote_id,row.id);
      db.settleTask(row.id,'submitted');
    }
    return {ok:true};
  }));
}

function reserve(ws,{shot,request,reviewId,baseId,config,group,requestId}) {
  const service=provider(config);
  const requestKey=digest([ws.session_id,requestId,shot]);
  const fp=request.input_fingerprint;
  return withStore(ws,db=>db.transaction(()=>{
    if(db.head!==ws.keyframe_stage.publication_id) throw conflict('业务版本变化，请重新审核');
    const exact=db.one(lookup+' AND t.request_key=?',requestKey);
    if(exact && (exact.input_fingerprint!==fp || exact.provider!==service))
      throw conflict('请求 ID 已用于其他视频输入');
    // 新请求 ID 也不能覆盖未结算的同镜任务。不同输入需要重新审核，绝不套用旧视频。
    const row=exact??db.one(lookup+` AND o.target_key=? AND e.input_fingerprint=?
      AND (t.status IN ${unresolved} OR (t.status='published' AND json_extract(r.target_json,'$.group')=?))
      ORDER BY t.rowid DESC LIMIT 1`,shot,fp,group);
    if(row) {
      if(row.provider!==service) throw conflict('原视频任务来自另一网关，请先核对');
      if(row.status==='submitted' && row.remote_id || row.status==='published') return row;
      if(['unknown','submitting'].includes(row.status))
        throw Object.assign(conflict('任务受理结果未知，已阻止重复付费。请先核对供应商记录：'+row.id),
          {code:'SUBMISSION_UNKNOWN'});
      throw conflict('该请求已结束，请重新审核');
    }
    const id=randomUUID(), run=randomUUID(), op=randomUUID();
    const review=storeObject(db.root,JSON.stringify({reviewId,shot,input_fingerprint:fp}));
    db.register(review);
    db.run("INSERT INTO runs(id,base_id,graph_version,target_json,status) VALUES(?,?,'seedance-1',?,'running')",
      run,baseId,JSON.stringify({shot,group}));
    db.run("INSERT INTO operations VALUES(?,?,'seedance','submit',?,0,'running')",op,run,shot);
    db.run(`INSERT INTO executions(id,operation_id,attempt,base_id,input_fingerprint,status)
      VALUES(?,?,1,?,?,'running')`,randomUUID(),op,baseId,fp);
    db.run("INSERT INTO external_tasks VALUES(?,?,?,?,NULL,'submitting',?)",id,op,service,requestKey,review.sha);
    return {id,status:'new',base_id:baseId};
  }));
}

// 在真正的 POST 外围登记，早于运行日志、下载和转码。轮询超时、下载失败都保留 remote_id。
export function guardedVideoNode(ws,node,context) {
  const row=reserve(ws,context);
  context.task=row;
  if(row.status==='published') {
    const clip=ws.seedance_stage?.results.find(r=>r.shot_id===context.shot && r.task_id===row.remote_id && r.status==='succeeded');
    if(!clip) throw conflict('该请求已经发布，请查看视频历史');
    return {run:async()=>clip};
  }
  trackVideoTransport(node.client,{task:row.id,model:context.config.model,seconds:context.seconds});
  if(row.status==='new') {
    const submit=node.client.submit.bind(node.client);
    context.sent=false;
    node.client.submit=async payload=>{
      // 组包和读图可能跨越一次外部发布。在实际发出付费请求前再检查基准。
      withStore(ws,db=>{
        if(db.head!==context.baseId || db.one('SELECT status FROM external_tasks WHERE id=?',row.id)?.status!=='submitting')
          throw conflict('业务版本或任务状态已变化，未提交视频，请重新审核');
      });
      context.sent=true;
      const remote=await submit(payload);
      withStore(ws,db=>db.transaction(()=>{
        if(db.run("UPDATE external_tasks SET remote_id=? WHERE id=? AND status='submitting'",remote,row.id).changes!==1)
          throw conflict('视频回执状态变化');
        db.settleTask(row.id,'submitted');
      }));
      return remote;
    };
  }
  return {
    async submit(input) {
      if(row.remote_id) return {status:'submitted',task_id:row.remote_id};
      const result=await node.submit(input);
      if(result.status!=='submitted') withStore(ws,db=>db.transaction(()=>{
        const current=db.one('SELECT status FROM external_tasks WHERE id=?',row.id);
        if(current.status!=='submitting') return;
        const rejected=!context.sent || result.error?.code==='SUBMIT_REJECTED' || ['validate','build','config','prepare'].includes(result.error?.stage);
        db.settleTask(row.id,rejected?'rejected':'unknown');
      }));
      return result;
    },
    deliver:(id,content)=>node.deliver(id,content),
    async poll(id) {
      const result=await node.poll(id);
      if(/^GENERATION_(FAILED|CANCELLED|EXPIRED)$/.test(result.error?.code))
        withStore(ws,db=>db.transaction(()=>db.settleTask(row.id,'failed')));
      return result;
    },
  };
}
