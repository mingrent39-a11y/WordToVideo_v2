// Session memory is data. Only trusted phase instructions enter the system message.
const clip=(value,n)=>typeof value==='string' && value.length>n ? value.slice(0,n)+'…' : value;
const recentLimit=8;

export function remember(s,{user_text='',selected={},manual_outline_patch={},remove_ids=[],confirm=false},changes){
  const memory=s.memory??={recent:[],earlier:[]};
  const entry={
    turn:s.turn_number,user_text:clip(user_text,1200),assistant_reply:s.assistant_reply,
    selections:Object.fromEntries(Object.entries(selected).map(([k,v])=>[k,clip(v,60)])),
    edited:Object.keys(manual_outline_patch),removed:remove_ids.slice(0,20),
    changes:changes.slice(0,12).map(({field,before,after})=>({
      field,before:compact(before),after:compact(after)
    })),
    ...(s.proposal?{suggested:{field:s.proposal.field,label:s.proposal.label}}:{}),
    offered:s.option_groups.map(g=>({field:g.field,labels:g.options.map(o=>o.label)})),
    ...(confirm?{finalized:true}:{})
  };
  memory.recent.push(entry);
  if(memory.recent.length>recentLimit){
    const old=memory.recent.shift();
    const archive=memory.archive??=[];
    archive.push(old);
    if(archive.length>120)archive.shift();
    if(old.user_text || old.edited.length || old.removed.length || Object.keys(old.selections).length){
      memory.earlier.push({turn:old.turn,user_text:clip(old.user_text,300),selections:old.selections,
        edited:old.edited,removed:old.removed,changed:old.changes.map(c=>c.field)});
      // Keep the opening brief and the latest decisions.
      if(memory.earlier.length>16)memory.earlier.splice(1,1);
    }
  }
}
function compact(value){
  if(Array.isArray(value))return value.slice(0,3).map(compact);
  if(value && typeof value==='object')return value.name??value.label??value.id??'…';
  return clip(value,120);
}

export function restoreMemory(state,history=[]){
  if(state.memory || !state.turn_number)return state;
  const s={...state,memory:{recent:[],earlier:[],legacy:true}}, users=new Map();
  for(const msg of history){
    if(msg.role==='user')users.set(msg.turn,msg);
    if(msg.role!=='assistant'||msg.turn>state.turn_number)continue;
    const u=users.get(msg.turn);
    remember({...s,turn_number:msg.turn,
      assistant_reply:msg.assistant_reply,option_groups:[]},
      {user_text:u?.user_text,selected:Object.fromEntries((u?.selected_options??[]).map(o=>[o.group_id,{option_id:o.option_id}]))},[]);
  }

  return s;
}

export function buildContext(system,s,payload){
  const phase=!s.turn_number?'初次策划，提取事实并结合用户的开场要求。'
    :payload.confirmed_fields.length?'已应用本轮选择。承接这些决定，只推进剩余问题。'
    :s.stage==='ready_to_confirm'?'审阅中。先回答问题或按要求局部修订，保留其他决定。'
    :'接续对话。先理解本轮是在追问、接受、否决、纠正还是另提需求，再决定是否修改草稿。';
  return {
    system:system+'\n# 当前任务\n'+phase,
    input:structuredClone({...payload,conversation_history:s.memory?.recent??[],
      earlier_decisions:s.memory?.earlier??[],previous_reply:s.assistant_reply,
      pending_proposal:s.proposal??null,field_sources:s.provenance})
  };
}

// Compatibility for sessions where a unique style was offered only in prose.
export function styleOffer(s,registry,missing){
  if(s.option_groups.length || !missing.includes('visual_style') || missing.includes('locations')
    || s.draft.visual_style.style_id || !/(?:是否|请确认(?:是否)?)采用|还需选择画风/.test(s.assistant_reply)
    || /不采用|不建议|放弃|暂不|取消/.test(s.assistant_reply))return;
  const scenes=s.draft.locations.filter(l=>l.visibility==='on_screen');
  const styles=Object.entries(registry.styles).filter(([,v])=>scenes.length && scenes.every(l=>v.scenes.includes(l.type)));
  if(styles.length!==1)return;
  const [style_id,{label}]=styles[0];
  if(s.assistant_reply.includes(label))return {field:'visual_style',label,value:{style_id,label}};
}
