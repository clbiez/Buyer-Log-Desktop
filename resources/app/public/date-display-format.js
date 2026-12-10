/* Buyer Log — sütun bazlı tarih görünümü (Koleksiyon / CP / Orders).
 *
 * Tarih sütunları varsayılan olarak GG.AA.YY gösterilir. Kullanıcı sütun
 * başlığının sağ tık menüsünden aynı sütunu "Ay" (MARCH 2027) veya
 * "Hafta" (22. Week of 2027) görünümüne alabilir.
 *
 * Kurallar:
 *  - Yalnız GÖRÜNÜM değişir. Kayıttaki tarih, sıralama, filtre, düzenleme ve
 *    senkron değerleri olduğu gibi kalır.
 *  - Hafta ISO 8601 / GLB haftasıdır (Pazartesi başlar, yıl = ISO hafta yılı):
 *    01.01.2027 → "53. Week of 2026". LCW Merch Calendar'a bağlı değildir;
 *    aynı tarih her makinede aynı sonucu verir.
 *  - Seçim kullanıcıya özeldir (BLStorage, hesapla eşitlenir) ve tablo + sütun
 *    anahtarıyla tutulur.
 *  - Dışa aktarım/kopyalama aynı biçimlendiriciyi kullanır: ekranda ne
 *    görünüyorsa Excel'e o metin gider.
 */
