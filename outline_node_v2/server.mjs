import '../shared/standalone-llm-env.mjs';
import {createServer} from 'node:http';
import {readFile,writeFile,mkdir,rename} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {createModel} from './gateway.mjs';
import {runTurn,savePackages} from './node.mjs';
const root=resolve(process.argv[2]||'runs');
const env={...process.env};
for (const key of ['API_KEY','MODEL','API_URL']) env['OUTLINE_'+key] ||= env['WORKFLOW_'+key];
const busy=new Set();
const save=async(path,obj)=>{await writeFile(path+'.tmp',JSON.stringify(obj,null,2),{mode:0o600});await rename(path+'.tmp',path)};
createServer(async(req,res)=>{
  const send=(code,data)=>{res.writeHead(code,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});res.end(JSON.stringify(data))};
  if(req.headers.origin||req.headers.host!=='127.0.0.1:'+req.socket.localPort) return send(403,{error:'local only'});
  if(req.method==='GET'&&req.url==='/health') return send(200,{node:'outline_node_v2',model:env.OUTLINE_MODEL,busy:[...busy]});
  const id=req.url.match(/^\/turn\/([a-zA-Z0-9_-]{1,60})$/)?.[1];
  if(!id||req.method!=='POST'||req.headers['content-type']!=='application/json')return send(400,{error:'POST /turn/<id>'});
  if(busy.has(id))return send(409,{error:'会话忙'});
  busy.add(id);
  const dir=join(root,id),path=join(dir,'session.json'),start=Date.now();
  const log={time:new Date().toISOString(),model:env.OUTLINE_MODEL};
  try {
    let body='';
    req.setEncoding('utf8');
    for await(const chunk of req){body+=chunk;if(body.length>200000)throw Error('输入过长')}
    const input=JSON.parse(body);
    await mkdir(dir,{recursive:true});
    const prev=await readFile(path,'utf8').then(JSON.parse).catch(e=>{if(e.code!=='ENOENT')throw e});
    log.input=input;
    const result=await runTurn(prev,input,{async complete(args){
      const m=createModel(env);
      log.called=true;
      try { log.raw=await m.complete(args); return log.raw; }
      finally {log.usage=m.usage}
    }});
    if(result.packages)await savePackages(result.session,join(dir,'packages'));
    await save(path,result.session);
    log.stage=result.session.stage;
    send(200,{...result,usage:log.usage,ms:Date.now()-start});
  }catch(e){log.error=e.message;send(422,{error:e.message,usage:log.usage})}
  finally{
    log.ms=Date.now()-start;
    await save(join(dir,start+'.json'),log).catch(e=>console.error(e.message));
    console.log(id,log.stage||log.error,log.ms,log.usage);
    busy.delete(id);
  }
}).listen(Number(env.OUTLINE_PORT||3792),'127.0.0.1',()=>console.log('outline v2 ready',env.OUTLINE_MODEL));
