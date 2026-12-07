'use strict';
// Birleşik uçtan uca özet: 5 dönüşümlü Main/aday çifti, medyan + ham örnekler.
const fs=require('fs'),path=require('path'),dir=process.argv[2]||__dirname;
const load=p=>[1,2,3,4,5].filter(i=>fs.existsSync(path.join(dir,`${p}-${i}.json`))).map(i=>JSON.parse(fs.readFileSync(path.join(dir,`${p}-${i}.json`),'utf8')));
const M=load('main'),C=load('cand');
const med=a=>{const s=a.filter(v=>v!=null&&Number.isFinite(v)).sort((x,y)=>x-y);return s.length?s[Math.floor(s.length/2)]:null;};
const r=v=>v==null?'-':Math.round(v);
const row=(name,m,c)=>{const a=med(m),b=med(c);const d=a&&b!=null?Math.round((b-a)/a*100):null;const overlap=Math.max(...c)>=Math.min(...m)&&Math.max(...m)>=Math.min(...c);
  return `| ${name} | ${r(a)} [${m.map(r).join(', ')}] | ${r(b)} [${c.map(r).join(', ')}] | ${d==null?'-':(d>0?'+':'')+d+'%'} | ${overlap?'örtüşüyor':'AYRIK'} |`;};
const out=[];
out.push('## Sunucu / bellek','| ölçüt | Main medyan [ham] | Aday medyan [ham] | fark | aralık |','|---|---|---|---|---|');
for(const k of ['startMs','refreshColdMs','refreshWarmMs','rssMiB'])out.push(row('server.'+k,M.map(x=>x.server[k]),C.map(x=>x.server[k])));
const heap=x=>typeof x.rendererHeapMiB==='number'?x.rendererHeapMiB:(x.rendererHeapMiB&&(x.rendererHeapMiB.used||x.rendererHeapMiB.afterGc))||null;
out.push(row('rendererHeapMiB',M.map(heap),C.map(heap)));
out.push('','## Açılış');out.push('| ölçüt | Main medyan [ham] | Aday medyan [ham] | fark | aralık |','|---|---|---|---|---|');
for(const phase of ['cold','reload']){const keys=Object.keys(M[0].boot[phase]||{}).filter(k=>typeof M[0].boot[phase][k]==='number');
  for(const k of keys)out.push(row(`boot.${phase}.${k}`,M.map(x=>x.boot[phase][k]),C.map(x=>x.boot[phase][k])));}
const sect=(title,key)=>{out.push('',`## ${title}`);
  for(const metric of ['firstFrameMs','settledMs','longTaskTotalMs','longTaskMaxMs']){out.push('',`### ${metric}`,'| senaryo | Main medyan [ham] | Aday medyan [ham] | fark | aralık |','|---|---|---|---|---|');
    M[0][key].forEach((e,i)=>{const m=M.map(x=>x[key][i]&&x[key][i].label===e.label?x[key][i][metric]:null),c=C.map(x=>x[key][i]&&x[key][i].label===e.label?x[key][i][metric]:null);out.push(row(e.label,m,c));});}};
sect('Modül geçişleri','transitions');sect('Etkileşimler','interactions');
out.push('',`hatalar: main ${M.map(x=>x.errors.length)} aday ${C.map(x=>x.errors.length)} · zaman aşımı (settled): main ${M.map(x=>[...x.transitions,...x.interactions].filter(e=>e.timedOut).length)} aday ${C.map(x=>[...x.transitions,...x.interactions].filter(e=>e.timedOut).length)}`);
console.log(out.join('\n'));
