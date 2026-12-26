import { AsyncLocalStorage } from 'node:async_hooks';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import {installObject} from './object-files.mjs';
import { dirname, join, resolve } from 'node:path';

const schema = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
export const hash = bytes => createHash('sha256').update(bytes).digest('hex');
export const conflict = message => Object.assign(new Error(message), { statusCode: 409 });
const ext = new Map([['video/mp4','.mp4'],['image/png','.png'],['image/jpeg','.jpg'],['image/webp','.webp'],['application/json','.json']]);
export function objectPath(root, sha, type) {
  if (!/^[a-f0-9]{64}$/.test(sha) || !ext.has(type)) throw Error('非法的对象引用');
  return join(root, 'objects', sha.slice(0,2), sha + ext.get(type));
}

// 在事务外准备不可变文件。发布事务仅涉及元数据；未登记的临时对象不对读取端可见。
export function storeObject(root, bytes, type = 'application/json') {
  const sha = hash(bytes);
  const path = objectPath(root, sha, type);
  if (!existsSync(path)) {
    const tmp = path + '.' + randomUUID() + '.tmp';
    mkdirSync(dirname(path), {recursive:true});
    const fd = openSync(tmp, 'wx', 0o600);
    try {
      try { writeFileSync(fd, bytes); fsyncSync(fd); }
      finally { closeSync(fd); }
    } catch (error) { unlinkSync(tmp); throw error; }
    installObject(tmp,path);
  }
  if (hash(readFileSync(path)) !== sha) throw Error('对象损坏 ' + sha);
  return {sha, bytes:Buffer.byteLength(bytes), type};
}

// 一个连续任务的并行分支共享基准。只有在该任务上下文内成功提交才能推进基准。
const publicationRun=new AsyncLocalStorage();
export function withPublicationBase(root,baseId,run) {
  return publicationRun.run({root:resolve(root),head:baseId??'P0'},run);
}

export function checkPublicationBase(root,head) {
  const run=publicationRun.getStore();
  if(run && run.root===resolve(root) && run.head!==(head??'P0'))
    throw conflict('项目发布已变化，请重新预览增量计划');
}

