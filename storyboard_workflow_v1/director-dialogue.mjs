import {publicResult} from './director-state.mjs';

// 兼容只有问答记录的早期检查点。当前等待事项和结论也在对话中显示，下一次输入时才写回图。
export function dialogue(state) {
  const messages=state.messages??[
    {role:'user',kind:'goal',text:state.request.goal},
    ...(state.answers??[]).flatMap(({question,answer})=>[
      {role:'assistant',kind:'question',text:question},{role:'user',kind:'answer',text:answer},
    ]),
  ];
  const kind=state.waiting?.kind??(state.status!=='running' && state.status);
  if(!kind)return messages;
  const text=kind==='plan'?state.message:state.waiting?.message??state.message;
  const last=messages.at(-1);
  if(!text || last?.role==='assistant' && last.kind===kind && last.text===text)return messages;
  // 留下旧计划中的实际镜号和场次，方便用户指代。历史参数不能成为执行输入。
  const steps=kind==='plan' && state.plan.map(({tool,purpose,args})=>{
    const {source_text,selected_options,user_text,...target}=args;
    return {tool,purpose,args:target};
  });
  return [...messages,publicResult({role:'assistant',kind,text,...(steps && {steps})})];
}

// 一次反馈只更新需求。撤销全部未使用的授权，保留项目范围、实际调用和累计用量。
export function reviseDirector(state,input) {
  const answer=state.waiting?.kind==='question';
  const job=state.waiting?.kind==='job';
  const mode=input.mode??(state.request.mode==='discuss'?'discuss':'plan');
  return {
    request:{...state.request,mode},revision:input.revision,
    messages:[...dialogue(state),publicResult({role:'user',kind:answer?'answer':'message',text:input.text})],
    answers:answer?[...state.answers,{question:state.waiting.message,answer:input.text}]:state.answers,
    feedback:null,grants:[],observations:[],choice:null,waiting:null,hold:null,error:null,status:'running',
    message:job?'已收到反馈，正在核对原任务':'已收到反馈，正在重新读取项目',
    plan:job?state.plan.slice(0,1):[],preview:job?state.preview:null,
    result:job || state.result?.waiting_for && state.error!=='HUMAN_REVIEW'?state.result:null,
  };
}
