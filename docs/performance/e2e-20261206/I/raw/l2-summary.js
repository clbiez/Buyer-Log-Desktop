// L2 özet: node summ.js <dir> <sides...>
const fs=require('fs'),dir=process.argv[2],sides=process.argv.slice(3);
const med=a=>{const s=[...a].sort((x,y)=>x-y);return s.length%2?s[(s.length-1)/2]:Math.round((s[s.length/2-1]+s[s.length/2])/2);};
const rows={};const add=(k,side,v)=>{((rows[k]=rows[k]||{})[side]=rows[k][side]||[]).push(v);};
for(const side of sides)for(let i=1;fs.existsSync(`${dir}/${side}-${i}.json`);i++){
  const r=JSON.parse(fs.readFileSync(`${dir}/${side}-${i}.json`));
  const T=l=>r.transitions.find(t=>t.label===l)||{};
  const fb=T('first:backlog'),bl=r.responses.filter(x=>x.phase==='first:backlog'&&/backlog/.test(x.url));
  const v3=bl.filter(x=>/v3/.test(x.url)),dl=bl.filter(x=>/delivery/.test(x.url));
  const f=(t,re,n=0)=>{const m=(t.fetchTop||[]).filter(x=>re.test(x.url));return m[n]?m[n].ms:null;};
  add('first:backlog settled',side,fb.settledMs);add('first:backlog firstFrame',side,fb.firstFrameMs);
  add('first:backlog LT total',side,fb.longTaskTotalMs);add('first:backlog LT max',side,fb.longTaskMaxMs);add('first:backlog fetch count',side,fb.fetchCount);
  add('v3 #1 request ms',side,f(fb,/backlog\/v3/,0));add('v3 #2 request ms',side,f(fb,/backlog\/v3/,1));
  add('delivery request ms (slow)',side,f(fb,/delivery/,0));add('delivery request ms (fast)',side,f(fb,/delivery/,1));
  add('v3 #1 itemsMs',side,v3[0]?.timing?.itemsMs);add('v3 #1 decodeMs',side,Math.round(v3[0]?.timing?.decodeMs));add('v3 #1 computeMs',side,Math.round(v3[0]?.timing?.computeMs));add('v3 #2 computeMs',side,Math.round(v3[1]?.timing?.computeMs));
  add('delivery #1 itemsMs',side,dl[0]?.timing?.itemsMs);add('delivery #1 decode+compute',side,Math.round(dl[0]?.timing?.totalMs));add('delivery #2 computeMs',side,Math.round(dl[1]?.timing?.computeMs));
  add('hash v3#1',side,v3[0]?.hash);add('hash v3#2',side,v3[1]?.hash);add('hash delivery#1',side,dl[0]?.hash);add('hash delivery#2',side,dl[1]?.hash);
  for(const l of ['repeat:backlog','first:overview','repeat:overview','first:cp','first:orders','first:koleksiyon','repeat:koleksiyon'])add(l+' settled',side,T(l).settledMs);
  add('boot open',side,r.boot.openMs);add('refresh cold',side,r.server.refreshColdMs);
  for(const k of ['peak','first:backlog','first:lfl','first:overview','repeat:backlog','end'])add('RSS '+k+' MiB',side,r.rss[k]);
  add('errors',side,r.errors.length);add('status',side,r.status);
}
for(const [k,v] of Object.entries(rows)){const num=sides.every(s=>(v[s]||[]).every(x=>typeof x==='number'));
  console.log('| '+k+' | '+sides.map(s=>(v[s]||[]).join(', ')+(num?' | **'+med(v[s])+'**':' |')).join(' | ')+(num&&sides.length===2?' | '+(med(v[sides[1]])-med(v[sides[0]])):'')+' |');}
