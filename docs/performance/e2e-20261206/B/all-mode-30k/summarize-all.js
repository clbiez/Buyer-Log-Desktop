'use strict';
// Akış B · "Tümü" (sanal pencere) kipi özeti: node summarize-all.js [dizin]
const med=v=>{const s=[...v].sort((a,b)=>a-b);return s.length%2?s[(s.length-1)/2]:Math.round((s[s.length/2-1]+s[s.length/2])/2)};
const dir=require('node:path').resolve(process.argv[2]||__dirname);
const M=[1,2,3,4,5].map(i=>require(dir+'/main-'+i+'.json')),C=[1,2,3,4,5].map(i=>require(dir+'/cand-'+i+'.json'));
console.log('durum',[...M,...C].map(r=>r.status+':'+r.errors.length).join(' '));
const get=(r,re,m)=>r.steps.filter(s=>re.test(s.label)&&typeof s[m]==='number').map(s=>s[m]);
const G=[['Dönüş (Tümü) · CP',/^all-repeat\d+:cp$/],['Dönüş (Tümü) · Siparişler',/^all-repeat\d+:orders$/],['Dönüş · kaydırılmışken (CP+Sip.)',/^all-return-after-scroll:/],
['Kaydırma 5000 px (CP+Sip.)',/:all-scroll-5000px$/],['Kaydırma 50000 px · CP',/^cp:all-scroll-50000px$/],['Kaydırma 200000 px · CP',/^cp:all-scroll-200000px$/],['Kaydırma 50000 px · Siparişler',/^orders:all-scroll-50000px$/],['Kaydırma 200000 px · Siparişler',/^orders:all-scroll-200000px$/],
['Uzak kaydırma toplamı (4 adım)',/:all-scroll-(50000|200000)px$/,'sum'],['Tüm kaydırma toplamı (8 adım)',/:all-scroll-/,'sum'],
['Başa kaydırma (CP+Sip.)',/:all-scroll-top$/],['Sıralama (CP+Sip.)',/:all-sort-header$/],['Arama 3 karakter + temizle (CP+Sip.)',/:all-search-/],['Sayfa boyutu Tümü↔50 (CP+Sip.)',/:all-size-/]];
for(const [t,re,agg] of G){console.log('## '+t);for(const m of ['longTaskTotalMs','longTaskMaxMs','firstFrameMs']){
 const f=r=>agg==='sum'?(m==='longTaskTotalMs'?get(r,re,m).reduce((a,b)=>a+b,0):Math.max(...get(r,re,m))):med(get(r,re,m));
 const a=M.map(f),b=C.map(f);console.log('  '+m.padEnd(16),'main',String(med(a)).padStart(5),JSON.stringify(a),'aday',String(med(b)).padStart(5),JSON.stringify(b),'fark',med(b)-med(a));}}
const labels=M[2].steps.filter(s=>s.hash).map(s=>s.label);let eq=0;
for(const lab of labels){const all=[...M,...C].map(r=>r.steps.find(s=>s.label===lab));if(all.every(s=>s.structHash===all[0].structHash&&s.stateHash===all[0].stateHash))eq++;else console.log('  FARK',lab);}
console.log('eşdeğerlik (etiketle hizalı): adım',labels.length,'· 10 koşunun tümünde yapısal+durum eşit',eq);
const tasks=(runs,re)=>runs.flatMap(r=>r.steps.filter(s=>re.test(s.label)).flatMap(s=>s.longTasks.map(t=>t[1]).filter(d=>d>=120)));
const far=/:all-scroll-(50000|200000)px$/,a=tasks(M,far),b=tasks(C,far),mean=v=>Math.round(v.reduce((x,y)=>x+y,0)/v.length);
console.log('uzak kaydırma boyama görevleri (>=120 ms): main n',a.length,'medyan',med(a),'ort',mean(a),'maks',Math.max(...a),'· aday n',b.length,'medyan',med(b),'ort',mean(b),'maks',Math.max(...b));