export class StateManager {
  constructor(directory, projectId) {
    this.root = resolve(directory);
    if (!projectId) throw Error('缺少项目 ID');
    mkdirSync(this.root, {recursive:true});
    const path = join(this.root, 'state.sqlite');
    this.db = new DatabaseSync(path);
    try {
      this.db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL; PRAGMA recursive_triggers=ON');
      if (this.one('PRAGMA user_version').user_version === 0 &&
          !this.one("SELECT 1 FROM sqlite_schema WHERE type='table'")) this.db.exec(schema);
      if (this.one('PRAGMA user_version').user_version !== 1 ||
          this.one('SELECT max(version) v FROM schema_migrations').v !== 1) throw Error('项目数据库版本不兼容');
      const project = this.one('SELECT * FROM project');
      if (!project) {
        const empty = storeObject(this.root, '{}');
        this.transaction(() => {
          this.register(empty);
          this.run("INSERT INTO publications(id,reason,source_sha,entities_sha,overrides_sha,config_sha) VALUES('P0','init',?,?,?,?)",
            ...Array(4).fill(empty.sha));
          this.run("INSERT INTO project VALUES(1,?,'P0')",projectId);
        });
      } else if (project.id !== projectId) throw Error('数据库不属于当前项目');
    } catch (e) { this.close(); throw e; }
  }
  close() { this.db.close(); }
  one(sql,...args) { return this.db.prepare(sql).get(...args); }
  all(sql,...args) { return this.db.prepare(sql).all(...args); }
  run(sql,...args) { return this.db.prepare(sql).run(...args); }
  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      if (result?.then) throw Error('禁止在事务中等待异步任务');
      this.db.exec('COMMIT');
      return result;
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  register({sha,bytes,type}) {
    this.run('INSERT INTO objects(sha256,bytes,media_type) VALUES(?,?,?) ON CONFLICT(sha256) DO NOTHING',sha,bytes,type);
  }
  readObject(sha) {
    const row = this.one('SELECT * FROM objects WHERE sha256=?',sha);
    if (!row) throw Error('缺少对象记录 ' + sha);
    const data = readFileSync(objectPath(this.root,sha,row.media_type));
    if (data.length !== row.bytes || hash(data) !== sha) throw Error('对象损坏 ' + sha);
    return data;
  }
  get head() { return this.one('SELECT head_id FROM project').head_id; }
  openSnapshot(id = this.head) {
    const pub = this.one('SELECT * FROM publications WHERE id=?',id);
    if (!pub) throw conflict('找不到发布版本');
    const rows = this.all('SELECT slot_id,revision_id FROM publication_members WHERE publication_id=?',id);
    return {...pub,selections:Object.fromEntries(rows.map(r=>[r.slot_id,r.revision_id]))};
  }
  readOverrides(id=this.head) {
    const row=this.one('SELECT overrides_sha FROM publications WHERE id=?',id);
    if(!row) throw conflict('找不到发布版本');
    const empty=hash('{}');
    if(row.overrides_sha!==empty) return JSON.parse(this.readObject(row.overrides_sha)).video;
    // 首次登记前的发布没有单独的覆盖记录，统一按迁移时的设置解释。
    const first=this.one('SELECT overrides_sha FROM publications WHERE overrides_sha<>? ORDER BY rowid LIMIT 1',empty);
    return first && JSON.parse(this.readObject(first.overrides_sha)).legacy;
  }
  listPublications() { return this.all('SELECT id,parent_id,reason,source_id,created_at FROM publications ORDER BY rowid DESC'); }
  publishedRevisions(slot) {
    return this.all(`SELECT m.revision_id AS id FROM publication_members m
      JOIN publications p ON p.id=m.publication_id WHERE m.slot_id=?
      GROUP BY m.revision_id ORDER BY MAX(p.rowid) DESC`,slot);
  }
  listRevisions(slot) {
    return this.all('SELECT id,version,output_hash,created_at FROM artifact_revisions WHERE slot_id=? ORDER BY version DESC',slot);
  }
  getRevision(id) {
    const row = this.one('SELECT * FROM artifact_revisions WHERE id=?',id);
    if (!row) throw conflict('候选版本不存在');
    return {...row, data:JSON.parse(this.readObject(row.data_sha)),
      dependencies:this.all('SELECT * FROM dependencies WHERE revision_id=? ORDER BY ordinal',id)};
  }
  // 请求回执和其业务写入使用同一事务。重放旧回执不会倒退 HEAD。
  command(name,requestId,payload,execute) {
    if (!requestId || typeof requestId !== 'string') throw conflict('缺少 request_id');
    const fingerprint = hash(JSON.stringify(payload));
    return this.transaction(() => {
      const old = this.one('SELECT * FROM receipts WHERE command=? AND request_id=?',name,requestId);
      if (old) {
        if (old.payload_hash !== fingerprint) throw conflict('请求 ID 已用于不同操作');
        return JSON.parse(old.result_json);
      }
      const result = execute();
      this.run('INSERT INTO receipts VALUES(?,?,?,?,?,?)',name,requestId,fingerprint,result.operationId??null,
        result.publicationId??null,JSON.stringify(result));
      return result;
    });
  }
  // items 已由节点适配器校验。保留过期任务的候选，正式发布另行验证。
  saveCandidates({requestId,baseId,node,items}) {
    const prepared = items.map(item=>({...item,blob:storeObject(this.root,JSON.stringify(item.data))}));
    const targets = prepared.map(i=>i.slot);
    if (!targets.length || new Set(targets).size !== targets.length) throw conflict('空候选或重复的目标');
    return this.command('save',requestId,{baseId,node,items:prepared},()=>{
      const run = randomUUID(), op = randomUUID(), exec = randomUUID();
      this.run("INSERT INTO runs(id,base_id,graph_version,target_json,status) VALUES(?,?,'state-1',?,'done')",run,baseId,JSON.stringify(targets));
      this.run("INSERT INTO operations VALUES(?,?,?,'render',?,0,'saved')",op,run,node,JSON.stringify(targets));
      this.run("INSERT INTO executions(id,operation_id,attempt,base_id,input_fingerprint,status,finished_at) VALUES(?,?,1,?,?,'saved',CURRENT_TIMESTAMP)",
        exec,op,baseId,hash(JSON.stringify(prepared.map(i=>i.inputHash))));
      const revisions = {};
      for (const item of prepared) {
        this.register(item.blob);
        this.run('INSERT INTO artifact_slots VALUES(?,?,?,?) ON CONFLICT(id) DO NOTHING',item.slot,node,item.kind,JSON.stringify(item.entityIds));
        const slot = this.one('SELECT * FROM artifact_slots WHERE id=?',item.slot);
        if (slot.node_id!==node || slot.kind!==item.kind || slot.entity_ids!==JSON.stringify(item.entityIds)) throw conflict('产物身份冲突');
        const id = randomUUID();
        this.run(`INSERT INTO artifact_revisions(id,slot_id,version,execution_id,data_sha,output_hash)
          SELECT ?,?,coalesce(max(version),0)+1,?,?,? FROM artifact_revisions WHERE slot_id=?`,
          id,item.slot,exec,item.blob.sha,item.outputHash,item.slot);
        for (const [index,asset] of item.assets.entries()) {
          this.register(asset);
          this.run('INSERT INTO revision_assets VALUES(?,?,?,?)',id,asset.role,index,asset.sha);
        }
        for (const [index,d] of item.dependencies.entries()) {
          this.run('INSERT INTO dependencies VALUES(?,?,?,?,?,?,?,?)',id,index,d.source,d.selector,d.purpose,d.mode??'current',d.revision??null,d.hash);
        }
        revisions[item.slot] = id;
      }
      return {operationId:op,revisions};
    });
  }
  settleTask(id,status) {
    const op=this.one('SELECT operation_id FROM external_tasks WHERE id=?',id)?.operation_id;
    if(!op) throw conflict('视频任务不存在');
    this.run('UPDATE external_tasks SET status=? WHERE id=?',status,id);
    const done=['published','rejected','failed'].includes(status);
    this.run('UPDATE operations SET status=? WHERE id=?',status,op);
    this.run('UPDATE executions SET status=?,finished_at=CASE WHEN ? THEN CURRENT_TIMESTAMP END WHERE operation_id=?',
      status,Number(done),op);
    this.run('UPDATE runs SET status=? WHERE id=(SELECT run_id FROM operations WHERE id=?)',status,op);
  }

