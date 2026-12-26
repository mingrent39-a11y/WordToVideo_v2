import {Annotation,END,START,StateGraph} from '@langchain/langgraph';
import {budgetedModel} from './state/model-calls.mjs';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import {join} from 'node:path';
import {mkdir,writeFile} from 'node:fs/promises';
import {repairScriptScene} from '../script_node_v2/repair.mjs';
import {actionIssues} from '../script_node_v2/story-rules.mjs';
import {runAction} from '../action_sequence_node_v3/node.mjs';
import {buildContent} from '../storyboard_node_v2/gateway.mjs';
import {validateShape} from '../storyboard_node_v2/validation.mjs';
import {unwrapJsonFence} from '../shared/unwrap-json-fence.mjs';
import {NodeFailure,nodeIssue} from '../shared/node-issue.mjs';
import {masterOf,rebuildScript} from './state/scripts.mjs';
import {storyboardInput,storyboardStage} from './updated-nodes.mjs';

const text={type:'string',pattern:'\\S'};
const list={type:'array',items:text};
const obj=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const profileSchema=obj({layout:text,available:list,unconfirmed:list,unavailable:list});
const verdictSchema=obj({status:{type:'string',enum:['ready','needs_input']},reason:text});
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function repairRequest(input,failure){
  if(failure.status!=='needs_input'||!failure.issues?.length)return;
  const issues=failure.issues.join('；');
  if(!/底图|场景图|参考图|视图/.test(issues)||!/空间|通道|窗台|桌面|台面|拐角|走道|家具|结构|入口|放置|路径|转角/.test(issues))return;
  const {scene_id,location_id,action_output}=input;
  return {source_node:'storyboard',target_node:'script',category:'SCENE_INCOMPATIBLE',scene_id,location_id,
    ...(input.scene_context && {scene_context:input.scene_context}),
    issues:failure.issues,affected_shots:[...new Set(issues.match(/scene_\d+_shot_\d+/g)??[])],
    actions:action_output[scene_id].action_sequence.map(({action_id,action})=>({action_id,action})),
    attempted:failure.recovery?.filter(e=>e.strategy).map(({strategy,outcome,message})=>({strategy,outcome,message}))??[]};
}

async function vision(model,kind,system,schema,content){
  const raw=await model.complete({kind,system:system+' 仅输出 JSON '+JSON.stringify(schema),schema,content});
  const value=typeof raw==='string'?JSON.parse(unwrapJsonFence(raw)):raw;
  validateShape(schema,value,kind);
  return value;
}

export async function sceneProfile(input,model,checkpoint){
  const views=input.atlas.bindings[input.location_id];
  const content=await buildContent({location_id:input.location_id},views);
  const key='scene-profile-v1/'+hash(content);
  const cached=await checkpoint?.read(key);
  if(cached){validateShape(profileSchema,cached,'profile');return cached;}
  const profile=await vision(model,'profile','根据同一地点四张只读底图分析可拍性。layout 描述布局与地标，available 列确定可用的动作和路径，unconfirmed 列无法确认的设施、通道、承重和操作面积，unavailable 只列明确不可用的内容。区分看不见和不存在，注明视图依据，禁止虚构。',profileSchema,content);
  await checkpoint?.write(key,profile);
  return profile;
}

const Repair=Annotation.Root({
  next:Annotation(),round:Annotation(),calls:Annotation(),history:Annotation(),
  attempted:Annotation(),profile:Annotation(),action:Annotation(),board:Annotation(),
  reason:Annotation(),stop_code:Annotation(),status:Annotation(),
});
const human=(stop_code,reason)=>({next:'human',stop_code,reason});
const record=(state,patch)=>[...state.history.slice(0,-1),{...state.history.at(-1),...patch}];

