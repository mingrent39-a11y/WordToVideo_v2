import {registry} from './registry.mjs';
import {check,toolRequest} from './contracts.mjs';
import {apply} from './state.mjs';

const subjects={
  visual_style:/画风|风格|水彩|动漫|写实|色调|配色|色彩/,
  camera_feel:/镜头|运镜|平稳|手持|机位/,target_duration_range:/长短|时长|秒|分钟/,
  locations:/地点|场景|走廊|教室|操场|公园/,characters:/角色|人物|造型|服装/,
  pacing:/节奏|快慢/,relationships:/关系|同学|师生/,props:/道具|物件/
};
const topics=q=>Object.keys(subjects).filter(k=>subjects[k].test(q));
function terms(q){
  const words=q.toLowerCase().match(/[a-z0-9_]+|[\u3400-\u9fff]+/g)??[];
  return new Set(words.flatMap(w=>w.length<2||/^[a-z0-9_]/.test(w)?[w]:
    Array.from({length:w.length-1},(_,i)=>w.slice(i,i+2))));
}

// Retrieve prior evidence without injecting the whole transcript into every request.
export function recall(memory,query,records=memory?.archive??[]){
  if(!query.trim())return [];
  const keys=terms(query), fields=topics(query);
  const number=Number(query.match(/第\s*(\d+)\s*轮/)?.[1]);
  return records.map(row=>{
    const text=JSON.stringify(row).toLowerCase();
    let score=number===row.turn?100:0;
    for(const key of keys)if(text.includes(key))score++;
    for(const field of fields)if(text.includes(field)||subjects[field].test(text))score+=3;
    return {row,score};
  }).filter(x=>x.score).sort((a,b)=>b.score-a.score||b.row.turn-a.row.turn)
    .slice(0,4).map(x=>x.row);
}

export function saveNotes(s,notes=[],text){
  for(const note of notes){
    if(!text.includes(note.quote))continue;
    const entries=s.memory.notes??=[];
    const index=entries.findIndex(n=>n.field===note.field && n.topic===note.topic);
    if(index>=0)entries.splice(index,1);
    if(note.kind!=='forget')entries.push({...note,turn:s.turn_number});
    if(entries.length>40)entries.shift();
  }
}

export function compatible(scenes,style){
  const styles=Object.entries(registry.styles).filter(([id,v])=>
    (!style||style===id)&&v.scenes.length && scenes.every(k=>v.scenes.includes(k)));
  return styles.map(([style_id,v])=>({style_id,label:v.label,scenes:v.scenes}));
}
const active=d=>d.locations.filter(l=>l.visibility==='on_screen').map(l=>l.type);
function execute(call,s){
  switch(call.name){
    case 'resources':{
      const scenes=call.scenes??active(s.draft);
      const styles=compatible(scenes,call.style_id);
      return {scenes,styles,alternatives:styles.length?[]:compatible([],call.style_id)};
    }
    case 'recall':
      return recall(s.memory,call.query,[...(s.memory?.archive??[]),...(s.memory?.recent??[]),...(s.memory?.notes??[])]);
    case 'source':
      return s.source_text.split(/\r\n?|\n/).slice(call.line-1,call.line+4)
        .map((text,i)=>({line:call.line+i,text:text.slice(0,600)}));
  }
}

// Only explicit blanket delegation triggers automatic fallbacks. A bare “你定” may refer to one question.
export const allDelegated=/^(?:(?:剩下|其余|其他|后面)(?:的|部分)?|全部|全都|都)[，, ]*(?:都|就)?(?:交给你|你(?:自己|来)?(?:做)?(?:决定|定|安排|选|选择|看着办|做主)|按你的建议来)[。！!]*$/;
export async function consult(model,request,s){
  const input=request.input;
  const scenes=active(s.draft);
  input.agent={
    preferences:s.memory?.notes??[],recalled:recall(s.memory,input.user_text),
    delegate_remaining:allDelegated.test(input.user_text.trim()),
    scene_types:scenes,compatible_styles:scenes.length?compatible(scenes):[],
    tool_results:[],tools_left:2
  };
  for(;;){
    const raw=await model.complete(structuredClone(request));
    const result=typeof raw==='string'?JSON.parse(raw):structuredClone(raw);
    if(!Object.hasOwn(result,'tool_call'))return result;
    check(toolRequest,result);
    const call=result.tool_call;
    if(!input.agent.tools_left)throw Error('查询次数已用完，需要给出本轮答复');
    if(call.name==='recall'&&!call.query || call.name==='source'&&!call.line)throw Error('查询缺少参数');
    input.agent.tool_results.push({call,result:execute(call,s)});
    input.agent.tools_left--;
  }
}

// Only unfilled, reversible production settings are eligible for initiative.
export function advance(s,result,text,missing,answered){
  const delegated=allDelegated.test(text.trim());
  const defaults=result.defaults??{};
  const made=[];
  if(result.intent==='discuss')return made;
  const scenes=active(s.draft);
  const styles=scenes.length&&!missing.includes('locations')?compatible(scenes):[];
  const choose=(field,value,label)=>{
    apply(s,{[field]:value},'proposed');
    made.push({field,label});
  };
  const noPreference=field=>![...(s.memory?.notes??[]),...(result.notes??[])]
    .some(n=>n.field===field||n.field==='general');
  const canInfer=field=>delegated && noPreference(field);
  const limited=topics(text);
  const single=limited.length===1 && /你来选|你决定|你定|交给你|你来定|你来决定/.test(text) && !/剩下|其余|其他/.test(text);
  if(single)for(const field of Object.keys(defaults)){
    if(!limited.includes(field))delete defaults[field];
  }
  const eligible=field=>(!single||limited.includes(field)) && missing.includes(field)
    && !answered.has(field) && !Object.hasOwn(result.updates,field);
  const rejected=(field,label)=>[...(s.memory?.notes??[]),...(result.notes??[])].some(n=>
    n.field===field && n.kind==='rejection' && (n.summary.includes(label)||n.quote.includes(label)));
  if(eligible('visual_style')&&!s.draft.visual_style.style_id&&!s.draft.visual_style.label){
    const autoStyle=canInfer('visual_style') || (result.intent==='advance' && styles.length===1
      && noPreference('visual_style') && !result.proposal);
    const style=defaults.visual_style
      ?styles.find(v=>v.style_id===defaults.visual_style)
      :autoStyle?styles[0]:null;
    if(style&&!rejected('visual_style',style.label)){
      choose('visual_style',{style_id:style.style_id,label:style.label},style.label);
    }
  }
  if(eligible('camera_feel')&&!s.draft.camera_feel.details){
    const camera=defaults.camera_feel??(canInfer('camera_feel')?{label:'平稳自然'}:null);
    if(camera&&!rejected('camera_feel',camera.label))choose('camera_feel',camera,camera.label);
  }
  const range=s.draft.target_duration_range;
  if(eligible('target_duration_range')&&!range.min_sec&&!range.max_sec){
    const words=s.source_text.replace(/^[^:\n：]{1,60}[:：]/gm,'').match(/[a-z]+(?:'[a-z]+)?/gi)?.length??0;
    const min_sec=Math.max(15,Math.ceil(words/10)*5);
    const duration=defaults.target_duration_range??(canInfer('target_duration_range')?{min_sec,max_sec:min_sec+10}:null);
    if(duration)choose('target_duration_range',duration,duration.min_sec+'–'+duration.max_sec+'秒');
  }
  return made;
}
