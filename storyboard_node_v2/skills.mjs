import {reviewSpace,reviseSpace} from './recovery.mjs';
import {verifyFirstFrame,verifyPerformance} from '../shared/scene-guards.mjs';
import {createRecovery} from '../shared/recovery.mjs';
import {readFileSync} from 'node:fs';
import {stageSchema,planSchema,checkCamera,checkCast} from './contracts.mjs';
import {validateShape} from './validation.mjs';
import {generateStage,checkBatch} from './stages.mjs';
import {continuity,modelInput,assemble,prepareInput} from './node.mjs';
export function stagePrompt(i,strict=false){
  const name=['shot-planning','first-frame-prompt','seedance-prompt'][i];
  const text=readFileSync(new URL('../storyboard-skills/'+name+'/SKILL.md',import.meta.url),'utf8');
  const cameraScope='opening_camera 描述无人底图，composition.must_exclude 中的演员和新增道具仅从底图排除。合成人物首帧及表演时按 start_state、原动作与导演约束加入人物和道具，仍须遵守地标、画框及明确的画外要求。';
  const instructions=[
    '把相邻动作的衔接写入 change，核对起点和落点。beats 只写 action_id 和 change，由程序回填其余字段。'+(strict?'状态的 visible、offscreen 和 props 均改用 [{"key":"角色ID或道具名","value":"状态"}]，无记录用 []。每镜 start_state 和 end_state 均必须包含这三项。':'每镜 start_state 和 end_state 都要写 visible、offscreen 和 props，无记录也要写 {}。'),
    'staging 是按动作 ID 给出的调度建议，仅用于判断变化前的姿态。首帧名单遵循 start_state.visible。如原文要求纠正入画人物，必须在 visibility_reason 写明依据，否则填空字符串。此字段仅供审核。',
    '有 landing_frame 时它是本镜必须到达的尾帧。对照 landing_camera 写清运镜落幅，未走动者相对地标站定，推拉只改变取景，禁止滑步、回漂或提前演下镜动作。结合 staging 的调度建议和核准首帧，将衔接落实在对应动作的 performance_direction，保留原文。characters 仅含 id，表演只写在 action_sequence 中。'
  ];
  const schema=stageSchema(i,['镜号'],strict);
  return text.replace(/^---[\s\S]*?---\n/,'')+'\n'+continuity+'\n仅输出合法 JSON。'+(i?cameraScope:'')+instructions[i]+
    (i?'只返回本次输入 shots 的全部镜号，以实际 shot_id 替换示意键“镜号”。无法解决的冲突放入对应镜号的 needs_input 对象。':
      '本次规划一整场。shots 数组每项仅有一个 shot_id。start_state、end_state、camera_intent、transition_to_next 和 beats 与 opening_camera 同级。仅最后一个镜头（包括单镜场次）的 transition_to_next 为 scene_end。'+
      '按 action_sequence 原序分组，每镜动作时长相加最多 15 秒。timing_reference 如有提供，仅为满足时长的可行分组，仍按导演约束和画面衔接决定实际分镜。')+
    '\n本次输出以此 JSON Schema 为准：'+JSON.stringify(schema);
}
export const prompts=[0,1,2].map(i=>stagePrompt(i));

// Inputs have already passed validateInput. Give planning one legal packing
// of the current action durations, without changing any shot or dialogue.
export function shotTimingReference(actions){
  const groups=[];
  let total_sec=0;
  for(const {action_id,duration_sec} of actions){
    total_sec+=duration_sec;
    if(!groups.length || groups.at(-1).duration_sec+duration_sec>15)
      groups.push({action_ids:[],duration_sec:0});
    const group=groups.at(-1);
    group.action_ids.push(action_id);
    group.duration_sec+=duration_sec;
  }
  return {total_sec,groups};
}

