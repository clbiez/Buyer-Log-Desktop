// İşçi faz izi özeti: node trace-summ.js <dir> <sides...>
const fs=require('fs'),dir=process.argv[2],sides=process.argv.slice(3);
const med=a=>{const s=[...a].sort((x,y)=>x-y);return s.length%2?s[(s.length-1)/2]:Math.round((s[s.length/2-1]+s[s.length/2])/2);};
const rows={};const add=(k,side,v)=>{if(v==null)return;((rows[k]=rows[k]||{})[side]=rows[k][side]||[]).push(v);};
for(const side of sides)for(let i=1;fs.existsSync(`${dir}/${side}-${i}.trace`);i++){
  const L=fs.readFileSync(`${dir}/${side}-${i}.trace`,'utf8').trim().split('\n').map(JSON.parse);
  const first=k=>L.find(x=>x.task===k);
  const v=first('backlog-v3-items'),d=first('backlog-delivery-items'),e=first('backlog-export'),g=first('backlog-grouped');
  if(v){add('v3-items build',side,v.buildMs);add('v3-items · kapsam',side,v.ph.scope);add('v3-items · sorgu hazırlığı',side,v.ph.prepare);add('v3-items · şablon satırları',side,v.ph.template);add('v3-items · V3 kayıt kurulumu',side,v.ph.v3Build);add('v3-items · serileştirme+gzip',side,v.compressMs);add('v3-items sonrası işçi heap MiB',side,v.heapMiB);}
  if(d){add('delivery-items build',side,d.buildMs);add('delivery-items · kapsam',side,d.ph.scope||0);add('delivery-items · kayıt kurulumu',side,d.ph.deliveryBuild);add('delivery-items · serileştirme+gzip',side,d.compressMs);add('delivery-items sonrası işçi heap MiB',side,d.heapMiB);}
  if(e){add('export (Global Flow, açılış) build',side,e.buildMs);add('export · şablon satırları',side,e.ph.template);}
  if(g){add('grouped (açılış) build',side,g.buildMs);}
  add('görev sayısı',side,L.length);
}
for(const [k,v] of Object.entries(rows))console.log('| '+k+' | '+sides.map(s=>(v[s]||[]).join(', ')+' | **'+med(v[s]||[0])+'**').join(' | ')+' |');
