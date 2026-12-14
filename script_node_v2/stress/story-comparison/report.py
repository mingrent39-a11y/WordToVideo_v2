from pathlib import Path
import json,html,os,zipfile
os.chdir(Path(__file__).parent)
e=html.escape
m=json.loads(Path('metrics.json').read_text())
reviews=[
('名单与问候卡','为新同学留座','两人传球引出球队缺人。得知 Oliver 不会说中文后，Zhang Peng 把足球留在新同学桌上，还打算坐在他身边。这个结尾回应了老师的请求。','末段出现禁词“有人”。审阅版改成 Zhang Peng 本人打算坐在 Oliver 身旁。核对上下文后确认 Oliver 未出镜。'),
('登记节目','把空地让给 Sarah','Binbin 为试跑机器人腾出的地方，后来成了 Sarah 展示舞蹈的空间。材料箱和场地用来表现合作，机器人没有出镜。','第 5 条原句漏掉 Binbin 的署名。程序到下一句才报乱序，Sarah 这句本身没错。审阅版只补署名。'),
('合并两份计划','合作完成作品','John 帮 Mike 修好机器人，两人把动物画和机器人放在一起展示。比把两张计划合并更能表现和解。','动物画与机器人是新增设定。开头卷画、展开、再卷等过程可压缩到剧情级。'),
('把计划表分栏','从不愿离开到主动约定','Mike 从坐着不肯走，到接受建议、约定时间和 Chen Jie 离开。','反复拉动书包拉链仍有填充感。开场已经放学，后面却说放学后再转告 John，时间表达可更清楚。'),
('标注课程表','祖孙互教','祖孙各自展示喜欢的活动，John 从学不会到站稳，结尾约定再展示。台历仍然出现，但没有登记或填表。','爷爷开头还在挑上课日子，后来却说课程固定在周二和周五。台历开场也提前透露了太极课的答案。'),
('记录并抄写周末安排','改约球时间','Zhang Peng 的邀约让课文中的周末安排真正影响决定。三个人根据回答改约周日下午，没展示被限制的体育用品和乐器。','开头拉袖子和结尾收拾课桌还可以缩短。英文原句中的 everyone 保留正确。')]
out=['''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>剧本 V2 | 六篇课文创作对照</title><style>
*{box-sizing:border-box}body{margin:auto;padding:3% 4%;max-width:1500px;font:16px/1.75 system-ui;color:#1a3430;background:#f5f6f3}
a{color:#075c51}nav{display:flex;flex-wrap:wrap;gap:12px;position:sticky;top:0;background:#f5f6f3;padding:12px 0;border-bottom:1px solid #ccc}
nav a{text-decoration:none;font-weight:600}h1,h2,h3,p{margin:.6em 0}small{color:#536761}section{scroll-margin-top:140px;margin:50px auto}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr));gap:14px}article,aside{background:white;padding:16px 22px;border-radius:12px}aside{margin:10px auto;background:#e4eeea}
article+article{border-top:4px solid #267564}.original{color:#076859;font-weight:600}.added{color:#93460c}.unlabelled,em{color:#ae3022;background:#ffe7df;font-style:normal}
table{width:100%;text-align:left;border-collapse:collapse;background:white}td,th{padding:9px 14px;border-bottom:1px solid #deded9}tr:last-child{font-weight:bold}
p{white-space:pre-wrap;overflow-wrap:anywhere}hr{border:none;border-top:1px solid #ddd}summary{cursor:pointer}</style>
<header id="top"><small>SCRIPT NODE V2　 /　QWEN4-MAX　 /　同题对照</small>
<h1>六篇课文，换一种讲法</h1>
<p>旧稿六篇都用到名单、计划书或课程表。新稿六篇都没有靠填写表格或修改计划书推进剧情。第 05 篇仍有台历，第 03 篇的画纸是展示作品。</p>
<aside><b>暂缓独立剧情 Skill</b>　新稿的起因和结尾已有明显变化。代价是平均耗时增加，且两篇首轮未能发布。下一步优先保证署名、人物指代和剧情级颗粒度。</aside>
<div style="overflow:auto"><table><tr><th>课文</th><th>旧稿</th><th>新稿</th><th>原文含署名</th><th>新稿交付</th><th>估时 / 目标秒</th></tr>''']
for p,(before,after,_,_) in zip(m['pairs'],reviews):
 b=p['runs'][1];r=p['input']['target_duration_range']
 status='需修订' if b['error'] else '通过'
 out.append(f'<tr><td><a href="#p{p["id"]}">{p["title"]}</a></td><td>{before}</td><td>{after}</td><td>{b["matched"]}/{len(p["input"]["locked_dialogue"])}</td><td>{status}</td><td>{b["sec"]} / {r["min_sec"]}–{r["max_sec"]}</td></tr>')