(function(root,factory){
  const api=factory(root);
  if(typeof module==='object'&&module.exports)module.exports=api;
  if(root)root.BLDateDisplayFormat=api;
}(typeof globalThis!=='undefined'?globalThis:this,function(root){
  'use strict';
  const MODES=Object.freeze(['date','month','week']);
  const DEFAULT_MODE='date';
  // Hesapla eşitlenen kişisel sütun düzeni öneki (bkz. user-storage.js SYNCED).
  const STORAGE_KEY='lcw.table.columnState.dateFormats.v1';
  const TABLE_KEYS=Object.freeze(['cp','orders','koleksiyon']);
  const MONTHS_TR=['Ocak','Şubat','Mart','Nisan','Mayıs','Haziran','Temmuz','Ağustos','Eylül','Ekim','Kasım','Aralık']; // i18n-ignore — ay adı verisi
  const MONTHS_EN=['January','February','March','April','May','June','July','August','September','October','November','December'];
  const pad2=value=>String(value).padStart(2,'0');

  function normalizeMode(mode){ return MODES.includes(mode)?mode:DEFAULT_MODE; }

  function validDate(year,month,day){
    const d=new Date(year,month-1,day);
    return d.getFullYear()===year&&d.getMonth()===month-1&&d.getDate()===day?d:null;
  }
  /* Uygulama genelde coerceDateLoose ile Date verir; modül tek başına (test,
     worker) da ISO, GG.AA.YYYY ve Date kabul eder. Çözülemeyen değer null. */
  function toDate(value){
    if(value instanceof Date)return Number.isNaN(value.getTime())?null:new Date(value.getFullYear(),value.getMonth(),value.getDate());
    if(value==null||value==='')return null;
    const text=String(value).trim();
    let m=/^(\d{4})-(\d{1,2})-(\d{1,2})(?:$|[T\s])/.exec(text);
    if(m)return validDate(Number(m[1]),Number(m[2]),Number(m[3]));
    m=/^(\d{1,2})[./-](\d{1,2})[./-](\d{2}|\d{4})$/.exec(text);
    if(m){const y=Number(m[3]);return validDate(m[3].length===2?2000+y:y,Number(m[2]),Number(m[1]));}
    return null;
  }
  // ISO 8601 hafta: haftanın Perşembesi hangi yıldaysa hafta o yıla aittir.
  function isoWeek(date){
    const d=new Date(date.getFullYear(),date.getMonth(),date.getDate());
    d.setDate(d.getDate()+3-((d.getDay()+6)%7));
    const year=d.getFullYear();
    const firstThursday=new Date(year,0,4);
    firstThursday.setDate(firstThursday.getDate()+3-((firstThursday.getDay()+6)%7));
    const week=1+Math.round((d-firstThursday)/(7*86400000));
    return {year,week};
  }
  function langOf(lang){ return lang==='en'?'en':'tr'; }

  /* Görünür metin. mode='date' → GG.AA.YY (fmtDate ile aynı). Çözülemeyen
     değer boş değilse olduğu gibi döner (kaynakta yazan bilgi kaybolmaz). */
  function format(value,mode,lang){
    if(value==null||value==='')return '';
    const date=toDate(value);
    if(!date)return String(value).trim();
    const l=langOf(lang);
    switch(normalizeMode(mode)){
      case 'month':{
        const name=(l==='en'?MONTHS_EN:MONTHS_TR)[date.getMonth()];
        return `${name.toLocaleUpperCase(l==='en'?'en-US':'tr-TR')} ${date.getFullYear()}`;
      }
      case 'week':{
        const w=isoWeek(date);
        return l==='en'?`${w.week}. Week of ${w.year}`:`${w.week}. Hafta, ${w.year}`;
      }
      default:
        return `${pad2(date.getDate())}.${pad2(date.getMonth()+1)}.${String(date.getFullYear()).slice(-2)}`;
    }
  }
  function modeLabel(mode,lang){
    const en=langOf(lang)==='en';
    switch(normalizeMode(mode)){
      case 'month':return en?'Month · MARCH 2027':'Ay · MART 2027';
      case 'week':return en?'Week · 22. Week of 2027':'Hafta · 22. Hafta, 2027';
      default:return en?'Date · DD.MM.YY':'Tarih · GG.AA.YY';
    }
  }
  // En uzun örnek metin: sütun genişliği okunur kalacak kadar ölçülür.
  function widestSample(mode,lang){
    const en=langOf(lang)==='en';
    switch(normalizeMode(mode)){
      case 'month':return en?'SEPTEMBER 2027':'AĞUSTOS 2027';
      case 'week':return en?'53. Week of 2027':'53. Hafta, 2027';
      default:return '00.00.00';
    }
  }

  // ---- kullanıcıya özel saklama -------------------------------------------
  let cache=null;
  function storage(){ return root&&root.BLStorage?root.BLStorage:null; }
  function sanitize(raw){
    const out={};
    if(!raw||typeof raw!=='object'||Array.isArray(raw))return out;
    TABLE_KEYS.forEach(table=>{
      const src=raw[table];
      if(!src||typeof src!=='object'||Array.isArray(src))return;
      const clean={};
      Object.keys(src).forEach(key=>{const mode=src[key];if(key&&mode!==DEFAULT_MODE&&MODES.includes(mode))clean[key]=mode;});
      if(Object.keys(clean).length)out[table]=clean;
    });
    return out;
  }
  function load(){
    let parsed={};
    try{const raw=storage()?.getItem(STORAGE_KEY);parsed=raw?JSON.parse(raw):{};}catch(_){parsed={};}
    cache=sanitize(parsed);
    return cache;
  }
  function state(){ return cache||load(); }
  function get(table,key){
    const map=state()[table];
    return map&&map[key]?map[key]:DEFAULT_MODE;
  }
  function set(table,key,mode){
    if(!TABLE_KEYS.includes(table)||!key)return false;
    const next=normalizeMode(mode),current=state();
    const map={...(current[table]||{})};
    if(next===DEFAULT_MODE)delete map[key];else map[key]=next;
    cache={...current};
    if(Object.keys(map).length)cache[table]=map;else delete cache[table];
    try{storage()?.setItem(STORAGE_KEY,JSON.stringify(cache));}catch(_){}
    return true;
  }
  function isCustom(table,key){ return get(table,key)!==DEFAULT_MODE; }

  return {MODES,DEFAULT_MODE,STORAGE_KEY,TABLE_KEYS,normalizeMode,toDate,isoWeek,format,modeLabel,widestSample,sanitize,load,get,set,isCustom};
}));
