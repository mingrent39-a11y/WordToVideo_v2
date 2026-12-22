import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {StateManager,conflict} from './manager.mjs';

export const graphVersion='downstream-native-1';

// 先只读检查，避免打开 saver 时创建的空库掩盖已丢失的线程。
export function assertCheckpoint(root,thread) {
  const path=join(root,'checkpoints.sqlite');
  if(!existsSync(path))throw conflict('缺少工作流检查点，请核对已完成的任务后再重新运行');
  const runtime=new DatabaseSync(path,{readOnly:true});
  try {
    if(!runtime.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='checkpoints'").get() ||
        !runtime.prepare("SELECT 1 FROM checkpoints WHERE thread=? AND ns=''").get(thread))
      throw conflict('找不到匹配的检查点，请核对平台记录后重新运行');
  } finally {runtime.close();}
}

export function withStore(ws,fn) {
  const store=new StateManager(ws.run_dir,ws.session_id);
  try {return fn(store);} finally {store.close();}
}

function publication(db,thread) {
  const receipt=db.one("SELECT publication_id FROM receipts WHERE command='publish' AND request_id=?",'pipeline/'+thread);
  if(!receipt?.publication_id) throw conflict('工作流缺少发布回执，请检查业务库');
  return receipt.publication_id;
}

function live(pid) {
  try {process.kill(pid,0);return true;} catch(error) {return error.code!=='ESRCH';}
}

// 先锁定业务基准。工作流库可以丢弃，但丢失时禁止把“续跑”静默降级为重新付费。
export function startRun(ws,job,fingerprint,{request_id, restart=false}) {
  return withStore(ws,db=>db.transaction(()=>{
    const info=db.all('SELECT * FROM runs WHERE graph_version=? AND thread_id IS NOT NULL ORDER BY rowid DESC',graphVersion);
    const known=request_id && info.find(row=>JSON.parse(row.target_json).requests.includes(request_id));
    const pending=info.find(row=>row.status==='running');
    if(pending && live(JSON.parse(pending.target_json).owner)) throw conflict('已有工作流在运行');
    let previous=known || (restart!==true && info.find(row=>row.thread_id===ws.latest_job?.thread_id || row===pending ||
      !ws.latest_job && JSON.parse(row.target_json).fingerprint===fingerprint));
    const prior=previous && JSON.parse(previous.target_json);
    if(known && prior.fingerprint!==fingerprint) throw conflict('请求 ID 已用于不同输入');
    if(known && known.status==='done') return {completed:true,job_id:prior.job_id,thread_id:known.thread_id,publication_id:publication(db,known.thread_id)};
    if(job.plan && (job.plan.base_id??'P0')!==db.head) throw conflict('增量计划已过期，请刷新预览后再执行');
    if(!known && (prior?.fingerprint!==fingerprint || previous?.status==='done')) previous=null;
    if(previous && previous.base_id!==db.head) throw conflict('业务版本已变化，不能沿用旧检查点，请确认后重新运行');
    if(previous)assertCheckpoint(ws.run_dir,previous.thread_id);
    if(pending) db.run("UPDATE runs SET status='interrupted' WHERE id=?",pending.id);
    const thread=previous?.thread_id??randomUUID();
    const target={fingerprint,job_id:job.job_id,owner:process.pid,requests:previous?prior.requests:[]};
    if(request_id && !known) target.requests.push(request_id);
    if(previous) db.run("UPDATE runs SET status='running',target_json=? WHERE id=?",JSON.stringify(target),thread);
    else db.run("INSERT INTO runs(id,thread_id,base_id,graph_version,target_json,status) VALUES(?,?,?,?,?,'running')",
      thread,thread,db.head,graphVersion,JSON.stringify(target));
    return {thread_id:thread,base_id:db.head,resumed:!!previous};
  }));
}

export function assertRun(ws,job) {
  withStore(ws,db=>{
    const run=db.one("SELECT base_id,target_json FROM runs WHERE thread_id=? AND status='running'",job.thread_id);
    if(!run || db.head!==run.base_id || JSON.parse(run.target_json).job_id!==job.job_id)
      throw conflict('业务版本或工作流已变化，已停止旧任务');
  });
}

export function failRun(ws,job) {
  if(!job.thread_id) return;
  withStore(ws,db=>db.run(`UPDATE runs SET status='failed' WHERE thread_id=? AND status='running'
    AND json_extract(target_json,'$.job_id')=?`,job.thread_id,job.job_id));
}

export function recoverRun(ws,record) {
  return withStore(ws,db=>db.transaction(()=>{
    const row=db.one('SELECT * FROM runs WHERE thread_id=?',record.thread_id);
    if(!row) return 'interrupted';
    if(row.status==='running') {
      if(live(JSON.parse(row.target_json).owner)) return 'running';
      db.run("UPDATE runs SET status='interrupted' WHERE id=?",row.id);
    }
    if(row.status!=='done') return 'interrupted';
    record.publication_id=publication(db,row.thread_id);
    return 'completed';
  }));
}
