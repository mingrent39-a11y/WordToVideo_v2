import {execFileSync} from 'node:child_process';
import {randomInt} from 'node:crypto';
const {WORKFLOW_API_URL:url,WORKFLOW_MODEL:model,WORKFLOW_API_KEY:key}=process.env;
if(url!=='https://newapi.yuaiweiwu.com/v1/chat/completions'||!key||model!=='gpt-6-3-astra')throw Error('配置不匹配');
const x=randomInt(3,62),y=randomInt(3,68),code=randomInt(10000,99999);
const png=execFileSync('python3',['-c',`from PIL import Image,ImageDraw,ImageFont
import sys
im=Image.new('RGB',(1000,600),'white')
d=ImageDraw.Draw(im)
d.rectangle((${x*10},${y*6},${x*10+339},${y*6+173}),fill='#1162dc')
d.text((${x*10+170},${y*6+87}),'${code}',font=ImageFont.truetype('/System/Library/Fonts/Supplemental/Arial.ttf',68),fill='white',anchor='mm')
im.save(sys.stdout.buffer,'PNG')`]);
const box=[10*x,10*y,10*x+340,10*y+290];
console.log({model,code,box});
const content=[{type:'text',text:'读图，只返回 JSON 对象，code 为图中文字，color 为色块颜色中文名，bbox 为整个色块的外接框 [xmin,ymin,xmax,ymax]，横纵分别按整张图片归一化到0至1000。'},{type:'image_url',image_url:{url:'data:image/png;base64,'+png.toString('base64')}}];
const start=Date.now();
try{
const r=await fetch(url,{method:'POST',redirect:'error',headers:{authorization:'Bearer '+key,'content-type':'application/json'},body:JSON.stringify({model,messages:[{role:'user',content}],response_format:{type:'json_object'}}),signal:AbortSignal.timeout(90000)});
console.log(r.status,Date.now()-start);
const j=await r.json();if(!r.ok){console.log(String(j.error?.message).replaceAll(key,'***').slice(0,160));process.exit(1)}
const a=JSON.parse(j.choices[0].message.content);
console.log({reportedModel:j.model,code:Number(a.code),color:String(a.color).slice(0,6),bbox:a.bbox.map(Number),maxError:Math.max(...box.map((n,i)=>Math.abs(n-a.bbox[i]))),tokens:j.usage?.total_tokens})
}catch(e){console.log(e.cause?.code??e.name);process.exitCode=1}
