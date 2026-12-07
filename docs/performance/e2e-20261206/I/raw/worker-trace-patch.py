import sys
p=sys.argv[1]+'/server/workers/compute-worker.js'
s=open(p).read()
if '__blPh' in s: sys.exit(0)
old="const gzip=promisify(zlib.gzip),MiB=1024*1024;"
new=old+"""
if(process.env.BL_TRACE_FILE){const P=require('../lib/parse'),I=require('../lib/read-model/backlog-v3-items'),ph={};globalThis.__blPh=ph;
  const w=(o,n,l)=>{const f=o[n];o[n]=function(){const s=performance.now();try{return f.apply(this,arguments);}finally{ph[l]=(ph[l]||0)+performance.now()-s;}};};
  w(P,'applyDateOverrides','scope');w(P,'backlogCustomDimensionContext','custom');w(P,'prepareBacklogQuery','prepare');w(P,'buildBacklogTemplateRows','template');w(I,'build','v3Build');w(I,'buildDelivery','deliveryBuild');}"""
assert s.count(old)==1; s=s.replace(old,new)
old="    if(task.startsWith('backlog-'))return compress(tasks.buildBacklog(task.slice(8),source,params),'api',transfer);"
new="""    if(process.env.BL_TRACE_FILE&&task.startsWith('backlog-')){const ph=globalThis.__blPh;for(const k in ph)delete ph[k];
      const s=performance.now(),value=tasks.buildBacklog(task.slice(8),source,params),b=performance.now(),out=await compress(value,'api',transfer),m=process.memoryUsage();
      fs.appendFileSync(process.env.BL_TRACE_FILE,JSON.stringify({task,threadId,at:Date.now(),buildMs:Math.round(b-s),compressMs:Math.round(performance.now()-b),ph:Object.fromEntries(Object.entries(ph).map(([k,v])=>[k,Math.round(v)])),heapMiB:Math.round(m.heapUsed/1048576)})+'\\n');return out;}
"""+old
assert s.count(old)==1; s=s.replace(old,new)
open(p,'w').write(s)