function requireField(ok,message){
  if(!ok) throw Error(message);
}
function validatePlan(req,p){
  validateShape(planSchema,p,'plan');
  if(p.status==='needs_input'){
    requireField(!p.shots.length && p.issues.length,'needs_input 需说明原因且 shots 为空');
    return p;
  }
  requireField(p.shots.length && !p.issues.length,'ready 需要完整 shots 且 issues 为空');
  p=structuredClone(p);
  const cast=new Set(req.characters.map(c=>c.id));
  const errors=[];
  let k=0;
  for(const [i,s] of p.shots.entries()){
    const id=req.scene_id+'_shot_'+String(i+1).padStart(3,'0');
    const fail=msg=>errors.push(id+' '+msg);
    if(s.shot_id!==id)fail('镜号错误，实际 '+s.shot_id);
    const c=s.opening_camera;
    if(c.location_id!==req.location_id || !req.bindings[req.location_id].some(v=>v.id===c.reference_view_id))
      fail('机位不属于当前地点');
    checkCamera(c,s.transition_to_next,p.shots[i+1],fail);
    for(const field of ['start_state','end_state']){
      const {visible,offscreen}=s[field];
      for(const key of new Set([...Object.keys(visible),...Object.keys(offscreen)])){
        if(!cast.has(key))fail(field+' 未知人物 '+key);
        if(Object.hasOwn(visible,key)&&Object.hasOwn(offscreen,key))fail(field+' 人物同时在画内外 '+key);
      }
    }
    let seconds=0;
    s.beats=s.beats.map((b,j)=>{
      const a=req.action_sequence[k++];
      if(!a||a.action_id!==b.action_id){
        fail('beats['+j+'].action_id 应为 '+(a?.action_id??'结束')+'，实际 '+b.action_id);
        return b;
      }
      seconds+=a.duration_sec;
      return {...a,change:b.change};
    });
    if(seconds>15)fail('合镜后 '+seconds+' 秒，超过 15 秒，请按原序在动作间分镜，可参考 timing_reference.groups');
  }
  if(k<req.action_sequence.length)errors.push('遗漏动作 '+req.action_sequence.slice(k).map(a=>a.action_id).join('、'));
  if(errors.length)throw Error(errors.join('；'));
  return p;
}

// Conservative conflicts only. The author still checks changes expressed in other words.
export function checkStart(s,f,previous){
  const a=s.beats[0].action.replace(/^[^，]{1,12}(?:里|上|前|后)，/,'').split(/[，。；]/)[0];
  const poses=f.characters.map(c=>c.pose).join('，');
  const text=[f.content,poses,...f.props.map(p=>p.state)].join('，').replace(/(?:尚未|还没|未曾|没有|并未|未)(?:举起|抬到|压住|摆正)/g,'');
  const id=s.shot_id;
  if(/继续|接着|正在|已经|举着/.test(a))return;
  const conflicts=[
    [/举给|举起|拿出.{0,12}表/,/举(?:着|起|到|至|稳|在胸前)|胸(?:前|口).{0,15}(?:纸|表|名单)|(?:纸|表|名单).{0,10}竖直/,'物件留在举起或拿出之前'],
    [/举手/,/手.{0,8}(?:抬到|举到|抬至|举至|垂在)胸前|前臂.{0,4}离开桌/,'举手前手臂应仍有完整抬升空间'],
    [/数.{0,12}名单/,/指.{0,10}末尾/,'指尖不应从计数终点开始'],
    [/站到.{0,14}旁边/,/并排站|并肩站|站在.{0,12}旁边/,'应从走到对方身边之前的站位开始'],
    [/找来.{0,6}卡片/,/压住卡片|卡片.{0,6}摆正/,'保留找卡动作']
  ];
  for(const [verb,after,reason] of conflicts){
    if(verb.test(a)&&after.test(text)&&!after.test(Object.values(previous?.end_state?.visible??{}).join('，')))
      throw Error(id+' '+reason+'，对照上镜与原文修正首帧');
  }
}

export function checkPerformance(beat,direction,characters){
  const {action,action_id}=beat;
  const must=(ok,msg)=>requireField(ok,action_id+' '+msg);
  if(/放下笔/.test(action) && /摊平/.test(action) && direction){
    const order=[/放下.{0,4}笔|松开.{0,4}笔|把笔放|搁下.{0,4}笔/,/摊平|铺平|抚平|压平/,/画.{0,6}线|写下|分成/].map(r=>direction.search(r));
    if(order[2]>=0)must(order[0]>=0 && order[0]<order[1] && order[1]<order[2],'按原文先放笔、再摊平、最后分栏书写');
  }
  if(/上下两栏/.test(action))must(!/竖线|左右两栏|左栏|右栏/.test(direction),'上下分栏应横向分隔');
  if(/左右两栏/.test(action))must(!/横线|上下两栏|上栏|下栏/.test(direction),'左右分栏应竖向分隔');
  if(/放下笔/.test(action)&&/画|写/.test(direction))
    must(/放下.{0,4}笔|松开.{0,4}笔|把笔放|搁下.{0,4}笔/.test(direction),'先明确放笔，再继续操作');
  // Compare explicitly named subjects only when the verb has one source actor.
  const subjects=(text,verb)=>text.split(/[，。；！？]/).flatMap(part=>{
    const names=characters.filter(c=>part.includes(c.name));
    return names.length===1 && verb.test(part.slice(part.indexOf(names[0].name)+names[0].name.length))?[names[0].id]:[];
  });
  for(const verb of [/描(?:重|清|粗|一遍|字|黑)/,/签(?:名|字)/]){
    const owners=new Set(subjects(action,verb));
    if(owners.size===1)for(const id of subjects(direction,verb))
      must(owners.has(id),'执行人不符，请核对 '+[...owners][0]+' 的动作');
  }
}