out.append('</table></div><h2>同一校验器下的原始结果</h2><table><tr><th>批次</th><th>交付</th><th>原文含署名</th><th>新增台词</th><th>输入 / 输出 Token</th><th>平均耗时</th><th>整批耗时</th></tr>')
for label,r in zip(['旧稿','新稿'],m['total']):
 out.append(f'<tr><td>{label}</td><td>{r["success"]}/6</td><td>{r["matched"]}/49</td><td>{r["added"]}</td><td>{r["input"]:,} / {r["output"]:,}</td><td>{r["avg"]:.1f}s</td><td>{r["wall"]:.1f}s</td></tr>')
out.append('''</table>
<p>六份输入逐份核对一致。两批均并发 3，每篇各生成一次。旧稿当时交付 3/6，按当前规则回放为 6/6。旧稿生成后还改过出镜和道具规则，不能把批次差异全归因于创作示例。秒数为模型估计。</p>
<details><summary>查看测试方法与提示词版本</summary><p>逐行核对说话人、文字与顺序，台词正文在新稿中均可找到。按阅读判断剧情是否依赖填写、登记、修改或合并纸面计划，不按纸质物件数量评分。审阅修订不计入首轮。</p>
<a href="../batch-1797100849832/system.txt">旧稿实测提示词</a> · <a href="before.txt">修改创作规则前</a> · <a href="../batch-1797101867520/system.txt">新稿实测提示词</a> · <a href="final.txt">补充自检后（仅离线验证）</a></details>
</header><nav><a href="#top">汇总</a>''')
for p in m['pairs']:out.append(f'<a href="#p{p["id"]}">{p["id"]} {p["title"]}</a>')
out.append('</nav><p><span class="original">原文台词</span>　<span class="added">新增台词</span>　<em>需修订处</em>　左右均为模型首轮原稿。</p>')
for p,(before,after,analysis,issue) in zip(m['pairs'],reviews):
 i=p['id'];inp=p['input']
 out.append(f'<section id="p{i}"><h2>{i}　{p["title"]}</h2><small>{e(inp["logline"])}</small><aside>{analysis}<br>{issue}</aside>')
 path=Path('reviewed')/i
 if path.exists():
  fix=json.loads((path/'review.json').read_text())
  out.append(f'<p><a href="{path}/result/script.json">查看单独修订的母版</a>　{e(fix["from"].strip())} → {e(fix["to"].strip())}</p>')
 out.append('<div class="grid">')
 for n,r in enumerate(p['runs']):
  out.append(f'<article><h3>{["旧稿","新稿"][n]} · {[before,after][n]}</h3><small>{r["sec"]} 秒　{r["added"]} 句新增　{e("、".join(r["props"]) or "无道具")}　<a href="{r["dir"]}/raw.txt">原始 JSON</a></small>')
  for j,pars in enumerate(r['paragraphs']):
   if len(r['paragraphs'])>1:out.append(f'<hr>第 {j+1} 场')
   for par in pars:
    text=e(par['text'])
    if i=='01' and n==1:text=text.replace('有人','<em>有人</em>')
    out.append(f'<p class="{par["kind"]}">{text}</p>')
  for w in ([r['error']] if r['error'] else r['warnings']):out.append(f'<small>{e(w)}</small>')
  out.append('</article>')
 out.append('</div></section>')
Path('index.html').write_text('\n'.join(out)+'</html>')
with zipfile.ZipFile('delivery.zip','w',zipfile.ZIP_DEFLATED) as z:
 for p in m['pairs']:
  i=p['id'];r=p['runs'][1]
  base=Path('reviewed')/i if r['error'] else Path(r['dir'])
  for f in (base/'result').rglob('*.json'):z.write(f,i+'/'+str(f.relative_to(base/'result')))
  if r['error']:z.write(base/'review.json',i+'/review.json')
