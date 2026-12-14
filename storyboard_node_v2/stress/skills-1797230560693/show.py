import glob,json,sys
for f in sorted(glob.glob(sys.argv[1]+'*/plan.json')):
 d=f[:-9]
 def r(p):
  try:return json.load(open(d+p+'.json'))
  except:return {}
 for i,s in enumerate(r('plan')['shots']):
  k=s['shot_id'];a=r('frames').get(k);v=r('video').get(k)
  print(d[:12],i+1,'/'.join(b['action'][:38] for b in s['beats']))
  print(' '.join(c['pose'] for c in a['characters']) if a else s['start_state']['visible'])
  if v:print(' '.join(b['performance_direction'] for b in v['action_sequence']))
