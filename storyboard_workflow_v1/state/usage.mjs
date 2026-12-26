import {DatabaseSync} from 'node:sqlite';
import {existsSync, mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {withUsageObserver} from '../../shared/model-usage.mjs';
import {priceCall,readPricing} from './pricing.mjs';
import {replayMode} from '../demo/mode.mjs';

const schema = `
  CREATE TABLE IF NOT EXISTS model_calls (
    id TEXT PRIMARY KEY, job TEXT NOT NULL, node TEXT NOT NULL, kind TEXT NOT NULL, model TEXT NOT NULL,
    mode TEXT NOT NULL, started_at INTEGER NOT NULL, elapsed_ms INTEGER, status TEXT NOT NULL,
    http_status INTEGER, input_tokens INTEGER, output_tokens INTEGER, total_tokens INTEGER,
    images INTEGER, seconds REAL, amount REAL, currency TEXT, source TEXT NOT NULL,
    task TEXT UNIQUE, pricing_warning INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS calls_by_job ON model_calls(job);
`;
const file = root => join(root,'usage.sqlite');
const clean = value => typeof value === 'string' && /^[\p{L}\p{N}._:/@+-]{1,180}$/u.test(value) &&
  !/\/\/|(?:^|[/:])(?:sk-|Bearer|key-)/i.test(value) ? value : 'unknown';
const warning = '部分模型请求可能未记账，请核对网关记录。';
const unavailable = new Set();

// 与业务发布、请求幂等分离。统计写入失败不能改变已发出的付费请求的结果。
function write(root, run) {
  let db;
  try {
    mkdirSync(root,{recursive:true});
    db = new DatabaseSync(file(root));
    db.exec('PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL;');
    return run(db);
  } catch {
    if (!unavailable.has(root)) console.warn(warning);
    unavailable.add(root);
  } finally { db?.close(); }
}

export function withCostTracking(root, {job,node='workflow',pricing=readPricing(),replay=replayMode}, run) {
  if (!root) return run();
  const jobId = clean(job ?? randomUUID());
  const observer = {
    root,
    start({node,kind,model,seconds,task}) {
      const row = {kind,model:clean(model),seconds:Number.isFinite(seconds) && seconds > 0 ? seconds : null};
      const id = randomUUID();
      const saved = write(root,db => {
        db.exec(schema);
        return db.prepare(`INSERT INTO model_calls
          (id,job,node,kind,model,mode,started_at,status,seconds,source,task,pricing_warning)
          VALUES(?,?,?,?,?,?,?,'sent',?,'unknown',?,?)`)
          .run(id,jobId,clean(node),kind,row.model,replay?'replay':'live',Date.now(),row.seconds,
            task ?? null,Number(!!pricing.warning));
      });
      return (status,httpStatus,data) => {
        if (!saved) return;
        write(root,db => {
          const p = priceCall(row,data,status==='received' ? pricing : {...pricing,models:{}});
          db.prepare(`UPDATE model_calls SET elapsed_ms=max(0,?-started_at),status=?,http_status=?,
            input_tokens=?,output_tokens=?,total_tokens=?,images=?,amount=?,currency=?,source=? WHERE id=?`)
            .run(Date.now(),status,httpStatus ?? null,p.input_tokens,p.output_tokens,p.total_tokens,p.images,
              p.amount,p.currency,p.source,id);
        });
      };
    },
    settle(task,data) {
      if (!task || !existsSync(file(root))) return;
      const p = priceCall({kind:'video',model:'',seconds:null},data,pricing);
      if (p.source !== 'reported' && p.total_tokens === null) return;
      write(root,db => {
        db.prepare(`UPDATE model_calls SET input_tokens=coalesce(?,input_tokens),output_tokens=coalesce(?,output_tokens),
          total_tokens=coalesce(?,total_tokens),amount=coalesce(?,amount),currency=coalesce(?,currency),
          source=CASE WHEN ? IS NOT NULL THEN 'reported' ELSE source END WHERE task=? AND kind='video'`)
          .run(p.input_tokens,p.output_tokens,p.total_tokens,p.amount,p.currency,p.amount,task);
      });
    },
  };
  return withUsageObserver(observer,node,run);
}

const empty = () => ({calls:0,replays:0,received:0,errors:0,pending:0,unpriced:0,input_tokens:0,output_tokens:0,
  total_tokens:0,images:0,seconds:0,money:{}});
const round = value => Math.round(value * 1e10) / 1e10;

function increment(total, row) {
  total.calls++;
  if (row.mode === 'replay') total.replays++;
  if (row.status === 'received') total.received++;
  else if (row.status === 'sent') total.pending++;
  else total.errors++;
  for (const key of ['input_tokens','output_tokens','total_tokens','images','seconds'])
    total[key] += row[key] ?? 0;
  if (row.amount === null) total.unpriced++;
  else {
    const currency = total.money[row.currency] ??= {reported:0,estimated:0,reference:0};
    const source = row.mode === 'replay' ? 'reference' : row.source;
    currency[source] = round(currency[source] + row.amount);
  }
}

export function summarize(rows) {
  const total = empty(), groups = new Map();
  for (const row of rows) {
    const key = JSON.stringify([row.node,row.model,row.kind,row.mode]);
    if (!groups.has(key)) groups.set(key,{node:row.node,model:row.model,kind:row.kind,mode:row.mode,...empty()});
    increment(groups.get(key),row);
    increment(total,row);
  }
  return {total,groups:[...groups.values()]};
}

// 查询不创建数据库。汇总覆盖全部匹配记录，明细按最新请求分页，不返回内部任务关联。
export function usageReport(root,{job,limit=50,offset=0}={}) {
  const errors = new Set();
  if (unavailable.has(root)) errors.add(warning);
  const config = readPricing();
  if (config.warning) errors.add(config.warning);
  let summary = summarize([]), calls = [], db;
  try {
    if (existsSync(file(root))) {
      db = new DatabaseSync(file(root),{readOnly:true});
      db.exec('PRAGMA busy_timeout=3000');
      const query = 'SELECT * FROM model_calls' + (job?' WHERE job=?':'') + ' ORDER BY started_at DESC,rowid DESC';
      const rows = db.prepare(query).iterate(...(job?[job]:[]));
      function* page() {
        let index=0;
        for (const {task,pricing_warning,...row} of rows) {
          if (pricing_warning) errors.add('部分请求发生时计价表不可用。');
          if (index++ >= offset && calls.length < limit) calls.push(row);
          yield row;
        }
      }
      summary=summarize(page());
    }
  } catch { calls=[]; errors.add(warning); }
  finally { db?.close(); }
  return {...summary,limit,offset,configured:Object.keys(config.models).length > 0,
    warning:[...errors].join(' ') || undefined,calls};
}
