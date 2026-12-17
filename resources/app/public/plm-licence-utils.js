'use strict';

(function attachPlmLicenceUtils(root, factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  if(root)root.BLPlmLicenceUtils=api;
})(typeof window!=='undefined'?window:globalThis,function createPlmLicenceUtils(){
  function isLicenceDesignSource(value){
    return String(value==null?'':value).replace(/\s+/g,' ').trim().toLocaleUpperCase('en-US')==='LICENCE';
  }
  /* PLM genel bilgideki licenseBrandId: 199 lisanssız demektir. Boş/geçersiz
     değer "bilinmiyor"dur; lisanssız sayılmaz (BOM Kontrol ve ürün kartı
     hazırlığı aynı kuralı buradan okur). */
  const UNLICENSED_BRAND_ID=199;
  function licenceState(brandId){
    let text=String(brandId==null?'':brandId).trim();
    if(/^\d+\.0+$/.test(text))text=text.slice(0,text.indexOf('.'));
    if(!/^\d+$/.test(text)||Number(text)<=0)return 'unknown';
    return Number(text)===UNLICENSED_BRAND_ID?'unlicensed':'licensed';
  }
  return Object.freeze({isLicenceDesignSource,UNLICENSED_BRAND_ID,licenceState});
});
