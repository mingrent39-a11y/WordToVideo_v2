// Opt in explicitly. Run synthetic conversations and the two public node APIs only.
import {mkdir, mkdtemp, readFile, rename, writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {parseArgs, isDeepStrictEqual as same} from 'node:util';
import {strict as assert} from 'node:assert';
import {cases,followups,strictRadio,mentionOnly} from './cases.mjs';
import {createSession, runTurn, productionResources, buildScriptInput} from '../node.mjs';
import {exportOutline} from '../storage.mjs';
import {createModel as interactive, readConfig} from '../gateway.mjs';
import {createModel as writer} from '../../script_node_v2/gateway.mjs';
import {runScript, saveScript} from '../../script_node_v2/node.mjs';

const {values} = parseArgs({options:{live:{type:'boolean'},case:{type:'string'},'retry-draft':{type:'boolean'},followup:{type:'string'},strict:{type:'boolean'}}});
const ids = values.case==='all' ? Object.keys(cases) : [values.case];
if (!values.live || ids.some(id=>!Object.hasOwn(cases,id))) {
  console.log('仅显式指定 --live --case '+[...Object.keys(cases),'all'].join('|')+' 时访问模型。');
  process.exit(values.live?2:0);
}
if (values.strict) assert(values.case==='radio'&&values.followup,'严格三句复测只适用于双语案例的首轮稿');
if (values.followup!==undefined) {
  assert(/^live-[A-Za-z0-9]{6}$/.test(values.followup) && Object.hasOwn(followups,values.case),
    '复测仅允许使用同一合成案例的批次目录名');
}
await import('../../shared/standalone-llm-env.mjs');
const config=readConfig();
interactive(config);
writer();
const root=fileURLToPath(new URL('../runs/phase4/',import.meta.url));
await mkdir(root,{recursive:true,mode:0o700});
const batch=await mkdtemp(join(root,'live-'));
console.log('Results:',batch);
const json=async path=>JSON.parse(await readFile(path,'utf8'));
const write=(path,value)=>writeFile(path,JSON.stringify(value,null,2)+'\n',{mode:0o600,flag:'wx'});
const log=(id,...args)=>console.log(new Date().toISOString(),id,...args);

async function run(id) {
  const spec=cases[id],dir=join(batch,id);
  await mkdir(dir,{mode:0o700});
  let session=createSession(), stage='chat', turn=0, wire, response, input, result;
  const trace={id,spec,started:new Date().toISOString(),calls:[],turns:[]};
  // Capture only the selected model, usage and V3 user payload. No URLs, secrets or headers.
  const transport=role=>async (url,options)=>{
    const request=JSON.parse(options.body);
    const call={role,turn,model:request.model};
    if (role==='script') {
      assert.equal(wire,undefined);
      wire=JSON.parse(request.messages.find(m=>m.role==='user').content);
      assert(same(input,wire),'剧本入口和即将发送的请求内容不同');
    } else {
      const data=JSON.parse(request.messages.find(m=>m.role==='user').content);
      call.kind=data.task || (data.correction?'correction':data.tool_results?.length?'tool':'chat');
      if (data.correction) call.correction=data.correction.error;
    }
    trace.calls.push(call);
    const start=Date.now();
    try {
      const r=await fetch(url,options);
      call.status=r.status;
      if (r.ok) {
        const data=await r.clone().json();
        call.returned_model=data.model;
        call.finish=data.choices?.[0]?.finish_reason;
        call.tokens={in:data.usage?.prompt_tokens,out:data.usage?.completion_tokens};
      }
      return r;
    } finally {
      call.ms=Date.now()-start;
      log(id,role,turn,call.kind??'',call.status??'network error',call.ms+'ms');
    }
  };
  const chat=interactive(config,transport('interaction'));
  const script=writer(process.env,transport('script'));
  async function send(message) {
    turn=session.turn_number+1;
    const r=await runTurn(session,message,stage==='chat'?chat:undefined,{resources:productionResources});
    session=r.session;
    trace.turns.push({...session.messages.at(-1),phase:r.phase,issues:r.readiness.issues,
      warnings:r.readiness.warnings,needs_style:r.script_handoff?.needs_style});
    if (stage==='chat') assert(!r.script_input && session.approved_revision===null,'确认前出现交付');
    if (session.revision && session.versions.at(-1).turn===turn)
      await write(join(dir,'v'+session.revision+'.json'),session.draft);
    log(id,session.messages.at(-1).action,'v'+session.revision,r.readiness.issues.join(' / '));
    return r;
  }
  log(id,'start',spec.label);
  try {
    if (values.followup) {
      // Load just the original synthetic draft, not prior preferences or a user session.
      const from=join(root,values.followup,id);
      const prior=await json(join(from,'trace.json'));
      const castRetry=id==='archive' && prior.followup?.prompt===followups.archive;
      assert(prior.id===id && same(prior.spec,spec) && (!prior.followup||castRetry));
      const revision=prior.turns.at(-1)?.revision;
      assert(Number.isInteger(revision)&&revision>0,'需要首轮已生成的合成大纲');
      const draft=await json(join(from,'v'+revision+'.json'));
      const sources=spec.turns.flatMap(t=>t.sources??[]);
      if (sources.length) await send({sources});
      const outline=Object.fromEntries(Object.entries(draft.outline)
        .map(([key,v])=>[key,Array.isArray(v)?{upsert:v}:v]));
      await send({patch:{brief:draft.brief,outline}});
      assert(same(draft,session.draft));
      trace.followup={revision,prompt:castRetry?mentionOnly:values.strict?strictRadio:followups[id]};
      result=await send(trace.followup.prompt);
    } else {
      for (const message of spec.turns) result=await send(message);
    }
    if (values['retry-draft'] && !values.followup && result.phase!=='drafted') {
      trace.extra=result.phase==='confirming'?'可以。':'请直接生成完整大纲。';
      result=await send(trace.extra);
    }
    stage='approve';
    const base=()=>({base_turn:session.turn_number,base_revision:session.revision});
    result=await send({...base(),approve:true});
    if (result.script_handoff.needs_style) {
      stage='style';
      result=await send({...base(),script_handoff:{revision:session.revision,settings:{style_id:spec.style}}});
    }
    stage='export';
    assert(result.script_handoff.ready,result.script_handoff.issues.join(' / '));
    assert.equal(session.revision,session.approved_revision);
    assert(same(session.draft,session.versions.at(-1).draft));
    const temp=await exportOutline(session,dir,{requireScript:true});
    await rename(temp,join(dir,'approved'));
    const packet=await json(join(dir,'approved/script_input.json'));
    assert.equal(packet.schema_version,3);
    assert(same(packet,result.script_input) && same(packet,await buildScriptInput(session)));
    stage='script';
    turn=null;
    const out=await runScript(packet,{async complete(args){
      input=structuredClone(args.input);
      assert(same(packet,input),'导出文件与剧本模型输入不一致');
      response=await script.complete(args);
      return response;
    }});
    stage='save';
    await saveScript(out.script,join(dir,'generated'),out.outline_review);
    trace.result={warnings:out.warnings,seconds:out.seconds,beats:out.outline_review.beats.length,
      scenes:Object.keys(out.script).filter(k=>k.startsWith('scene_')).length};
    log(id,'success',JSON.stringify(trace.result));
  } catch(e) {
    process.exitCode=1;
    trace.error={stage,turn,code:e.nodeCode??e.cause?.code,message:e.message};
    log(id,'failed',JSON.stringify(trace.error));
  } finally {
    trace.finished=new Date().toISOString();
    if (wire) await write(join(dir,'wire.json'),wire);
    if (response!=null) await writeFile(join(dir,'response.txt'),response,{mode:0o600,flag:'wx'});
    await write(join(dir,'trace.json'),trace);
  }
}
const queue=ids.slice();
async function worker(){
  while(queue.length) await run(queue.shift());
}
await Promise.all(Array.from({length:Math.min(2,queue.length)},worker));
