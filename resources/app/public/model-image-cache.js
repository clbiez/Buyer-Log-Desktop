(function(root,factory){
  'use strict';
  if(typeof module==='object'&&module.exports)module.exports={createModelImageCache:factory};
  else root.BLModelImageCache=factory(root);
})(typeof window!=='undefined'?window:globalThis,function createModelImageCache(env,options){
  'use strict';

  options=options||{};

  /* DİSK ÖNBELLEĞİ HESABA AİTTİR. Küçük resimler eskiden origin genelinde tek
     bir CacheStorage'a ('…-v2') yazılıyor ve sunucu yetkisinden ÖNCE
     okunuyordu: aynı cihaz/tarayıcı profilindeki başka bir hesap, hatta
     oturumsuz bir sayfa, özel sahipli bir görselin küçük resmini alabiliyordu.
     Artık her hesap kendi önbelleğini kullanır; kimlik bilinmiyorsa diske ne
     yazılır ne de diskten okunur (yetkinin tek kaynağı sunucudur) ve özel
     (`no-store`) görsellerin küçük resmi diske hiç girmez. Eski ortak
     önbellek içinde kimin görseli olduğu bilinemediği için açılışta silinir. */
  const CACHE_FAMILY='buyer-log-model-thumbnails',CACHE_PREFIX=`${CACHE_FAMILY}-v3:`;
  const LEGACY_CACHE_NAMES=[`${CACHE_FAMILY}-v1`,`${CACHE_FAMILY}-v2`];
  const THUMB_MAX_DIMENSION=Math.min(256,Math.max(32,Number(options.thumbnailMaxDimension)||256));
  const THUMB_MEMORY_LIMIT=Math.max(1,Number(options.thumbnailMemoryLimit)||256);
  const ORIGINAL_MEMORY_LIMIT=Math.max(1,Number(options.originalMemoryLimit)||24);
  const DISK_LIMIT=Math.max(20,Number(options.diskLimit)||600);
  const thumbnailMemory=new Map(),originalMemory=new Map(),thumbnailInFlight=new Map(),originalInFlight=new Map();
  const RequestCtor=env.Request||globalThis.Request,ResponseCtor=env.Response||globalThis.Response;

  const clean=value=>String(value==null?'':value).trim();
  // Kimlik sunucudan gelir (/user-context.js, /api/current-user) ve her
  // kullanımda yeniden okunur: başka sekmedeki hesap değişimi sayfa
  // yenilenmeden de buraya yansır.
  const ownerId=()=>clean(env.BL_USER_CONTEXT&&env.BL_USER_CONTEXT.id);
  const diskCacheName=(owner=ownerId())=>owner?`${CACHE_PREFIX}${encodeURIComponent(owner)}`:'';
  // Registry anahtarları server/lib/parse.js içindeki turknorm ile üretilir.
  // Locale upper-case (özellikle i/İ) kullanmak istemci ile sunucunun farklı
  // anahtar üretmesine yol açar; model görseli diskte olduğu halde görünmez.
  /* 7.0.323: CP açılışında ~200 bin kez çağrılıyordu; her çağrı 7 elemanlı dizi
     ve 7 split/join zinciri üretiyordu (profilde ~180 ms öz CPU). Aynı sonuç tek
     geçişli eşlemeyle üretilir; tekrar eden anahtarlar sınırlı bellekten döner. */
  const FOLD_MAP={'İ':'I','Ş':'S','Ç':'C','Ö':'O','Ü':'U','Ğ':'G'};
  const FOLD_RE=/[İŞÇÖÜĞ]/g;
  const UPPER_MEMO=new Map(),UPPER_MEMO_MAX=50000;
  const upper=value=>{
    const key=clean(value);
    const hit=UPPER_MEMO.get(key);
    if(hit!==undefined)return hit;
    const out=key.toUpperCase().replace(FOLD_RE,ch=>FOLD_MAP[ch]).replace(/\s+/g,' ').trim();
    if(UPPER_MEMO.size>=UPPER_MEMO_MAX)UPPER_MEMO.clear();
    UPPER_MEMO.set(key,out);
    return out;
  };
  const normalizeModelId=value=>{
    let text=clean(value);
    if(/^\d+(?:\.0+)?$/.test(text))text=text.replace(/\.0+$/,'').replace(/^0+(?=\d)/,'');
    return upper(text);
  };
  const normalizeColourCode=value=>upper(value);
  const identity=(modelId,colourCode)=>`${normalizeModelId(modelId)}|${normalizeColourCode(colourCode)}`;
  const canonicalImageKey=(modelId,colourCode,colourName='')=>{
    const plm=normalizeModelId(modelId),colour=normalizeColourCode(colourCode),name=normalizeColourCode(colourName);
    const base=plm&&colour?`plm:${plm}|colour:${colour}`:'';
    return base&&name?`${base}|name:${name}`:base;
  };
  // Bazı view'lar renk adını taşımaz; PLM ingest ise varsa name-specific key
  // yazar. Kod anahtarı yoksa aynı PLM+Renk Kodu altındaki named kayıt TEK
  // bir ref'e çözülüyorsa güvenle kullanılır. Birden çok farklı ref varsa
  // yanlış modele/renge görsel bağlamamak için çözüm yapılmaz.
  const namedColourEntries=(map,modelId,colourCode,index)=>{
    const base=canonicalImageKey(modelId,colourCode);
    if(!base||!map||typeof map!=='object')return [];
    const prefix=`${base}|name:`;
    /* Yayımlanmış kayıt haritası (setRegistryMap/patchRegistryMap) kendi adlı
       indeksini taşır. CP/Orders satır döngüleri aynı haritayı indekssiz
       sorar; tam tarama her eşleşmeyen satırda TÜM anahtarları dolaşıyordu
       (satır × anahtar). PLM görsel senkronundan sonra ana iş parçacığı bu
       yüzden saniyelerce/dakikalarca donuyordu. Yayımlanmamış haritalar
       durumsuz kalır ve yerinde değişiklikleri görmeye devam eder. */
    const named=index||(map===registryMap?registryNamed:null);
    const keys=named?(named.get(base)||[]):Object.keys(map).filter(key=>key.startsWith(prefix));
    return keys.filter(key=>Object.prototype.hasOwnProperty.call(map,key)).map(key=>({key,ref:clean(map[key])}));
  };
  const resolveImageRef=(map,modelId,colourCode,colourName='',index)=>{
    const key=canonicalImageKey(modelId,colourCode,colourName);
    if(key&&map&&Object.prototype.hasOwnProperty.call(map,key))return clean(map[key]);
    const fallback=canonicalImageKey(modelId,colourCode);
    if(fallback&&map&&Object.prototype.hasOwnProperty.call(map,fallback))return clean(map[fallback]);
    const entries=namedColourEntries(map,modelId,colourCode,index);
    if(entries.length){
      const refs=[...new Set(entries.map(item=>item.ref))];
      return refs.length===1?refs[0]:'';
    }
    // PLM ingest explicitly stores code-less models under plm:<id>.
    // Never borrow this key for a row with a colour code.
    const legacy=!normalizeColourCode(colourCode)&&normalizeModelId(modelId)?`plm:${normalizeModelId(modelId)}`:'';
    return legacy&&map&&Object.prototype.hasOwnProperty.call(map,legacy)?clean(map[legacy]):'';
  };
  const hasImageKey=(map,modelId,colourCode,colourName='',index)=>{
    const key=canonicalImageKey(modelId,colourCode,colourName),fallback=canonicalImageKey(modelId,colourCode);
    if(map&&((key&&Object.prototype.hasOwnProperty.call(map,key))||(fallback&&Object.prototype.hasOwnProperty.call(map,fallback))))return true;
    if(namedColourEntries(map,modelId,colourCode,index).length)return true;
    const legacy=!normalizeColourCode(colourCode)&&normalizeModelId(modelId)?`plm:${normalizeModelId(modelId)}`:'';
    return Boolean(legacy&&map&&Object.prototype.hasOwnProperty.call(map,legacy));
  };
  let registryMap={},registryNamed=new Map();
  // Rebuild on every registry publication, including mutations of the same map.
  // Stateless map helpers remain fresh; only this explicitly published registry is indexed.
  const setRegistryMap=map=>{
    registryMap=map&&typeof map==='object'?map:{};registryNamed=new Map();
    for(const key of Object.keys(registryMap)){
      const split=key.indexOf('|name:');if(split<0)continue;
      const base=key.slice(0,split),keys=registryNamed.get(base);
      if(keys)keys.push(key);else registryNamed.set(base,[key]);
    }
    return registryMap;
  };
  /* Artımlı yayın: sessiz görsel tamamlama yalnız değişen birkaç anahtarı
     getirir. Tüm haritayı yeniden indekslemek (on binlerce anahtar) ana iş
     parçacığında gereksiz bir tur olurdu. null = anahtar kaldırıldı. */
  const patchRegistryMap=patch=>{
    let changed=0;
    for(const [key,value] of Object.entries(patch&&typeof patch==='object'?patch:{})){
      // Harita uygulama durumuyla aynı nesne olabilir: değer zaten yazılmış
      // olsa bile adlı-renk indeksi her durumda güncellenir.
      if(value===null||value===undefined)delete registryMap[key];
      else registryMap[key]=String(value);
      changed++;
      const split=key.indexOf('|name:');if(split<0)continue;
      const base=key.slice(0,split),keys=(registryNamed.get(base)||[]).filter(item=>item!==key);
      if(Object.prototype.hasOwnProperty.call(registryMap,key))keys.push(key);
      if(keys.length)registryNamed.set(base,keys);else registryNamed.delete(base);
    }
    return changed;
  };
  /* TEK GÖRSEL = TEK URL. /api/cp-images/:id ve /api/collection-images/:id
     aynı dosyayı sunar; Koleksiyon satırları ayrıca ?v=<updatedAt> taşıyordu.
     Aynı görsel CP, Orders, Koleksiyon ve Quotations'ta farklı URL'lerle
     istendiği için tarayıcı önbelleğinde ayrı girdiler oluşuyor; kayıt
     yayımlanınca CP hücreleri URL değiştirip görselleri ağdan yeniden
     indiriyordu. Görsel içeriği değişen her yazım yeni bir ref (ci_…) üretir,
     aynı bayt aynı ref'i korur: ref'in kendisi sürümdür, ek etiket gerekmez. */
  const MODEL_IMAGE_API='/api/collection-images';
  const MODEL_IMAGE_URL_RE=/^(?:https?:\/\/[^/]+)?\/api\/(?:cp|collection)-images\/([^/?#]+)(?:[?#].*)?$/i;
  const imageUrlForRef=ref=>{const value=clean(ref);return value?`${MODEL_IMAGE_API}/${encodeURIComponent(value)}`:'';};
  // Bilinen görsel API adresini (/api/cp-images, /api/collection-images, ?v=)
  // tek biçime indirir; başka her değer (data:, paylaşılan depo, dış adres)
  // olduğu gibi döner.
  const imageUrl=value=>{
    const text=clean(value);if(!text)return '';
    const match=text.match(MODEL_IMAGE_URL_RE);if(!match)return text;
    let ref=match[1];try{ref=decodeURIComponent(ref);}catch(_){}
    return imageUrlForRef(ref);
  };
  const resolveRegistrySource=(modelId,colourCode,base=MODEL_IMAGE_API,colourName='')=>{
    const ref=resolveImageRef(registryMap,modelId,colourCode,colourName,registryNamed);
    if(!ref)return '';
    return /^\/api\/(?:cp|collection)-images$/i.test(clean(base))?imageUrlForRef(ref):`${base}/${encodeURIComponent(ref)}`;
  };
  const normalizeDetailPlmId=value=>{
    const text=clean(value).replace(/^_+/,'');
    let plmId=normalizeModelId(text);
    if(/^\d{1,3}(?:\.\d{3})+$/.test(plmId))plmId=normalizeModelId(plmId.replace(/\./g,''));
    return /^\d+$/.test(plmId)&&Number.isSafeInteger(Number(plmId))&&Number(plmId)>0?plmId:'';
  };
  const detailKey=(type,...parts)=>JSON.stringify([type,...parts]);
  const detailKeys=(id,colourCode)=>{
    const special=upper(id.specialCode),season=upper(id.season),model=upper(id.modelName||id.styleName);
    return {
      special:special?detailKey('special',special,colourCode):'',
      season:season&&model?detailKey('season',season,model,colourCode):'',
      option:season&&model&&id.allowOptionPrefix?detailKey('season',season,model.replace(/^[^\s,]{1,16},\s*(?=\S)/,''),colourCode):''
    };
  };
  const buildDetailIndex=records=>{
    const matches=new Map(),images=new Map();
    for(const row of records){
      const colourCode=normalizeColourCode(row.colourCode);
      if(!colourCode)continue;
      const plmId=normalizeDetailPlmId(row.plmId),{special,season}=detailKeys(row,colourCode);
      const target=plmId?detailKey('plm',plmId,colourCode):special||season;
      if(!target)continue;
      const identity={plmId,colourCode,target};
      // Aynı tam kimliğin tekrarları güvenli, farklı kimlikler belirsizdir.
      for(const key of [special,season]){
        if(!key)continue;
        if(!matches.has(key))matches.set(key,identity);
        else if(matches.get(key)?.target!==target)matches.set(key,null);
      }
      const url=row.originalImage&&imageUrl(row.originalImage);
      if(url){
        if(!images.has(target))images.set(target,url);
        else if(images.get(target)!==url)images.set(target,'');
      }
    }
    return {matches,images};
  };
  const resolveDetailIdentity=(index,id)=>{
    const colourCode=normalizeColourCode(id?.colourCode);
    if(!colourCode)return null;
    const plmId=normalizeDetailPlmId(id.plmId);
    if(plmId)return {plmId,colourCode,target:detailKey('plm',plmId,colourCode)};
    const {special,season,option}=detailKeys(id,colourCode);
    for(const key of [special,season,option]){
      if(!key)continue;
      const match=index?.matches.get(key);
      if(match!==undefined)return match;
    }
    return null;
  };
  const resolveDetailImage=(index,id)=>{
    const exact=resolveDetailIdentity(index,id);
    if(!exact)return null;
    let source='';
    if(exact.plmId){
      const ref=resolveImageRef(registryMap,exact.plmId,exact.colourCode,id.colour,registryNamed);
      if(ref)source=imageUrlForRef(ref);
      // Kanonik kaydın boş veya belirsiz değeri önceliğini korur.
      if(ref||hasRegistryKey(exact.plmId,exact.colourCode,id.colour))return {...exact,source};
    }
    return {...exact,source:index?.images.get(exact.target)||''};
  };
  const resolveDetailSource=(index,id)=>resolveDetailImage(index,id)?.source||'';
  const hasRegistryKey=(modelId,colourCode,colourName='')=>hasImageKey(registryMap,modelId,colourCode,colourName,registryNamed);
  const sourceHash=value=>{
    const input=clean(value);let hash=2166136261;
    for(let i=0;i<input.length;i++){hash^=input.charCodeAt(i);hash=Math.imul(hash,16777619);}
    return (hash>>>0).toString(36);
  };
  const isSource=value=>Boolean(clean(value))&&!/^data:image\/svg\+xml/i.test(clean(value));
  const touch=(map,key)=>{if(!map.has(key))return undefined;const value=map.get(key);map.delete(key);map.set(key,value);return value;};
  const remember=(map,key,value,limit,onEvict)=>{
    if(map.has(key)){const previous=map.get(key);map.delete(key);if(previous!==value)onEvict?.(previous);}
    map.set(key,value);
    while(map.size>limit){const first=map.keys().next().value,old=map.get(first);map.delete(first);onEvict?.(old);}
    return value;
  };
  const revoke=entry=>{if(entry&&entry.url)try{env.URL?.revokeObjectURL?.(entry.url);}catch(_){}}
  const descriptor=input=>{
    const source=clean(input&&input.source),modelId=clean(input&&input.modelId),colourCode=clean(input&&input.colourCode);
    const modelIdentity=identity(modelId||source,colourCode),version=sourceHash(source);
    return {source,modelId,colourCode,identity:modelIdentity,version,key:`${modelIdentity}\u0000${version}`};
  };
  const cacheRequest=async desc=>{
    if(!RequestCtor)return null;
    const origin=clean(env.location&&env.location.origin)||'http://localhost';
    const crypto=env.crypto||globalThis.crypto;
    const digest=crypto?.subtle?Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(`${THUMB_MAX_DIMENSION}:${desc.source}`))),byte=>byte.toString(16).padStart(2,'0')).join(''):encodeURIComponent(desc.source);
    return new RequestCtor(`${origin}/.buyer-log-cache/model-thumb/${digest}/${desc.version}.webp`,{credentials:'same-origin'});
  };
  const openDisk=async owner=>{const name=diskCacheName(owner);return name&&env.caches&&typeof env.caches.open==='function'?env.caches.open(name):null;};
  // Bu cihazdaki bütün Buyer Log küçük resim önbellekleri (eski ortak adlar dahil).
  const diskCacheNames=async()=>{
    const names=new Set([...LEGACY_CACHE_NAMES,diskCacheName()]);
    try{if(env.caches&&typeof env.caches.keys==='function')for(const name of await env.caches.keys())if(clean(name).startsWith(CACHE_FAMILY))names.add(clean(name));}catch(_){}
    names.delete('');return [...names];
  };
  const isOwnedDiskName=name=>name.startsWith(CACHE_PREFIX);
  // Silme hiçbir veriyi açığa çıkarmaz; kimlikten bağımsız çalışır.
  const legacyDiskPurged=(async()=>{
    if(!env.caches||typeof env.caches.delete!=='function')return;
    for(const name of await diskCacheNames())if(!isOwnedDiskName(name))try{await env.caches.delete(name);}catch(_){}
  })().catch(()=>{});
  const dropMemory=()=>{
    for(const [,entry] of thumbnailMemory)revoke(entry);
    thumbnailMemory.clear();originalMemory.clear();thumbnailInFlight.clear();originalInFlight.clear();
  };
  // Bellekteki küçük resimler onları yükleyen hesaba aittir; hesap değişince bırakılır.
  let memoryOwner=ownerId();
  const currentOwner=()=>{const owner=ownerId();if(owner!==memoryOwner){memoryOwner=owner;dropMemory();}return owner;};
  const cancelled=()=>Object.assign(new Error('Model image state was reset.'),{code:'BL_IMAGE_CANCELLED'});
  const cacheControlAllowsDisk=value=>{
    const directives=clean(value).toLowerCase();
    if(!directives||/(?:^|[\s,])no-(?:store|cache)(?:$|[\s,;=])/.test(directives))return false;
    return /(?:^|[\s,])immutable(?:$|[\s,;])/.test(directives)||/(?:^|[\s,])max-age=0*[1-9]/.test(directives);
  };

  async function browserThumbnailer(blob){
    if(typeof env.createImageBitmap==='function'&&typeof env.OffscreenCanvas==='function'){
      const bitmap=await env.createImageBitmap(blob);
      try{
        const scale=Math.min(1,THUMB_MAX_DIMENSION/Math.max(1,bitmap.width,bitmap.height));
        const width=Math.max(1,Math.round(bitmap.width*scale)),height=Math.max(1,Math.round(bitmap.height*scale));
        const canvas=new env.OffscreenCanvas(width,height),ctx=canvas.getContext('2d',{alpha:false});
        if(!ctx)throw new Error('Thumbnail canvas is unavailable.');
        ctx.fillStyle='#fff';ctx.fillRect(0,0,width,height);ctx.drawImage(bitmap,0,0,width,height);
        return canvas.convertToBlob({type:'image/webp',quality:.85});
      }finally{try{bitmap.close?.();}catch(_){}}
    }
    if(!env.document||!env.Image||!env.URL?.createObjectURL)throw new Error('WEBP thumbnail conversion is unavailable.');
    const inputUrl=env.URL.createObjectURL(blob),image=new env.Image();
    try{
      await new Promise((resolve,reject)=>{image.onload=resolve;image.onerror=()=>reject(new Error('Image could not be decoded.'));image.src=inputUrl;});
      const scale=Math.min(1,THUMB_MAX_DIMENSION/Math.max(1,image.naturalWidth||image.width,image.naturalHeight||image.height));
      const width=Math.max(1,Math.round((image.naturalWidth||image.width)*scale)),height=Math.max(1,Math.round((image.naturalHeight||image.height)*scale));
      const canvas=env.document.createElement('canvas');canvas.width=width;canvas.height=height;
      const ctx=canvas.getContext('2d',{alpha:false});if(!ctx)throw new Error('Thumbnail canvas is unavailable.');
      ctx.fillStyle='#fff';ctx.fillRect(0,0,width,height);ctx.drawImage(image,0,0,width,height);
      return new Promise((resolve,reject)=>canvas.toBlob(out=>out?resolve(out):reject(new Error('WEBP thumbnail encoding failed.')),'image/webp',.85));
    }finally{try{env.URL.revokeObjectURL(inputUrl);}catch(_){}}
  }
  const thumbnailer=typeof options.thumbnailer==='function'?options.thumbnailer:browserThumbnailer;

  async function trimDisk(cache){
    if(!cache||typeof cache.keys!=='function')return;
    const keys=await cache.keys();
    for(let i=0;i<Math.max(0,keys.length-DISK_LIMIT);i++)await cache.delete(keys[i]);
  }
  async function getThumbnail(input){
    const desc=descriptor({...input,source:imageUrl(input&&input.source)});if(!isSource(desc.source))return '';
    const owner=currentOwner();
    const hit=touch(thumbnailMemory,desc.source);if(hit)return hit.url;
    if(thumbnailInFlight.has(desc.source))return thumbnailInFlight.get(desc.source);
    const pending=(async()=>{
      // Sıfırlanan ya da hesabı değişen iş ne belleğe ne diske teslim edilir.
      const stale=()=>thumbnailInFlight.get(desc.source)!==pending||ownerId()!==owner;
      let disk=null,blob=null;const request=owner?await cacheRequest(desc):null;
      try{disk=request?await openDisk(owner):null;const response=disk&&await disk.match(request);if(response)blob=await response.blob();}catch(_){}
      if(!blob){
        const response=await env.fetch(desc.source,{cache:'force-cache',credentials:'same-origin'});
        if(!response?.ok)throw new Error('Image could not be loaded.');
        /* Küçük resim diske yalnız sunucu yanıtı açıkça kalıcı dediğinde
           (`immutable` / `max-age`) yazılır; `no-store`/`no-cache` diyen (özel
           sahipli görsel) ya da hiçbir şey demeyen yanıt yazılmaz. Disk önbelleği
           sayfanın bildiği kimliğe göre ayrılır, yanıtı ise oturum çerezi
           yetkilendirir; başka sekmede hesap değişince ikisi ayrışabilir ve
           çıkıştan sonra da diskte kalan kopya sunucuya sorulmadan okunurdu.
           Bellekteki kopya sayfayla birlikte biter. `data:` kaynağı içeriğin
           kendisidir (anahtar = içerik), sunucu yetkisi taşımaz. */
        const persist=/^data:/i.test(desc.source)||cacheControlAllowsDisk(response.headers?.get?.('cache-control'));
        blob=await thumbnailer(await response.blob());
        if(stale())throw cancelled();
        try{if(persist&&disk&&request&&ResponseCtor){await disk.put(request,new ResponseCtor(blob));await trimDisk(disk);}}catch(_){}
      }
      if(stale()){try{if(disk&&request)await disk.delete(request);}catch(_){}throw cancelled();}
      const url=env.URL.createObjectURL(blob);
      remember(thumbnailMemory,desc.source,{url,source:desc.source,identity:desc.identity},THUMB_MEMORY_LIMIT,revoke);
      return url;
    })().finally(()=>{if(thumbnailInFlight.get(desc.source)===pending)thumbnailInFlight.delete(desc.source);});
    thumbnailInFlight.set(desc.source,pending);return pending;
  }
  const peekThumbnail=source=>{currentOwner();return touch(thumbnailMemory,imageUrl(source))?.url||'';};
  async function preloadOriginal(input){
    const desc=descriptor(input);if(!isSource(desc.source))return '';
    const owner=currentOwner();
    if(touch(originalMemory,desc.key))return desc.source;
    if(originalInFlight.has(desc.key))return originalInFlight.get(desc.key);
    const pending=new Promise((resolve,reject)=>{
      const image=new env.Image();image.decoding='async';
      image.onload=()=>{Promise.resolve(image.decode?.()).catch(()=>{}).finally(()=>{if(ownerId()===owner)remember(originalMemory,desc.key,{image,source:desc.source,identity:desc.identity},ORIGINAL_MEMORY_LIMIT);resolve(desc.source);});};
      image.onerror=()=>reject(new Error('Image could not be loaded.'));
      image.src=desc.source;
    }).finally(()=>originalInFlight.delete(desc.key));
    originalInFlight.set(desc.key,pending);return pending;
  }
  const blobDataUrl=blob=>new Promise((resolve,reject)=>{
    const Reader=env.FileReader||globalThis.FileReader;
    if(typeof Reader!=='function')return reject(new Error('Image reader is unavailable.'));
    const reader=new Reader();
    reader.onload=()=>resolve(clean(reader.result));
    reader.onerror=()=>reject(reader.error||new Error('Image could not be read.'));
    reader.readAsDataURL(blob);
  });
  async function officeCompatibleBlob(blob){
    const mime=clean(blob&&blob.type).split(';')[0].toLowerCase();
    if(mime==='image/jpeg'||mime==='image/png')return blob;
    if(typeof env.createImageBitmap==='function'&&typeof env.OffscreenCanvas==='function'){
      const bitmap=await env.createImageBitmap(blob);
      try{
        const canvas=new env.OffscreenCanvas(Math.max(1,bitmap.width),Math.max(1,bitmap.height)),ctx=canvas.getContext('2d',{alpha:false});
        if(!ctx)throw new Error('Clipboard image canvas is unavailable.');
        ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(bitmap,0,0);
        return canvas.convertToBlob({type:'image/png'});
      }finally{try{bitmap.close?.();}catch(_){}}
    }
    if(!env.document||!env.Image||!env.URL?.createObjectURL)throw new Error('Office-compatible image conversion is unavailable.');
    const inputUrl=env.URL.createObjectURL(blob),image=new env.Image();
    try{
      await new Promise((resolve,reject)=>{image.onload=resolve;image.onerror=()=>reject(new Error('Image could not be decoded.'));image.src=inputUrl;});
      const canvas=env.document.createElement('canvas');canvas.width=Math.max(1,image.naturalWidth||image.width);canvas.height=Math.max(1,image.naturalHeight||image.height);
      const ctx=canvas.getContext('2d',{alpha:false});if(!ctx)throw new Error('Clipboard image canvas is unavailable.');
      ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(image,0,0);
      return new Promise((resolve,reject)=>canvas.toBlob(out=>out?resolve(out):reject(new Error('PNG clipboard encoding failed.')),'image/png'));
    }finally{try{env.URL.revokeObjectURL(inputUrl);}catch(_){}}
  }
  async function getClipboardDataUrl(input){
    const desc=descriptor(input),fallbackSource=clean(input&&input.fallbackSource);
    const sources=[desc.source,fallbackSource].filter((value,index,list)=>isSource(value)&&list.indexOf(value)===index);
    let lastError=null;
    for(const source of sources){
      try{
        if(/^data:image\/(?:jpeg|png);base64,/i.test(source))return source;
        const response=await env.fetch(source,{cache:'force-cache',credentials:'same-origin'});
        if(!response||!response.ok)throw new Error(`Image request failed${response?`: ${response.status}`:''}.`);
        const compatible=await officeCompatibleBlob(await response.blob());
        return await blobDataUrl(compatible);
      }catch(error){lastError=error;}
    }
    if(lastError)throw lastError;
    return '';
  }
  function fromImage(img){return {modelId:img?.dataset?.modelId||img?.dataset?.imageKey||'',colourCode:img?.dataset?.colourCode||'',source:img?.dataset?.src||img?.currentSrc||img?.src||''};}
  async function bind(img){
    if(!img)return '';
    const input=fromImage(img),source=clean(input.source);if(!isSource(source))return '';
    const url=await getThumbnail(input);
    if(img.isConnected!==false&&clean(img.dataset&&img.dataset.src)===source){img.src=url;img.dataset.blImageLoaded='1';img.dataset.blImageFailed='0';}
    return url;
  }
  async function invalidate(input){
    const list=Array.isArray(input)?input:[input],sources=new Set(),identities=new Set();
    for(const item of list){
      if(typeof item==='string'){sources.add(clean(item));sources.add(imageUrl(item));}
      else if(item){const desc=descriptor(item);sources.add(desc.source);sources.add(imageUrl(desc.source));identities.add(desc.identity);}
    }
    for(const source of sources)thumbnailInFlight.delete(source);
    for(const [key,entry] of [...thumbnailMemory])if(sources.has(entry.source)||identities.has(entry.identity)){thumbnailMemory.delete(key);revoke(entry);}
    for(const [key,entry] of [...originalMemory])if(sources.has(entry.source)||identities.has(entry.identity))originalMemory.delete(key);
    // Düşürülen görsel bu cihazdaki başka hesabın diskinden de geri gelmemelidir.
    if(!env.caches||typeof env.caches.open!=='function')return;
    for(const name of await diskCacheNames()){
      if(!isOwnedDiskName(name))continue;
      const cache=await env.caches.open(name);if(!cache||typeof cache.keys!=='function')continue;
      for(const request of await cache.keys()){
        const url=clean(request&&request.url);
        if([...identities].some(value=>url.includes(`/model-thumb/${encodeURIComponent(value)}/`))||[...sources].some(value=>value&&url.endsWith(`/${sourceHash(value)}.webp`)))await cache.delete(request);
      }
    }
  }
  /* v10.90 — TAM SIFIRLAMA. invalidate() belirli kaynak/kimlikleri düşürür;
     "Tüm Görselleri Sil" ise hangi kimliklerin var olduğunu artık bilmediğimiz
     bir durumdur (kayıt zaten boşaltıldı). Bu yüzden bellek haritaları, object
     URL'leri ve Buyer Log'a AİT disk önbellekleri (CacheStorage; bu cihazdaki
     bütün hesaplarınki) bütünüyle bırakılır. Aksi hâlde silinen bir görsel önbellekten geri gelebilir ya da
     aynı model/renk kimliğine yeni yüklenen görsel eski kopyanın altında
     kalabilirdi. */
  async function clearAll(){
    dropMemory();
    registryMap={};registryNamed.clear();
    try{
      if(env.caches&&typeof env.caches.delete==='function'){for(const name of await diskCacheNames())await env.caches.delete(name);}
      else{const cache=await openDisk(ownerId());if(cache&&typeof cache.keys==='function')for(const request of await cache.keys())await cache.delete(request);}
    }catch(_){}
    return true;
  }
  const stats=()=>({thumbnailMemoryEntries:thumbnailMemory.size,originalMemoryEntries:originalMemory.size,thumbnailInFlight:thumbnailInFlight.size,originalInFlight:originalInFlight.size});
  return {buildDetailIndex,resolveDetailIdentity,resolveDetailImage,resolveDetailSource,identity,normalizeModelId,normalizeColourCode,canonicalImageKey,hasImageKey,resolveImageRef,setRegistryMap,patchRegistryMap,hasRegistryKey,resolveRegistrySource,imageUrl,imageUrlForRef,getThumbnail,peekThumbnail,preloadOriginal,getClipboardDataUrl,bind,fromImage,invalidate,clearAll,stats,diskCacheName:()=>diskCacheName(),legacyDiskPurged};
});
