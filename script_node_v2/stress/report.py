# coding: utf-8
import json,sys,html,statistics,zipfile
from pathlib import Path
root=Path(sys.argv[1])
def read(f):return json.loads(f.read_text())
e=html.escape
titles=['新同学 Oliver','科技艺术节','走廊里的项目分歧','学校项目','课程表与太极','周末活动']
reviews=[
'Oliver 没有出场。Zhang Peng 在名单上写下他的名字，还准备明天向他问好。该写法违反了提示词“只在对白中提及”的限制，但没有引入演员。结尾用到的书包未登记。',
'机器人没有实物出镜，却被纳入道具表，可能触发不必要的资产生成。Sarah 从不接笔到主动写下节目，情绪转折清楚。她此前走到桌边，后文却从座位上站起，落座过程缺失。',
'Chen Jie 没有出场。叙述中写到明天要把项目讲给她听，触发姓名校验。走廊中的同一次谈话拆成两场，第二场仍在原地，可合并。',
'通过。Mike 想划掉一个方案，最后把计划表分成两栏，变化清楚。笔和书包实际被使用但没有登记。儿童中心与公园出现在计划内容中，没有实际转场。',
'通过。课程表串起唱歌和学太极两段互动，所有事件留在客厅。新增的周五同行约定延伸了结尾。时长为模型估计。',
'通过。四人留在教室，不展示提及的体育与乐器实物。老师反复登记、学生最后再抄一遍，事件较重复。“照着过这个周末”把日常习惯变成了固定计划。']
rows=[];articles=[]
for p in sorted(root.glob('[0-9][0-9]')):
 i=p.name;d=read(p/'input.json');m=read(p/'metrics.json')
 names={c['id']:c['name'] for c in d['characters']}
 original=[names[x['speaker']]+': '+x['text'] for x in d['locked_dialogue']]
 raw=(p/'raw.txt').read_text() if (p/'raw.txt').exists() else '{}'
 try:o=json.loads(raw)
 except ValueError:o={}
 scenes=[v for k,v in sorted(o.items()) if k.startswith('scene_')]
 count=added=duration=words=0
 body=''
 for n,v in enumerate(scenes,1):
  duration+=v['estimated_duration_sec']
  body+=f'<h3>场次 {n} · {v["estimated_duration_sec"]} 秒</h3>'
  for line in v['script'].splitlines():
   if not line:continue
   tag='p'
   if count<len(original) and original[count]==line:count+=1;tag='b'
   elif any(line.startswith(name+': ') for name in names.values()):added+=1;tag='em'
   if tag!='p':words+=len(line.split(': ',1)[1].split())
   body+=f'<{tag}>{e(line)}</{tag}>'
 r=d['target_duration_range'];target=str(r['min_sec'])+'–'+str(r['max_sec'])
 status=m.get('error','通过')
 vals=[i+' '+titles[int(i)-1],str(count)+'/'+str(len(original)),added,len(scenes),str(duration)+' / '+target,round(m['ms']/1000,1),m.get('usage',{}).get('input'),m.get('usage',{}).get('output'),status]
 print(*vals,'words',words,'constraints',d['directorial_constraints'])
 rows.append('<tr>'+''.join('<td><a href="#p'+i+'">'+v+'</a></td>' if j==0 else '<td>'+e(str(v))+'</td>' for j,v in enumerate(vals))+'</tr>')
 links=' '.join(f'<a href="{f.relative_to(root)}">{f.name}</a>' for f in [p/'input.json',p/'raw.txt',*sorted(p.glob('result/**/*.json'))] if f.exists())
 articles.append(f'<section id="p{i}"><h2>{vals[0]}</h2><small>{links}</small><p>{e(d["logline"])}</p><p>{e(" / ".join(d["directorial_constraints"]))}</p><strong>{e(status)}</strong><article>审阅意见　{reviews[int(i)-1]}</article>{body}<details><summary>模型原始 JSON</summary><pre>{e(raw)}</pre></details><a href="#top">回到汇总</a></section>')
metrics=[read(f) for f in root.glob('*/metrics.json')]
summary=f'{metrics[0]["model"]} · 并发 3 · 首次交付成功 {sum("error" not in m for m in metrics)}/6 · 整批 {(max(m["ms"]+m["start"] for m in metrics)/1000):.1f} 秒 · 输入 {sum(m.get("usage",{}).get("input",0) for m in metrics)} / 输出 {sum(m.get("usage",{}).get("output",0) for m in metrics)} tokens'
print(summary)
(root/'report.html').write_text('''<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>剧本 V2 压测</title><style>body{max-width:1100px;margin:auto;padding:3%;background:#f5f6f3;color:#193934;font:16px/1.7 system-ui}table{border-collapse:collapse;font-size:14px}td,th{padding:9px;border-bottom:1px solid #ccd6d2;text-align:left}a,b{color:#006654}small a{margin-right:10px}em{color:#a04b0b;font-style:normal}section,table{background:white}section{margin:28px auto;padding:18px 5%;border-radius:12px}pre{white-space:pre-wrap;overflow-wrap:anywhere}b,em{display:block;margin:8px auto}article{background:#f4f6f3;padding:14px;margin:12px 0}strong{color:#903b13}</style>
<h1 id="top">剧本节点 V2 · 六篇课文压测</h1><p>'''+summary+'''</p><article>49 条原文全部逐字保留，新增 9 条。6 篇估时均落在目标区间。前两类问题集中在提及与实际出镜的区分。第 02、04、06 篇都借助填表推动剧情，可增加事件变化。</article>
<p>点击篇名阅读原始生成结果。<b style="display:inline">绿色为按顺序逐字匹配的原文</b>，<em style="display:inline">橙色为其余对白</em>。秒数来自模型估算。未通过校验的篇目保留原始响应，不发布交付包。</p><div style="overflow:auto"><table><tr>'''+''.join('<th>'+x+'</th>' for x in ['篇目','原文','新增','场数','估时 / 目标秒','耗时秒','输入','输出','交付校验'])+'</tr>'+''.join(rows)+'</table></div>'+''.join(articles)+'</html>')
with zipfile.ZipFile(str(root)+'.zip','w',zipfile.ZIP_DEFLATED) as z:
 for f in root.rglob('*'):
  if f.is_file():z.write(f,f.relative_to(root))
