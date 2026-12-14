from pathlib import Path
import json,html,os
os.chdir(Path(__file__).parent)
def read(p):return json.loads(Path(p).read_text())
def pretty(x):return '<pre>'+html.escape(json.dumps(x,ensure_ascii=False,indent=2))+'</pre>'
rows=read('metrics.json')['rows']
notes=['修正画风 ID、人物关系和足球能力表述，移除重复的台词约束。','自由输入补角色时整轮被拒，改用结构化编辑后继续选镜头和时长。','首稿二维画风在图集库中不可用，模拟用户改选 3D，并修正走廊类型和出镜限制。','尝试要求新增英文收尾，模型拒绝。保留这一版原始结果，排除项未单列。','选择首个时长选项，并去除没有明示的学段。','修正老师逐一称赞的概括，保留只在教室出镜的要求。']
out=['''<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>大纲 V2 · 六篇课文交付包</title><style>
body{max-width:1020px;margin:auto;padding:24px 4%;background:#f4f6f3;color:#193c39;font:16px/1.7 system-ui}small{color:#536960}a,summary{color:#096958}nav{position:sticky;top:0;background:#f4f6f3;padding:12px 0;display:flex;gap:12px;flex-wrap:wrap;border-bottom:1px solid #ccd6d2}section{scroll-margin-top:130px}article,details{padding:14px 20px;background:white;border-radius:10px;margin:10px 0}summary{font-weight:bold;cursor:pointer}pre{font:14px/1.6 monospace;white-space:pre-wrap;overflow-wrap:anywhere}h2{margin:42px 0 0}p{margin:9px 0}button{cursor:pointer;padding:6px 12px;border:1px solid #90a698;background:white;border-radius:5px}strong{color:#975322}</style><small>OUTLINE V2　 /　 2026.12.12　 /　 qwen4-max</small><h1>六篇课文 · 24 份交付包</h1><p>49 条原文发言全部匹配。13 次模型请求中 1 次遭校验拒收，修订后六篇均定稿。输入 21,304 token，输出 8,557 token。</p><p>以下为模拟用户审阅后的最终版本。每篇末尾可展开原文和逐轮记录，对照模型首稿与用户修改。</p><nav>''']
for r in rows:out.append('<a href="#p{0}">篇 {0}</a>'.format(r['id']))
out.append('''<button onclick="document.querySelectorAll('details.pack').forEach(d=>d.open=true)">展开全部交付包</button><button onclick="document.querySelectorAll('details').forEach(d=>d.open=false)">收起</button></nav>''')
for r,note in zip(rows,notes):
 i=r['id'];p=Path('results')/i
 s=read(p/'session.json');d=s['draft'];t=d['target_duration_range']
 out.append(f'''<section id="p{i}"><h2>{i}　{html.escape(r['title'])}</h2><small>{r['lines']} 条台词　／　{r['calls']} 次模型调用　／　{r['output']} 输出 token</small><article>{html.escape(d['logline'])}<p>{d['locations'][0]['name']}　·　{d['visual_style']['label']}　·　{d['camera_feel']['label']}　·　{t['min_sec']}–{t['max_sec']} 秒</p><strong>{note}</strong></article>''')
 for key,label in [('script_input','剧本'),('art_input','美术资产'),('scene_atlas_input','场景图集'),('direction_spec','分镜')]:
  if not (p/'packages'/(key+'.json')).exists():continue
  out.append(f'<details class="pack"><summary>{label}　·　{key}.json</summary>'+pretty(read(p/'packages'/(key+'.json')))+'</details>')
 out.append('<details><summary>输入原文与交互记录</summary><pre>'+html.escape(s['source_text'])+'</pre>')
 for j,f in enumerate(sorted(p.glob('[0-9]*.json')),1):
  l=read(f);l['input'].pop('source_text',None)
  if 'raw' in l:l['raw']=json.loads(l['raw'])
  out.append(f'<details><summary>请求 {j}　{html.escape(l.get("stage","校验未通过"))}</summary>'+pretty(l)+'</details>')
 out.append('</details></section>')
Path('report.html').write_text(''.join(out)+'</html>')
