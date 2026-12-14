/* Buyer Log — Hedef markup'a göre azami FOB motoru (saf; tarayıcı + Node).

   Soru: "Bu modele hedef satış fiyatı (PSF) ve hedef markup ile en fazla kaç
   FOB verebilirim; gelen teklifler bu sınırın neresinde?"

   Formül TEK yerdedir (compute) ve her parametre açık girdidir; saat, dil,
   ayar ya da DOM okunmaz:
     PSF ─(KDV dahilse ÷(1+KDV))→ KDV hariç PSF
         ─(÷ markup)→ izin verilen maliyet (TRY)
         ─(÷ kur)→ USD
         ─(markup landed tabanındaysa ÷ landed çarpanı)→ nihai FOB (royalty+hologram dahil)
         ─(lisanslıysa business-rules.calculateSuppFobWithRule)→ tedarikçi (Supp.) FOB sınırı
   Teklifler Supp. FOB tabanındadır (Koleksiyon landed hesabı da Supp. FOB'u
   ÷(1−royalty)+hologram ile nihai FOB'a çevirir); kıyas bu yüzden aynı tabanda,
   tedarikçi FOB'unda yapılır. Royalty tersine çevirme kuralı kopyalanmaz.

   Ürün kararı bekleyen seçimler "Varsayım" olarak DEFAULTS'tadır ve plan
   (talep düzeyi) içinde açıkça değiştirilebilir. Eksik kaynak 0 sayılmaz:
   sonuç ok:false + missing listesiyle döner (ilke 02). */
