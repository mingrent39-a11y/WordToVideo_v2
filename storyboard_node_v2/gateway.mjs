import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';

// Image IDs stay adjacent to their images even if the atlas changes the order.
export async function buildContent(input,views) {
  const content=[{type:'text',text:JSON.stringify(input)}];
  const hashes=new Set();
  for (const {id,image} of views) {
    const data=await readFile(image);
    const type=data.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))?'png'
      : data[0]===255 && data[1]===216 && data[2]===255?'jpeg'
      : data.toString('ascii',0,4)==='RIFF' && data.toString('ascii',8,12)==='WEBP'?'webp':null;
    if (!type) throw Error(id+' 需要 PNG、JPEG 或 WebP 图片');
    const hash=createHash('sha256').update(data).digest('hex');
    if (hashes.has(hash)) throw Error('四视图图片内容重复 '+id);
    hashes.add(hash);
    content.push({type:'text',text:'reference_view_id = '+id},
      {type:'image_url',image_url:{url:'data:image/'+type+';base64,'+data.toString('base64')}});
  }
  return content;
}

export function createModel(env=process.env,request=fetch) {
  // Keep the V2 credential and its destination together, independent of V1 and keyframes.
  if (env.STORYBOARD_V2_API_URL || env.STORYBOARD_V2_API_KEY || env.STORYBOARD_V2_MODEL) {
    const {STORYBOARD_V2_API_URL,STORYBOARD_V2_API_KEY,STORYBOARD_V2_MODEL}=env;
    if (!STORYBOARD_V2_API_URL || !STORYBOARD_V2_API_KEY || !STORYBOARD_V2_MODEL)
      throw Error('请完整配置 STORYBOARD_V2_API_URL、STORYBOARD_V2_API_KEY、STORYBOARD_V2_MODEL');
    env={...env,STORYBOARD_API_URL:STORYBOARD_V2_API_URL,STORYBOARD_API_KEY:STORYBOARD_V2_API_KEY,STORYBOARD_MODEL:STORYBOARD_V2_MODEL};
  }
  const url=env.STORYBOARD_API_URL??env.WORKFLOW_API_URL;
  const key=env.STORYBOARD_API_KEY??(!env.STORYBOARD_API_URL?env.WORKFLOW_API_KEY:undefined);
  const model=env.STORYBOARD_MODEL??env.WORKFLOW_MODEL;
  if (!key || !model || !URL.canParse(url) || new URL(url).protocol!=='https:')
    throw Error('请配置 STORYBOARD_API_URL（HTTPS）、STORYBOARD_API_KEY 和支持图片的 STORYBOARD_MODEL');
  const format=env.STORYBOARD_V2_RESPONSE_FORMAT||'json_object';
  if(!['json_schema','json_object','text'].includes(format))throw Error('无效 STORYBOARD_V2_RESPONSE_FORMAT');
  return {
    model,strict:format==='json_schema',
    async complete({system,content,previous,feedback,schema}) {
      const messages=[{role:'system',content:system},{role:'user',content}];
      if (feedback) messages.push({role:'assistant',content:previous},
        {role:'user',content:'上次校验失败，请修正并重新提交完整 JSON。校验信息：'+feedback});
      const body={model,messages};
      if(format==='json_schema'){
        if(!schema)throw Error('严格输出需要提供 schema');
        body.response_format={type:format,json_schema:{name:'storyboard',strict:true,schema}};
      }else if(format==='json_object')body.response_format={type:format};
      if (env.STORYBOARD_MAX_TOKENS) body.max_tokens=Number(env.STORYBOARD_MAX_TOKENS);
      const response=await request(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(360000),
        headers:{'content-type':'application/json',authorization:'Bearer '+key},body:JSON.stringify(body)});
      if (!response.ok) throw Error('分镜模型 HTTP '+response.status);
      const choice=(await response.json()).choices?.[0];
      if (['length','max_tokens'].includes(choice?.finish_reason)) throw Error('分镜输出被截断，请调整 token 限制');
      if (typeof choice?.message?.content!=='string') throw Error('缺少分镜模型文本');
      return choice.message.content;
    }
  };
}
