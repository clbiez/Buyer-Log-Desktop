/* Buyer Log — Send to Pricing / Prepare E-Mail attachment planner.
   Pure decision engine (browser + Node). It never touches files; the caller injects
   async size probes and materializes the returned plan.

   Rules (product decision 2026-12-01):
   · One e-mail may carry at most LIMIT_BYTES of Excel + inline table images + model files.
   · The Excel/table thumbnails are degraded first (they are previews); model files keep
     their original bytes as long as possible.
   · Model files are never compressed below the readability floor. When even the floor
     does not fit one e-mail, the files are distributed across numbered drafts instead.
   · A file that does not fit an empty draft even at the floor is never split into binary
     parts: it is left out of every draft and reported (plan.excluded) so the user is warned.
   · Among the plans that need the fewest drafts, the highest quality tier is chosen.

   Ladder evidence (5 LCW tech-pack PDFs, A4 landscape, smallest text 5.6 pt, measured by
   OCR of the measurement tables and visual review):
   · Readability is driven by render scale, much less by JPEG quality. At the same byte
     size, "high scale + lower quality" beats "low scale + high quality".
   · scale 1.5 / q 0.30 ≈ 45 % of the original size still reads every measurement value;
     at scale 1.28 the digits 6/8 start to blur and at 0.95 "46.00" reads as "48.00".
   So the floor is scale 1.5 (≈ 108 DPI). Old tiers went down to scale 0.44 (≈ 7 % size). */
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  if(root)root.BLPricingAttachmentPlanner=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  const LIMIT_BYTES=Math.floor(9.5*1024*1024);
  const MULTIPART_SAFETY_BYTES=24*1024;
  const MIN_DRAFT_CAPACITY_BYTES=64*1024;
  const FLOOR_FIRST_RATIO=0.55;
  // Uniform tiers: index i is applied to every compressible model file of the e-mail.
  // pdf.s = pdf.js render scale (1 = 72 DPI); img.s = share of the original pixel size.
  // PDF tiers share two scales only, so a page is rasterized at most twice and every
  // quality of that scale is encoded from the same canvas. (Scale 2.0 was dropped:
  // for vector tech packs it is always larger than the original file.)
  const MODEL_TIERS=Object.freeze([
    {pdf:{s:1.75,q:0.80},img:{s:1.00,q:0.85}},
    {pdf:{s:1.75,q:0.70},img:{s:1.00,q:0.75}},
    {pdf:{s:1.75,q:0.55},img:{s:1.00,q:0.62}},
    {pdf:{s:1.75,q:0.42},img:{s:0.85,q:0.55}},
    {pdf:{s:1.75,q:0.32},img:{s:0.75,q:0.48}},
    {pdf:{s:1.50,q:0.38},img:{s:0.70,q:0.45}},
    {pdf:{s:1.50,q:0.30},img:{s:0.62,q:0.42}} // readability floor
  ].map(Object.freeze));
  // Images are never reduced below this long side (unless the original is smaller):
  // ≈ the floor PDF page width (842 pt × 1.5).
  const IMAGE_MIN_LONG_SIDE=1300;
  // Body levels: Excel cell images and inline e-mail table images. 0 = original Excel,
  // inline previews 480 px. 800 px is the Excel export "e-mail version" edge
  // (BLExcelExportSize.EMAIL_IMAGE_MAX_EDGE); smaller edges only when the budget needs them.
  const BODY_LEVELS=Object.freeze([
    {excelSide:0,inlineSide:480},
    {excelSide:800,inlineSide:400},
    {excelSide:560,inlineSide:320},
    {excelSide:400,inlineSide:240},
    {excelSide:240,inlineSide:160}
  ].map(Object.freeze));

  function imageScaleFor(tier,width,height){
    const t=MODEL_TIERS[tier];if(!t)return 1;
    const long=Math.max(1,Number(width)||0,Number(height)||0);
    const floor=Math.min(1,IMAGE_MIN_LONG_SIDE/long);
    return Math.min(1,Math.max(t.img.s,floor));
  }
  /* Background pre-render decision (Send to Pricing window open). Returns null when
     reduction is not certain, otherwise the tier whose scale group the planner probes
     first. Reduction is certain only when the model files alone exceed the limit: with
     less, shrinking the Excel/table pictures may already make the originals fit.
     assumedBodyBytes is a guess for the smallest Excel + table (not yet built then). */
  const WARM_ASSUMED_BODY_BYTES=1024*1024;
  function warmTier(modelBytes,assumedBodyBytes,limit){
    const lim=bytes(limit)||LIMIT_BYTES,total=bytes(modelBytes);
    if(total<=lim)return null;
    const room=lim-(assumedBodyBytes==null?WARM_ASSUMED_BODY_BYTES:bytes(assumedBodyBytes));
    return room/total>=FLOOR_FIRST_RATIO?0:MODEL_TIERS.length-1;
  }
  function bytes(value){const n=Number(value);return Number.isFinite(n)&&n>0?Math.ceil(n):0;}
  function memo(fn){const map=new Map();return key=>{if(!map.has(key))map.set(key,Promise.resolve().then(()=>fn(key)));return map.get(key);};}
  // Smallest index in [lo,hi] for which ok(index) is true; ok(hi) must be true.
  async function smallest(lo,hi,ok){
    while(lo<hi){const mid=(lo+hi)>>1;if(await ok(mid))hi=mid;else lo=mid+1;}
    return lo;
  }
  function planError(code,message){const err=new Error(message);err.code=code;return err;}

  // First-fit in the given order keeps files of the same model close together.
  // Items larger than an empty continuation draft are not placed (callers exclude them).
  function pack(items,capFirst,capOther){
    const drafts=[{room:capFirst,items:[]}];
    for(const item of items){
      if(item.bytes>capOther)continue;
      let draft=drafts.find(d=>d.room>=item.bytes);
      if(!draft){draft={room:capOther,items:[]};drafts.push(draft);}
      draft.items.push(item);draft.room-=item.bytes;
    }
    return drafts.map(d=>d.items);
  }

  /* options:
     limit, bodyLevels (count), bodySize(level) → {excel,inline} (bytes, memoized here),
     fixed      [{id,bytes}] lossless files for a single e-mail (e.g. one ZIP),
     fixedMulti [{id,bytes}] | async () => [...] the same files as separate items for
                multipart packing (defaults to fixed),
     files      [{id,origBytes,sizeAt(tier) → bytes|null}] compressible model files.
     Returns {mode:'single'|'multi',bodyLevel,tier,drafts?,excluded?}; tier -1 = original
     files. In multi mode an item may carry its own (lower) tier when the uniform tier would
     not fit an empty draft; excluded lists files that cannot fit even at the floor. */
  async function plan(options={}){
    const limit=bytes(options.limit)||LIMIT_BYTES;
    const levelCount=Math.max(1,Number(options.bodyLevels)||BODY_LEVELS.length);
    const last=levelCount-1,floor=MODEL_TIERS.length-1;
    const body=memo(async level=>{const b=await options.bodySize(level)||{};return {excel:bytes(b.excel),inline:bytes(b.inline)};});
    const files=(options.files||[]).map(f=>({...f,origBytes:bytes(f.origBytes)}));
    const fixed=(options.fixed||[]).map(f=>({...f,bytes:bytes(f.bytes)}));
    const fixedSum=fixed.reduce((s,f)=>s+f.bytes,0);
    // Never inflate: a rendered copy larger than the original keeps the original.
    const sizeOf=memo(async key=>{
      const [index,tier]=key.split(':').map(Number),file=files[index];
      if(tier<0)return file.origBytes;
      const rendered=bytes(await file.sizeAt(tier));
      return rendered&&rendered<file.origBytes?rendered:file.origBytes;
    });
    // All files are probed together; the caller's renderer decides how many run at once.
    const modelSizes=tier=>Promise.all(files.map((f,i)=>sizeOf(i+':'+tier)));
    const fits=async(level,tier)=>{
      const b=await body(level),sizes=await modelSizes(tier);
      return b.excel+b.inline+fixedSum+sizes.reduce((s,n)=>s+n,0)<=limit;
    };
    // 1) Single e-mail: originals with the best body, then thumbnails only, then models.
    if(await fits(0,-1))return {mode:'single',bodyLevel:0,tier:-1};
    if(last>0&&await fits(last,-1))return {mode:'single',bodyLevel:await smallest(1,last,l=>fits(l,-1)),tier:-1};
    // Best tier first: tiers of one PDF scale come from a single rasterization, so walking
    // down is cheap. When the files must shrink below ~55 % (beyond the first scale group),
    // the floor is probed first so an impossible single e-mail fails fast. Only the probe
    // order depends on this; the chosen tier is always the best one that fits.
    if(files.length){
      const b=await body(last),origSum=files.reduce((s,f)=>s+f.origBytes,0);
      const room=limit-b.excel-b.inline-fixedSum;
      const possible=room>0&&(room/Math.max(1,origSum)>=FLOOR_FIRST_RATIO||await fits(last,floor));
      for(let tier=0;possible&&tier<=floor;tier++)if(await fits(last,tier))return {mode:'single',bodyLevel:last,tier};
    }
    // 2) Numbered drafts. The first draft carries the Excel; every draft carries the table.
    const b=await body(last);
    const capFirst=limit-MULTIPART_SAFETY_BYTES-b.excel-b.inline;
    const capOther=limit-MULTIPART_SAFETY_BYTES-b.inline;
    if(capFirst<0||capOther<MIN_DRAFT_CAPACITY_BYTES)throw planError('PRICING_BODY_TOO_LARGE','The Excel and e-mail table do not fit one e-mail even with the smallest images.');
    // fixedMulti may be lazy: per-file GZIP is only worth computing for numbered drafts.
    const rawMulti=typeof options.fixedMulti==='function'?await options.fixedMulti():(options.fixedMulti||options.fixed||[]);
    const fixedMulti=rawMulti.map(f=>({...f,bytes:bytes(f.bytes)}));
    // A file that does not fit an empty draft at the uniform tier steps down on its own
    // (never below the floor); if even the floor does not fit, it is excluded.
    const fileItem=async(f,i,tier)=>{
      for(let t=tier;t<=floor;t=t<0?0:t+1){
        const size=await sizeOf(i+':'+t);
        if(size<=capOther)return {id:f.id,bytes:size,tier:t};
      }
      return {id:f.id,bytes:await sizeOf(i+':'+floor),tier:floor,excluded:true};
    };
    const items=async tier=>{
      await modelSizes(tier);
      const models=await Promise.all(files.map((f,i)=>fileItem(f,i,tier)));
      return [...fixedMulti.map(f=>({id:f.id,bytes:f.bytes,fixed:true,excluded:f.bytes>capOther})),...models];
    };
    const count=memo(async tier=>pack((await items(tier)).filter(x=>!x.excluded),capFirst,capOther).length);
    const fewest=await count(floor);
    const tier=files.length&&(await count(-1))!==fewest?await smallest(0,floor,async t=>(await count(t))===fewest):-1;
    const chosen=await items(tier);
    return {mode:'multi',bodyLevel:last,tier,drafts:pack(chosen.filter(x=>!x.excluded),capFirst,capOther),excluded:chosen.filter(x=>x.excluded).map(x=>({id:x.id,bytes:x.bytes}))};
  }

  return Object.freeze({warmTier,LIMIT_BYTES,MULTIPART_SAFETY_BYTES,MODEL_TIERS,BODY_LEVELS,IMAGE_MIN_LONG_SIDE,imageScaleFor,pack,plan});
});
