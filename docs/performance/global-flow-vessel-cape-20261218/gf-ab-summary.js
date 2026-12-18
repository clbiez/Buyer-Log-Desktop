const lines=require('fs').readFileSync(process.argv[2],'utf8').trim().split('\n').map(JSON.parse);
const stages=['parseIas','backlogExport','serverPayload','hydrate','buildFlowModel','total'];
const med=a=>{const s=[...a].sort((x,y)=>x-y),n=s.length;return n%2?s[(n-1)/2]:(s[n/2-1]+s[n/2])/2;};
console.log('fixture',[...new Set(lines.map(l=>l.fixtureHash))].join(','),'rows',lines[0].rows,'node',lines[0].node);
const groups={main:l=>l.label.startsWith('main'),cand:l=>l.label.startsWith('cand'),aa:l=>l.label.startsWith('aa')};
for(const phase of ['cold','warm']){
  console.log('== '+phase+(phase==='cold'?' (iter 1)':' (iter 2-3, all samples)'));
  for(const st of stages){
    const vals=f=>lines.filter(f).flatMap(l=>phase==='cold'?[l.iterations[0][st]]:[l.iterations[1][st],l.iterations[2][st]]);
    const m=vals(groups.main),c=vals(groups.cand),a=vals(groups.aa);
    console.log(st.padEnd(15),'main',m.map(v=>v.toFixed(0)).join('/').padEnd(30),'med',med(m).toFixed(0).padStart(5),'| cand',c.map(v=>v.toFixed(0)).join('/').padEnd(30),'med',med(c).toFixed(0).padStart(5),'Δ',((med(c)/med(m)-1)*100).toFixed(1).padStart(6)+'%','| A/A',a.map(v=>v.toFixed(0)).join('/'));
  }
}
for(const l of lines){const x=l.iterations[0];console.log(l.label.padEnd(8),'records',x.records,'vehicles',x.vehicles,'edges',x.edges,'cape',x.capeVehicles,'wireBytes',x.wireBytes,'rssMB',l.rssMB);}