  // derived 是由同一份基准和业务输入计算的联动选择，不参与客户端请求的幂等键。
  publish({baseId,requestId,changes={},restoreId=null,derived={},overrides,runId,taskId}) {
    const blob=overrides && storeObject(this.root,JSON.stringify(overrides));
    checkPublicationBase(this.root,this.head);
    const result=this.command('publish',requestId,{baseId,changes,restoreId,overridesSha:blob?.sha,runId,taskId},()=>{
      if (this.head !== baseId) throw conflict('项目已有新版本，请刷新后重新选择');
      if (restoreId && Object.keys(changes).length) throw conflict('恢复与采用不能混用');
      // 纯复用仍需可恢复的任务回执，不创建内容相同的新发布。
      if(runId && !restoreId && !blob && !taskId && !Object.keys(changes).length && !Object.keys(derived).length) {
        if(this.run("UPDATE runs SET status='done' WHERE thread_id=? AND status='running' AND base_id=?",runId,baseId).changes!==1)
          throw conflict('工作流基准已变化');
        return {publicationId:baseId};
      }
      const source = this.openSnapshot(restoreId ?? baseId);
      if(blob) this.register(blob);
      const next = randomUUID();
      for (const [slot,id] of Object.entries({...source.selections,...changes,...derived})) {
        if (id === null) continue;
        if (!this.one('SELECT 1 FROM artifact_revisions WHERE slot_id=? AND id=?',slot,id)) throw conflict('版本与目标不匹配');
        this.run('INSERT INTO publication_members VALUES(?,?,?)',next,slot,id);
      }
      this.run(`INSERT INTO publications(id,parent_id,source_id,reason,source_sha,entities_sha,overrides_sha,config_sha)
        VALUES(?,?,?,?,?,?,?,?)`,next,baseId,restoreId,restoreId?'restore':blob?'edit':'adopt',source.source_sha,source.entities_sha,blob?.sha??source.overrides_sha,source.config_sha);
      if (this.run('UPDATE project SET head_id=? WHERE head_id=?',next,baseId).changes !== 1) throw conflict('发布冲突');
      if(runId && this.run("UPDATE runs SET status='done' WHERE thread_id=? AND status='running' AND base_id=?",runId,baseId).changes!==1)
        throw conflict('工作流基准已变化');
      if(taskId) {
        if(!this.one("SELECT 1 FROM external_tasks WHERE id=? AND status='submitted'",taskId))
          throw conflict('视频任务状态已变化');
        this.settleTask(taskId,'published');
      }
      return {publicationId:next};
    });
    const run=publicationRun.getStore();
    if(run?.root===this.root && result.publicationId===this.head) run.head=result.publicationId;
    return result;
  }
}