export function checkMotion(frame,spec,cast,id){
  const first=spec.action_sequence[0].performance_direction;
  const movement=spec.camera_movement;
  for(const c of frame.characters){
    const name=cast.find(person=>person.id===c.name)?.name;
    if(!name)continue;
    const at=first.indexOf(name);
    if(at<0)continue;
    const segment=first.slice(at).split(/[。；]/)[0];
    if(/背对镜头|背朝镜头/.test(c.pose) && /眉头舒展|皱眉|眨眼/.test(segment)
       && !/转身|转头|回头|侧过脸|绕|环拍/.test(segment+movement))
      throw Error(id+' '+name+' 背向镜头，先调整朝向或机位才能展示眉眼');
    if(/笔尖.{0,4}压[在住]/.test(c.pose) && /笔尖落纸|笔尖落在|笔尖落到/.test(segment)
       && !/离纸|抬笔|提笔|提起笔/.test(segment.split(/笔尖落/)[0]))
      throw Error(id+' '+name+' 笔尖已经接触纸面，不能重复落笔');
  }
}

export async function runStages(input,call){
  const req=modelInput(input),views=input.atlas.bindings[input.location_id];
  const timing=shotTimingReference(req.action_sequence);
  if(timing.total_sec>15)req.timing_reference=timing;
  const plan=await call(0,req,views,x=>validatePlan(req,x));
  if(plan.status==='needs_input')return assemble(input,plan);
  const {shots}=plan;
  const byId=new Map(shots.map((s,i)=>[s.shot_id,{s,i}]));
  const ids=[...byId.keys()];
  const originals=s=>s.beats.map(({change,...a})=>a);
  const staging=s=>Object.fromEntries(s.beats.map(b=>[b.action_id,b.change]));
  const context={characters:req.characters,props:req.props,direction_spec:req.direction_spec,
    ...(req.scene_context && {scene_context:req.scene_context})};
  const frameInput={...context,shots:shots.map((s,i)=>({
    shot_id:s.shot_id,opening_camera:s.opening_camera,start_state:s.start_state,
    original_actions:originals(s),staging:staging(s),previous_end_state:shots[i-1]?.end_state??null,
    previous_transition:shots[i-1]?.transition_to_next??null
  }))};
  const selected=views.filter(v=>shots.some(s=>s.opening_camera.reference_view_id===v.id));
  const rawFrames=await call(1,frameInput,selected,(x,keys=ids,strict=false)=>
    checkBatch(1,x,keys,(id,f)=>{
      const {s,i}=byId.get(id);
      verifyFirstFrame(req.scene_context,f,shots.slice(0,i).flatMap(prev=>prev.beats));
      const visible=f.characters.map(c=>c.name);
      requireField(new Set(visible).size===visible.length && visible.every(key=>req.characters.some(c=>c.id===key)),'重复或未知角色');
      requireField(new Set(f.props.map(p=>p.item.trim())).size===f.props.length,'重复道具');
      requireField(!visible.length||!/空镜|无人入画|没有任何人物/.test(f.content),'空镜不能列人物');
      const expected=Object.keys(s.start_state.visible);
      if(expected.length!==visible.length||visible.some(key=>!expected.includes(key)))
        requireField(f.visibility_reason?.trim(),'入画人物应为 '+JSON.stringify(expected)+'，实际 '+JSON.stringify(visible)+'，纠正时须填写 visibility_reason');
      checkStart(s,f,shots[i-1]);
    },strict));
  if(rawFrames.status==='needs_input')return assemble(input,{...rawFrames,shots:[]});
  const corrections=[];
  const frames=Object.fromEntries(ids.map(id=>{
    const {visibility_reason,...frame}=rawFrames[id];
    if(visibility_reason?.trim())corrections.push({shot_id:id,reason:visibility_reason,
      planned:Object.keys(byId.get(id).s.start_state.visible),actual:frame.characters.map(c=>c.name)});
    return [id,frame];
  }));
  const corrected=shots.map((s,i)=>{
    const f=frames[s.shot_id];
    return {shot_id:s.shot_id,opening_camera:s.opening_camera,camera_intent:s.camera_intent,
      end_state:s.end_state,
      ...(s.transition_to_next==='continuous' && shots[i+1] && {
        landing_frame:frames[shots[i+1].shot_id],landing_camera:shots[i+1].opening_camera
      }),
      transition_to_next:s.transition_to_next,beats:originals(s),staging:staging(s),
      start_state:{visible:Object.fromEntries(f.characters.map(c=>[c.name,c.position+' '+c.pose])),
        props:Object.fromEntries(f.props.map(p=>[p.item,p.state]))}};
  });
  const videoInput={...context,shots:corrected,first_frames:frames};
  const draft=x=>({status:'ready',issues:[],shots:corrected.map(s=>({
    opening_camera:s.opening_camera,first_frame:frames[s.shot_id],
    shot_spec:x[s.shot_id],transition_to_next:s.transition_to_next
  }))});
  const cast=new Set(req.characters.map(c=>c.id));
  const video=await call(2,videoInput,[],(x,keys=ids)=>checkBatch(2,x,keys,(id,spec)=>{
    const {s}=byId.get(id);
    checkCast(frames[id],spec,msg=>{throw Error(msg)},cast);
    checkMotion(frames[id],spec,req.characters,id);
    const parts=spec.action_sequence;
    requireField(parts.length===s.beats.length,'不能跨镜移动动作');
    parts.forEach((part,i)=>{
      const beat=s.beats[i];
      requireField(part.action_id===beat.action_id,'动作应为 '+beat.action_id);
      verifyPerformance(req.scene_context,part.performance_direction,beat,
        req.action_sequence.slice(0,req.action_sequence.findIndex(a=>a.action_id===beat.action_id)));
      for(const [,ref] of part.performance_direction.matchAll(/\[(D\d+)\]/g))
        requireField(beat.dialogues.some(d=>d.id===ref),'引用了其他台词 '+ref);
      checkPerformance(beat,part.performance_direction,req.characters);
    });
  }));
  const result=assemble(input,video.status==='needs_input'?{...video,shots:[]}:draft(video));
  if(corrections.length)result.visibility_corrections=corrections;
  return result;
}

