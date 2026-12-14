from pathlib import Path
import html,json,os,zipfile
os.chdir(Path(__file__).parent)
e=html.escape
read=lambda f:json.loads(Path(f).read_text())
m=read('metrics.json')
checks=read('boundary.json')
notes=[
 ('人物未出镜，时间线需确认','Oliver 只作为计划对象，程序的姓名提示可由审阅者排除。结尾说“一下课就带 Oliver 去球场”，前文只说将有新同学，没有交代 Oliver 什么时候到。抛球、接球和搬动桌椅的步骤偏细。'),
 ('署名恢复，需控制表演细节','Binbin 的第 5 句已恢复署名。Sarah 的舞步与机器人节目有了联系，未展示机器人实物。四拍示范、收脚和逐次跟拍可以合成一次排练。单篇生成耗时最长，无法从这一次调用判断原因。'),
 ('没有填表，但仍用物件并排表达和解','动物画与海报纸反复展开、抹平、并排。结尾主要依靠物件位置表示和解，原句之后缺少双方真正合作的结果。第 04 篇也用了相似的表现手法。'),
 ('严格的项目限制被通用规则覆盖','上游规定 John、儿童中心、公园仅在对话中提及。末句“他打算见到 John 就把这个两天的安排告诉他”属于中文叙述。John 没有出镜，但提及位置越界。程序允许未来计划，未按该项目的更严要求拦截。对白最低 44 秒，46 秒估时只留 2 秒给无法同步的剧情。'),
 ('人物状态衔接和揭晓时机','John 进门后只交代把书包放在沙发上，随后直接“从沙发上站了起来”。开场就点明太极，提前透露后文答案。客厅内的活动符合地点限制。'),
 ('邀约时间前后矛盾，新增对白偏多','开头设定为周五最后一节课快下课，后文却称为“课前的邀请”。原文 8 条，新增 5 条，是这轮新增最多的一篇。最后一句叙述重复确认已说清的周六约定。')]
a=['''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>剧本 V2 · 第三轮压测</title>
<style>body{margin:auto;max-width:1120px;padding:3% 4%;font:16px/1.75 system-ui;color:#183832;background:#f5f6f2}a,.original{color:#006450}.original{font-weight:600}.added{color:#a44907}article,section,table{background:white;border-radius:12px}section,article{padding:16px 24px;margin:18px 0}aside{padding:15px;background:#eef5ef;border-left:4px solid #4c8370}nav{position:sticky;top:0;background:#f5f6f2;padding:10px 0;display:flex;gap:12px;flex-wrap:wrap}section{scroll-margin-top:150px}table{width:100%;border-collapse:collapse;text-align:left}td,th{padding:8px;border-bottom:1px solid #d7e1de}small{color:#48645e}h2,h3,p{margin:12px 0}.scroll{overflow:auto}summary{cursor:pointer;color:#165e50}p{white-space:pre-wrap;overflow-wrap:anywhere}.warn{color:#993a13}mark{background:#ffedcc}a{margin-right:6px}</style>
<header id="top"><small>SCRIPT V2　 /　QWEN4-MAX　 /　并发 3</small><h1>第三轮 · 六篇课文压力测试</h1>
<aside>六篇均生成三个交付包。上轮的禁词和漏署名未复发。第 04 篇违反项目专属限制，第 05、06 篇存在衔接问题。程序放行仍需剧情审阅。</aside>
<p>本轮与上轮输入逐篇一致，每篇各调用一次，无重试、无人工修订。下表按模型原始输出统计。<a href="../system.txt">本轮提示词</a><a href="metrics.json">对照数据</a></p>
<div class="scroll"><table><tr><th>轮次</th><th>交付</th><th>含署名原文</th><th>新增</th><th>输入 / 输出 Token</th><th>平均耗时</th><th>整批</th></tr>''']
for n,t in zip(['上轮','本轮'],m['total']):
 a.append(f'<tr><td>{n}</td><td>{t["success"]}/6</td><td>{t["matched"]}/49</td><td>{t["added"]}</td><td>{t["input"]:,} / {t["output"]:,}</td><td>{t["avg"]:.1f}s</td><td>{t["wall"]:.1f}s</td></tr>')
