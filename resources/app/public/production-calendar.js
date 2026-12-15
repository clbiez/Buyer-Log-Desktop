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
  const PREVIOUS_WORKING_DAY_LIMIT=45;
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
  function cleanLabel(value){return String(value==null?'':value).replace(/\s+/g,' ').trim().slice(0,MAX_LABEL);}
  function cleanId(value){return String(value==null?'':value).trim().replace(/[^A-Za-z0-9_-]/g,'').slice(0,48);}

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
    });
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
      let id=cleanId(item.id)||[country,from,to].join('-');
      if(ids.has(id))id=[id,closures.length].join('-');
      ids.add(id);
      closures.push({id,country,from,to,label:cleanLabel(item.label)});
    }
    closures.sort((a,b)=>a.country.localeCompare(b.country)||a.from.localeCompare(b.from)||a.to.localeCompare(b.to)||a.id.localeCompare(b.id));
    return {version:VERSION,weeklyRest,closures};
  }

  function weeklyRestFor(settings,country){
    const code=countryCode(country);
    if(!code)return [];
    const weekly=settings&&settings.weeklyRest;
    if(weekly&&Object.prototype.hasOwnProperty.call(weekly,code))return normalizeWeekdays(weekly[code]);
    return (DEFAULT_WEEKLY_REST[code]||[]).slice();
  }
  function closuresOn(settings,country,date){
    const code=countryCode(country),iso=isoDate(date);
    if(!code||!iso)return [];
    return (settings&&Array.isArray(settings.closures)?settings.closures:[])
      .filter(item=>item&&item.country===code&&item.from<=iso&&iso<=item.to)
      .map(item=>({id:item.id,label:item.label,from:item.from,to:item.to}));
  }
  // Yalnız ülke geneli resmi tatil sayılır (bölgesel/isteğe bağlı değil).
  function holidayCounts(row){
    if(!row||!row.date)return false;
    if(row.nationalHoliday===false||row.global===false)return false;
    const types=Array.isArray(row.holidayTypes)?row.holidayTypes:null;
    return !types||!types.length||types.some(type=>/public/i.test(String(type)));
  }

  /* input: {country, date, holidays, settings}
     holidays: o ülke için tatil satırları (dizi) ya da iso → satırlar fonksiyonu.
     Çalışılmayan gün değilse null döner. */
  function assess(input){
    const source=input||{};
    const country=countryCode(source.country),date=isoDate(source.date);
    if(!country||!date)return null;
    const rows=typeof source.holidays==='function'?source.holidays(date):source.holidays;
    const seen=new Set(),holidays=[];
    for(const row of Array.isArray(rows)?rows:[]){
      if(!holidayCounts(row)||String(row.date)!==date)continue;
      const name=String(row.name||row.localName||'').trim();
      const key=name.toLocaleLowerCase('en');
      if(!name||seen.has(key))continue;
      seen.add(key);
      holidays.push({name,estimated:row.estimated===true});
    }
    const closures=closuresOn(source.settings,country,date);
    const weeklyRest=weeklyRestFor(source.settings,country).includes(weekday(date));
    if(!holidays.length&&!closures.length&&!weeklyRest)return null;
    const level=closures.length?'closure':holidays.length?'holiday':'weekly';
    return {
      country,date,level,holidays,closures,weeklyRest,
      // Tahmin notu yalnız günü başka bir neden kesinleştirmiyorsa anlamlıdır.
      estimatedOnly:holidays.length>0&&holidays.every(item=>item.estimated)&&!closures.length&&!weeklyRest,
    };
  }

  /* Seçilen günden geriye doğru ilk çalışılan gün. Ex-Factory'yi tatilden
     ÖNCEYE almak yüklemeyi güvenli tarafta tutar. Bulunamazsa ''. */
  function previousWorkingDay(input){
    const source=input||{};
    let date=isoDate(source.date);
    if(!date||!countryCode(source.country))return '';
    for(let step=0;step<PREVIOUS_WORKING_DAY_LIMIT;step++){
      date=addDays(date,-1);
      if(!assess({...source,date}))return date;
    }
    return '';
  }

  return Object.freeze({
    VERSION,MAX_CLOSURES,MAX_CLOSURE_DAYS,MAX_LABEL,DEFAULT_WEEKLY_REST,
    countryCode,isoDate,addDays,weekday,normalizeWeekdays,
    validateSettings,normalizeSettings,weeklyRestFor,closuresOn,holidayCounts,assess,previousWorkingDay,
  });
});