(function(root,factory){
  const api=factory(typeof module==='object'&&module.exports?require('./business-rules'):root.BLBusinessRules);
  if(typeof module==='object'&&module.exports)module.exports=api;
  if(root)root.BLMaxFobEngine=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(rules){
  'use strict';

  /* Varsayımlar (ürün kararı bekliyor; arayüzde "Varsayım" olarak görünür):
     · vatPct 10: Türkiye'de hazır giyim KDV oranı varsayımı.
     · psfIncludesVat true: etiket fiyatı (PSF) KDV dahil girilir.
     · markupBasis 'landed': markup = KDV hariç PSF ÷ landed maliyet (TRY).
       'fob' seçilirse markup = KDV hariç PSF ÷ nihai FOB (landed çarpanı yok). */
  const DEFAULTS=Object.freeze({vatPct:10,psfIncludesVat:true,markupBasis:'landed'});
  const LIMITS=Object.freeze({psfMax:10000000,markupMin:1,markupMax:50,vatMax:100,maxModels:5000});
  // Kuruş toleransı: sınır 2 hanelidir; yuvarlama farkı "aşım" üretmez.
  const AT_TOLERANCE=0.005;

  const clean=value=>String(value==null?'':value).trim();
  function num(value){
    if(value==null||value===''||typeof value==='boolean')return null;
    if(typeof value==='number')return Number.isFinite(value)?value:null;
    let text=clean(value).replace(/\s+/g,'').replace(/[$€£₺%]/g,'');
    if(!text)return null;
    if(text.includes(',')&&text.includes('.')){
      if(text.lastIndexOf(',')>text.lastIndexOf('.'))text=text.replace(/\./g,'').replace(',','.');
      else text=text.replace(/,/g,'');
    }else if(text.includes(','))text=text.replace(',','.');
    // Yalnız noktalı binlik grup (1.100 / 12.500.000) pricing-desk-engine.price ile aynı okunur.
    else if(/^\d{1,3}(?:\.\d{3})+$/.test(text))text=text.replace(/\./g,'');
    const n=Number(text);
    return Number.isFinite(n)?n:null;
  }
  const positive=value=>{const n=num(value);return n!=null&&n>0?n:null;};
  const round2=value=>Math.round((value+Number.EPSILON)*100)/100;
  const psfOf=value=>{const n=positive(value);return n!=null&&n<=LIMITS.psfMax?n:null;};
  const markupOf=value=>{const n=num(value);return n!=null&&n>=LIMITS.markupMin&&n<=LIMITS.markupMax?n:null;};

  /* Talep düzeyi plan: varsayılan PSF/markup + model ezmeleri + varsayım
     parametreleri. Geçersiz alan düşer (yumuşak normalize; veri hatası atılmaz). */
  function normalizePlan(raw){
    const src=raw&&typeof raw==='object'&&!Array.isArray(raw)?raw:{};
    const vat=num(src.vatPct);
    const models={};
    const rawModels=src.models&&typeof src.models==='object'&&!Array.isArray(src.models)?src.models:{};
    for(const key of Object.keys(rawModels).slice(0,LIMITS.maxModels)){
      const modelKey=clean(key).slice(0,300),entry=rawModels[key]||{};
      if(!modelKey)continue;
      const out={},psf=psfOf(entry.psf),markup=markupOf(entry.markup);
      if(psf!=null)out.psf=psf;
      if(markup!=null)out.markup=markup;
      if(Object.keys(out).length)models[modelKey]=out;
    }
    return {
      psf:psfOf(src.psf),markup:markupOf(src.markup),
      vatPct:vat!=null&&vat>=0&&vat<=LIMITS.vatMax?vat:DEFAULTS.vatPct,
      psfIncludesVat:typeof src.psfIncludesVat==='boolean'?src.psfIncludesVat:DEFAULTS.psfIncludesVat,
      markupBasis:src.markupBasis==='fob'||src.markupBasis==='landed'?src.markupBasis:DEFAULTS.markupBasis,
      models,
    };
  }
  /* Dar yamalar: { psf?, markup?, vatPct?, psfIncludesVat?, markupBasis? } talep
     düzeyini; modelKey verilirse yalnız o modelin ezmesini değiştirir. Boş/null
     değer ezmeyi kaldırır (model talep varsayılanına döner). */
  function applyPatch(plan,patch){
    const next=normalizePlan(plan),src=patch&&typeof patch==='object'?patch:{};
    const has=key=>Object.prototype.hasOwnProperty.call(src,key);
    const modelKey=clean(src.modelKey);
    if(modelKey){
      const entry={...(next.models[modelKey]||{})};
      for(const key of ['psf','markup'])if(has(key)){const value=key==='psf'?psfOf(src[key]):markupOf(src[key]);if(value==null)delete entry[key];else entry[key]=value;}
      if(Object.keys(entry).length)next.models[modelKey]=entry;else delete next.models[modelKey];
      return normalizePlan(next);
    }
    for(const key of ['psf','markup','vatPct','psfIncludesVat','markupBasis'])if(has(key))next[key]=src[key];
    return normalizePlan(next);
  }
  function resolveTargets(plan,modelKey){
    const p=plan&&plan.models?plan:normalizePlan(plan),own=p.models[clean(modelKey)]||{};
    const pick=key=>own[key]!=null?{value:own[key],source:'model'}:p[key]!=null?{value:p[key],source:'request'}:{value:null,source:null};
    const psf=pick('psf'),markup=pick('markup');
    return {psf:psf.value,psfSource:psf.source,markup:markup.value,markupSource:markup.source,vatPct:p.vatPct,psfIncludesVat:p.psfIncludesVat,markupBasis:p.markupBasis};
  }

  /* Azami FOB hesabı. Girdiler:
       psf, psfIncludesVat, vatPct, markup, markupBasis ('landed'|'fob'),
       fx (1 USD = ? TRY), landedMultiplier (yalnız 'landed' tabanında gerekir),
       licensed (Non-DTR), royaltyPct, hologram (USD), ruleMissing (lisans kuralı yok).
     Sonuç: { ok, value (Supp. FOB sınırı), finalFob, steps[], missing[], reason } */
  function compute(input){
    const src=input||{};
    const psf=psfOf(src.psf),markup=markupOf(src.markup),fx=positive(src.fx);
    const basis=src.markupBasis==='fob'?'fob':'landed';
    const includesVat=src.psfIncludesVat!==false;
    const vatRaw=num(src.vatPct),vatPct=vatRaw!=null&&vatRaw>=0&&vatRaw<=LIMITS.vatMax?vatRaw:null;
    const multiplier=positive(src.landedMultiplier);
    const licensed=src.licensed===true;
    const royaltyRaw=num(src.royaltyPct),royaltyPct=royaltyRaw!=null&&royaltyRaw>=0&&royaltyRaw<100?royaltyRaw:null;
    const holoRaw=num(src.hologram),hologram=holoRaw==null?(licensed&&royaltyPct!=null?0:null):(holoRaw>=0?holoRaw:null);
    const missing=[];
    if(psf==null)missing.push('psf');
    if(includesVat&&vatPct==null)missing.push('vat');
    if(markup==null)missing.push('markup');
    if(fx==null)missing.push('fx');
    if(basis==='landed'&&multiplier==null)missing.push('landedMultiplier');
    if(licensed&&(src.ruleMissing===true||royaltyPct==null||hologram==null))missing.push('royalty');
    const result={ok:false,value:null,finalFob:null,steps:[],missing,reason:missing.length?'missing':'',basis,licensed};
    if(missing.length)return result;
    const steps=result.steps;
    steps.push({key:'psf',value:psf,unit:'TRY'});
    const exVat=includesVat?psf/(1+vatPct/100):psf;
    steps.push({key:'exVat',value:round2(exVat),unit:'TRY',vatPct:includesVat?vatPct:null,skipped:!includesVat});
    const costTry=exVat/markup;
    const costUsd=costTry/fx;
    let finalFob;
    if(basis==='landed'){
      steps.push({key:'landedTry',value:round2(costTry),unit:'TRY',markup});
      steps.push({key:'landedUsd',value:round2(costUsd),unit:'USD',fx});
      finalFob=costUsd/multiplier;
      steps.push({key:'finalFob',value:round2(finalFob),unit:'USD',multiplier});
    }else{
      steps.push({key:'landedUsd',value:round2(costUsd),unit:'USD',fx,markup,skipped:false});
      finalFob=costUsd;
      steps.push({key:'finalFob',value:round2(finalFob),unit:'USD',multiplier:null,skipped:true});
    }
    let supplier;
    if(licensed){
      supplier=rules&&rules.calculateSuppFobWithRule?rules.calculateSuppFobWithRule(finalFob,{royalty:royaltyPct,hologramCost:hologram},''):null;
      if(supplier==null){result.missing.push('royalty');result.reason='missing';return result;}
    }else supplier=round2(finalFob);
    steps.push({key:'supplierFob',value:supplier,unit:'USD',royaltyPct:licensed?royaltyPct:null,hologram:licensed?hologram:null,skipped:!licensed});
    result.finalFob=round2(finalFob);
    if(!(supplier>0)){result.reason='nonPositive';return result;}
    result.ok=true;result.value=supplier;
    return result;
  }
  function compare(offer,limit){
    const o=positive(offer),l=positive(limit);
    if(o==null||l==null)return null;
    if(Math.abs(o-l)<=AT_TOLERANCE)return 'at';
    return o>l?'over':'under';
  }
  const headroomPct=(limit,offer)=>{const o=positive(offer),l=positive(limit);return o==null||l==null?null:(l-o)/o*100;};

  return Object.freeze({DEFAULTS,LIMITS,AT_TOLERANCE,num,normalizePlan,applyPatch,resolveTargets,compute,compare,headroomPct});
});
