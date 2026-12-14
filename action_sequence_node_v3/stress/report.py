from pathlib import Path
import json,re,sys,html,zipfile
root=Path(sys.argv[1])
def load(p):return json.loads(p.read_text())
def dump(p,x):p.write_text(json.dumps(x,ensure_ascii=False,indent=2)+'\n')
def speech(t):return len(re.findall('[一-鿿]',t))/4+len(re.findall("[a-zA-Z]+(?:['’][a-zA-Z]+)*",t))/2
e=html.escape
names=['澳大利亚新同学','科技艺术节','项目分歧与道歉','学校项目怎么选','最喜欢的星期几','周末活动']
h='''<!doctype html><html lang=zh-CN><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>Action V3 · 六篇英语课文</title><style>body{max-width:1280px;margin:auto;padding:3%;background:#f4f6f3;color:#183c35;font:16px/1.7 system-ui}a,b,summary{color:#076954}table{width:100%;text-align:left;background:white}td,th{padding:8px}section{margin-top:48px}article,aside{background:white;padding:18px;border-radius:12px;white-space:pre-wrap;overflow-wrap:anywhere}aside{align-self:start;position:sticky;top:10px;max-height:86vh;overflow:auto}article{margin-bottom:10px}main{display:grid;grid-template-columns:40% 1fr;gap:18px}em{color:#a12e16}small{color:#526a63}@media(max-width:760px){main{display:block}aside{position:static}body{overflow:auto}}</style><h1>Action V3 · 六篇英语课文</h1><p>按场并发调用，最多 3 路。来源按各篇记录标示，补测数据单独标记。点击篇名查看剧本和动作对照。</p><p>中文每秒 4 字，英文每秒 2 词。余量为时长减口播下限，动作可与台词同步。硬校验覆盖结构、编号顺序、2–15 秒和口播下限，无法自动判断表演节奏。失败项目仅保留诊断材料。</p><table><tr><th>课文<th>来源<th>动作<th>对白<th>预计 → 输出（秒）<th>校验</tr>'''
body='';stats=[]
for i,name in enumerate(names,1):
 d=root/f'{i:02}';pack=load(d/'action_input.json');src=load(d/'source.json');out={};errors=[];n=l=est=dur=0
 body+=f'<section id="c{i}"><h2>{i:02}　{name}</h2>'+e(pack['logline'])+'<p>'+e(src['upstream'].get('error','正式交付包'))+'</p>'
 for k,s in pack.items():
  if k=='logline':continue
  p=lambda ext:d/(k+'.'+ext)
  lines=load(p('lines.json'));lookup={x['id']:x for x in lines};est+=s['estimated_duration_sec'];l+=len(lines)
  m=load(p('metrics.json'));raw=p('raw.txt').read_text() if p('raw.txt').exists() else ''
  issues=[];seq=[];refs=[];rows='';times=[]
  try:
   a=json.loads(raw)
   if not isinstance(a,list) or not a:raise ValueError('非空数组缺失')
   for j,x in enumerate(a,1):
    if not isinstance(x,dict) or set(x)!= {'action','duration_sec'} or type(x['duration_sec'])!=int or not isinstance(x['action'],str) or not x['action'].strip():raise ValueError(f'A{j} 字段无效')
    t=x['duration_sec'];v=x['action'];ids=re.findall(r'\[(D\d+)\]',v);refs+=ids
    ds=[lookup[z] for z in ids];minimum=sum(speech(z['line']) for z in ds)
    if not 2<=t<=15:issues.append(f'A{j} 时长越界')
    if minimum>t:issues.append(f'A{j} 口播至少 {minimum:g}s，给定 {t}s')
    seq.append(dict(action_id=f'action_{j:03}',**x,dialogues=ds));n+=1;dur+=t;times.append([t,minimum])
    rows+=f'<article><b>A{j:02}　{t}s</b>　<small>口播 {minimum:g}s　余量 {t-minimum:g}s</small>\n'+e(v)+''.join('\n<b>'+e(z['id']+' · '+z['speaker'])+'</b>　'+e(z['line']) for z in ds)+'</article>'
   if refs!=list(lookup):issues.append('台词编号遗漏、重复或乱序')
  except Exception as ex:issues.append(str(ex))
  errors+=issues;out[k]={'action_sequence':seq}
  stats.append(dict(case=i,scene=k,official=src['official'],expected=s['estimated_duration_sec'],lines=len(lines),times=times,issues=issues,**m))
  body+=f'<h3>{k}　{m["model"]}　{m["ms"]/1000:.2f}s</h3><em>'+e(' / '.join(issues))+'</em><main><aside>'+e(s['script'])+'</aside><div>'+rows+'</div></main><details><summary>查看模型原始响应</summary><article>'+e(raw)+'</article></details>'
 if not errors:dump(d/'action_output.json',out)
 body+='</section>'
 h+=f'<tr><td><a href="#c{i}">{i:02} {name}</a><td>{"正式" if src["official"] else "补测"}<td>{n}<td>{l}<td>{est} → {dur}<td>'+('未通过' if errors else '通过')+'</tr>'
 print(i,n,l,est,dur,errors)
dump(root/'metrics.json',stats)
(root/'report.html').write_text(h+'</table>'+body+'</html>')
with zipfile.ZipFile(root.with_suffix('.zip'),'w',8) as z:
 for f in root.rglob('*'):
  if f.is_file():z.write(f,f.relative_to(root))
