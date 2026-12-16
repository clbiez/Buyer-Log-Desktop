/* Buyer Log — BACKLOG V3 RAPOR MODELİ + EXCEL YAZICISI
 *
 * Saf modül: DOM yok, fetch yok. Backlog Genel Bakış paneli ve "Excel Backlog
 * V3" aynı toplulaştırmayı buradan okur; ekrandaki sayı ile Excel'deki sayı
 * ayrışamaz.
 *
 * Alan okuma kuralı:
 *  - Ortak boyutlar (Buyer, Buying Group, Üretici, Sezon, Klasman, Ülke,
 *    Yükleme Tipi, sipariş kimlikleri) BLCanonicalFields 'backlog' bağlamasıyla.
 *  - Operasyon alanları (statü, Adet, Antrepo, revize Ex-Factory, risk)
 *    teslimat motorunun kanonik Backlog şablon anahtarlarından (FIELDS);
 *    aşama sınıflandırması da onun stageOf'u ile yapılır (tek kaynak).
 *
 * Excel görsel dili Planlanan & Gerçekleşen raporuyla ortaktır
 * (BLPlanActualReport.excelKit + yerel grafik enjeksiyonu).
 */
(function attachBacklogV3Report(root, factory) {
  const isNode = typeof module === 'object' && module.exports && typeof require === 'function';
  let canonical = root && root.BLCanonicalFields;
  let planActual = root && root.BLPlanActualReport;
  let dateDimension = root && root.BLDateDimension;
  if (isNode) {
    canonical = require('./canonical-fields.js');
    try { require('./canonical-module-bindings.js')(canonical); } catch (_) { /* tarayıcı paketi zaten bağlar */ }
    planActual = require('./backlog-plan-actual-report.js');
    dateDimension = require('./date-dimension.js');
  }
  const api = factory(root, () => canonical || (root && root.BLCanonicalFields), () => planActual || (root && root.BLPlanActualReport),
    () => (root && root.BLBacklogDeliveryEngine) || (isNode ? require('./backlog-delivery-engine.js') : null),
    () => dateDimension || (root && root.BLDateDimension));
  if (isNode) module.exports = api;
  if (root) root.BLBacklogV3Report = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function createBacklogV3Report(root, canonicalApi, planActualApi, engineApi, dateDimensionApi) {
  'use strict';

  /* Aşamalar boru hattı sırasıyla: önce yüklenmemiş, sonra yolda, en sonda depo. */
  const STAGES = Object.freeze([
    { key:'PRODUCTION', color:'5980A6', tr:'Üretimde', en:'In Production', preLoad:true },
    { key:'LOADING', color:'8C6A1F', tr:'Yükleme Operasyonları', en:'Loading Operations' },
    { key:'IN_TRANSIT', color:'6D53A8', tr:'Yolda', en:'In Transit' },
    { key:'CUSTOMS', color:'C4AE86', tr:'Gümrük-Liman', en:'Customs & Port' },
    { key:'AWAITING_RETAIL_TRANSFER', color:'3F7A6C', tr:'Retaile Aktarım Bekliyor', en:'Awaiting Retail Transfer' },
    { key:'IN_WAREHOUSE', color:'3F7757', tr:'Depoda', en:'In Warehouse' },
    { key:'SHORTAGE', color:'A8453A', tr:'Eksik Yükleme', en:'Shortage', preLoad:true },
    { key:'UNKNOWN', color:'98A2B3', tr:'Durum Belirsiz', en:'Status Unknown' },
  ]);
  const STAGE_KEYS = STAGES.map(s => s.key);
  /* Operasyon boru hattı sırası (2026-12-16) tek yerde: STAGES dizisinin sırası. Önce ana
     akış, sonra aşama dışı istisnalar (Eksik Yükleme, Durum Belirsiz). Genel Bakış aşama
     akışı, lejant/çubuklar, pivot "Operasyon Aşaması", Sunum ve V3 Excel aynı sırayı izler. */
  const PIPELINE_ORDER = Object.freeze(STAGE_KEYS.slice());
  const PRE_LOAD = new Set(STAGES.filter(s => s.preLoad).map(s => s.key));
  /* Kırılım boyutları: kanonik alan kimlikleri. */
  const DIMENSIONS = Object.freeze(['buyer', 'buyingGroup', 'manufacturer', 'subManufacturer', 'season', 'category', 'country', 'deliveryType', 'line', 'importance']);
  /* Önem etiketi olmayan sipariş Regular'dır (public/order-importance.js). */
  const REGULAR_IMPORTANCE = 'Regular';
  /* Öncelik kırılımı DIMENSIONS'ta değildir: canonical alan değil, CP ortak
     öncelik dizininden gelen türetilmiş değerdir (app-main.js → BLCpPriorityIndex). */
  const PRIORITY_DIMENSION = 'priority';
  const TIMELINE_FIELDS = Object.freeze([
    { key:'exFactory', tr:'Ex-Factory (güncel)', en:'Ex-Factory (current)' },
    { key:'antrepo', tr:'Antrepo Giriş', en:'Warehouse Arrival' },
    { key:'retail', tr:'Retail Depo', en:'Retail Warehouse' },
    { key:'inStore', tr:'In-Store', en:'In-Store' },
  ]);
  /* Delivery engine yüklenmemişse kullanılan şablon anahtarları; engine
     yüklüyse onun FIELDS sözlüğü esas alınır. */
  const FALLBACK_FIELDS = Object.freeze({
    status:'GÜNCEL DURUM\n(STATUS)', revisedLoad:'REVİZE YÜKLEME TARİHİ\n(EX-FACTORY)', plannedLoad:'Orijinal Exfactory Merch Tarih',
    antrepo:'ANTREPO GİRİŞ TARİHİ', retail:'Retail Depo Tarih Yıl Ay Gün', inStore:'Model Bütçe Tarih Yıl Ay Gün', qty:'Adet',
  });
  const RISK_HEADER = 'RİSK\n(PRIORITY)';
  /* TEK TANIM SETİ (ürün sahibi kararı 2026-12-16): Backlog'daki üç ayrı
     "geç/risk" ölçüsü bilinçli olarak ayrı kalır ama her yüzeyde (Genel Bakış,
     Teslimat Riski, Sunum, Excel Backlog V3 › Tanımlar) aynı ad ve açıklamayla
     görünür. Ekran ipucu ve Excel Tanımlar sayfası bu sözlükten okur. */
  const DEFINITIONS = Object.freeze({
    total:{ tr:{ label:'Toplam adet', help:'Aktif kapsamdaki Backlog operasyon satırlarının Adet toplamı. Aşama çubuğundaki bölümlerin toplamı bu sayıya eşittir.' },
      en:{ label:'Total qty', help:'Sum of Quantity on the Backlog operational rows in the active scope. The stage bar segments add up to this number.' } },
    loaded:{ tr:{ label:'Yüklendi', help:'Üretimde ve Eksik Yükleme dışındaki adedin toplama oranı. IAS statüsü tanınmayan (Durum Belirsiz) satırlar da üretimi geçmiş sayılır ve aşama çubuğunda ayrıca görünür.' },
      en:{ label:'Loaded', help:'Share of quantity that is neither In Production nor Shortage. Rows whose IAS status is not recognised (Status Unknown) are also counted as past production and are shown separately in the stage bar.' } },
    overdue:{ tr:{ label:'Ex-F geçti · yüklenmedi', help:'Güncel Ex-Factory tarihi bugünden önce olduğu hâlde hâlâ Üretimde veya Eksik Yükleme aşamasındaki adet. Fabrika tarafındaki gecikmeyi gösterir.' },
      en:{ label:'Ex-F passed · not loaded', help:'Quantity still In Production or Shortage although its current Ex-Factory date is before today. Shows the delay on the factory side.' } },
    cpRisk:{ tr:{ label:'CP risk işaretli', help:'CP\'de RİSK (PRIORITY) alanı VAR olan satırların adedi. Ekibin elle işaretlediği risktir; tarih hesabı değildir.' },
      en:{ label:'CP risk-flagged', help:'Quantity of rows whose RISK (PRIORITY) field in CP is VAR. It is the risk the team flagged by hand, not a date calculation.' } },
    deliveryRisk:{ tr:{ label:'Mağaza teslim riski', help:'Teslimat Riski sekmesi: siparişin Retail depo hedefine yetişip yetişmeyeceği Ex-Factory ve yol süresi kuralıyla tahmin edilir (Zaten Gecikmiş, Gecikmesi Bekleniyor, Riskli). Yol süresi kuralı veya gerekli tarihi olmayan satırlar Hesaplanamıyor olur.' },
      en:{ label:'Store delivery risk', help:'Delivery Risk tab: whether an order reaches its Retail warehouse target is estimated from Ex-Factory and the transit time rule (Already Late, Expected Late, At Risk). Rows without a transit time rule or a required date are Unknown.' } },
    shortage:{ tr:{ label:'Eksik Yükleme', help:'IAS statüsü Eksik Yükleme olan adet: parsiyelin yüklenmeden kalan kısmı. Üretim sonrası aşamaya sayılmaz.' },
      en:{ label:'Shortage', help:'Quantity whose IAS status is Shortage: the part of a partial shipment that was left behind. Not counted as past production.' } },
    unknown:{ tr:{ label:'Durum Belirsiz', help:'IAS statüsü tanınmayan satırlar (ör. listede olmayan yeni bir statü). Statü eşlemesi eklenince doğru aşamaya geçer.' },
      en:{ label:'Status Unknown', help:'Rows whose IAS status is not recognised (e.g. a new status that is not mapped yet). They move to the right stage once the status is mapped.' } },
    special:{ tr:{ label:'Özel siparişler', help:'Regular dışında bir önem etiketi (BTS, Bayram …) taşıyan siparişler.' },
      en:{ label:'Special orders', help:'Orders that carry an importance tag other than Regular (BTS, holiday …).' } },
    priority:{ tr:{ label:'Öncelik', help:'CP ortak öncelik dizinindeki ana öncelik etiketi. CP\'de eşleşmeyen satırlar "CP öncelik etiketi yok" grubundadır.' },
      en:{ label:'Priority', help:'Main priority tag from the shared CP priority index. Rows without a CP match are in the "No CP priority tag" group.' } },
  });
  const DEFINITION_ORDER = Object.freeze(['total', 'loaded', 'overdue', 'cpRisk', 'deliveryRisk', 'shortage', 'unknown', 'special', 'priority']);
  function definition(key, lang) {
    const entry = DEFINITIONS[key];
    return entry ? (lang === 'en' ? entry.en : entry.tr) : { label:String(key || ''), help:'' };
  }
  const NO_PRIORITY_LABEL = Object.freeze({ tr:'(CP öncelik etiketi yok)', en:'(no CP priority tag)' });
  function noPriorityLabel(lang) { return lang === 'en' ? NO_PRIORITY_LABEL.en : NO_PRIORITY_LABEL.tr; }

  const num = value => { const n = Number(value); return Number.isFinite(n) ? n : 0; };
  const round = value => Math.round((num(value) + Number.EPSILON) * 100) / 100;
  const text = value => String(value == null ? '' : value).trim();
  const pick = (lang, item) => (lang === 'en' ? item.en : item.tr);
  function fields() { const eng = engineApi(); return (eng && eng.FIELDS) || FALLBACK_FIELDS; }
  // Saf fonksiyon; aynı kısa değerler (statü, risk) satır başına tekrarlanır.
  const TURK_CACHE = new Map();
  function turk(value) {
    const raw = text(value);
    const hit = TURK_CACHE.get(raw); if (hit !== undefined) return hit;
    const out = raw.toLocaleUpperCase('tr-TR').replace(/İ/g, 'I').replace(/Ş/g, 'S').replace(/Ğ/g, 'G').replace(/Ü/g, 'U').replace(/Ö/g, 'O').replace(/Ç/g, 'C').replace(/\s+/g, ' ');
    if (raw.length <= 160) { if (TURK_CACHE.size >= 20000) TURK_CACHE.clear(); TURK_CACHE.set(raw, out); }
    return out;
  }
  // "YYYY-MM-DDTHH:MM" ile başlayan metin; regex'ten önce ucuz karakter kontrolü.
  const TIMESTAMP_TEXT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
  function isTimestampText(value) {
    return typeof value === 'string' && value.length >= 16 && value.charCodeAt(4) === 45 && value.charCodeAt(10) === 84 && TIMESTAMP_TEXT.test(value);
  }
  function stageOf(status) {
    const eng = engineApi();
    if (eng && typeof eng.stageOf === 'function') { const s = eng.stageOf(status); if (STAGE_KEYS.includes(s)) return s; }
    const key = turk(status);
    if (!key) return 'UNKNOWN';
    if (key.includes('EKSIK')) return 'SHORTAGE';
    if (key.includes('URETIM')) return 'PRODUCTION';
    if (key.includes('YUKLEME')) return 'LOADING';
    if (key.includes('YOL')) return 'IN_TRANSIT';
    if (key.includes('GUMRUK')) return 'CUSTOMS';
    if (key.includes('RETAIL')) return 'AWAITING_RETAIL_TRANSFER';
    if (key.includes('DEPO')) return 'IN_WAREHOUSE';
    return 'UNKNOWN';
  }
  function stageLabel(key, lang) {
    const eng = engineApi(), labels = eng && eng.STAGE_LABELS && eng.STAGE_LABELS[lang === 'en' ? 'en' : 'tr'];
    if (labels && labels[key]) return labels[key];
    const s = STAGES.find(item => item.key === key);
    return s ? pick(lang, s) : key;
  }
  function dimLabel(id, lang) {
    const c = canonicalApi();
    return c && typeof c.label === 'function' ? c.label(id, lang) : id;
  }
  function canon(row, id, ctx) {
    if (ctx && ctx.canonReader) return text(ctx.canonReader(row, id));
    const c = canonicalApi();
    return c && typeof c.value === 'function' ? text(c.value(row, 'backlog', id)) : '';
  }
  /* #1079 WS6b — şema başına kanonik erişim (BL_READ_MODEL_BACKLOG).
     canonical-fields value() → rowLookup, satırda birebir bulunmayan her
     bağlama anahtarı için satırın TÜM anahtarlarını token'laştırıp tarıyordu:
     37,7k satır × 12 alan × 44 anahtar ≈ 0,56 sn tek blok. Backlog satırları
     aynı başlık şemasını paylaşır; alan → gerçek anahtar çözümü şema (Object.keys
     sırası) başına bir kez yapılır. Satır başına okuma value() ile birebir aynı
     kuraldır: bağlama anahtarları sırayla, önce birebir anahtar, yoksa token'ı eşit
     ilk anahtar; ilk boş olmayan (undefined/null/'' dışı) değer döner. Şema
     değişirse (farklı anahtar listesi) çözüm yeniden kurulur. */
  const BACKLOG_READ_MODEL_STORAGE_KEY = 'buyerlog.readModel.backlog.v1';
  function compiledCanonEnabled(ctx) {
    if (ctx && typeof ctx.compiledCanonical === 'boolean') return ctx.compiledCanonical;
    if (root && typeof root.BL_READ_MODEL_BACKLOG === 'boolean') return root.BL_READ_MODEL_BACKLOG;
    // Varsayılan AÇIK (kullanıcı kararı; parite 2k/30k, iki kapsam eşit). Geri dönüş:
    // window.BL_READ_MODEL_BACKLOG=false ya da tarayıcıda yerel tercih '0'.
    try { return !(root && root.document && root.localStorage && root.localStorage.getItem(BACKLOG_READ_MODEL_STORAGE_KEY) === '0'); } catch (_) { return true; }
  }
  function createCanonReader(c) {
    if (!c || typeof c.field !== 'function' || typeof c.bindingFor !== 'function' || typeof c.token !== 'function') return null;
    const bindingKeys = new Map();
    let shapeKeys = null, shapeOwn = null, shapeTokens = null, shapeResolved = null;
    const keysOf = id => {
      if (bindingKeys.has(id)) return bindingKeys.get(id);
      const fieldId = c.field(id) ? id : c.canonicalId('backlog', id);
      const binding = fieldId ? c.bindingFor('backlog', fieldId) : null;
      const keys = binding && Array.isArray(binding.keys) ? binding.keys.slice() : null;
      bindingKeys.set(id, keys);
      return keys;
    };
    const sameShape = keys => {
      if (!shapeKeys || shapeKeys.length !== keys.length) return false;
      for (let i = 0; i < keys.length; i += 1) if (shapeKeys[i] !== keys[i]) return false;
      return true;
    };
    return function read(row, id) {
      if (!row || typeof row !== 'object') return undefined;
      const keys = Object.keys(row);
      if (!sameShape(keys)) { shapeKeys = keys; shapeOwn = new Set(keys); shapeTokens = null; shapeResolved = new Map(); }
      let resolved = shapeResolved.get(id);
      if (resolved === undefined) {
        const wanted = keysOf(id);
        resolved = wanted ? wanted.map(key => {
          if (shapeOwn.has(key)) return key;
          if (!shapeTokens) shapeTokens = shapeKeys.map(k => c.token(k));
          const index = shapeTokens.indexOf(c.token(key));
          return index < 0 ? null : shapeKeys[index];
        }).filter(key => key !== null) : null;
        shapeResolved.set(id, resolved);
      }
      if (!resolved) return undefined;
      for (let i = 0; i < resolved.length; i += 1) {
        const v = row[resolved[i]];
        if (v !== undefined && v !== null && v !== '') return v;
      }
      return undefined;
    };
  }
  /* Tarih değeri takvim gününe (YYYY-MM-DD) çevrilir; saat dilimi kaydırmaz. */
  function dayIso(value) {
    if (value == null || value === '') return '';
    if (value instanceof Date) {
      if (Number.isNaN(value.getTime())) return '';
      const utcMidnight = value.getUTCHours() === 0 && value.getUTCMinutes() === 0;
      const localMidnight = value.getHours() === 0 && value.getMinutes() === 0;
      const d = utcMidnight && !localMidnight
        ? [value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate()]
        : [value.getFullYear(), value.getMonth() + 1, value.getDate()];
      return d[0] + '-' + String(d[1]).padStart(2, '0') + '-' + String(d[2]).padStart(2, '0');
    }
    const raw = text(value);
    // JSON zaman damgası ("2026-03-09T21:00:00.000Z" = TR'de 10.03) önce Date'e
    // çevrilir; ilk 10 karakter UTC günüdür ve UTC+X'te bir gün geride kalır.
    if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(raw)) { const parsed = new Date(raw); if (!Number.isNaN(parsed.getTime())) return dayIso(parsed); }
    let m = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return m[1] + '-' + m[2] + '-' + m[3];
    m = raw.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (m) return m[1] + '-' + m[2] + '-' + m[3];
    m = raw.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/);
    if (m) return m[3] + '-' + m[2].padStart(2, '0') + '-' + m[1].padStart(2, '0');
    return '';
  }
  function ordinal(iso) {
    const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return m ? Math.floor(Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000) : null;
  }
  function isoFromOrdinal(ord) { return new Date(ord * 86400000).toISOString().slice(0, 10); }
  function todayIso(now) { return dayIso(now instanceof Date ? now : new Date()); }

  /* Bir Backlog şablon satırını rapor kaydına çevirir. */
  function normalizeRow(row, context) {
    const F = fields(), ctx = context || {};
    const status = text(row && row[F.status]);
    const stage = stageOf(status);
    const exFactory = dayIso(row && row[F.revisedLoad]) || dayIso(ctx.canonReader ? ctx.canonReader(row, 'exFactory') : canonicalApi() && canonicalApi().value(row, 'backlog', 'exFactory')) || dayIso(row && row[F.plannedLoad]);
    const meta = row && row._backlogExcel && typeof row._backlogExcel === 'object' ? row._backlogExcel : {};
    const item = {
      row, status, stage, qty:Math.max(0, num(row && row[F.qty])),
      orderCode:canon(row, 'orderCode', ctx), modelName:canon(row, 'modelName', ctx), colourCode:canon(row, 'colourCode', ctx), colour:canon(row, 'colour', ctx),
      exFactory, plannedExFactory:dayIso(row && row[F.plannedLoad]),
      antrepo:dayIso(row && row[F.antrepo]), retail:dayIso(row && row[F.retail]), inStore:dayIso(row && row[F.inStore]),
      risk:turk(row && row[RISK_HEADER]) === 'VAR',
      transitOverdue:meta.transitOverdue === true,
      exInheritedFrom:text(meta.exFactoryInheritedFrom),
    };
    DIMENSIONS.forEach(id => { item[id] = canon(row, id, ctx); });
    item.season = canon(row, 'season', ctx);
    // Özel sipariş: Regular dışında bir önem etiketi taşıyan satır (BTS, Bayram …).
    if (!item.importance) item.importance = REGULAR_IMPORTANCE;
    item.special = turk(item.importance) !== turk(REGULAR_IMPORTANCE);
    // Sunucu tarihleri gün metni olarak gönderir; saatli ham değer bir veri yolu hatasıdır.
    item.rawTimestampFields = Object.keys(row || {}).filter(key => key[0] !== '_' && isTimestampText(row[key]));
    item.lineId = [item.orderCode, item.modelName, item.colourCode].join('\u001f');
    const today = ctx.todayOrdinal != null ? ctx.todayOrdinal : ordinal(ctx.today || todayIso());
    const exOrd = ordinal(exFactory);
    item.overdueNotLoaded = PRE_LOAD.has(stage) && exOrd != null && today != null && exOrd < today;
    item.overdueDays = item.overdueNotLoaded ? today - exOrd : 0;
    return item;
  }
  function normalizeRows(rows, context) {
    // "Bugün" bir kez hesaplanır; eskiden her satırda yeni Date + metin dönüşümü yapılıyordu.
    const ctx = { ...(context || {}) };
    if (ctx.todayOrdinal == null) ctx.todayOrdinal = ordinal(ctx.today || todayIso());
    // Anahtar açıkken kanonik alan çözümü bu çağrı içinde şema başına bir kez yapılır.
    if (!ctx.canonReader && compiledCanonEnabled(ctx)) ctx.canonReader = createCanonReader(canonicalApi());
    return (Array.isArray(rows) ? rows : []).map(row => normalizeRow(row, ctx));
  }

  function emptyStages() { const out = {}; STAGE_KEYS.forEach(k => { out[k] = 0; }); return out; }
  function summarize(items) {
    const out = { qty:0, lines:0, orders:0, rows:0, stages:emptyStages(), stageLines:emptyStages(), riskQty:0, overdueQty:0, overdueLines:0, transitOverdueQty:0, loadedQty:0, preLoadQty:0,
      riskOrders:0, specialQty:0, specialOrders:0, specialLines:0, specialRiskQty:0, specialRiskOrders:0, specialOverdueQty:0 };
    const lines = new Set(), orders = new Set(), overdueLines = new Set(), stageLines = {};
    const riskOrders = new Set(), specialOrders = new Set(), specialLines = new Set(), specialRiskOrders = new Set();
    STAGE_KEYS.forEach(k => { stageLines[k] = new Set(); });
    (items || []).forEach(item => {
      out.rows += 1; out.qty += item.qty;
      out.stages[item.stage] += item.qty;
      stageLines[item.stage].add(item.lineId);
      lines.add(item.lineId); if (item.orderCode) orders.add(item.orderCode);
      if (item.risk) { out.riskQty += item.qty; riskOrders.add(item.orderCode || item.lineId); }
      if (item.transitOverdue) out.transitOverdueQty += item.qty;
      if (item.special) {
        out.specialQty += item.qty; specialLines.add(item.lineId); specialOrders.add(item.orderCode || item.lineId);
        if (item.risk) { out.specialRiskQty += item.qty; specialRiskOrders.add(item.orderCode || item.lineId); }
        if (item.overdueNotLoaded) out.specialOverdueQty += item.qty;
      }
      if (item.overdueNotLoaded) { out.overdueQty += item.qty; overdueLines.add(item.lineId); }
      if (PRE_LOAD.has(item.stage)) out.preLoadQty += item.qty; else out.loadedQty += item.qty;
    });
    out.lines = lines.size; out.orders = orders.size; out.overdueLines = overdueLines.size;
    out.riskOrders = riskOrders.size; out.specialOrders = specialOrders.size; out.specialLines = specialLines.size; out.specialRiskOrders = specialRiskOrders.size;
    STAGE_KEYS.forEach(k => { out.stages[k] = round(out.stages[k]); out.stageLines[k] = stageLines[k].size; });
    ['qty', 'riskQty', 'overdueQty', 'transitOverdueQty', 'loadedQty', 'preLoadQty', 'specialQty', 'specialRiskQty', 'specialOverdueQty'].forEach(k => { out[k] = round(out[k]); });
    out.loadedPct = out.qty > 0 ? out.loadedQty / out.qty : null;
    return out;
  }
  /* Özel siparişlerin etiket bazında ayrı değerlendirmesi: "100 riskli siparişin
     30'u özel" uyarısı ve Excel Özet bölümü bu listeyi okur. Regular dahil edilmez. */
  function importanceSummary(items) {
    const special = (items || []).filter(item => item.special);
    return groupBy(special, 'importance', { blank:REGULAR_IMPORTANCE }).map(g => ({ ...g, riskItems:g.items.filter(it => it.risk) }));
  }
  function groupBy(items, key, options) {
    const opts = options || {}, blank = opts.blank || '(boş)', map = new Map();
    (items || []).forEach(item => {
      const name = text(item[key]) || blank;
      if (!map.has(name)) map.set(name, []);
      map.get(name).push(item);
    });
    const list = [...map.entries()].map(([name, list2]) => ({ name, items:list2, ...summarize(list2) }));
    list.sort((a, b) => (b.qty - a.qty) || a.name.localeCompare(b.name, 'tr', { numeric:true }));
    return opts.limit ? list.slice(0, opts.limit) : list;
  }
  /* LCW Merch Calendar yüklüyse iş dönemi onun anahtarıdır. Takvim yoksa
     eski Gregorian/ISO davranışı korunur; GLB yalnız ikincil referanstır. */
  function bucketOf(iso, granularity) {
    const ord = ordinal(iso);
    if (ord == null) return null;
    const dim = dateDimensionApi && dateDimensionApi();
    if (dim && dim.hasMerchCalendar && dim.hasMerchCalendar()) {
      const period = dim.describe(iso);
      if (!period || !period.businessValid) return null;
      if (granularity === 'month') {
        const range = dim.businessMonthRange(iso);
        return range ? { key:period.monthKey, start:range.start, end:range.end, period } : null;
      }
      const range = dim.businessWeekRange(iso);
      return range ? { key:period.weekKey, start:range.start, end:range.end, period } : null;
    }
    if (granularity === 'month') { const key = iso.slice(0, 7) + '-01'; return { key, start:key }; }
    const weekday = (new Date(ord * 86400000).getUTCDay() + 6) % 7;
    const start = isoFromOrdinal(ord - weekday);
    return { key:start, start };
  }
  function isoWeekNo(startIso) {
    const d = new Date(startIso + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + 3);
    const firstThursday = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
    return 1 + Math.round(((d - firstThursday) / 86400000 - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7);
  }
  /* ISO hafta yılı: haftanın perşembesinin yılı (29.12.2025 haftası 2026-H1'dir). */
  function isoWeekYear(startIso) {
    const d = new Date(startIso + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + 3 - ((d.getUTCDay() + 6) % 7));
    return d.getUTCFullYear();
  }
  /* withYear: Excel'de yıl dönümünde haftalar karışmasın diye etiket hafta yılıyla
     başlar ("2026 · H1 · 29.12"); ekrandaki kısa eksen etiketi değişmez. */
  function bucketLabel(bucket, granularity, lang, withYear) {
    if (!bucket) return lang === 'en' ? 'No date' : 'Tarih yok';
    if (bucket.period) {
      if (granularity === 'month') return lang === 'en' ? bucket.period.monthLabelEn : bucket.period.monthLabelTr;
      const start = bucket.start.split('-');
      return (withYear && bucket.period.lcwYear ? bucket.period.lcwYear + ' · ' : '') + (lang === 'en' ? 'W' : 'H') + bucket.period.lcwWeek + ' · ' + start[2] + '.' + start[1];
    }
    const [y, m, d] = bucket.start.split('-');
    if (granularity === 'month') return m + '.' + y;
    return (withYear ? isoWeekYear(bucket.start) + ' · ' : '') + (lang === 'en' ? 'W' : 'H') + isoWeekNo(bucket.start) + ' · ' + d + '.' + m;
  }
  function timeline(items, field, options) {
    const opts = options || {}, granularity = opts.granularity === 'month' ? 'month' : 'week', map = new Map();
    (items || []).forEach(item => {
      const b = bucketOf(item[field] || '', granularity), key = b ? b.key : '';
      if (!key && opts.skipBlank !== false) return;
      if (!map.has(key)) map.set(key, { bucket:b, items:[] });
      map.get(key).items.push(item);
    });
    const today = ordinal(opts.today || todayIso());
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([key, v]) => ({
      key, start:v.bucket ? v.bucket.start : '', end:v.bucket ? (v.bucket.end || v.bucket.start) : '', label:bucketLabel(v.bucket, granularity, opts.lang, opts.withYear === true),
      past:v.bucket ? ordinal(v.bucket.end || v.bucket.start) < today : false,
      items:v.items, ...summarize(v.items),
    }));
  }

  /* Veri kalitesi: rapora girmeden önce yakalanması gereken hatalı kayıtlar.
     Her kontrol satır listesini taşır; panel tıklanınca bu satırları açar,
     Excel'de "Veri Kalitesi" sayfası olarak yazılır. */
  const QUALITY_CHECKS = Object.freeze([
    { key:'blankSeason', tr:'Sezon boş', en:'Season blank', test:it => !text(it.season) },
    { key:'blankExFactory', tr:'Ex-Factory tarihi yok', en:'Ex-Factory date missing', test:it => !it.exFactory },
    { key:'exInherited', tr:'ASAS\'ta Ex-Factory yok · aynı PO\'nun diğer renginden alındı', en:'No Ex-Factory in ASAS · taken from another colour of the PO', test:it => Boolean(it.exInheritedFrom) },
    { key:'blankRetail', tr:'Retail Depo tarihi yok', en:'Retail warehouse date missing', test:it => !it.retail },
    { key:'retailBeforeEx', tr:'Retail tarihi Ex-Factory\'den önce', en:'Retail date before Ex-Factory', test:it => it.retail && it.exFactory && it.retail < it.exFactory },
    { key:'rawTimestamp', tr:'Tarih alanında saatli ham değer', en:'Raw timestamp in a date field', test:it => it.rawTimestampFields && it.rawTimestampFields.length > 0 },
  ]);
  function dataQuality(items) {
    return QUALITY_CHECKS.map(check => {
      const rows = (items || []).filter(check.test);
      return { key:check.key, tr:check.tr, en:check.en, count:rows.length, qty:round(rows.reduce((t, it) => t + it.qty, 0)), items:rows };
    }).filter(issue => issue.count > 0);
  }

  /* ------------------------------------------- Genel Bakış görünüm modeli */
  /* #1079 WS6c — Backlog Genel Bakış (V3) panelinin çizdiği her sayı buradan gelir.
     Anahtar açıkken (BL_READ_MODEL_BACKLOG_V3) bu fonksiyonlar yerel arka ucun
     okuma modeli işçisinde çalışır ve tarayıcıya yalnız sonuç gider; kapalıyken
     panel aynı fonksiyonları tarayıcıdaki satırlarla çağırır. Mantık iki kez
     yazılmaz: analiz filtresi, öncelik etiketi gruplaması ve drill-down seçimi
     panelden (backlog-overview.js) buraya taşındı. Kullanıcıya özel öncelik
     kataloğu (etiket adı, sıra) yalnız tarayıcıda bilinir: sıra `ranks` ile
     gelir, adlar çizimde verilir. */
  const PRIORITY_TILE_LIMIT = 8;
  const ON_TRACK = 'ON_TRACK';
  function filterValueKey(value) {
    if (value == null || value === '') return '';
    if (value instanceof Date && !Number.isNaN(value.getTime())) return dayIso(value) || String(value);
    if (typeof value === 'object') { try { return JSON.stringify(value); } catch (_) { return String(value); } }
    return String(value);
  }
  function filterHasCriteria(filter) {
    return !!filter && (Array.isArray(filter.values) && filter.values.length > 0 || !!filter.from || !!filter.to);
  }
  function filterRawValue(item, filter) { return item && item.row ? item.row[filter.rowKey] : null; }
  function filterDay(value) { try { return dayIso(value) || ''; } catch (_) { return ''; } }
  /* Sütunun tarih mi değer mi olduğu: sunucu faset türü bilinmiyorsa ilk 160 dolu değerden. */
  function inferFilterKind(baseItems, filter) {
    const rows = Array.isArray(baseItems) ? baseItems : [], values = [];
    for (const item of rows) {
      const value = filterRawValue(item, filter);
      if (value != null && value !== '') values.push(value);
      if (values.length >= 160) break;
    }
    if (!values.length) return /tarih|date|factory|arrival|depo|store|opd|handover/i.test(String(filter.header || filter.label || '')) ? 'date' : 'values';
    let dates = 0;
    for (const value of values) if (filterDay(value)) dates++;
    return dates / values.length >= 0.8 ? 'date' : 'values';
  }
  function importanceScopeOf(value) { return ['special', 'regular'].includes(value) ? value : 'all'; }
  /* opts: { importanceScope, filters, filterKinds:{id:kind} } — filterKinds tarayıcının
     /api/backlog-filter-values faset türüdür; yoksa baseItems'tan çıkarılır. */
  function applyAnalysisFilters(baseItems, options) {
    const opts = options || {};
    let out = Array.isArray(baseItems) ? baseItems.slice() : [];
    const scope = importanceScopeOf(opts.importanceScope);
    if (scope === 'special') out = out.filter(item => item.special);
    else if (scope === 'regular') out = out.filter(item => !item.special);
    const kinds = opts.filterKinds && typeof opts.filterKinds === 'object' ? opts.filterKinds : {};
    for (const filter of Array.isArray(opts.filters) ? opts.filters : []) {
      if (!filterHasCriteria(filter)) continue;
      const kind = Object.prototype.hasOwnProperty.call(kinds, filter.id) ? kinds[filter.id] : inferFilterKind(baseItems, filter);
      if (kind === 'date' && (filter.from || filter.to)) {
        out = out.filter(item => {
          const day = filterDay(filterRawValue(item, filter));
          if (!day) return false;
          if (filter.from && day < filter.from) return false;
          if (filter.to && day > filter.to) return false;
          return true;
        });
      } else if (Array.isArray(filter.values) && filter.values.length) {
        const selected = new Set(filter.values.map(String));
        out = out.filter(item => selected.has(filterValueKey(filterRawValue(item, filter))));
      }
    }
    return out;
  }
  /* Öncelik dizini isabeti → satır alanları. resolveTags: BLOrderDecisionEngine.resolvePriorityTags. */
  function priorityAnnotation(hit, resolveTags) {
    const code = hit && hit.priority || '';
    const trackingTags = hit && Array.isArray(hit.trackingTags) ? hit.trackingTags.filter(tag => tag && tag !== code) : [];
    const resolved = typeof resolveTags === 'function' ? resolveTags(code, hit && hit.priorityTags, trackingTags) : null;
    return { priorityCode:code, prioritySource:hit && hit.source || '', trackingTags, priorityTags:resolved && Array.isArray(resolved.visible) ? resolved.visible : [] };
  }
  function applyPriorityAnnotation(item, annotation) {
    const a = annotation || priorityAnnotation(null);
    item.priorityCode = a.priorityCode; item.prioritySource = a.prioritySource;
    item.trackingTags = a.trackingTags.slice(); item.priorityTags = a.priorityTags.slice();
  }
  function rankOf(ranks, code) { const r = ranks && Object.prototype.hasOwnProperty.call(ranks, code) ? Number(ranks[code]) : NaN; return Number.isFinite(r) ? r : 99; }
  const orderKeyOf = item => item.orderCode || item.lineId;
  const rawQty = list => list.reduce((t, it) => t + (Number(it.qty) || 0), 0);
  /* Yolunda dışındaki bütün öncelik ve takip etiketleri, kullanıcının katalog sırasıyla. */
  function priorityTagGroups(items, ranks) {
    const map = new Map();
    for (const item of items || []) for (const code of item.priorityTags || []) {
      if (code === ON_TRACK) continue;
      if (!map.has(code)) map.set(code, []);
      map.get(code).push(item);
    }
    return [...map.entries()].map(([code, group]) => ({ code, items:group, qty:rawQty(group), orders:new Set(group.map(orderKeyOf)).size }))
      .filter(g => g.qty > 0)
      .sort((a, b) => rankOf(ranks, a.code) - rankOf(ranks, b.code) || a.code.localeCompare(b.code));
  }
  /* Operasyon dağılımında her satır yalnız ANA önceliğiyle sayılır. */
  function priorityGroupsOf(items, ranks) {
    const byCode = new Map();
    for (const it of items || []) { const code = it.priorityCode || ''; if (!byCode.has(code)) byCode.set(code, []); byCode.get(code).push(it); }
    return [...byCode.entries()].map(([code, group]) => ({ code, items:group, ...summarize(group) }))
      .sort((a, b) => (a.code ? rankOf(ranks, a.code) : 999) - (b.code ? rankOf(ranks, b.code) : 999) || b.qty - a.qty);
  }
  function trackingTotals(items, ranks) {
    const map = new Map();
    for (const it of items || []) for (const code of it.trackingTags || []) { const e = map.get(code) || { code, qty:0 }; e.qty += Number(it.qty) || 0; map.set(code, e); }
    return [...map.values()].sort((a, b) => rankOf(ranks, a.code) - rankOf(ranks, b.code));
  }
  const TIMELINE_DIMENSIONS = Object.freeze(['buyingGroup', 'buyer', PRIORITY_DIMENSION]);
  const blankLabel = lang => (lang === 'en' ? '(blank)' : '(boş)');
  const stripItems = group => { const { items:_, riskItems:__, ...rest } = group; return rest; };
  function dimensionGroups(items, dim, opts) {
    return dim === PRIORITY_DIMENSION ? priorityGroupsOf(items, opts.ranks) : groupBy(items, dim, { blank:blankLabel(opts.lang) });
  }
  const groupRef = (dim, g) => (dim === PRIORITY_DIMENSION ? { code:g.code } : { name:g.name });
  /* opts: { lang, groupBy, timeField, granularity, timelineDimension, importanceScope,
     filters, filterKinds, priorityReady, ranks, today }. Satır listesi (items) taşımaz. */
  function panelModel(baseItems, options) {
    const opts = options || {}, lang = opts.lang === 'en' ? 'en' : 'tr', ranks = opts.ranks || {};
    const gopts = { lang, ranks };
    const items = applyAnalysisFilters(baseItems, opts);
    const filterKinds = {};
    for (const filter of Array.isArray(opts.filters) ? opts.filters : []) {
      if (filter && filter.id) filterKinds[filter.id] = opts.filterKinds && Object.prototype.hasOwnProperty.call(opts.filterKinds, filter.id) ? opts.filterKinds[filter.id] : inferFilterKind(baseItems, filter);
    }
    const out = { count:items.length, baseCount:Array.isArray(baseItems) ? baseItems.length : 0, filterKinds };
    if (!items.length) return out;
    out.total = summarize(items);
    if (opts.priorityReady) {
      const tags = priorityTagGroups(items, ranks);
      out.priority = { tags:tags.map(g => {
        let cpQty = 0, ordersQty = 0;
        for (const it of g.items) { if (it.prioritySource === 'orders') ordersQty += Number(it.qty) || 0; else cpQty += Number(it.qty) || 0; }
        return { code:g.code, qty:g.qty, orders:g.orders, cpQty, ordersQty };
      }) };
      if (tags.length > PRIORITY_TILE_LIMIT) {
        const rest = tags.slice(PRIORITY_TILE_LIMIT - 1);
        out.priority.rest = { codes:rest.map(g => g.code), qty:rawQty([...new Set(rest.flatMap(g => g.items))]) };
      }
    }
    out.special = importanceSummary(items).filter(g => g.riskItems.length).map(g => ({ name:g.name, riskOrders:new Set(g.riskItems.map(orderKeyOf)).size, riskQty:rawQty(g.riskItems) }));
    out.quality = dataQuality(items).map(issue => ({ key:issue.key, tr:issue.tr, en:issue.en, count:issue.count }));
    const groupKey = [...DIMENSIONS, PRIORITY_DIMENSION].includes(opts.groupBy) ? opts.groupBy : 'buyer';
    out.group = { key:groupKey, groups:dimensionGroups(items, groupKey, gopts).map(g => ({ ...groupRef(groupKey, g), ...stripItems(g) })) };
    const field = (TIMELINE_FIELDS.find(f => f.key === opts.timeField) || TIMELINE_FIELDS[0]).key;
    const granularity = opts.granularity === 'month' ? 'month' : 'week';
    const dimension = TIMELINE_DIMENSIONS.includes(opts.timelineDimension) ? opts.timelineDimension : 'buyingGroup';
    const series = timeline(items, field, { granularity, lang, today:opts.today });
    out.timeline = {
      field, granularity, dimension,
      names:dimensionGroups(items, dimension, gopts).map(g => groupRef(dimension, g)),
      buckets:series.map(b => {
        const bucket = { ...stripItems(b), dims:dimensionGroups(b.items, dimension, gopts).map(g => ({ ...groupRef(dimension, g), qty:g.qty })) };
        if (dimension === PRIORITY_DIMENSION) bucket.tracking = trackingTotals(b.items, ranks);
        return bucket;
      }),
    };
    return out;
  }
  /* Drill-down tanımı → satırlar (panelModel ile aynı filtrelenmiş küme üzerinde).
     spec.k: all | stages | overdue | cpRisk | special | tags | quality | risk | group | bucket */
  function selectItems(baseItems, spec, options) {
    const opts = options || {}, s = spec && typeof spec === 'object' ? spec : {}, lang = opts.lang === 'en' ? 'en' : 'tr';
    const items = applyAnalysisFilters(baseItems, opts), blank = blankLabel(lang);
    const inGroup = (it, dim, ref) => (dim === PRIORITY_DIMENSION ? (it.priorityCode || '') === String(ref.code || '') : (text(it[dim]) || blank) === String(ref.name));
    switch (s.k) {
      case 'all': return items;
      case 'stages': { const set = new Set(Array.isArray(s.stages) ? s.stages : []); return items.filter(it => set.has(it.stage)); }
      case 'overdue': return items.filter(it => it.overdueNotLoaded);
      case 'cpRisk': return items.filter(it => it.risk);
      case 'special': return items.filter(it => it.special);
      case 'tags': { const set = new Set(Array.isArray(s.codes) ? s.codes : []); return items.filter(it => (it.priorityTags || []).some(code => set.has(code))); }
      case 'quality': { const check = QUALITY_CHECKS.find(c => c.key === s.key); return check ? items.filter(check.test) : []; }
      case 'risk': return items.filter(it => it.special && (text(it.importance) || REGULAR_IMPORTANCE) === String(s.name) && it.risk);
      case 'group': {
        const dim = [...DIMENSIONS, PRIORITY_DIMENSION].includes(s.dim) ? s.dim : null;
        if (!dim) return [];
        return items.filter(it => inGroup(it, dim, s) && (!s.stage || it.stage === s.stage));
      }
      case 'bucket': {
        const field = TIMELINE_FIELDS.some(f => f.key === s.field) ? s.field : null, granularity = s.granularity === 'month' ? 'month' : 'week';
        const dim = s.dim && TIMELINE_DIMENSIONS.includes(s.dim) ? s.dim : null;
        if (!field || !s.key) return [];
        return items.filter(it => { const b = bucketOf(it[field] || '', granularity); return !!b && b.key === s.key && (!s.stage || it.stage === s.stage) && (!dim || inGroup(it, dim, s)); });
      }
      default: return [];
    }
  }
  /* Çekmecenin sırası ve özeti: gecikme günü, sonra adet (azalan); ilk `limit` satır çizilir. */
  function drawerPayload(list, limit) {
    const sorted = (Array.isArray(list) ? list : []).slice().sort((a, b) => (b.overdueDays - a.overdueDays) || (b.qty - a.qty));
    const max = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.floor(Number(limit)) : sorted.length;
    return { summary:summarize(sorted), count:sorted.length, rows:sorted.slice(0, max), list:sorted };
  }

  /* -------------------------------------------------------------- Excel */
  function kit() {
    const pa = planActualApi();
    if (!pa || !pa.excelKit) throw new Error((typeof appLang!=='undefined'&&appLang==='en') ? 'The Plan vs Actual Excel kit is not loaded.' : 'Planlanan & Gerçekleşen Excel kiti yüklenmedi.');
    return pa;
  }
  function buildWorkbook(input, ExcelJS, options) {
    const opts = options || {}, lang = opts.lang === 'en' ? 'en' : 'tr';
    const L = (tr, en) => (lang === 'en' ? en : tr);
    if (!ExcelJS || typeof ExcelJS.Workbook !== 'function') throw new Error(L('ExcelJS yüklenmedi.', 'ExcelJS is not loaded.'));
    const PA = kit(), K = PA.excelKit, C = K.COLORS, FONT = K.FONT;
    const today = opts.today || todayIso();
    const items = normalizeRows(input.rows, { today });
    /* Öncelik kırılımı: çağıran CP ortak öncelik dizinini (lookup/label/rank)
       verirse satırlar ana öncelik + takip etiketleriyle işaretlenir. Kurallar
       burada değerlendirilmez; dizin yoksa rapor eskisi gibi kalır. */
    const priorityApi = input.priority && typeof input.priority.lookup === 'function' ? input.priority : null;
    const priorityLabelOf = code => (priorityApi && typeof priorityApi.label === 'function' && priorityApi.label(code)) || code;
    const priorityRankOf = code => { const rank = priorityApi && typeof priorityApi.rank === 'function' ? Number(priorityApi.rank(code)) : NaN; return Number.isFinite(rank) ? rank : 999; };
    if (priorityApi) items.forEach(item => {
      let hit = null;
      try { hit = priorityApi.lookup(item.orderCode, item.modelName, item.colourCode); } catch (_) { hit = null; }
      item.priorityCode = hit && hit.priority ? String(hit.priority) : '';
      item[PRIORITY_DIMENSION] = item.priorityCode ? priorityLabelOf(item.priorityCode) : noPriorityLabel(lang);
      item.trackingTagsText = (hit && Array.isArray(hit.trackingTags) ? hit.trackingTags : []).filter(code => code && code !== item.priorityCode).map(priorityLabelOf).join(', ');
    });
    const dimName = id => (id === PRIORITY_DIMENSION ? L('Öncelik', 'Priority') : dimLabel(id, lang));
    const groupsFor = id => {
      const list = groupBy(items, id, { blank:L('(boş)', '(blank)') });
      if (id === PRIORITY_DIMENSION) list.sort((a, b) => priorityRankOf(a.items[0] && a.items[0].priorityCode || '') - priorityRankOf(b.items[0] && b.items[0].priorityCode || '') || b.qty - a.qty);
      return list;
    };
    const total = summarize(items);
    const wb = opts.workbook || new ExcelJS.Workbook();
    if (!opts.workbook) { wb.creator = 'Buyer Log'; wb.created = new Date(); }
    const legacySheets = wb.worksheets.slice();
    const v3Sheets = [], charts = [];
    const addSheet = (name, config) => { const ws = wb.addWorksheet(name.slice(0, 31), config); v3Sheets.push(ws); return ws; };
    const stageFill = key => 'FF' + (STAGES.find(s => s.key === key) || STAGES[STAGES.length - 1]).color;
    const subtitle = [
      input.filterText ? L('Filtre', 'Filter') + ': ' + input.filterText : L('Filtre: Backlog ekranındaki aktif kapsam', 'Filter: active Backlog scope'),
      L('Rapor tarihi', 'Report date') + ': ' + today.split('-').reverse().join('.'),
      L(total.rows + ' operasyon satırı', total.rows + ' operational rows'),
    ].join('   ·   ');

    /* ---- 1) Backlog Özet ---- */
    const dash = addSheet(L('Backlog Özet', 'Backlog Summary'), { views:[{ showGridLines:false, zoomScale:90 }], properties:{ tabColor:{ argb:C.navy } } });
    dash.getColumn(1).width = 2;
    for (let c = 2; c <= 17; c += 1) dash.getColumn(c).width = 11.5;
    K.sheetTitle(dash, L('Backlog V3 · Operasyon Görünümü', 'Backlog V3 · Operations View'), subtitle, 17);
    const transitQty = total.stages.IN_TRANSIT + total.stages.CUSTOMS;
    const arrivedQty = total.stages.IN_WAREHOUSE + total.stages.AWAITING_RETAIL_TRANSFER;
    const tiles = [
      [L('Toplam adet', 'Total qty'), total.qty, '#,##0', C.navy, L(total.orders + ' sipariş · ' + total.lines + ' satır', total.orders + ' orders · ' + total.lines + ' lines')],
      [L('Yüklenen oranı', 'Loaded share'), total.loadedPct, '0.0%', C.green, L('Üretim/eksik dışı · Durum Belirsiz dahil', 'Beyond production/shortage · incl. Status Unknown')],
      [L('Üretimde', 'In production'), total.stages.PRODUCTION, '#,##0', 'FF5980A6', ''],
      [L('Yükleme operasyonları', 'Loading operations'), total.stages.LOADING, '#,##0', C.gold, ''],
      [L('Yolda + Gümrük', 'In transit + customs'), transitQty, '#,##0', 'FF6D53A8', ''],
      [L('Depoda + Retail bekleyen', 'Warehouse + awaiting retail'), arrivedQty, '#,##0', C.green, ''],
      [L('Ex-F geçti · yüklenmedi', 'Ex-F passed · not loaded'), total.overdueQty, '#,##0', C.red, L(total.overdueLines + ' satır', total.overdueLines + ' lines')],
      [L('CP risk işaretli adet', 'CP risk-flagged qty'), total.riskQty, '#,##0', C.red, L(`${total.riskOrders} sipariş · özel ${total.specialRiskOrders}`, `${total.riskOrders} orders · special ${total.specialRiskOrders}`)],
    ];
    tiles.forEach((tile, i) => {
      const c0 = 2 + i * 2, c1 = c0 + 1;
      [4, 5, 6].forEach(r => dash.mergeCells(r, c0, r, c1));
      const label = dash.getCell(4, c0), value = dash.getCell(5, c0), foot = dash.getCell(6, c0);
      label.value = tile[0]; label.font = { name:FONT, size:8.5, bold:true, color:{ argb:C.ink2 } };
      value.value = tile[1] == null ? '—' : tile[1]; value.numFmt = tile[2]; value.font = { name:FONT, size:20, bold:true, color:{ argb:tile[3] } };
      foot.value = tile[4] || ''; foot.font = { name:FONT, size:8, color:{ argb:C.muted } };
      [label, value, foot].forEach(cell => { cell.fill = { type:'pattern', pattern:'solid', fgColor:{ argb:C.paper } }; cell.alignment = { vertical:'middle', horizontal:'left', indent:1 }; });
      for (let c = c0; c <= c1; c += 1) dash.getCell(4, c).border = { top:{ style:'thick', color:{ argb:tile[3] } } };
    });
    dash.getRow(4).height = 22; dash.getRow(5).height = 32; dash.getRow(6).height = 16;

    K.sectionTitle(dash, 8, 2, 17, L('Operasyon durumu', 'Operational status'));
    const sh = dash.getRow(9);
    dash.mergeCells(9, 2, 9, 3);
    sh.getCell(2).value = L('Aşama', 'Stage'); sh.getCell(4).value = L('Adet', 'Qty'); sh.getCell(5).value = L('Pay', 'Share'); sh.getCell(6).value = L('Satır', 'Lines');
    K.styleHeader(sh, { height:24 });
    STAGES.forEach((s, i) => {
      const r = 10 + i, row = dash.getRow(r);
      dash.mergeCells(r, 2, r, 3);
      row.getCell(2).value = stageLabel(s.key, lang);
      row.getCell(2).font = { bold:true, color:{ argb:'FF' + s.color } };
      row.getCell(4).value = total.stages[s.key]; row.getCell(4).numFmt = '#,##0';
      row.getCell(5).value = total.qty > 0 ? total.stages[s.key] / total.qty : 0; row.getCell(5).numFmt = '0.0%';
      row.getCell(6).value = total.stageLines[s.key]; row.getCell(6).numFmt = '#,##0';
    });
    const stageLast = 9 + STAGES.length;
    K.styleBody(dash, 10, stageLast, 2, 6);
    STAGES.forEach((s, i) => { dash.getCell(10 + i, 2).border = { left:{ style:'thick', color:{ argb:'FF' + s.color } }, bottom:K.thin }; });
    K.dataBar(dash, 'E10:E' + stageLast, C.acc);
    /* Özel siparişler (önem etiketi) — riskli siparişin içindeki özel pay ayrıca
       görünür. Aşama tablosunun altındaki boş alana (B19:E25) yazılır. */
    const specialGroups = importanceSummary(items).slice(0, 5);
    K.sectionTitle(dash, 19, 2, 5, L('Özel siparişler', 'Special orders'));
    const ih = dash.getRow(20);
    dash.mergeCells(20, 2, 20, 3);
    ih.getCell(2).value = L('Etiket', 'Tag'); ih.getCell(4).value = L('Adet', 'Qty'); ih.getCell(5).value = L('CP risk işaretli sipariş', 'CP risk-flagged orders');
    K.styleHeader(ih, { height:22 });
    const specialRows = specialGroups.length ? specialGroups : [{ name:L('Özel sipariş yok', 'No special orders'), qty:null, riskOrders:null }];
    specialRows.forEach((g, i) => {
      const r = 21 + i, row = dash.getRow(r);
      dash.mergeCells(r, 2, r, 3);
      row.getCell(2).value = g.name; row.getCell(2).font = { bold:true };
      row.getCell(4).value = g.qty; row.getCell(4).numFmt = '#,##0';
      row.getCell(5).value = g.riskOrders || null; row.getCell(5).numFmt = '#,##0';
    });
    K.styleBody(dash, 21, 20 + specialRows.length, 2, 5);
    specialRows.forEach((g, i) => { if (g.riskOrders) dash.getCell(21 + i, 5).font = { name:FONT, size:9.5, bold:true, color:{ argb:C.red } }; });
    const dn = K.quoteSheet(dash.name);
    charts.push({ worksheet:dash, anchor:{ fromCol:6, fromRow:8, toCol:11, toRow:25 }, xml:PA.doughnutXml({ lang, title:L('Adetin operasyon aşamaları', 'Quantity by operational stage'), categoriesRef:dn + '!$B$10:$B$' + stageLast, valuesRef:dn + '!$D$10:$D$' + stageLast, colors:STAGES.map(s => s.color) }) });

    /* ---- 2) Haftalık Akış ---- */
    const flow = addSheet(L('Haftalık Akış', 'Weekly Flow'), { views:[{ showGridLines:false }], properties:{ tabColor:{ argb:C.acc } } });
    flow.getColumn(1).width = 2; flow.getColumn(2).width = 16;
    for (let c = 3; c <= 4 + STAGES.length + 2; c += 1) flow.getColumn(c).width = 13;
    K.sheetTitle(flow, L('Haftalık operasyon akışı', 'Weekly operational flow'), subtitle, 4 + STAGES.length + 1);
    const flowLastCol = 4 + STAGES.length + 1;
    let cursor = 4;
    const flowCharts = [];
    [['exFactory', L('Ex-Factory haftası (güncel plan)', 'Ex-Factory week (current plan)')], ['antrepo', L('Antrepo giriş haftası', 'Warehouse arrival week')]].forEach(([field, title]) => {
      const series = timeline(items, field, { lang, today, withYear:true });
      K.sectionTitle(flow, cursor, 2, flowLastCol, title);
      const head = flow.getRow(cursor + 1);
      [L('Hafta', 'Week'), L('Toplam', 'Total'), L('Ex-F geçti · yüklenmedi', 'Ex-F passed · not loaded'), ...STAGES.map(s => stageLabel(s.key, lang))].forEach((label, i) => { head.getCell(2 + i).value = label; });
      K.styleHeader(head, { height:34 });
      STAGES.forEach((s, i) => { head.getCell(5 + i).fill = { type:'pattern', pattern:'solid', fgColor:{ argb:'FF' + s.color } }; });
      const first = cursor + 2;
      series.forEach((b, i) => {
        const row = flow.getRow(first + i);
        row.getCell(2).value = b.label; row.getCell(3).value = b.qty; row.getCell(4).value = b.overdueQty || null;
        STAGES.forEach((s, si) => { row.getCell(5 + si).value = b.stages[s.key] || null; });
        for (let c = 3; c <= flowLastCol; c += 1) row.getCell(c).numFmt = '#,##0';
        if (b.overdueQty) row.getCell(4).font = { bold:true, color:{ argb:C.red } };
      });
      const last = first + Math.max(1, series.length) - 1;
      if (series.length) {
        K.styleBody(flow, first, last, 2, flowLastCol);
        series.forEach((b, i) => { if (b.overdueQty) flow.getCell(first + i, 4).font = { name:FONT, size:9.5, bold:true, color:{ argb:C.red } }; });
        K.dataBar(flow, 'C' + first + ':C' + last, C.acc);
        /* Toplam satırı: haftaların toplamı. Tarihi olmayan satırlar haftaya girmediği
           için genel toplamdan küçük olabilir; fark notta yazılır. Grafik aralığı
           yalnız hafta satırlarıdır. */
        const sumRow = flow.getRow(last + 1), sumOf = key => round(series.reduce((t, b) => t + (key ? b.stages[key] : b.qty), 0));
        sumRow.getCell(2).value = L('Toplam', 'Total'); sumRow.getCell(3).value = sumOf(null);
        sumRow.getCell(4).value = round(series.reduce((t, b) => t + (b.overdueQty || 0), 0)) || null;
        STAGES.forEach((s, si) => { sumRow.getCell(5 + si).value = sumOf(s.key) || null; });
        for (let c = 2; c <= flowLastCol; c += 1) {
          const cell = sumRow.getCell(c);
          if (c > 2) cell.numFmt = '#,##0';
          cell.font = { name:FONT, size:9.5, bold:true, color:{ argb:c === 4 && cell.value ? C.red : C.ink } };
          cell.fill = { type:'pattern', pattern:'solid', fgColor:{ argb:C.paper } };
          cell.border = { top:{ style:'medium', color:{ argb:C.ink } }, bottom:K.thin };
        }
        const undated = round(total.qty - sumOf(null));
        if (undated > 0) {
          const note = flow.getCell(last + 2, 2);
          note.value = L(`Tarihi olmayan ${undated.toLocaleString('tr-TR')} adet haftalara girmez.`, `${undated.toLocaleString('en-US')} pcs without a date are not in any week.`);
          note.font = { name:FONT, size:8.5, italic:true, color:{ argb:C.muted } };
        }
        const fn = K.quoteSheet(flow.name);
        const spec = { lang, dir:'col', grouping:'stacked', title, categoriesRef:fn + '!$B$' + first + ':$B$' + last,
          series:STAGES.map((s, si) => ({ name:stageLabel(s.key, lang), color:s.color, ref:fn + '!$' + K.colName(5 + si) + '$' + first + ':$' + K.colName(5 + si) + '$' + last })) };
        const chartTop = last + 3, chartBottom = chartTop + 20;
        flowCharts.push({ worksheet:flow, anchor:{ fromCol:1, fromRow:chartTop, toCol:flowLastCol, toRow:chartBottom }, xml:PA.barChartXml(spec) });
        if (field === 'exFactory') charts.push({ worksheet:dash, anchor:{ fromCol:11, fromRow:8, toCol:17, toRow:25 }, xml:PA.barChartXml(spec) });
        cursor = chartBottom + 2;
      } else cursor = last + 3;
    });
    charts.push(...flowCharts);

    /* ---- Özet altı: seçili kırılım + %100 yığılmış yatay bar ---- */
    const dimKey = DIMENSIONS.includes(input.groupBy) || (input.groupBy === PRIORITY_DIMENSION && priorityApi) ? input.groupBy : 'buyer';
    const groups = groupsFor(dimKey);
    K.sectionTitle(dash, 27, 2, 17, dimName(dimKey) + L(' kırılımı', ' breakdown'));
    const gt = writeStageTable(dash, 28, groups, dimName(dimKey));
    if (groups.length) {
      const top = Math.min(groups.length, 25), from = gt.firstRow, to = gt.firstRow + top - 1;
      charts.push({ worksheet:dash, anchor:{ fromCol:1, fromRow:gt.lastRow + 1, toCol:17, toRow:gt.lastRow + 1 + Math.max(14, Math.round(top * 1.6) + 6) }, xml:PA.barChartXml({
        lang, dir:'bar', grouping:'percentStacked', reverse:true, gapWidth:35,
        title:dimName(dimKey) + L(' bazında operasyon dağılımı (%)', ' operational mix (%)'),
        categoriesRef:dn + '!$B$' + from + ':$B$' + to,
        series:STAGES.map((s, si) => ({ name:stageLabel(s.key, lang), color:s.color, ref:dn + '!$' + K.colName(gt.stageFirstCol + si) + '$' + from + ':$' + K.colName(gt.stageFirstCol + si) + '$' + to })),
      }) });
    }

    /* ---- 3) Kırılımlar ---- */
    const br = addSheet(L('Kırılımlar', 'Breakdowns'), { views:[{ showGridLines:false }], properties:{ tabColor:{ argb:C.green } } });
    br.getColumn(1).width = 2; br.getColumn(2).width = 18; br.getColumn(3).width = 18;
    for (let c = 4; c <= 4 + STAGES.length + 4; c += 1) br.getColumn(c).width = 13;
    K.sheetTitle(br, L('Kırılım bazında operasyon durumu', 'Operational status by dimension'), subtitle, 3 + 5 + STAGES.length);
    let bc = 4;
    [...(priorityApi ? [PRIORITY_DIMENSION] : []), 'importance', 'buyer', 'buyingGroup', 'manufacturer', 'season', 'category', 'deliveryType', 'country'].forEach(id => {
      K.sectionTitle(br, bc, 2, 3 + 5 + STAGES.length, dimName(id));
      const res = writeStageTable(br, bc + 1, groupsFor(id), dimName(id));
      bc = res.lastRow + 3;
    });

    function writeStageTable(ws, startRow, list, label) {
      const cols = [
        [L('Toplam adet', 'Total qty'), g => g.qty, '#,##0'],
        [L('Yüklenen oranı', 'Loaded share'), g => g.loadedPct, '0.0%'],
        [L('Ex-F geçti · yüklenmedi', 'Ex-F passed · not loaded'), g => g.overdueQty || null, '#,##0'],
        ...STAGES.map(s => [stageLabel(s.key, lang), g => g.stages[s.key] || null, '#,##0', s]),
        [L('Sipariş', 'Orders'), g => g.orders, '#,##0'],
        [L('CP risk işaretli adet', 'CP risk-flagged qty'), g => g.riskQty || null, '#,##0'],
        [L('CP risk işaretli sipariş', 'CP risk-flagged orders'), g => g.riskOrders || null, '#,##0'],
        [L('Özel · CP risk işaretli sipariş', 'Special · CP risk-flagged orders'), g => g.specialRiskOrders || null, '#,##0'],
      ];
      const head = ws.getRow(startRow);
      ws.mergeCells(startRow, 2, startRow, 3);
      head.getCell(2).value = label;
      cols.forEach((c, i) => { head.getCell(4 + i).value = c[0]; });
      K.styleHeader(head, { height:34 });
      cols.forEach((c, i) => { if (c[3]) head.getCell(4 + i).fill = { type:'pattern', pattern:'solid', fgColor:{ argb:'FF' + c[3].color } }; });
      list.forEach((g, gi) => {
        const r = startRow + 1 + gi, row = ws.getRow(r);
        ws.mergeCells(r, 2, r, 3);
        row.getCell(2).value = g.name; row.getCell(2).font = { bold:true };
        cols.forEach((c, i) => { const cell = row.getCell(4 + i); cell.value = c[1](g); cell.numFmt = c[2]; cell.alignment = { vertical:'middle', horizontal:'right' }; });
      });
      const last = startRow + Math.max(1, list.length);
      if (list.length) {
        K.styleBody(ws, startRow + 1, last, 2, 3 + cols.length);
        list.forEach((g, gi) => { if (g.overdueQty) ws.getCell(startRow + 1 + gi, 6).font = { name:FONT, size:9.5, bold:true, color:{ argb:C.red } }; });
        K.dataBar(ws, 'D' + (startRow + 1) + ':D' + last, C.acc);
        K.dataBar(ws, 'E' + (startRow + 1) + ':E' + last, C.green);
      }
      return { firstRow:startRow + 1, lastRow:last, stageFirstCol:7 };
    }

    /* ---- 4) Backlog V3 detay ---- */
    const detail = addSheet('Backlog V3', { views:[{ state:'frozen', ySplit:1, xSplit:2 }], properties:{ tabColor:{ argb:C.gold } } });
    const headers = (Array.isArray(input.headers) && input.headers.length ? input.headers : Object.keys((input.rows || [])[0] || {})).filter(h => h && h[0] !== '_');
    const F = fields();
    const dateHeaders = new Set([F.revisedLoad, F.plannedLoad, F.antrepo, F.retail, F.inStore, ...(input.dateHeaders || [])]);
    const cols = [
      [L('Aşama', 'Stage'), 22, it => stageLabel(it.stage, lang)],
      [L('Ex-F geçti (gün)', 'Ex-F passed (days)'), 11, it => it.overdueDays || null, 'qty'],
      ...(priorityApi ? [
        [L('Öncelik', 'Priority'), 22, it => it[PRIORITY_DIMENSION] || null],
        [L('Takip etiketleri', 'Tracking tags'), 24, it => it.trackingTagsText || null],
      ] : []),
      ...headers.map(h => [String(h).replace(/\n/g, ' '), Math.min(34, Math.max(10, String(h).length + 2)), it => it.row[h], dateHeaders.has(h) ? 'date' : 'auto']),
    ];
    detail.columns = cols.map(c => ({ header:c[0], width:c[1] }));
    K.styleHeader(detail.getRow(1), { height:36 });
    items.forEach((it, i) => {
      const row = detail.getRow(i + 2);
      row.height = 18;
      cols.forEach((c, ci) => {
        const cell = row.getCell(ci + 1), raw = c[2](it), kind = c[3];
        if (kind === 'date') K.setDate(cell, dayIso(raw));
        else if (kind === 'qty') { cell.value = raw; cell.numFmt = '#,##0'; }
        else if (typeof raw === 'number') { cell.value = raw; cell.numFmt = Number.isInteger(raw) ? '#,##0' : '#,##0.00'; }
        else if (raw instanceof Date) K.setDate(cell, dayIso(raw));
        // Sunucu tarihleri gün metni (YYYY-MM-DD) olarak gönderir; ham zaman damgaları da tarih yazılır.
        else if (typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}(?:$|[T ]\d{2}:\d{2})/.test(raw)) K.setDate(cell, dayIso(raw));
        else cell.value = raw == null || raw === '' ? null : (typeof raw === 'object' ? JSON.stringify(raw) : raw);
        cell.font = { name:FONT, size:9.5, color:{ argb:C.ink } };
        cell.border = { bottom:K.thin };
        if (i % 2 === 1) cell.fill = { type:'pattern', pattern:'solid', fgColor:{ argb:C.band } };
      });
      const stageCell = row.getCell(1);
      stageCell.font = { name:FONT, size:9.5, bold:true, color:{ argb:'FFFFFFFF' } };
      stageCell.fill = { type:'pattern', pattern:'solid', fgColor:{ argb:stageFill(it.stage) } };
      if (it.overdueDays) row.getCell(2).font = { name:FONT, size:9.5, bold:true, color:{ argb:C.red } };
    });
    if (items.length) {
      detail.autoFilter = { from:{ row:1, column:1 }, to:{ row:items.length + 1, column:cols.length } };
      const qtyIndex = headers.indexOf(F.qty);
      if (qtyIndex >= 0) { const col = K.colName(qtyIndex + 3); K.dataBar(detail, col + '2:' + col + (items.length + 1), C.acc); }
    }

    /* ---- Veri Kalitesi (yalnız sorun varsa) ---- */
    const quality = dataQuality(items);
    if (quality.length) {
      const dq = addSheet(L('Veri Kalitesi', 'Data Quality'), { views:[{ state:'frozen', ySplit:1 }], properties:{ tabColor:{ argb:C.red } } });
      const qRows = [];
      quality.forEach(issue => issue.items.forEach(it => qRows.push({ issue, it })));
      K.writeTable(dq, [
        [L('Sorun', 'Issue'), 30, x => pick(lang, x.issue)],
        [L('Sipariş', 'Order'), 14, x => x.it.orderCode], [L('Model', 'Model'), 24, x => x.it.modelName], [L('Renk Kod', 'Colour Code'), 10, x => x.it.colourCode],
        ['Buyer', 18, x => x.it.buyer], [L('Üretici', 'Manufacturer'), 22, x => x.it.manufacturer], [L('Sezon', 'Season'), 8, x => x.it.season],
        ['Ex-Factory', 12, x => x.it.exFactory, 'date'], ['Retail', 12, x => x.it.retail, 'date'], [L('Adet', 'Qty'), 10, x => x.it.qty, 'qty'],
        [L('Saatli alanlar', 'Timestamp fields'), 30, x => (x.it.rawTimestampFields || []).map(f => f.replace(/\n/g, ' ')).join(', ')],
      ], qRows, (row, x) => { row.getCell(1).font = { name:FONT, size:9.5, bold:true, color:{ argb:C.red } }; });
    }

    /* ---- Tanımlar: ekrandaki "?" ipuçlarıyla aynı sözlük (DEFINITIONS). ---- */
    const defs = addSheet(L('Tanımlar', 'Definitions'), { views:[{ showGridLines:false }], properties:{ tabColor:{ argb:C.muted } } });
    defs.getColumn(1).width = 2; defs.getColumn(2).width = 28; defs.getColumn(3).width = 100;
    K.sheetTitle(defs, L('Backlog V3 · Tanımlar', 'Backlog V3 · Definitions'), L('Ekrandaki ve bu dosyadaki ölçüler aynı tanımı kullanır.', 'The screen and this file use the same definitions.'), 3);
    const writeDefRows = (startRow, title, head, rows) => {
      K.sectionTitle(defs, startRow, 2, 3, title);
      const h = defs.getRow(startRow + 1);
      h.getCell(2).value = head[0]; h.getCell(3).value = head[1];
      K.styleHeader(h, { height:24 });
      rows.forEach((r, i) => {
        const row = defs.getRow(startRow + 2 + i);
        row.getCell(2).value = r[0]; row.getCell(3).value = r[1];
        row.getCell(3).alignment = { vertical:'top', wrapText:true };
        row.getCell(2).alignment = { vertical:'top' };
      });
      const last = startRow + 1 + rows.length;
      K.styleBody(defs, startRow + 2, last, 2, 3);
      rows.forEach((r, i) => {
        const row = defs.getRow(startRow + 2 + i);
        row.height = Math.max(19, Math.ceil(String(r[1]).length / 105) * 15 + 4);
        row.getCell(2).font = { name:FONT, size:9.5, bold:true, color:{ argb:r[2] || C.ink } };
      });
      return last;
    };
    const defLast = writeDefRows(4, L('Ölçüler', 'Measures'), [L('Ölçü', 'Measure'), L('Tanım', 'Definition')],
      DEFINITION_ORDER.map(key => { const d = definition(key, lang); return [d.label, d.help]; }));
    writeDefRows(defLast + 2, L('Operasyon aşamaları', 'Operational stages'), [L('Aşama', 'Stage'), L('"Yüklendi" oranına girer mi?', 'Counted in "Loaded"?')],
      STAGES.map(s => [stageLabel(s.key, lang), PRE_LOAD.has(s.key) ? L('Hayır · yükleme öncesi', 'No · before loading') : (s.key === 'UNKNOWN' ? L('Evet · statü tanınmıyor, üretimi geçmiş sayılır', 'Yes · status not recognised, counted as past production') : L('Evet', 'Yes')), 'FF' + s.color]));

    v3Sheets.forEach(ws => { ws.pageSetup = Object.assign({}, ws.pageSetup, { orientation:'landscape', fitToPage:true, fitToWidth:1, fitToHeight:0 }); });

    /* ---- 5) Planlanan & Gerçekleşen raporu (isteğe bağlı) ---- */
    let paSheets = [];
    if (input.planActual) {
      const pa = PA.buildWorkbook(input.planActual, ExcelJS, { lang, workbook:wb, prefix:'P&A ' });
      paSheets = pa.worksheets || [];
      charts.push(...pa.charts);
    }

    /* Sekme sırası: V3 → P&A → Legacy. Dosya adları (sheet<id>.xml) değişmez. */
    let order = 0;
    [...v3Sheets, ...paSheets, ...legacySheets].forEach(ws => { ws.orderNo = order++; });
    legacySheets.forEach(ws => { if (!ws.properties.tabColor) ws.properties.tabColor = { argb:C.muted }; });
    return { workbook:wb, charts, summary:total, sheets:{ v3:v3Sheets.map(ws => ws.name), planActual:paSheets.map(ws => ws.name), legacy:legacySheets.map(ws => ws.name) } };
  }

  async function buildXlsx(input, deps) {
    const d = deps || {}, PA = kit();
    const built = buildWorkbook(input, d.ExcelJS, { lang:d.lang, workbook:d.workbook, today:d.today });
    let data = await built.workbook.xlsx.writeBuffer();
    if (typeof d.afterWrite === 'function') data = await d.afterWrite(data);
    if (d.JSZip && built.charts.length) {
      try { data = await PA.injectCharts(data, PA.chartSpecsFor(built.workbook, built.charts), d.JSZip, d.outputType || 'uint8array'); }
      catch (err) { if (d.onChartError) d.onChartError(err); }
    }
    return { data, summary:built.summary, sheets:built.sheets };
  }

  function fileName(now) {
    const d = now instanceof Date ? now : new Date(), p = n => String(n).padStart(2, '0');
    return 'Backlog_V3_' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '_' + p(d.getHours()) + p(d.getMinutes()) + '.xlsx';
  }

  return Object.freeze({
    STAGES, PIPELINE_ORDER, DIMENSIONS, TIMELINE_FIELDS, PRE_LOAD,
    DEFINITIONS, DEFINITION_ORDER, definition, NO_PRIORITY_LABEL, noPriorityLabel,
    stageOf, stageLabel, dimLabel, dayIso, normalizeRow, normalizeRows, summarize, groupBy, timeline, isoWeekNo, isoWeekYear,
    QUALITY_CHECKS, dataQuality, importanceSummary, REGULAR_IMPORTANCE, PRIORITY_DIMENSION,
    readModelEnabled:compiledCanonEnabled,
    PRIORITY_TILE_LIMIT, TIMELINE_DIMENSIONS, filterValueKey, filterHasCriteria, inferFilterKind, applyAnalysisFilters,
    priorityAnnotation, applyPriorityAnnotation, priorityTagGroups, priorityGroupsOf, panelModel, selectItems, drawerPayload,
    buildWorkbook, buildXlsx, fileName,
  });
});