export async function recoverScene({stage,index,input,failure,models,checkpoint,dir,onEvent=()=>{},maxCalls=18,maxRounds=2}){
  const request=repairRequest(input,failure);
  if(!request)return;
  if(![maxCalls,maxRounds].every(n=>Number.isSafeInteger(n)&&n>=0))throw Error('修复预算必须是非负整数');
  const {scene_id:id,location_id}=request;
  const original=masterOf(stage);
  if(stage.action_inputs[index]?.sceneKey!==id || original[id]?.location_id!==location_id)throw Error('修复场次与剧本不匹配');
  const limits={max_rounds:maxRounds,max_calls:maxCalls};
  // 回放已收到的分镜回执时不再产生传输重试事件。沿用首次反馈，避免因此重置预算或改变修订提示。
  const key='scene-repair-v1/'+hash([original,stage.script_input,stage.direction_spec,stage.action_inputs[index],
    input,request.issues,limits,models.scriptModel?.model,models.actionModel?.model,models.storyboardModel?.model,models.storyboardModel?.mode]);
  const save=async(name,value)=>{
    if(!dir)return;
    await mkdir(dir,{recursive:true});
    await writeFile(join(dir,name+'.json'),JSON.stringify(value,null,2),{mode:0o600});
  };
  const emit=(type,state,extra)=>onEvent({type,stage:'storyboard',scene_id:id,timestamp:new Date().toISOString(),
    ...limits,round:state.round,calls:state.calls,...extra});

  // 只在候选中改动这一场。断点恢复时也从原母版重建派发包并复查锁定字段。
  function candidate(script){
    const master=structuredClone(original);
    master[id].script=script;
    const result=rebuildScript(stage,master);
    if(!equal(result.action_inputs[index].lines,stage.action_inputs[index].lines) ||
       !equal(result.packages.art_input,stage.script.packages.art_input) ||
       !equal(result.packages.scene_input,stage.script.packages.scene_input))
      throw new NodeFailure('REPAIR_LOCKED','修复改变了锁定的台词或资产');
    return result;
  }
  const boardInput=(current,action)=>storyboardInput(current.script.scenes[index],current.script,action,stage.direction_spec,
    {scene_views_by_location:input.atlas.bindings,scene_hashes_by_location:{[location_id]:input.atlas.image_hashes}});

  // 与外层分镜共用运行范围。按节点保存下一条边，节点中断时沿用模型回执和已预留的次数。
  let progress=await checkpoint?.read(key)??{next:'assess',round:0,calls:0,history:[],attempted:request.attempted};
  request.attempted=progress.attempted;
  async function reserve(){
    if(progress.calls>=maxCalls)throw new NodeFailure('RECOVERY_BUDGET','跨节点修复请求预算已用完');
    progress={...progress,calls:progress.calls+1};
    await checkpoint?.write(key,progress);
  }
  const board=budgetedModel(models.storyboardModel,reserve);
  const step=(name,run)=>async state=>{
    let patch;
    try{
      patch=await run(state);
    }catch(error){
      const {code,message}=nodeIssue(error);
      if(!['RECOVERY_BUDGET','REPAIR_LOCKED','REPAIR_DUPLICATE'].includes(code))throw error;
      patch=human(code,message);
    }
    progress={...state,...patch,calls:progress.calls};
    await checkpoint?.write(key,progress);
    if(name==='begin_round' && patch.next==='repair_script')await emit('scene_repair',progress);
    else if(patch.next!==END)await emit('scene_repair_step',progress,{step:name,next:patch.next,reason:patch.reason});
    return progress;
  };

  function assess(){
    const dialogue=input.action_output[id].action_sequence.flatMap(a=>a.dialogues);
    if(!equal(dialogue,stage.action_inputs[index].lines))
      return human('DIALOGUE_CONFLICT','本场动作含独立编辑的对白，请先确认剧本与对白版本');
    if(!maxRounds)return human('ROUND_LIMIT','未启用自动修复轮次');
    return {next:'inspect_space'};
  }
  async function inspectSpace(){
    const profile=await sceneProfile(input,board,checkpoint);
    await save('profile',profile);
    return {profile,next:'begin_round'};
  }
  function beginRound({round,calls,reason}){
    if(round>=maxRounds)return human('ROUND_LIMIT','修复轮次已用完。'+reason);
    if(calls>=maxCalls)return human('RECOVERY_BUDGET','跨节点修复请求预算已用完。'+(reason??''));
    return {round:round+1,action:null,board:null,reason:'',next:'repair_script'};
  }
  async function repairScript(state){
    const {round,profile,history}=state;
    const change=await repairScriptScene({master:original,scene_id:id,profile,request,history,
      script_input:stage.script_input,direction_spec:stage.direction_spec},budgetedModel(models.scriptModel,reserve));
    if(change.status==='needs_input')return human('SCRIPT_NEEDS_INPUT',change.reason);
    const entry={round,reason:change.reason,...(change.script && {script:change.script})};
    const proposed={...state,history:[...history,entry]};
    if(change.status==='invalid_description')return retry(proposed,'script',[change.reason]);
    if(history.some(r=>r.script===change.script))return human('REPAIR_DUPLICATE','重复的剧本修订方案');
    // Check the whole bound beat so phrases which belong to a sibling scene
    // aren't demanded twice. Only literal defects go back to the writer.
    const binding=stage.scene_bindings?.find(b=>b.scene_ids.includes(id));
    if(binding && stage.script_input?.schema_version===3){
      const group=Object.fromEntries(binding.scene_ids.map(key=>[key,{beat_id:binding.beat_id,
        script:key===id?change.script:original[key].script}]));
      const issues=actionIssues(stage.script_input,group,binding.scene_ids);
      if(issues.length)return retry(proposed,'script',issues.map(issue=>issue.problem+'。'+issue.fix));
    }
    const current=candidate(change.script);
    await save(round+'-script',masterOf(current));
    return {history:proposed.history,next:'regenerate_action'};
  }
  async function regenerateAction(state){
    const job=candidate(state.history.at(-1).script).action_inputs[index];
    const action=await runAction(job,budgetedModel(models.actionModel,reserve));
    await save(state.round+'-actions',action);
    if(action.status!=='ready')return retry(state,'action',action.issues);
    return {action,next:'replan_storyboard'};
  }
  function retry(state,failed_step,issues){
    return {history:record(state,{failed_step,issues}),reason:issues.join('；'),next:'begin_round'};
  }
  async function replanStoryboard(state){
    const sbInput=boardInput(candidate(state.history.at(-1).script),state.action);
    const result=await storyboardStage(sbInput,board,2,dir&&join(dir,state.round+'-traces'),onEvent);
    await save(state.round+'-board',result);
    if(result.status!=='ready'){
      const feedback=retry(state,'storyboard',result.issues);
      if(!repairRequest(sbInput,result))return {...feedback,...human('STORYBOARD_NEEDS_INPUT',feedback.reason)};
      return feedback;
    }
    return {board:result,next:'review_candidate'};
  }
  async function reviewCandidate(state){
    const {profile,board:result,action,history}=state;
    const content=await buildContent({request,profile,original:original[id],candidate:{...original[id],script:history.at(-1).script},
      action_sequence:action.action_sequence,logline:original.logline,direction_spec:stage.direction_spec,
      shots:result.shots.map(({shot_spec,...s})=>({...s,shot_spec:{...shot_spec,characters:shot_spec.characters.map(c=>c.id)}}))},
      input.atlas.bindings[location_id]);
    const review=await vision(board,'review_candidate','独立核验修订后的整场剧本、动作和分镜。原反馈中的冲突是否已消除？只按候选实际使用的空间核验，不要求保留已替换的叙述细节。保持大纲事件、对白、导演约束、角色与道具；核对多人走位方向、动作落点、手持支撑和场景结构。若仍有具体不可执行的冲突或新增矛盾返回 needs_input，reason 按镜号给出证据，否则 ready。',verdictSchema,content);
    if(review.status!=='ready')return {history:record(state,{failed_step:'review',review}),reason:review.reason,next:'begin_round'};
    const seconds=action.action_sequence.reduce((n,a)=>n+a.duration_sec,0);
    const range=stage.script_input?.target_duration_range;
    const warning=stage.action_inputs.length===1 && range && (seconds<range.min_sec||seconds>range.max_sec)
      ? ' 实际动作合计 '+seconds+' 秒，目标 '+range.min_sec+'–'+range.max_sec+' 秒。':'';
    return {history:record(state,{review,duration_sec:seconds}),reason:review.reason+warning,next:'accept'};
  }

  const graph=new StateGraph(Repair);
  const route=s=>s.next;
  const nodes={
    assess:[assess,'inspect_space'],
    inspect_space:[inspectSpace,'begin_round'],
    begin_round:[beginRound,'repair_script'],
    repair_script:[repairScript,'regenerate_action','begin_round'],
    regenerate_action:[regenerateAction,'replan_storyboard','begin_round'],
    replan_storyboard:[replanStoryboard,'review_candidate','begin_round'],
    review_candidate:[reviewCandidate,'accept','begin_round'],
  };
  for(const [name,[run,...targets]] of Object.entries(nodes)){
    graph.addNode(name,step(name,run)).addConditionalEdges(name,route,[...targets,'human']);
  }
  const workflow=graph
    .addNode('accept',step('accept',()=>({status:'ready',next:END})))
    .addNode('human',step('human',()=>({status:'needs_input',next:END})))
    .addConditionalEdges(START,route,[...Object.keys(nodes),'accept','human',END])
    .addEdge('accept',END).addEdge('human',END)
    .compile({name:'scene-repair',checkpointer:false});

  async function finish(status,reason){
    const {round,calls,history,stop_code}=progress;
    const report={status,scene_id:id,reason,...limits,round,calls,history,
      ...(status==='needs_input' && {requires_human:true,stop_code})};
    await save('report',report);
    await emit('scene_repair_done',progress,{status,reason,stop_code});
    return report;
  }
  await save('request',request);
  try{
    progress=await workflow.invoke(progress,{recursionLimit:10+maxRounds*5});
  }catch(error){
    await finish('failed',nodeIssue(error).message);
    throw error;
  }
  const report=await finish(progress.status,progress.reason);
  if(report.status!=='ready')return {report};
  const current=candidate(progress.history.at(-1).script);
  return {report,stage:current,action:progress.action,input:boardInput(current,progress.action),result:{...progress.board,scene_id:id}};
}
