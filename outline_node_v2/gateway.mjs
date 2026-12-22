// 每次 complete 发起一次 HTTP 请求。地址必须显式配置，无默认外部服务。
export function createModel(env=process.env,request=fetch){
  const key=env.OUTLINE_API_KEY;
  const model=env.OUTLINE_MODEL;
  const url=env.OUTLINE_API_URL;
  if (!key || !model || !url || new URL(url).protocol!=='https:') {
    throw new Error('请配置 OUTLINE_API_KEY、OUTLINE_MODEL 和 HTTPS OUTLINE_API_URL');
  }
  return {
    async complete({system,input}){
      const body={model,messages:[{role:'system',content:system},{role:'user',content:JSON.stringify(input)}]};
      const limit=Number(input.turn_number===1?env.OUTLINE_FIRST_MAX_TOKENS:env.OUTLINE_UPDATE_MAX_TOKENS);
      if(Number.isSafeInteger(limit)&&limit>0) body.max_tokens=limit;
      const response=await request(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(120000),
        headers:{'content-type':'application/json',authorization:'Bearer '+key},body:JSON.stringify(body)});
      if(!response.ok) throw new Error('模型网关 HTTP '+response.status);
      const data=await response.json();
      const choice=data.choices?.[0];
      if(choice?.finish_reason==='length') throw new Error('输出被截断，请检查本轮 token 限制');
      if(typeof choice?.message?.content!=='string') throw new Error('缺少模型文本');
      if(data.usage) this.usage={input:(this.usage?.input??0)+(data.usage.prompt_tokens??0),output:(this.usage?.output??0)+(data.usage.completion_tokens??0)};
      return choice.message.content;
    }
  };
}
