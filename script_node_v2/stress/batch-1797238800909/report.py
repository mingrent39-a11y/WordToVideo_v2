import json,html
rows=json.load(open('audit.json'))
esc=html.escape
s='''<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>剧本 V2 · 人物设定压测</title><style>body{max-width:960px;margin:auto;padding:4vw;font:16px/1.75 system-ui;color:#193441;background:#f4f6f6}article,header{background:white;padding:3%;margin-bottom:22px;border-radius:16px}header{background:#123d45;color:white}b,summary{color:#007562}summary{cursor:pointer}h2{margin:0}small{color:#536473}section{border-top:1px solid #dae2df;padding:12px 0}aside{background:#fff1d8;padding:12px}pre{white-space:pre-wrap;font:inherit}a{color:#a2efdf;margin-right:12px}</style><header>2026.12.14　/　SCRIPT V2　/　gpt-6-3-astra<h1>6 份剧本 · 17 条人物设定</h1>首轮交付 5 / 6　　人物字段完整 17 / 17　　三路并发 74.7 秒<p>沿用上一轮六份大纲。第 01 份为独立规则复测，未计入首轮成功数。美术规划请求已离线核对，未调用生图。上轮模型为 qwen4-max。</p>'''
titles=['新同学 Oliver','科技艺术节','走廊里的道歉','学校项目分歧','爷孙聊课程','周末安排']
s+=''.join(f'<a href="#a{i}">{t}</a>' for i,t in enumerate(titles))+'</header>'
s+='<article><h2>审阅结论</h2>三项字段中，46 项由模型补写，5 项沿用上游性别。49 条原文台词经校验保留，含 01 复测。各剧预估时长均在目标区间。<p>同名角色跨剧不固定。Miss White 在 01、03、06 中分别为 29、32、30 岁。若属于同一系列，建议由大纲统一提供人物设定。第 06 份同时出现 female 和女，源于上游取值。</p>05 耗时最长，网关报告输入 59,679、输出 8,103 tokens，明显高于其他五份。原始文件长度相近，原因未确认。</article>'
for i,r in enumerate(rows):
 t=r['target']
 s+=f"""<article id="a{i}"><h2>{r['id']}　{titles[i]}</h2><small>{'首次拦截 · 独立复测通过' if i==0 else '首次通过'}　|　请求 {r['ms']/1000:.1f} 秒　|　剧本预估 {r['seconds']} 秒（目标 {t['min_sec']}–{t['max_sec']} 秒）　|　原文 {r['locked']} 条</small><p>{esc(r['logline'])}</p>"""
 if i==0:s+='<aside>'+esc(r['error'])+'<br>仅在复测进程识别“盼着”为意愿，原始回答保持不变。另行加入 Oliver 走进教室的反例仍被拦截。正式代码未修改。</aside>'
 if i==1:s+='<aside>道具提示经复核为机械舞比喻，未展示机器人实物。</aside>'
 for c in r['people']:
  prior='、'.join(f'{k} = {v}' for k,v in c['prior'].items()) or '三项均为空'
  s+=f"""<section><b>{esc(c['name'])}　{esc(c['gender'])} · {c['age']} 岁</b>　<small>上游 {esc(prior)}</small><br>{esc(c['appearance'])}</section>"""
 s+='<details><summary>展开分场剧本</summary><pre>'+esc('\n\n'.join(r['scenes']))+'</pre></details></article>'
open('index.html','w').write(s+'</html>')
