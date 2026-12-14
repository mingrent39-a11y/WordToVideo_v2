"""Run inside a batch directory, with atlas contact sheets under review/."""
from pathlib import Path
from html import escape as esc
import json,base64
def read(p):return json.loads(Path(p).read_text())
def pretty(x):return esc(json.dumps(x,ensure_ascii=False,indent=2))
def detail(title,txt):return f'<details><summary>{title}</summary><pre>{txt}</pre></details>'
names=['新同学','科技艺术节','走廊谈话','学校项目','客厅里的课程表','周末计划']
titles={'classroom':'教室','school_corridor':'教学楼走廊','living_room':'客厅'}
viewNames={'front':'正面','back':'反面','left':'左侧面','right':'右侧面'}
records=[];fragment=[];shots=total=accepted=lines=seconds=0
notes=read('review/notes.json') if Path('review/notes.json').exists() else {}
for d in sorted(Path('.').glob('0*-scene*')):
 if not (d/'metrics.json').exists():continue
 m=read(d/'metrics.json'); src=read(d/'input.json'); r=d/'result/model_output.json'
 if 'ms' not in m: continue
 raw=read(r) if r.exists() else {'shots':[]}
 story=d/'mock-only/storyboard.json'
 if not story.exists():story=d/'result/storyboard.json'
 checks=read(story)['shots'] if story.exists() else []
 seq=src['action_output'][src['scene_id']]['action_sequence']; amap={a['action_id']:a for a in seq}
 num=int(d.name[:2]);name=d.name[:2]+' '+names[num-1]+(' · 第'+str(int(d.name[-1]))+'场' if num==3 else '')
 place=titles[src['location_id']]
 total+=len(seq);shots+=len(raw['shots']);accepted+=int(raw.get('status')=='ready')
 lines+=sum(len(a['dialogues']) for a in seq);seconds+=sum(a['duration_sec'] for a in seq)
 ts=sum((t.get('tokens') or 0) for t in m['attempts'])
 record=dict(label=d.name,title=name,src=m['official'],actions=len(seq),shots=len(raw['shots']),calls=len(m['attempts']),ms=m['ms'],tokens=ts,
  status=m.get('status','error'),draft=raw.get('status','error'),issues=m.get('issues',[m.get('error')]),cuts=sum(t['transition_to_next']=='cut' for t in raw['shots']),continuous=sum(t['transition_to_next']=='continuous' for t in raw['shots']),verified=False)
 records.append(record)
 if checks:
  flat=[]
  for shot in checks:
   v=shot['shot_spec'];time=0
   for a in v['action_sequence']:
    orig=amap[a['action_id']];flat.append(a['action_id'])
    assert a['dialogues']==orig['dialogues'] and a['action']==orig['action']
    assert a['start_sec']==time
    time+=orig['duration_sec'];assert a['end_sec']==time
   assert time==v['duration_sec'] and 2<=time<=15
  assert flat==list(amap)
  record['verified']=True
 h=[f'<section id="{d.name}"><h2>{name}</h2>',f'<p>{place} · {"正式剧本包" if m["official"] else "重建角色道具表"} · {m["ms"]/1000:.1f} 秒 · {ts:,} tokens</p>']
 h.append('<aside>'+esc(notes.get(d.name,''))+'</aside>')
 h.append('<p>'+esc('，'.join(str(x) for x in record['issues']))+'</p>')
 h.append(detail('导演设定与输入原文',pretty(src)))
 for f in sorted(d.glob('attempt-*.txt')):h.append(detail('模型响应原文 · '+f.name,esc(f.read_text())))
 h.append(detail('请求记录',pretty(m)))
 thumb=Path('review/'+place+'.jpg')
 if thumb.exists():
  data=base64.b64encode(thumb.read_bytes()).decode()
  h.append(f'<figure><img alt="{place}四视图" src="data:image/jpeg;base64,{data}"><figcaption>上排为正面、反面　下排为左侧面、右侧面　·　图集原图缩览，未裁剪</figcaption></figure>')
 alt={'02-scene_001':'normalized-02','03-scene_001':'normalized-03-1'}
 repair=Path('review')/alt[d.name] if d.name in alt else Path('supplement')/d.name/'result'
 if not raw['shots'] and (repair/'model_output.json').exists():
  h.append('<aside style="background:#fff1d9">以下为修复或补测副本。原始自动流程未通过，表中不计入。</aside>')
  raw=read(repair/'model_output.json')
 planfile=d/'plan.json'
 if (repair.parent/'plan.json').exists():planfile=repair.parent/'plan.json'
 for i,t in enumerate(raw['shots'],1):
  c=t['opening_camera'];f=t['first_frame'];s=t['shot_spec'];a=[amap[x['action_id']] for x in s['action_sequence']]
  sec=sum(x['duration_sec'] for x in a);view=viewNames[c['reference_view_id'].split('-')[-1]]
  h.append(f'<article id="{d.name}-{i}"><h3>镜 {i:02}　{view} · {c["shot_size"]} · {sec} 秒 <small>{t["transition_to_next"]}</small></h3>')
  for x in a:
   h.append(f'<p><b>{x["action_id"]}</b>　{esc(x["action"])}</p>')
   for l in x['dialogues']: h.append('<div class="voice">'+esc(l['speaker']+'　'+l['line'])+'</div>')
  for k,v in [('取景',c['composition']['description']),('首帧',f.get('content',f.get('frame_layout'))),('运镜',s['camera_movement']),('表演',' '.join(x['performance_direction'] for x in s['action_sequence']))]:
   h.append(f'<p><b>{k}</b>　{esc(v)}</p>')
  for person in f['characters']:
   h.append('<p><b>'+esc(person['name'])+'　</b>'+esc(person['pose']+' '+person['position'])+'</p>')
  for prop in f['props']: h.append('<p><b>'+esc(prop['item'])+'　</b>'+esc(prop['state'])+'</p>')
  h.append('<p><b>连续性　</b>'+esc(' / '.join(s['continuity_locks']))+'</p>')
  note=notes.get(d.name+'/'+str(i))
  if note:h.append('<aside style="background:#fff1d9">'+esc(note)+'</aside>')
  h.append(detail('分镜规划 · 起点与终点',pretty(read(planfile)['shots'][i-1]))+detail('分镜草稿 JSON',pretty(t))+'</article>')
 fragment.append(''.join(h)+'</section>')
