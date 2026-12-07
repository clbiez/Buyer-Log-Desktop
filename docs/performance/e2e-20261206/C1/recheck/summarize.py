# C1b özet: üç şüpheli satır + koruma (facets işçi) + tanı (facets başlangıcı, uzun görev, önbellek bayrağı).
#   python3 summarize.py raw [prefix]
import json,sys,glob,statistics as st
D=sys.argv[1]; P=sys.argv[2] if len(sys.argv)>2 else ''
runs={s:[json.load(open(f)) for f in sorted(glob.glob(f'{D}/{P}{s}-*.json'),key=lambda f:int(f.rsplit('-',1)[1][:-5]))] for s in ('main','cand')}
def it(run,label): return next(x for x in run['interactions'] if x.get('label')==label)
def req(x,kind): return next((r for r in x['requests'] if r['url'].endswith(kind)),None)
def tq(x,kind):
  r=req(x,kind); return r and r.get('timing') and r['timing'].get('queryMs')
rowsdef=[
 ('(a) orders:search-1char-warm','yerleşme (ağ) ms',lambda x:x['netSettledMs']),
 ('(a) orders:search-1char-warm','tanı: facets istek başlangıcı ms',lambda x:req(x,'facets')['startMs']),
 ('(a) orders:search-1char-warm','tanı: facets ağ ms',lambda x:req(x,'facets')['netMs']),
 ('(a) orders:search-1char-warm','tanı: uzun görev toplam ms',lambda x:x['longTaskMs']),
 ('(b) cp:search-3char','yerleşme (ağ) ms',lambda x:x['netSettledMs']),
 ('(b) cp:search-3char','facets işçi ms',lambda x:tq(x,'facets')),
 ('(b) cp:search-3char','query işçi ms',lambda x:tq(x,'query')),
 ('(c) cp:search-1char-warm','query işçi ms',lambda x:tq(x,'query')),
 ('(c) cp:search-1char-warm','yerleşme (ağ) ms',lambda x:x['netSettledMs']),
 ('koruma cp:search-1char-cold','facets işçi ms',lambda x:tq(x,'facets')),
 ('koruma cp:search-clear','facets işçi ms',lambda x:tq(x,'facets')),
 ('koruma cp:search-1char-warm','facets işçi ms',lambda x:tq(x,'facets')),
 ('koruma cp:search-clear-2','facets işçi ms',lambda x:tq(x,'facets')),
 ('koruma orders:search-1char-cold','facets işçi ms',lambda x:tq(x,'facets')),
 ('koruma orders:search-3char','facets işçi ms',lambda x:tq(x,'facets')),
 ('koruma orders:search-clear','facets işçi ms',lambda x:tq(x,'facets')),
]
print(f"çift sayısı: main {len(runs['main'])}, aday {len(runs['cand'])}\n")
print('| satır | ölçüt | Main ham | aday ham | Main medyan | aday medyan | Δ | Main aralık | aday aralık | örtüşme |')
print('|---|---|---|---|---|---|---|---|---|---|')
for label,name,fn in rowsdef:
  lab=label.split(' ',1)[1]
  m=[fn(it(r,lab)) for r in runs['main']]; c=[fn(it(r,lab)) for r in runs['cand']]
  if None in m or None in c: print('|',label,'|',name,'| eksik |'); continue
  mm,cm=st.median(m),st.median(c); ov='evet' if max(min(m),min(c))<=min(max(m),max(c)) else 'HAYIR'
  f=lambda a:', '.join(str(round(v)) for v in a)
  print(f"| {label} | {name} | {f(m)} | {f(c)} | {round(mm)} | {round(cm)} | {round((cm-mm)/mm*100) if mm else 0}% | {round(min(m))}–{round(max(m))} | {round(min(c))}–{round(max(c))} | {ov} |")
print()
for s in runs:
  print(s,'orders warm önbellek bayrağı (query,facets):',[tuple((req(it(r,'orders:search-1char-warm'),k).get('timing') or {}).get('cached') for k in ('query','facets')) for r in runs[s]])
  print(s,'RSS/HWM son MiB:',[(r['server'].get('final') or {}).get('hwmMiB') for r in runs[s]])
base=runs['main'][0]['equivalence']
for s in runs:
  for i,r in enumerate(runs[s]):
    e=r['equivalence'];d=[k for k in set(base)|set(e) if base.get(k)!=e.get(k)]
    print(s,i+1,'eşdeğerlik',len(e),'Main-1 farkı',len(d),d[:3], 'hata',len(r.get('errors',[])), 'fatal' if r.get('fatal') else '')
