import {DatabaseSync} from 'node:sqlite';
import {existsSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {nodeIssue} from '../../shared/node-issue.mjs';
import {BaseCheckpointSaver, ERROR, WRITES_IDX_MAP, copyCheckpoint} from '@langchain/langgraph-checkpoint';

const configFor=(thread_id,checkpoint_ns,checkpoint_id)=>({configurable:{thread_id,checkpoint_ns,checkpoint_id}});
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');

function decodeStage(row) {
  if(!row) return null;
  if(digest(row.body)!==row.digest) throw Error('工作流检查点损坏，请重新运行');
  return JSON.parse(row.body);
}

// 状态查询不能创建缺失的检查点文件或表，否则会掩盖必须人工核对的中断。
export function readStages(root,thread,keys) {
  const path=join(root,'checkpoints.sqlite');
  if(!existsSync(path)) return {};
  const db=new DatabaseSync(path,{readOnly:true});
  try {
    db.exec('BEGIN');
    if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='stage_results'").get()) return {};
    const read=db.prepare('SELECT body,digest FROM stage_results WHERE thread=? AND key=?');
    return Object.fromEntries(keys.map(key=>[key,decodeStage(read.get(thread,key))]));
  } finally {db.close();}
}

// LangGraph 运行库。各线程只保存临时交付数据和调度进度，禁止在此库选择业务版本。
export class SQLiteCheckpointer extends BaseCheckpointSaver {
  constructor(root) {
    super();
    mkdirSync(root,{recursive:true});
    this.db=new DatabaseSync(join(root,'checkpoints.sqlite'));
    try {
      this.db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS checkpoints (
          thread TEXT, ns TEXT, id TEXT, parent TEXT, body BLOB NOT NULL, metadata BLOB NOT NULL,
          PRIMARY KEY(thread,ns,id)) STRICT;
        CREATE TABLE IF NOT EXISTS checkpoint_writes (
          thread TEXT, ns TEXT, id TEXT, task TEXT, idx INTEGER, path TEXT, channel TEXT,
          type TEXT NOT NULL, value BLOB NOT NULL, PRIMARY KEY(thread,ns,id,task,idx)) STRICT;
        CREATE TABLE IF NOT EXISTS stage_results (
          thread TEXT, key TEXT, digest TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(thread,key)) STRICT;
        CREATE INDEX IF NOT EXISTS stage_results_by_key ON stage_results(key);`);
    } catch(error) {this.close(); throw error;}
  }
  close(){this.db.close();}
  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {const result=fn(); this.db.exec('COMMIT'); return result;}
    catch(error) {this.db.exec('ROLLBACK'); throw error;}
  }
  async put(config,checkpoint,metadata) {
    const {thread_id:thread,checkpoint_ns:ns='',checkpoint_id:parent}=config.configurable;
    const [,body]=await this.serde.dumpsTyped(copyCheckpoint(checkpoint));
    const [,meta]=await this.serde.dumpsTyped(metadata);
    this.db.prepare('INSERT OR REPLACE INTO checkpoints VALUES(?,?,?,?,?,?)')
      .run(thread,ns,checkpoint.id,parent??null,body,meta);
    return configFor(thread,ns,checkpoint.id);
  }
  async putWrites(config,writes,task,path='') {
    const {thread_id:thread,checkpoint_ns:ns='',checkpoint_id:id}=config.configurable;
    const rows=await Promise.all(writes.map(async ([channel,value],i)=>{
      const idx=Object.hasOwn(WRITES_IDX_MAP,channel)?WRITES_IDX_MAP[channel]:i;
      const [type,bytes]=await this.serde.dumpsTyped(channel===ERROR ? nodeIssue(value) : value);
      return [thread,ns,id,task,idx,path,channel,type,bytes];
    }));
    const insert=this.db.prepare(`INSERT INTO checkpoint_writes VALUES(?,?,?,?,?,?,?,?,?)
      ON CONFLICT(thread,ns,id,task,idx) DO UPDATE SET path=excluded.path,
      channel=excluded.channel,type=excluded.type,value=excluded.value WHERE excluded.idx<0`);
    this.transaction(()=>{for(const row of rows) insert.run(...row);});
  }
  async getTuple(config) {
    const {thread_id:thread,checkpoint_ns:ns='',checkpoint_id:id}=config.configurable;
    const row=this.db.prepare(`SELECT * FROM checkpoints WHERE thread=? AND ns=? AND (? IS NULL OR id=?)
      ORDER BY id DESC LIMIT 1`).get(thread,ns,id??null,id??null);
    if(!row) return;
    const writes=this.db.prepare(`SELECT * FROM checkpoint_writes WHERE thread=? AND ns=? AND id=?
      ORDER BY path,task,idx`).all(thread,ns,row.id);
    return {
      config:configFor(thread,ns,row.id),
      ...(row.parent && {parentConfig:configFor(thread,ns,row.parent)}),
      checkpoint:await this.serde.loadsTyped('json',row.body),
      metadata:await this.serde.loadsTyped('json',row.metadata),
      pendingWrites:await Promise.all(writes.map(async w=>[w.task,w.channel,await this.serde.loadsTyped(w.type,w.value)])),
    };
  }
  async *list(config,{before,filter,limit=Infinity}={}) {
    const {thread_id:thread,checkpoint_ns:ns,checkpoint_id:id}=config?.configurable??{};
    const conditions=[],params=[];
    for(const [expr,v] of [['thread=?',thread],['ns=?',ns],['id=?',id],['id<?',before?.configurable?.checkpoint_id]]) {
      if(v!==undefined) {conditions.push(expr);params.push(v);}
    }
    const where=conditions.length?' WHERE '+conditions.join(' AND '):'';
    for(const row of this.db.prepare('SELECT thread,ns,id FROM checkpoints'+where+' ORDER BY id DESC').all(...params)) {
      if(limit<=0) return;
      const tuple=await this.getTuple(configFor(row.thread,row.ns,row.id));
      if(filter && !Object.entries(filter).every(([k,v])=>isDeepStrictEqual(tuple.metadata[k],v))) continue;
      limit--;
      yield tuple;
    }
  }
  async deleteThread(thread) {
    this.transaction(()=>{
      for(const table of ['stage_results','checkpoint_writes','checkpoints'])
        this.db.prepare('DELETE FROM '+table+' WHERE thread=?').run(thread);
    });
  }
  // 节点内按场、按镜复用。图通道只携带结果摘要，避免每一步复制整个剧本和分镜。
  stages(thread) {
    const read=this.db.prepare('SELECT body,digest FROM stage_results WHERE thread=? AND key=?');
    const write=this.db.prepare('INSERT OR REPLACE INTO stage_results VALUES(?,?,?,?)');
    // 从全量切到单镜会换线程。检查未决请求和占用须原子完成。
    // 图片仅在后续明确重开且同一目标成功落盘后解除旧占位，保留原始回执以便核账。
    const claim=this.db.prepare(`INSERT INTO stage_results SELECT ?,?,?,?
      WHERE ?=0 OR NOT EXISTS (
        SELECT 1 FROM stage_results AS pending WHERE pending.key=? AND json_extract(pending.body,'$.status')='sending'
          AND (pending.key NOT LIKE 'image/%' OR NOT EXISTS (
            SELECT 1 FROM stage_results AS done WHERE done.key=pending.key AND done.rowid>pending.rowid
              AND json_extract(done.body,'$.status')='received'
          ))
      )
      ON CONFLICT(thread,key) DO UPDATE SET rowid=excluded.rowid,digest=excluded.digest,body=excluded.body
      WHERE stage_results.digest=?`);
    return {
      claim(key,previous,value,{blockPending=false}={}) {
        const body=JSON.stringify(value);
        const prior=previous==null?null:digest(JSON.stringify(previous));
        return claim.run(thread,key,digest(body),body,Number(blockPending),key,prior).changes===1;
      },
      read:key=>decodeStage(read.get(thread,key)),
      write(key,value) {
        const body=JSON.stringify(value);
        write.run(thread,key,digest(body),body);
      },
    };
  }
}

// 单节点接口没有图循环，只使用同库的节点内进度。旧文件只作迁移时的只读回退。
export function jobCheckpoint(root,id,legacy) {
  const use=fn=>{
    const saver=new SQLiteCheckpointer(root);
    try {return fn(saver.stages('job/'+id));} finally {saver.close();}
  };
  return {
    read:key=>use(stage=>stage.read(key))??(key.includes('/')?null:legacy?.read(key)),
    write:(key,value)=>use(stage=>stage.write(key,value)),
    claim:(...args)=>use(stage=>stage.claim(...args)),
  };
}
