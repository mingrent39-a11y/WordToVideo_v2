// 独立验收进程使用。只记录请求类型、模型、耗时和数值用量，禁止保存正文、凭据和下载地址。
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';

function counters(data){
  const usage=data?.usage??data?.data?.usage??{};
  const numbers=Object.fromEntries(Object.entries(usage).filter(([k,v])=>
    /^(prompt_tokens|completion_tokens|total_tokens|input_tokens|output_tokens|cost|total_cost|images|generated_images|amount)$/.test(k)&&Number.isFinite(v)));
  for(const key of ['cost','total_cost','amount'])if(Number.isFinite(data?.[key]))numbers[key]=data[key];
  return numbers;
}

export function productionMeter({root,phase,limits,endpoints,fetchImpl=globalThis.fetch}){
  const routes=new Map();
  for(const [kind,urls] of Object.entries(endpoints))for(const url of urls){
    const u=new URL(url);
    if(u.protocol!=='https:'||u.username||u.password)throw Error('网关必须是 HTTPS');
    if(!['video','inference','image'].includes(kind)||!Number.isSafeInteger(limits[kind])||limits[kind]<0)
      throw Error('需要明确的请求次数上限');
    const path=u.origin+u.pathname;
    if(routes.has(path)&&routes.get(path)!==kind)throw Error('同一网关路径不能归入两类用量');
    routes.set(path,kind);
  }
  const db=new DatabaseSync(join(root,'attempts.sqlite'));
  db.exec(`PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS calls(id INTEGER PRIMARY KEY, phase TEXT, kind TEXT, model TEXT, started INTEGER,
      elapsed_ms INTEGER, http_status INTEGER, usage TEXT, result TEXT);`);
  const pending=new Set();
  const ledger=db.prepare('SELECT * FROM calls ORDER BY id');
  function reserve(kind,model){
    const row=db.prepare(`INSERT INTO calls(phase,kind,model,started,result)
        SELECT ?,?,?,?,'sent' WHERE (SELECT count(*) FROM calls WHERE kind=?)<?`)
      .run(phase,kind,model,Date.now(),kind,limits[kind]);
    if(!row.changes)throw Error('已达本轮验收请求上限 '+kind);
    return row.lastInsertRowid;
  }
  const complete=db.prepare('UPDATE calls SET elapsed_ms=?-started,http_status=?,usage=?,result=? WHERE id=?');
  const fetch=async(url,opts={})=>{
    const method=(opts.method??'GET').toUpperCase();
    const u=new URL(url);
    if(method==='GET' && u.protocol==='https:')return fetchImpl(url,opts);
    const kind=routes.get(u.origin+u.pathname);
    if(!kind || method!=='POST')throw Error('验收未授权此请求');
    const body=opts.body instanceof FormData?Object.fromEntries(opts.body):JSON.parse(opts.body);
    if(Number(body.n??1)!==1 || Number(body.batch_size??1)!==1)throw Error('一次只能请求一个结果');
    if(kind==='video' && (phase!=='video' || !Number.isSafeInteger(limits.seconds)|| limits.seconds<=0 ||
       body.duration!==limits.seconds || Number(body.seconds??body.duration)!==body.duration ||
       (body.metadata?.duration??body.duration)!==body.duration))throw Error('不允许提交此视频规格');
    const id=reserve(kind,body.model??null);
    let res;
    try{res=await fetchImpl(url,{...opts,redirect:'error'});}
    catch(e){complete.run(Date.now(),null,null,'network_error',id);throw e;}
    const observe=(async()=>{
      let usage={};
      try{
        const type=res.headers.get('content-type')??'';
        if(type.includes('json')) usage=counters(await res.clone().json());
        else if(type.includes('event-stream')){
          const raw=await res.clone().text();
          for(const line of raw.split('\n'))if(line.startsWith('data:') && line.includes('"usage"')){
            try{Object.assign(usage,counters(JSON.parse(line.slice(5))));}catch{}
          }
        }
      }catch{}
      complete.run(Date.now(),res.status,JSON.stringify(usage),res.ok?'response':'http_error',id);
    })();
    pending.add(observe);
    observe.then(()=>pending.delete(observe),()=>{});
    return res;
  };
  return {fetch,rows:()=>ledger.all(),async close(){
    const results=await Promise.allSettled([...pending]);
    db.close();
    const failure=results.find(r=>r.status==='rejected');
    if(failure)throw failure.reason;
  }};
}