a.append('</table></div></header><nav><a href="#top">汇总</a><a href="#boundary">离线边界测试</a>')
for p in m['pairs']:a.append(f'<a href="#p{p["id"]}">{p["id"]} {p["title"]}</a>')
a.append('''</nav><div class="scroll"><table><tr><th>课文</th><th>原文</th><th>新增</th><th>最低对白秒数</th><th>估时 / 目标秒</th><th>生成耗时</th><th>输出 Token</th></tr>''')
for p in m['pairs']:
 r=p['runs'][1];d=p['input']['target_duration_range']
 a.append(f'<tr><td>{p["title"]}</td><td>{r["matched"]}</td><td>{r["added"]}</td><td>{r["dialogueMinimum"]:g}</td><td>{r["sec"]} / {d["min_sec"]}–{d["max_sec"]}</td><td>{r["ms"]/1000:.1f}s</td><td>{r["usage"]["output"]}</td></tr>')
a.append('''</table></div><p>最低对白秒数沿用 Action V2 的英文每秒 2 词、中文每秒 4 字规则。动作可与对白同时发生，估时差额仅表示剩余的独立时间，不代表成片时长。</p>
<section id="boundary"><h2>离线边界测试 · 16 个构造样例</h2><p>在独立样例末尾逐条加入下列语句。Mike 和 John 可出镜，Oliver、机器人、操场仅可提及。5 条正常对照均通过。11 条违规或应提示的构造输入中，4 条拦截、2 条提示、5 条无提示通过。此处测试校验覆盖面，不是模型实际违规次数。</p>
<div class="scroll"><table><tr><th>检查项</th><th>追加内容</th><th>结果</th></tr>''')
for c in checks:
 cls='warn' if not c['allowed'] and c['status']!='拒绝' else ''
 a.append(f'<tr class="{cls}"><td>{c["label"]}</td><td>{e(c["line"])}</td><td>{c["status"]}</td></tr>')
a.append('</table></div></section><p><span class="original">绿色为逐字匹配的原文</span>　<span class="added">橙色为新增对白</span>　正文为本次真实原稿。</p>')
for p,(headline,note) in zip(m['pairs'],notes):
 i=p['id'];r=p['runs'][1];d='../'+i+'/'
 a.append(f'<section id="p{i}"><h2>{i}　{p["title"]}</h2><aside><b>{headline}</b><br>{note}</aside>')
 if p['input']['directorial_constraints']:a.append('<p>上游限制　'+e(' / '.join(p['input']['directorial_constraints']))+'</p>')
 if r['warnings']:a.append('<details><summary>程序提示</summary>'+e(' '.join(r['warnings']))+'</details>')
 for f,title in [('input.json','大纲输入'),('raw.txt','原始回答'),('result/script.json','剧本母版')]+[('result/delivery_packages/'+k+'_input.json',label) for k,label in [('action','动作'),('art','美术'),('scene','场景')]]:
  assert Path(d+f).exists()
  a.append(f'<a href="{d+f}">{title}</a>')
 for scene in r['paragraphs']:
  for v in scene:a.append(f'<p class="{v["kind"]}">{e(v["text"])}</p>')
 a.append('<details><summary>同题上轮原稿</summary>')
 for scene in p['runs'][0]['paragraphs']:
  for v in scene:a.append(f'<p class="{v["kind"]}">{e(v["text"])}</p>')
 a.append('</details></section>')
Path('index.html').write_text('\n'.join(a)+'</html>')
with zipfile.ZipFile('../../round3.zip','w',zipfile.ZIP_DEFLATED) as z:
 for f in Path('..').rglob('*'):
  if f.is_file() and f.suffix in ['.html','.json','.txt']:z.write(f,f.relative_to('..'))
with zipfile.ZipFile('../../round3.zip') as z:
 assert z.testzip() is None
 print(len(z.namelist()),len(a))