export async function runSkillStoryboard(source,model,{batchSize=4,onRaw,onRecovery,maxExtraCalls,retryCall}={}){
  const input=await prepareInput(source);
  const recovery=createRecovery({node:'storyboard',scene_id:input.scene_id,maxExtraCalls,onEvent:onRecovery});
  const resolutions=[];
  let attempts=0;
  const counted={strict:model.strict,async complete(args){
    const attempt=++attempts;
    const raw=await model.complete(args);
    await onRaw?.({attempt,stage:args.stage,kind:args.kind,raw});
    return raw;
  }};
  let result=await runStages(input,(stage,data,images,validate)=>
    generateStage({stage,data,images,validate,system:stagePrompt(stage,model.strict),model:counted,batchSize,recovery,resolutions,retryCall}));
  if(resolutions.length && result.status==='ready'){
    let problem=await reviewSpace(input,result,resolutions,counted,recovery);
    if(problem){
      const revision=await reviseSpace(input,result,resolutions,problem,counted,recovery);
      if(revision?.draft){
        const candidate=assemble(input,revision.draft);
        const cast=input.art_input.characters;
        for(const shot of candidate.storyboard.shots){
          checkMotion(shot.first_frame,shot.shot_spec,cast,shot.shot_id);
          for(const beat of shot.shot_spec.action_sequence)checkPerformance(beat,beat.performance_direction,cast);
        }
        problem=await reviewSpace(input,candidate,resolutions,counted,recovery);
        if(!problem)result={...result,...candidate};
      }else if(revision?.problem)problem+='；修订受阻：'+revision.problem;
    }
    if(problem)result=assemble(input,{status:'needs_input',issues:[problem],shots:[]});
  }
  return {...result,attempts,...(recovery.events.length&&{recovery:recovery.events})};
}
