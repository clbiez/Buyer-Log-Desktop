/* Buyer Log — ÜRETİM TAKVİMİ (Production Calendar)
 *
 * Saf modül: DOM yok, fetch yok. Sunucu (ayar doğrulama, route) ve tarayıcı
 * (CP Ex-F. takvimi, hücre işareti, kayıt uyarısı) aynı kuralı buradan okur.
 *
 * Bir Ex-Factory günü üç nedenle "çalışılmayan gün" sayılır:
 *  - Resmi tatil: tatil servisinden (Nager + OfficeHolidays + tahmini Hicri)
 *    gelen ülke geneli kayıtlar. Bu modüle AÇIK GİRDİ olarak verilir.
 *  - Fabrika kapanış dönemi: Moderatörün ülke için girdiği tarih aralığı
 *    (ör. BD Kurban Bayramı kapanışı). Resmi tatil tek gün olsa da fabrikalar
 *    bayramda 7–10 gün kapalı kalabilir.
 *  - Haftalık tatil: ülkenin dinlenme günü (BD/EG Cuma, diğerleri Pazar).
 * Kapanış dönemi isteğe bağlı olarak tek bir üreticiye özel olabilir. Uzun
 * dönemden (bayram, kapanış) hemen sonraki iş günlerine düşen Ex-Factory ayrıca
 * "geri dönüş riski" sayılır (hücre işareti ve CP Takvim Çakışmaları paneli).
 *
 * Sonuç yalnız UYARIDIR; kayıt engellenmez (ürün sahibi kararı 2026-12-15).
 * Tahmini (ay gözlemine bağlı ±1 gün) bayramlar ayrıca işaretlenir.
 */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.BLProductionCalendar=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';

  const VERSION=1;
  const MAX_CLOSURES=300;
  const MAX_CLOSURE_DAYS=62;
  const MAX_LABEL=80;
  const MAX_MAKER=80;
  const PREVIOUS_WORKING_DAY_LIMIT=45;
  const SPAN_LIMIT=70;
  // Toplu değerlendirmede (CP Takvim Çakışmaları) yalnız bugünden sonraki bu kadar gün
  // ve "yaklaşan kapanış" için bu kadar gün ileri bakılır.
  const HORIZON_DAYS=366;
  const UPCOMING_DAYS=60;
  const DAY_MS=86400000;
  const SUNDAY=Object.freeze([0]);
  const FRIDAY=Object.freeze([5]);
  // Ön tanımlı haftalık dinlenme günü (0=Pazar … 6=Cumartesi). Ayarda ülke
  // anahtarı varsa o kullanılır; boş liste "haftalık tatil yok" demektir.
  // Listede olmayan ülke için bilgi yoktur: uyarı üretilmez.
  const DEFAULT_WEEKLY_REST=Object.freeze({
    BD:FRIDAY,EG:FRIDAY,
    TR:SUNDAY,CN:SUNDAY,IN:SUNDAY,PK:SUNDAY,VN:SUNDAY,ID:SUNDAY,KH:SUNDAY,MM:SUNDAY,LK:SUNDAY,
    MA:SUNDAY,TN:SUNDAY,RO:SUNDAY,BG:SUNDAY,UA:SUNDAY,GE:SUNDAY,
  });
  /* Uzun tatil/kapanış sonrası geri dönüş riski: en az minSpanDays ardışık
     çalışılmayan gün (içinde en az bir resmi tatil ya da kapanış) bittikten
     sonraki ilk rampWorkingDays iş gününe düşen Ex-Factory. rampWorkingDays=0
     uyarıyı kapatır. */
  const DEFAULT_RESTART=Object.freeze({minSpanDays:3,rampWorkingDays:3});
  const RESTART_LIMITS=Object.freeze({minSpanDays:Object.freeze([2,14]),rampWorkingDays:Object.freeze([0,10])});
  const ISO_DATE=/^(\d{4})-(\d{2})-(\d{2})$/;

  function countryCode(value){
    const code=String(value==null?'':value).trim().toUpperCase();
    return /^[A-Z]{2}$/.test(code)?code:'';
  }
  function isoDate(value){
    const match=ISO_DATE.exec(String(value==null?'':value).trim());
    if(!match)return '';
    const y=Number(match[1]),m=Number(match[2]),d=Number(match[3]);
    const date=new Date(Date.UTC(y,m-1,d));
    return date.getUTCFullYear()===y&&date.getUTCMonth()===m-1&&date.getUTCDate()===d?match[0]:'';
  }
  function toTime(iso){return Date.parse(iso+'T00:00:00Z');}
  function addDays(iso,days){return new Date(toTime(iso)+days*DAY_MS).toISOString().slice(0,10);}
  function daySpan(from,to){return Math.round((toTime(to)-toTime(from))/DAY_MS)+1;}
  function weekday(iso){return new Date(toTime(iso)).getUTCDay();}
  function normalizeWeekdays(list){
    const out=new Set();
    for(const value of Array.isArray(list)?list:[]){
      const day=Number(value);
      if(Number.isInteger(day)&&day>=0&&day<=6)out.add(day);
    }
    return [...out].sort((a,b)=>a-b);
  }
  function cleanText(value,max){return String(value==null?'':value).replace(/\s+/g,' ').trim().slice(0,max);}
  function cleanLabel(value){return cleanText(value,MAX_LABEL);}
  function cleanId(value){return String(value==null?'':value).trim().replace(/[^A-Za-z0-9_-]/g,'').slice(0,48);}
  /* Üretici eşleştirme anahtarı: büyük/küçük harf, Türkçe harf, noktalama ve
     boşluk farkı eşleşmeyi bozmaz ("Abc Tekstil Ltd." = "ABC TEKSTİL LTD"). */
  function makerKey(value){
    return String(value==null?'':value).replace(/ı/g,'i').normalize('NFKD').replace(/[̀-ͯ]/g,'')
      .toUpperCase().replace(/[^A-Z0-9]+/g,' ').trim().slice(0,MAX_MAKER);
  }
  function makerSet(makers){
    const out=new Set();
    for(const value of Array.isArray(makers)?makers:[makers]){const key=makerKey(value);if(key)out.add(key);}
    return out;
  }
  function restartRules(settings){
    const source=settings&&settings.restart&&typeof settings.restart==='object'?settings.restart:{};
    const out={};
    for(const key of Object.keys(DEFAULT_RESTART)){
      const value=Number(source[key]),limits=RESTART_LIMITS[key];
      out[key]=Number.isInteger(value)&&value>=limits[0]&&value<=limits[1]?value:DEFAULT_RESTART[key];
    }
    return out;
  }

  /* Kayıt öncesi doğrulama: geçersiz kayıt sessizce atılmaz, hata döner.
     Kodlar istemcide TR/EN metne çevrilir. */
  function validateSettings(raw){
    const errors=[];
    const source=raw&&typeof raw==='object'?raw:{};
    const weekly=source.weeklyRest;
    if(weekly!=null&&(typeof weekly!=='object'||Array.isArray(weekly)))errors.push({code:'WEEKLY_REST_INVALID'});
    else for(const [key,value] of Object.entries(weekly||{})){
      if(!countryCode(key))errors.push({code:'COUNTRY_INVALID',country:String(key)});
      else if(!Array.isArray(value)||normalizeWeekdays(value).length!==value.length)errors.push({code:'WEEKDAY_INVALID',country:countryCode(key)});
    }
    const closures=source.closures;
    if(closures!=null&&!Array.isArray(closures))errors.push({code:'CLOSURES_INVALID'});
    const list=Array.isArray(closures)?closures:[];
    if(list.length>MAX_CLOSURES)errors.push({code:'CLOSURES_TOO_MANY',max:MAX_CLOSURES});
    list.forEach((item,index)=>{
      const country=countryCode(item&&item.country),from=isoDate(item&&item.from),to=isoDate(item&&item.to);
      if(!country)errors.push({code:'COUNTRY_INVALID',index});
      if(!from||!to)errors.push({code:'DATE_INVALID',index});
      else if(to<from)errors.push({code:'RANGE_REVERSED',index});
      else if(daySpan(from,to)>MAX_CLOSURE_DAYS)errors.push({code:'RANGE_TOO_LONG',index,max:MAX_CLOSURE_DAYS});
      const maker=item&&item.manufacturer;
      if(maker!=null&&maker!==''&&(typeof maker!=='string'||!makerKey(maker)))errors.push({code:'MANUFACTURER_INVALID',index});
    });
    const restart=source.restart;
    if(restart!=null){
      if(typeof restart!=='object'||Array.isArray(restart))errors.push({code:'RESTART_INVALID'});
      else for(const key of Object.keys(DEFAULT_RESTART)){
        if(restart[key]==null)continue;
        const value=Number(restart[key]),limits=RESTART_LIMITS[key];
        if(!Number.isInteger(value)||value<limits[0]||value>limits[1])errors.push({code:'RESTART_INVALID',field:key,min:limits[0],max:limits[1]});
      }
    }
    return {ok:errors.length===0,errors};
  }

  /* Okuma normalizasyonu: eski/bozuk kayıt ekranı kırmaz. Kimlik yoksa içerikten
     türetilir (aynı girdi → aynı kimlik). Sıra deterministiktir. */
  function normalizeSettings(raw){
    const source=raw&&typeof raw==='object'?raw:{};
    const weeklyRest={};
    const weekly=source.weeklyRest&&typeof source.weeklyRest==='object'&&!Array.isArray(source.weeklyRest)?source.weeklyRest:{};
    for(const key of Object.keys(weekly).sort()){
      const code=countryCode(key);
      if(code)weeklyRest[code]=normalizeWeekdays(weekly[key]);
    }
    const closures=[],ids=new Set();
    for(const item of Array.isArray(source.closures)?source.closures:[]){
      if(closures.length>=MAX_CLOSURES)break;
      const country=countryCode(item&&item.country),from=isoDate(item&&item.from),to=isoDate(item&&item.to);
      if(!country||!from||!to||to<from||daySpan(from,to)>MAX_CLOSURE_DAYS)continue;
      const manufacturer=typeof item.manufacturer==='string'&&makerKey(item.manufacturer)?cleanText(item.manufacturer,MAX_MAKER):'';
      let id=cleanId(item.id)||[country,from,to].concat(manufacturer?[makerKey(manufacturer).replace(/ /g,'_')]:[]).join('-').slice(0,48);
      if(ids.has(id))id=[id,closures.length].join('-');
      ids.add(id);
      closures.push({id,country,manufacturer,from,to,label:cleanLabel(item.label)});
    }
    closures.sort((a,b)=>a.country.localeCompare(b.country)||makerKey(a.manufacturer).localeCompare(makerKey(b.manufacturer))
      ||a.from.localeCompare(b.from)||a.to.localeCompare(b.to)||a.id.localeCompare(b.id));
    return {version:VERSION,weeklyRest,closures,restart:restartRules(source)};
  }

  function weeklyRestFor(settings,country){
    const code=countryCode(country);
    if(!code)return [];
    const weekly=settings&&settings.weeklyRest;
    if(weekly&&Object.prototype.hasOwnProperty.call(weekly,code))return normalizeWeekdays(weekly[code]);
    return (DEFAULT_WEEKLY_REST[code]||[]).slice();
  }
  /* Kapanış ülke genelidir; üretici yazılıysa yalnız o üreticinin (Üretici ya da
     Alt Üretici alanı) siparişlerine uygulanır. */
  function closuresOn(settings,country,date,makers){
    const code=countryCode(country),iso=isoDate(date);
    if(!code||!iso)return [];
    const keys=makers instanceof Set?makers:makerSet(makers);
    return (settings&&Array.isArray(settings.closures)?settings.closures:[])
      .filter(item=>item&&item.country===code&&item.from<=iso&&iso<=item.to&&(!item.manufacturer||keys.has(makerKey(item.manufacturer))))
      .map(item=>({id:item.id,label:item.label,from:item.from,to:item.to,manufacturer:item.manufacturer||''}));
  }
  // Yalnız ülke geneli resmi tatil sayılır (bölgesel/isteğe bağlı değil).
  function holidayCounts(row){
    if(!row||!row.date)return false;
    if(row.nationalHoliday===false||row.global===false)return false;
    const types=Array.isArray(row.holidayTypes)?row.holidayTypes:null;
    return !types||!types.length||types.some(type=>/public/i.test(String(type)));
  }

  function assessDay(code,date,rows,settings,makers){
    const seen=new Set(),holidays=[];
    for(const row of Array.isArray(rows)?rows:[]){
      if(!holidayCounts(row)||String(row.date)!==date)continue;
      const name=String(row.name||row.localName||'').trim();
      const key=name.toLocaleLowerCase('en');
      if(!name||seen.has(key))continue;
      seen.add(key);
      holidays.push({name,estimated:row.estimated===true});
    }
    const closures=closuresOn(settings,code,date,makers);
    const weeklyRest=weeklyRestFor(settings,code).includes(weekday(date));
    if(!holidays.length&&!closures.length&&!weeklyRest)return null;
    const level=closures.length?'closure':holidays.length?'holiday':'weekly';
    return {
      country:code,date,level,holidays,closures,weeklyRest,
      // Tahmin notu yalnız günü başka bir neden kesinleştirmiyorsa anlamlıdır.
      estimatedOnly:holidays.length>0&&holidays.every(item=>item.estimated)&&!closures.length&&!weeklyRest,
    };
  }
  /* input: {country, date, holidays, settings, makers}
     holidays: o ülke için tatil satırları (dizi) ya da iso → satırlar fonksiyonu.
     makers: siparişin Üretici / Alt Üretici değerleri (üreticiye özel kapanış).
     Çalışılmayan gün değilse null döner. */
  function assess(input){
    const source=input||{};
    const country=countryCode(source.country),date=isoDate(source.date);
    if(!country||!date)return null;
    const rows=typeof source.holidays==='function'?source.holidays(date):source.holidays;
    return assessDay(country,date,rows,source.settings,source.makers instanceof Set?source.makers:makerSet(source.makers));
  }
  const offOf=source=>{
    const country=countryCode(source.country),makers=makerSet(source.makers);
    return iso=>{const rows=typeof source.holidays==='function'?source.holidays(iso):source.holidays;return assessDay(country,iso,rows,source.settings,makers);};
  };

  /* Seçilen günden geriye doğru ilk çalışılan gün. Ex-Factory'yi tatilden
     ÖNCEYE almak yüklemeyi güvenli tarafta tutar. Bulunamazsa ''. */
  function previousWorkingDay(input){
    const source=input||{};
    let date=isoDate(source.date);
    if(!date||!countryCode(source.country))return '';
    const off=offOf(source);
    for(let step=0;step<PREVIOUS_WORKING_DAY_LIMIT;step++){
      date=addDays(date,-1);
      if(!off(date))return date;
    }
    return '';
  }

  /* ---------- ardışık çalışılmayan günler (dönem) ---------- */
  function spanFrom(from,to,results,rules){
    const holidays=[],closures=[],seenH=new Set(),seenC=new Set();let estimated=false;
    for(const result of results){
      for(const item of result.holidays){const key=item.name.toLocaleLowerCase('en');if(!seenH.has(key)){seenH.add(key);holidays.push(item.name);}if(item.estimated)estimated=true;}
      for(const item of result.closures){const key=item.id;if(!seenC.has(key)){seenC.add(key);closures.push({label:item.label,manufacturer:item.manufacturer,from:item.from,to:item.to});}}
    }
    const days=daySpan(from,to);
    const kind=closures.length?'closure':holidays.length?'holiday':'weekly';
    // Uzun dönem: kapanış ya da en az minSpanDays süren, resmi tatil içeren dönem.
    const long=kind==='closure'||(kind==='holiday'&&days>=rules.minSpanDays);
    return {country:results[0].country,from,to,days,kind,long,holidays,closures,estimated};
  }
  function spanAt(date,off,rules){
    const first=off(date);
    if(!first)return null;
    let from=date,to=date;const before=[],after=[];
    for(let i=0;i<SPAN_LIMIT;i++){const prev=addDays(from,-1),r=off(prev);if(!r)break;from=prev;before.push(r);}
    for(let i=0;i<SPAN_LIMIT;i++){const next=addDays(to,1),r=off(next);if(!r)break;to=next;after.push(r);}
    return spanFrom(from,to,before.reverse().concat([first],after),rules);
  }
  /* Ex-F. bir iş günüyse, geriye doğru ilk rampWorkingDays iş günü içinde uzun
     bir dönem bitiyor mu? Kısa dönemler (hafta sonu) atlanır. */
  function restartScan(date,off,rules){
    if(!rules.rampWorkingDays||off(date))return null;
    let day=addDays(date,-1),working=0;
    for(let guard=0;guard<SPAN_LIMIT*2&&working<rules.rampWorkingDays;guard++){
      if(!off(day)){working++;day=addDays(day,-1);continue;}
      const span=spanAt(day,off,rules);
      if(span.long)return {...span,workingDay:working+1};
      day=addDays(span.from,-1);
    }
    return null;
  }
  function restartRisk(input){
    const source=input||{};
    const country=countryCode(source.country),date=isoDate(source.date);
    if(!country||!date)return null;
    return restartScan(date,offOf({...source,country}),restartRules(source.settings));
  }

  /* Tatillerden kapanış önerisi: [from,to] içinde resmi tatil içeren ve en az
     minSpanDays süren dönemler; mevcut ülke geneli kapanışla çakışanlar
     önerilmez. Kapanışlar dönemi uzatmasın diye kapanışsız hesaplanır. */
  function suggestClosures(input){
    const source=input||{};
    const country=countryCode(source.country),from=isoDate(source.from),to=isoDate(source.to);
    if(!country||!from||!to||to<from)return [];
    const settings=source.settings||{},rules=restartRules(settings);
    const off=offOf({country,holidays:source.holidays,settings:{weeklyRest:settings.weeklyRest,closures:[]}});
    const existing=(Array.isArray(settings.closures)?settings.closures:[]).filter(item=>item&&item.country===country&&!item.manufacturer);
    const out=[];
    for(let day=from,guard=0;day<=to&&guard<800;guard++){
      const hit=off(day);
      if(!hit||hit.level!=='holiday'){day=addDays(day,1);continue;}
      const span=spanAt(day,off,rules);
      if(span.long&&!existing.some(item=>item.from<=span.to&&span.from<=item.to))out.push({country,from:span.from,to:span.to,days:span.days,holidays:span.holidays,estimated:span.estimated});
      day=addDays(span.to,1);
    }
    return out;
  }

  /* Toplu değerlendirme (CP Takvim Çakışmaları): aynı ülke/üretici kapsamı ve gün için
     sonuç bir kez hesaplanır. holidays: (ülke, iso) → satırlar. today: yerel gün (ISO).
     evaluate({country, makers, date}) → null |
       {type:'EXF_NON_WORKING_DAY', level, date, span} |
       {type:'EXF_RESTART_RISK', level:'restart', date, span, workingDay}
     span: {id,country,from,to,days,kind,long,upcoming,holidays,closures,estimated} */
  function createEvaluator(options){
    const source=options||{};
    const settings=normalizeSettings(source.settings);
    const rules=settings.restart;
    const holidaysFor=typeof source.holidays==='function'?source.holidays:()=>[];
    const today=isoDate(source.today);
    const horizonEnd=today?addDays(today,HORIZON_DAYS):'';
    const upcomingEnd=today?addDays(today,UPCOMING_DAYS):'';
    // Yalnız üreticiye özel kapanışı olan üreticiler kapsamı böler.
    const makerClosures=new Set(settings.closures.filter(item=>item.manufacturer).map(item=>item.country+'|'+makerKey(item.manufacturer)));
    const scopes=new Map(),results=new Map();
    function scopeOf(country,makers){
      const keys=[...makerSet(makers)].filter(key=>makerClosures.has(country+'|'+key)).sort();
      const id=country+'|'+keys.join('~');
      let scope=scopes.get(id);
      if(!scope){
        const set=new Set(keys),days=new Map(),spans=new Map();
        const off=iso=>{if(days.has(iso))return days.get(iso);const r=assessDay(country,iso,holidaysFor(country,iso),settings,set);days.set(iso,r);return r;};
        scope={id,off,spans};
        scopes.set(id,scope);
      }
      return scope;
    }
    function decorate(scope,span){
      if(!span)return null;
      const id=span.country+'|'+span.from+'|'+span.to;
      const hit=scope.spans.get(id);
      if(hit)return hit;
      const value=Object.freeze({...span,id,upcoming:Boolean(today&&span.long&&span.to>=today&&span.from<=upcomingEnd)});
      scope.spans.set(id,value);
      return value;
    }
    function evaluate(input){
      const country=countryCode(input&&input.country),date=isoDate(input&&input.date);
      if(!country||!date||(today&&(date<today||date>horizonEnd)))return null;
      const scope=scopeOf(country,input.makers),key=scope.id+'|'+date;
      if(results.has(key))return results.get(key);
      let value=null;
      const hit=scope.off(date);
      if(hit)value={type:'EXF_NON_WORKING_DAY',level:hit.level,date,span:decorate(scope,spanAt(date,scope.off,rules))};
      else{
        const risk=restartScan(date,scope.off,rules);
        if(risk)value={type:'EXF_RESTART_RISK',level:'restart',date,span:decorate(scope,risk),workingDay:risk.workingDay};
      }
      results.set(key,value);
      return value;
    }
    return {evaluate,today,rules};
  }

  /* CP Takvim Çakışmaları paneli: yükleme öncesi siparişlerin bugünden sonraki
     Ex-F. sinyalleri ve yaklaşan uzun dönemlere düşen sipariş özeti.
     entries: [{ref, order, model, country, makers, date, qty, preLoad, loadingApproved}]
     Yükleme onaylı siparişte üretim bitmiştir: dönüş riski sayılmaz; tatil/kapanış
     günü yüklemeyi yine engeller. */
  function summarizeConflicts(evaluator,entries){
    const counts={EXF_NON_WORKING_DAY:0,EXF_RESTART_RISK:0},items=[],periods=new Map();
    if(!evaluator||typeof evaluator.evaluate!=='function')return {counts,items,periods:[],total:0};
    for(const entry of Array.isArray(entries)?entries:[]){
      if(!entry||entry.preLoad!==true)continue;
      const signal=evaluator.evaluate({country:entry.country,makers:entry.makers,date:entry.date});
      if(!signal||(signal.type==='EXF_RESTART_RISK'&&entry.loadingApproved===true))continue;
      const span=signal.span,qty=Math.max(0,Number(entry.qty)||0);
      // Üreticiye özel kapanışlar aynı tarihlerde ayrı dönem sayılır.
      const periodId=span.id+'|'+span.closures.map(item=>makerKey(item.manufacturer)).join('~');
      counts[signal.type]++;
      items.push({ref:entry.ref,order:String(entry.order||''),model:String(entry.model||''),type:signal.type,level:signal.level,date:signal.date,period:periodId,workingDay:signal.workingDay||0,qty,span});
      if(span.upcoming){
        let period=periods.get(periodId);
        if(!period){period={id:periodId,country:span.country,from:span.from,to:span.to,days:span.days,kind:span.kind,holidays:span.holidays.slice(),closures:span.closures.slice(),estimated:span.estimated,orders:new Set(),qty:0};periods.set(periodId,period);}
        period.orders.add(String(entry.order||entry.ref));period.qty+=qty;
      }
    }
    items.sort((a,b)=>a.date.localeCompare(b.date)||a.order.localeCompare(b.order));
    const list=[...periods.values()].map(period=>({...period,orders:period.orders.size}))
      .sort((a,b)=>a.from.localeCompare(b.from)||a.country.localeCompare(b.country)||a.to.localeCompare(b.to)||a.id.localeCompare(b.id));
    return {counts,items,periods:list,total:items.length};
  }

  return Object.freeze({
    VERSION,MAX_CLOSURES,MAX_CLOSURE_DAYS,MAX_LABEL,MAX_MAKER,HORIZON_DAYS,UPCOMING_DAYS,
    DEFAULT_WEEKLY_REST,DEFAULT_RESTART,RESTART_LIMITS,
    countryCode,isoDate,addDays,weekday,normalizeWeekdays,makerKey,restartRules,
    validateSettings,normalizeSettings,weeklyRestFor,closuresOn,holidayCounts,assess,previousWorkingDay,
    restartRisk,suggestClosures,createEvaluator,summarizeConflicts,
  });
});
