# coding: utf-8
from pathlib import Path
import json,html,os
os.chdir(Path(__file__).parent)
def read(p):return json.loads(Path(p).read_text())
def pretty(x):return '<pre>'+html.escape(json.dumps(x,ensure_ascii=False,indent=2))+'</pre>'
rows=read('metrics.json')['rows']
notes=['首稿把老师的推测写成肯定事实。模拟用户选教室，收敛梗概，去掉重复的保留原文指令。','三位人物身份由空值补为学生，原有机器人仍只被提及。首稿写成大家称赞 Sarah，审阅改为 Oliver 称赞。','二维走廊暂无图集。模拟用户选择 3D 并保留走廊，将“邀请 Chen Jie”改为“可以一起做”。','模型拒绝增加英文收尾。模拟用户去掉首稿自行添加的公益性质和上交要求。','选择 60–90 秒。原文 Like 的大写和 day.But 的紧连标点均保留。','首稿再次出现“老师逐一称赞”。自然语言要求只改梗概，回放确认仅 logline 变化。']
out=['''<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>大纲 V2 · 六篇课文交付包</title><style>
body{max-width:1020px;margin:auto;padding:24px 4%;background:#f4f6f3;color:#193c39;font:16px/1.7 system-ui}small{color:#536960}a,summary{color:#096958}nav{position:sticky;top:0;background:#f4f6f3;padding:12px 0;display:flex;gap:12px;flex-wrap:wrap;border-bottom:1px solid #ccd6d2}section{scroll-margin-top:130px}article,details{padding:14px 20px;background:white;border-radius:10px;margin:10px 0}summary{font-weight:bold;cursor:pointer}pre{font:14px/1.6 monospace;white-space:pre-wrap;overflow-wrap:anywhere}h2{margin:42px 0 0}p{margin:9px 0}button{cursor:pointer;padding:6px 12px;border:1px solid #90a698;background:white;border-radius:5px}strong{color:#975322}</style><small>OUTLINE V2　 /　 2026.12.12　 /　 qwen4-max</small><h1>六篇课文 · 第二轮 · 12 份交付包</h1><p>49 条原文发言全部匹配。19 轮请求中 8 次调用模型，均通过校验。每篇交付剧本包和导演包。输入 18,636 token，输出 10,214 token。</p><p>以下为模拟用户审阅后的最终版本。每篇末尾可展开原文和逐轮记录，对照模型首稿与用户修改。</p><article><b>与第一轮对照</b><p>模型调用 13 → 8　／　输入 21,304 → 18,636　／　输出 8,557 → 10,214</p><p>首轮输出总量 6,017 → 9,317。六篇的首次输入与上轮相同，后续选择不同。网关用量包含模型返回的全部输出 token，无法由此确定实际费用。</p><p>在线峰值 4 路。另用已保存响应在内存并发回放 60 个会话、190 轮，结果与本轮定稿一致。未触发下游模型。</p></article><nav>''']
for r in rows:out.append('<a href="#p{0}">篇 {0}</a>'.format(r['id']))
out.append('''<button onclick="document.querySelectorAll('details.pack').forEach(d=>d.open=true)">展开全部交付包</button><button onclick="document.querySelectorAll('details').forEach(d=>d.open=false)">收起</button></nav>''')
for r,note in zip(rows,notes):
 i=r['id'];p=Path('results')/i
 s=read(p/'session.json');d=s['draft'];t=d['target_duration_range']
 out.append(f'''<section id="p{i}"><h2>{i}　{html.escape(r['title'])}</h2><small>{r['lines']} 条台词　／　{r['calls']} 次模型调用　／　{r['output']} 输出 token</small><article>{html.escape(d['logline'])}<p>{d['locations'][0]['name']}　·　{d['visual_style']['label']}　·　{d['camera_feel']['label']}　·　{t['min_sec']}–{t['max_sec']} 秒</p><p>出镜 {r['visible']} 人　·　仅提及：{html.escape('、'.join(r['mentioned']))}</p><p>输入 {r['input']} token　·　模型请求耗时合计 {r['ms']/1000:.1f} 秒</p><strong>{note}</strong></article>''')
 for key,label in [('script_input','剧本'),('direction_spec','分镜')]:
  if not (p/'packages'/(key+'.json')).exists():continue
  out.append(f'<details class="pack"><summary>{label}　·　{key}.json</summary>'+pretty(read(p/'packages'/(key+'.json')))+'</details>')
 out.append('<details><summary>输入原文与交互记录</summary><pre>'+html.escape(s['source_text'])+'</pre>')
 for j,f in enumerate(sorted(p.glob('[0-9]*.json')),1):
  l=read(f);l['input'].pop('source_text',None)
  if 'raw' in l:l['raw']=json.loads(l['raw'])
  out.append(f'<details><summary>请求 {j}　{html.escape(l.get("stage","校验未通过"))}</summary>'+pretty(l)+'</details>')
 out.append('</details></section>')
Path('report.html').write_text(''.join(out)+'</html>')