Path('review/summary.json').write_text(json.dumps(records,ensure_ascii=False,indent=2))
header="""<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>分镜 V2 · 六项目实测</title><style>
body{background:#f5f4ef;color:#162d39;margin:3em auto;max-width:940px;padding:0 4%;font:16px/1.75 system-ui}h1,h2,h3{line-height:1.4}h2{margin-top:2em}small,summary,a,b{color:#11685f}a{text-decoration:none}article,aside{background:white;padding:16px 24px;margin:14px 0;border-radius:9px}aside{background:#e0ede6}aside:empty{display:none}summary{cursor:pointer}pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px}figure{margin:24px 0;text-align:center}img{width:100%;max-width:768px}figcaption,.voice{color:#536779;font-size:14px}table{width:100%;text-align:left;border-collapse:collapse;white-space:nowrap}td,th{padding:8px;border-bottom:1px solid #c9d1d0}h3 small{float:right}p{margin:10px 0}.voice{margin-left:20px}section{border-top:1px solid #8a9b9f;margin-top:40px}
</style><body><small>STORYBOARD V2　/　{model_name}</small><h1>三阶段分镜压测 · 六项目</h1>"""
header=header.replace('{model_name}',esc(m['model']))
header+=f'<p>{accepted} / {len(records)} 场获得有效草稿　·　{total} 条动作　·　{lines} 句对白　·　{seconds} 秒素材　·　{shots} 镜</p>'
header+='<aside>'+esc(notes.get('summary',''))+'</aside><p>点击项目名逐镜查看。橙色为审阅批注。阶段编号 0 / 1 / 2 分别为规划、首帧、视频。草稿通过只代表分镜协议校验通过。美术外观缺失时，另用占位外观验证组装，不作为正式交付。</p>'
header+='<p>Claude Fable 5.2 · 3 路并发 · 规划、首帧、视频按场串行。原始 26 次请求，374,994 tokens，490.7 秒。补测另计 2 次、30,205 tokens。首帧仅接收规划起点与机位，视频读取文字首帧。未生成图像或视频。</p><p>对 45 镜逐项核对动作、时长、对白和三份交付包，均与组装母版一致。17 条动作带多句对白，直交 Seedance V1 仍需适配。所有案例缺正式角色外观。下表只统计原始流程。</p>'
header+='<div style="overflow:auto"><table><tr><th>项目</th><th>动作 / 镜头</th><th>请求</th><th>耗时</th><th>草稿</th><th>正式交付</th></tr>'
for r in records:
 header+=f'<tr><td><a href="#{r["label"]}">{r["title"]}</a></td><td>{r["actions"]} / {r["shots"]}</td><td>{r["calls"]}</td><td>{r["ms"]/1000:.1f}s</td><td>{r["draft"]}</td><td>{r["status"]}</td></tr>'
Path('report.html').write_text(header+'</table></div>'+''.join(fragment)+'</body></html>')
print(len(records),accepted,total,shots,seconds,lines,sum(r['tokens'] for r in records))
