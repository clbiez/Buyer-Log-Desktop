import json,sys,glob,statistics as st
D=sys.argv[1]
runs={'main':[],'cand':[]}
for side in runs:
  for f in sorted(glob.glob(f'{D}/{side}-*.json')): runs[side].append(json.load(open(f)))
labels=[it['label'] for it in runs['main'][0]['interactions'] if 'requests' in it]
def get(run,label):
  for it in run['interactions']:
    if it['label']==label: return it
def wq(it,kind):
  for r in it['requests']:
    if r['url'].endswith(kind) and r.get('timing'): return r['timing'].get('queryMs')
out=[]
print('| senaryo | ölçüt | Main ham | aday ham | Main medyan | aday medyan | Δ |')
print('|---|---|---|---|---|---|---|')
for label in labels:
  for name,fn in [('yerleşme (ağ) ms',lambda it:it['netSettledMs']),('facets işçi ms',lambda it:wq(it,'facets')),('query işçi ms',lambda it:wq(it,'query'))]:
    m=[fn(get(r,label)) for r in runs['main']]; c=[fn(get(r,label)) for r in runs['cand']]
    if None in m or None in c: continue
    mm,cm=st.median(m),st.median(c)
    print(f"| {label} | {name} | {', '.join(str(round(x)) for x in m)} | {', '.join(str(round(x)) for x in c)} | {round(mm)} | {round(cm)} | {round((cm-mm)/mm*100) if mm else 0}% |")
print()
for side in runs:
  print(side,'RSS', [ (r['server'].get('afterInteractions'),r['server'].get('final')) for r in runs[side]])
# equivalence
base=runs['main'][0]['equivalence']
for side in runs:
  for i,r in enumerate(runs[side]):
    e=r['equivalence'];diff=[k for k in set(base)|set(e) if base.get(k)!=e.get(k)]
    print(side,i+1,'equivalence cases',len(e),'diff vs main-1',len(diff),diff[:5])
