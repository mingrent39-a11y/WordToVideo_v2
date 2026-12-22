import {mkdir,mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {strict as assert} from 'node:assert';
import {isDeepStrictEqual as same} from 'node:util';
import {createModel} from '../../../script_node_v2/gateway.mjs';

export const root=fileURLToPath(new URL('../../runs/phase5/',import.meta.url));
export const read=async path=>JSON.parse(await readFile(path,'utf8'));
export const write=(path,data)=>writeFile(path,JSON.stringify(data,null,2)+'\n',{mode:0o600,flag:'wx'});
// Shared by all workers in a single opt-in benchmark. The optional ceiling
// counts actual network requests, excluding recorded answers and local fixes.
export function requestGuard(value) {
  const limit=value==null?Infinity:Number(value);
  if (value!=null && (!Number.isSafeInteger(limit) || limit<1)) throw Error('REGRESSION_REQUEST_LIMIT 必须为正整数');
  let used=0,stop;
  return {
    begin(){
      if (stop) throw Error(stop);
      if (used>=limit) throw Error('本批真实请求已达上限 '+limit+' 次');
      used++;
    },
    status(code){
      if ([401,402,403,429].includes(code)) stop='网关 HTTP '+code+'，本批停止新增真实请求';
    }
  };
}

export async function liveBatch(kind,ids,worker,parallel=2) {
  await import('../../../shared/standalone-llm-env.mjs');
  createModel();
  await mkdir(root,{recursive:true,mode:0o700});
  const batch=await mkdtemp(join(root,kind+'-'));
  console.log('Results:',batch);
  const guard=requestGuard(process.env.REGRESSION_REQUEST_LIMIT);
  const queue=[...ids];
  async function drain() {
    while (queue.length) {
      const id=queue.shift(),dir=join(batch,String(id));
      await mkdir(dir,{mode:0o700});
      const trace={id,calls:[],started:new Date().toISOString()};
      const log=(...args)=>console.log(new Date().toISOString(),id,...args);
      // Only retain synthetic requests and model metadata, never HTTP credentials.
      const transport=(role,observe)=>async (url,options)=>{
        const request=JSON.parse(options.body);
        const data=JSON.parse(request.messages.find(m=>m.role==='user').content);
        const kind=data.task??(role==='script'?'write':data.correction?'correction':data.tool_results?.length?'tool':'chat');
        if (observe) observe(data,kind);
        const call={role,kind,model:request.model,format:request.response_format?.type};
        if (data.correction?.error) call.correction=data.correction.error;
        guard.begin();
        trace.calls.push(call);
        const start=Date.now();
        try {
          const response=await fetch(url,options);
          call.status=response.status;
          guard.status(response.status);
          if (!response.ok) {
            // Do not save or print arbitrary service error bodies (may contain credentials).
            const body=await response.clone().text().catch(()=>'');
            const kind=/quota|balance|credit|billing|budget|余额|额度|费用/i.test(body)?'quota':
              /rate.limit|too many|限流/i.test(body)?'rate_limit':
              /unauthoriz|forbidden|authentication|access denied|permission|权限|无权/i.test(body)?'permission':
              /temporar|upstream|unavailable|稍后/i.test(body)?'service':'unknown';
            call.failure=kind;
            log('gateway',response.status,kind);
          }
          if (response.ok) {
            const body=await response.clone().json();
            call.returned_model=body.model;
            if (role==='interaction') {
              // Keep private diagnostics local to the synthetic run directory.
              const reply=body.choices?.[0]?.message?.content;
              if (reply) await write(join(dir,'interaction-'+trace.calls.length+'.json'),reply);
            }
            call.finish=body.choices?.[0]?.finish_reason;
            call.tokens={in:body.usage?.prompt_tokens,out:body.usage?.completion_tokens};
          }
          return response;
        } finally {
          call.ms=Date.now()-start;
          log(kind,call.status??'network error',call.ms+'ms');
        }
      };
      try {
        await worker({id,dir,trace,log,transport});
        log('success',JSON.stringify(trace.result));
      } catch (e) {
        process.exitCode=1;
        trace.error={stage:trace.stage,code:e.nodeCode??e.cause?.code,message:e.message};
        if (e.fidelity_review) await write(join(dir,'failed_review.json'),e.fidelity_review);
        log('failed',JSON.stringify(trace.error));
      } finally {
        trace.finished=new Date().toISOString();
        await write(join(dir,'trace.json'),trace);
      }
    }
  }
  await Promise.all(Array.from({length:Math.min(parallel,queue.length)},drain));
}

export function scriptAdapter({dir,transport},packet,injected) {
  let i=0,first=true;
  const gateway=createModel(process.env,transport('script',(data,kind)=>{
    assert(same(kind==='write'?data:data.outline,packet),'线上收到的大纲和确认包不一致');
    assert(kind=== 'write'||['review_script','repair_script'].includes(kind));
  }));
  return {reviewFidelity:gateway.reviewFidelity,async complete(args) {
    if (first) {
      assert(same(args.input,packet));
      first=false;
      if (injected) return structuredClone(injected);
    }
    const response=await gateway.complete(args);
    const kind=args.input.task??'write';
    let raw;
    try {raw=JSON.parse(response);} catch {raw=response;}
    await write(join(dir,++i+'-'+kind+'.json'),raw);
    return response;
  }};
}
