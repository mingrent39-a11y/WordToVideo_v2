// 本地离线复制。停写后复制业务库、资源与兼容文件，副本不接管运行中的任务。
import { backup, DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { access, copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileHash } from './video-files.mjs';
import { objectPath } from './manager.mjs';

function check(db) {
  if (db.prepare('PRAGMA user_version').get().user_version !== 1 ||
      db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' ||
      db.prepare('PRAGMA foreign_key_check').all().length) throw Error('数据库版本或完整性检查失败');
  return db.prepare('SELECT id,head_id FROM project').get();
}
const json=async path=>JSON.parse(await readFile(path,'utf8'));
async function exists(path) {
  try { await access(path); return true; }
  catch(e) { if(e.code==='ENOENT')return false; throw e; }
}
export async function copyProject(source,targetRoot,{preserveId=false}={}) {
  source=resolve(source);
  const root=await realpath(source);
  const session=await json(join(root,'session.json'));
  const old=session.session_id;
  if(!/^outline-[0-9a-f]{8}$/.test(old)) throw Error('无效的工作台项目');
  const before=await readFile(join(root,'workspace_state.json'));
  const ws=JSON.parse(before);
  if ([ws.latest_job,ws.art_job,ws.workflow_job].some(job=>job?.status==='running')) throw Error('请先等待项目停止运行');
  const id=preserveId ? old : 'outline-'+randomUUID().slice(0,8);
  await mkdir(targetRoot,{recursive:true});
  const parent=await realpath(targetRoot);
  const target=join(parent,id);
  if(parent===root || parent.startsWith(root+sep) || await exists(target)) throw Error('不能嵌套复制或覆盖现有目录');
  const stage=await mkdtemp(join(parent,'.copy-'));
  const database=join(root,'state.sqlite');
  let db;
  try {
    db=new DatabaseSync(database,{readOnly:true});
    const initial=check(db);
    if(initial?.id!==old)throw Error('项目身份不匹配');
    await backup(db,join(stage,'state.sqlite'));
    // 迁移同一个项目保留原计量。新编号副本不能把原项目的费用记作新增支出。
    if (preserveId && await exists(join(root,'usage.sqlite'))) {
      const ledger = new DatabaseSync(join(root,'usage.sqlite'),{readOnly:true});
      try { await backup(ledger,join(stage,'usage.sqlite')); } finally { ledger.close(); }
    }
    const replica=new DatabaseSync(join(stage,'state.sqlite'));
    try {
      replica.exec('PRAGMA foreign_keys=ON');
      if(check(replica).head_id!==initial.head_id) throw Error('复制期间项目已变更');
      replica.exec("UPDATE external_tasks SET status='detached' WHERE status IN ('unknown','submitting','submitted'); UPDATE runs SET thread_id=NULL, status=CASE WHEN status='running' THEN 'interrupted' ELSE status END;");
      if(!preserveId) {
        replica.prepare('UPDATE project SET id=?').run(id);
      }
      for(const row of replica.prepare('SELECT * FROM objects').all()) {
        const src=objectPath(root,row.sha256,row.media_type);
        if (!(await realpath(src)).startsWith(root+sep)) throw Error('项目资源越界');
        if((await stat(src)).size!==row.bytes || fileHash(src)!==row.sha256)throw Error('资源损坏 '+row.sha256);
        const dest=objectPath(stage,row.sha256,row.media_type);
        await mkdir(join(stage,'objects',row.sha256.slice(0,2)),{recursive:true});
        await copyFile(src,dest);
        if(fileHash(dest)!==row.sha256) throw Error('写入资源失败');
      }
      check(replica);
    } finally { replica.close(); }

    // 尚未迁入 State Manager 的节点继续读取兼容文件。仅映射项目内的绝对路径。
    const roots=[source,root,ws.run_dir].filter(Boolean);
    function rebase(key,v) {
      if(typeof v!=='string')return v;
      if(key==='session_id' && v===old)return id;
      for(const from of roots) if(v===from || v.startsWith(from+sep))return target+v.slice(from.length);
      return v;
    }
    async function copyTree(src,dest) {
      for(const entry of await readdir(src,{withFileTypes:true})) {
        const name=entry.name;
        if(name.startsWith('.') || name.endsWith('.tmp') || /^(state|checkpoints|usage)\.sqlite($|-)/.test(name)
          || (src===root && ['checkpoints','objects','staging','cache'].includes(name)))continue;
        const path=join(src,name), out=join(dest,name);
        if(entry.isDirectory()) {
          await mkdir(out);
          await copyTree(path,out);
        } else if(!entry.isFile()) throw Error('不复制链接或特殊文件 '+name);
        else if(name.endsWith('.json')) {
          const data=await json(path);
          if(src===root && name==='workspace_state.json') {
            data.workflow_job=null;
            data.workflow_receipts=[];
            data.latest_job=null;
            data.art_job=null;
            data.run_dir=target;
          }
          if(src===root && name==='project.json' && !preserveId) data.name=(data.name||old)+' · 副本';
          await writeFile(out,JSON.stringify(data,rebase,2)+'\n',{flag:'wx'});
        } else await copyFile(path,out);
      }
    }
    await copyTree(root,stage);
    if(check(db).head_id!==initial.head_id || !before.equals(await readFile(join(root,'workspace_state.json')))) throw Error('复制期间项目已变更');
    if(await exists(target)) throw Error('目标已存在');
    await rename(stage,target);
    return {session_id:id,run_dir:target,publication_id:initial.head_id};
  } catch(e) {
    await rm(stage,{force:true,recursive:true});
    throw e;
  } finally { db?.close(); }
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [source,target,flag]=process.argv.slice(2);
  if(!source||!target||(flag && flag!=='--preserve-id')) throw Error('用法：node state/copy-project.mjs 项目目录 目标工作台根目录 [--preserve-id]');
  console.log(JSON.stringify(await copyProject(source,target,{preserveId:flag==='--preserve-id'}),null,2));
}
