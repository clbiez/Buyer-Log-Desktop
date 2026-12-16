'use strict';

/*
 * BuyerLogKnowledgeService — LCW AI'ın Buyer Log'u "bilmesi".
 *
 * Her AI isteği üç katmanla kurulur:
 *   1) GLOBAL   — Buyer Log nedir, modüller, veri kaynakları, iş kavramları,
 *                 AI'ın yapabileceği/yapamayacağı şeyler. Kısa; her istekte.
 *   2) MODULE   — yalnız istekle ilgili modülün teknik bilgisi. Formül,
 *                 kural ve otomasyon bilgisi GERÇEK motorlardan üretilir
 *                 (public/formula-engine.js, public/cp-rules-engine.js,
 *                 server/lib/ai-capability-registry.js); elle yazılmış bir
 *                 kopya yoktur, kod değişince bilgi de değişir.
 *   3) RUNTIME  — çağıran ekranın verisi (lcwai-prompt.js ekler).
 *
 * Bütün dokümantasyon hiçbir istekte gönderilmez: selectModules() isteğin
 * kaynağına, eklenen bağlamın ekranına ve metindeki anahtar kelimelere göre
 * en fazla birkaç modül seçer; her modül bir karakter bütçesiyle kesilir.
 */

const KNOWLEDGE_VERSION = '2026-12-02.1';
const MODULE_BUDGET_CHARS = 9000;
const MAX_MODULES = 2;

function clean(value) { return String(value == null ? '' : value).trim(); }
function pick(lang, value) { return value && typeof value === 'object' ? (lang === 'en' ? value.en : value.tr) : clean(value); }
function lower(value) { return clean(value).toLocaleLowerCase('tr-TR'); }

const GLOBAL_KNOWLEDGE = Object.freeze({
  tr: [
    'Buyer Log, LC Waikiki lisanslı triko siparişlerini tedarikçiden mağazaya kadar izleyen, yerel çalışan bir masaüstü uygulamasıdır (Node + Express sunucu, tarayıcı arayüzü).',
    'Modüller: Overview (günün öncelikleri ve CP öncelik kuralları), CP Tracker (üretim/yükleme takibi), Siparişler, Backlog (teslimat riski ve plan-gerçekleşen), Nakliye Kıyaslama, Koleksiyon (ürün geliştirme, görseller, Kompakt fiyat görünümü ve Fiyat Çekmecesi), Fiyat Masası (fiyat talepleri, teklif matrisi, pazarlık turları, fiyat geçmişi ve klasman × üretici analizi), Fiyat & Üretici Analizi, Üreticiler, LFL Analizi, Ön Maliyet, Otomasyonlar, Veri Yönetimi.',
    'Veri kaynakları: ASAS (sipariş/model), CoreNectum PLM (stil, görsel, numune talepleri), PASS/OAB (bütçe raporu), IAS/Antrepo, kullanıcı Excel dosyaları. Ortak alanlar kanonik alan kimlikleriyle okunur.',
    'Kavramlar: MB = Model Bütçe = In-Store (Model Budget) tarihi, yani modelin mağaza giriş bütçe tarihi; "MB ayı" bu tarihin ayıdır. Ex-Factory = tedarikçinin yükleme tarihi. OPD = siparişin geçildiği (yerleştirildiği) tarih. MAG = Merch Alt Grup, MMYG = yaş grubu. Yol süresi kuralı = ülke + sevkiyat tipine göre yüklemeden depoya gün. Tahmini varış = yükleme + yol süresi. Hedef tarih = Retail Depo ya da In Store (mağaza giriş) tarihi. Öncelikler: CRITICAL (Kritik, kırmızı) > ACTION_TODAY > ACTION_THIS_WEEK > WATCH.',
    'Çalışma ilkeleri: AI yalnız öneri üretir; Buyer Log önerileri kendi deterministik motoruyla doğrular ve kullanıcı onaylamadan hiçbir şey kaydedilmez. AI veriyi değiştiremez, e-posta gönderemez, sisteme yazamaz.',
    'Buyer Log\'un bir davranışından emin değilsen uydurma; "emin değilim" de ve neyin doğrulanması gerektiğini söyle. Buyer Log formülleri, kuralları ve otomasyonları için yalnız MODÜL BİLGİSİ\'nde verilen sözdizimini kullan; genel Excel/JavaScript/SQL sözdizimi Buyer Log\'da çalışmaz.',
  ].join('\n'),
  en: [
    'Buyer Log is a locally running desktop app tracking LC Waikiki licensed knitwear orders from supplier to store (Node + Express server, browser UI).',
    'Modules: Overview (today\'s priorities and CP priority rules), CP Tracker (production/loading follow-up), Orders, Backlog (delivery risk and plan vs actual), Shipping Comparison, Collection (product development, images, Compact price view and Price Drawer), Pricing Desk (pricing requests, quotation matrix, negotiation rounds, price history and classification × supplier analysis), Price & Supplier Analysis, Manufacturers, LFL Analysis, Open Costing, Automations, Data Management.',
    'Data sources: ASAS (orders/models), CoreNectum PLM (styles, images, sample requests), PASS/OAB (budget report), IAS/bonded warehouse, user Excel files. Shared fields are read through canonical field ids.',
    'Concepts: MB = Model Budget = the In-Store (Model Budget) date, i.e. the model\'s store-entry budget date; "MB month" is the month of this date. Ex-Factory = supplier loading date. OPD = order placement date. MAG = merch sub-group, MMYG = age group. Transit-time rule = days from loading to warehouse by country + shipment type. Estimated arrival = loading + transit time. Target date = Retail warehouse or In Store (store entry) date. Priorities: CRITICAL (red) > ACTION_TODAY > ACTION_THIS_WEEK > WATCH.',
    'Principles: AI only suggests; Buyer Log validates suggestions with its own deterministic engines and nothing is saved without the user\'s approval. AI cannot change data, send e-mail or write to the system.',
    'If unsure about a Buyer Log behaviour, do not invent it; say so and state what should be verified. For Buyer Log formulas, rules and automations use only the syntax given in MODULE KNOWLEDGE; generic Excel/JavaScript/SQL syntax does not work in Buyer Log.',
  ].join('\n'),
});

/* Modül bilgisi üreticileri. Motorlar tembel yüklenir ve sonuç dil başına
   önbelleğe alınır (motor dosyaları süreç ömründe değişmez). */
function formulaKnowledge(lang) {
  const engine = require('../../../public/formula-engine.js');
  const text = engine.buildAiPrompt({ lang, columns: [], request: '' });
  // Sütun listesi ve cevap biçimi çalışma zamanına aittir; yalnız dil kuralları.
  const marker = text.indexOf(lang === 'en' ? 'COLUMNS OF THE' : 'TABLOSUNUN SÜTUNLARI');
  const cut = marker > 0 ? text.lastIndexOf('\n', marker) : -1;
  return (cut > 0 ? text.slice(0, cut) : text).trim();
}
function rulesKnowledge(lang) {
  const Rules = require('../../../public/cp-rules-engine.js');
  const guide = Rules.buildAiGuide({ lang, fields: { derived: Rules.DERIVED_FIELDS || [], rules: [], columns: [] }, request: '' });
  const meanings = (Rules.DERIVED_FIELDS || []).filter(item => item.meaning).map(item => `- [${lang === 'en' ? item.en : item.tr}]: ${pick(lang, item.meaning)}`);
  return [guide.trim(), '', lang === 'en' ? 'FIELD MEANINGS' : 'ALAN ANLAMLARI', ...meanings].join('\n');
}
/* Otomasyon planlaması için veri kataloğu. Eski "Automation Code" sözlüğü
   kalktı: LCW AI artık metin dili yazmaz, küçük bir JSON planı üretir
   (lcwai-prompt AUTOMATION_PLAN_RULES). Burada yalnız hangi kaynakta hangi
   alanların ve sınırlı değer kümelerinin olduğu anlatılır; alan adları ve
   değerler sunucuda gerçek veriye karşı yeniden denetlenir. */
const AUTOMATION_SOURCE_NOTES = Object.freeze({
  cp: { tr: 'CP Tracker: açık siparişlerin üretim/yükleme takibi; öncelik, teslimat riski ve yüklemeye kalan gün alanları var. "Geciken / riskli / yüklemesi yaklaşan sipariş" istekleri çoğunlukla buradandır.', en: 'CP Tracker: production/loading follow-up of open orders; has priority, delivery-risk and days-to-load fields. Requests about late / risky / soon-to-load orders usually belong here.' },
  orders: { tr: 'Siparişler: ASAS sipariş satırlarının tamamı (PO, model, renk, üretici, adet, FOB, tarihler).', en: 'Orders: all ASAS order lines (PO, model, colour, manufacturer, quantity, FOB, dates).' },
  backlog: { tr: 'Backlog: teslim edilmemiş açık siparişler ve hedef tarihe göre teslimat değerlendirmesi.', en: 'Backlog: undelivered open orders with a delivery assessment against the target date.' },
  lfl: { tr: 'LFL: geçen sezonla birebir fiyat karşılaştırması.', en: 'LFL: like-for-like price comparison with the previous season.' },
  collection: { tr: 'Koleksiyon: sezon geliştirme modelleri.', en: 'Collection: season development models.' },
  asas: { tr: 'ASAS: ham ASAS sipariş verisi.', en: 'ASAS: raw ASAS order data.' },
  ias: { tr: 'Antrepo / IAS: ithalat ve antrepo sevkiyatları.', en: 'Warehouse / IAS: import and warehouse shipments.' },
  intake: { tr: 'INTAKE: intake raporu (satış/stok).', en: 'INTAKE: intake report (sales/stock).' },
});
function automationKnowledge(lang) {
  const registry = require('../ai-capability-registry');
  const cp = require('../cp-automation');
  const backlog = require('../backlog-automation');
  const en = lang === 'en';
  const kind = field => (field.type === 'date' ? ' (date)' : field.type === 'number' ? ' (number)' : '');
  const name = field => (field.label.en && field.label.tr && field.label.en !== field.label.tr ? `${field.label.en} = ${field.label.tr}` : field.label.en || field.label.tr || field.id);
  const derivedKind = Object.freeze({
    [cp.FIELDS.daysToLoad]: ' (number)', [cp.FIELDS.orderAge]: ' (number)', [cp.FIELDS.buffer]: ' (number)',
    [cp.FIELDS.eta]: ' (date)', [cp.FIELDS.targetDate]: ' (date)', [cp.FIELDS.latestSafeLoad]: ' (date)',
    [backlog.FIELDS.loadingVariance]: ' (number)', [backlog.FIELDS.transitVariance]: ' (number)',
  });
  const derived = fields => Object.values(fields).filter(label => !/Kodu$/.test(label)).map(label => { // i18n-ignore — kod alanları planlamaya verilmez
    const values = cp.VALUE_LABELS && cp.VALUE_LABELS[label];
    return `${label}${derivedKind[label] || ''}${values ? ` — ${en ? 'values' : 'değerler'}: ${values.join(', ')}` : ''}`;
  });
  const lines = [en
    ? 'Automations read one dataset, keep the records that match ALL conditions and then either notify the user or prepare email drafts, manually or on a schedule. Field names: use the English or Turkish label exactly as listed ("A = B" means either name works).'
    : 'Otomasyonlar tek bir veri kaynağını okur, TÜM koşullara uyan kayıtları seçer; sonra kullanıcıya haber verir ya da e-posta taslağı hazırlar; elle ya da zamanlanmış. Alan adları: listelenen İngilizce ya da Türkçe adı aynen kullan ("A = B" iki adın da geçerli olduğu anlamına gelir).'];
  for (const source of ['cp', 'orders', 'backlog', 'lfl', 'collection', 'asas', 'ias', 'intake']) {
    const fields = registry.sourceSpecificFields(source).map(field => `${name(field)}${kind(field)}`);
    lines.push('', `## source "${source}" — ${pick(lang, AUTOMATION_SOURCE_NOTES[source])}`, `${en ? 'Fields' : 'Alanlar'}: ${fields.join('; ')}`);
    if (source === 'cp') lines.push(`${en ? 'Calculated fields' : 'Hesaplanan alanlar'}: ${derived(cp.FIELDS).join('; ')}`);
    if (source === 'backlog') lines.push(`${en ? 'Calculated fields' : 'Hesaplanan alanlar'}: ${derived(backlog.FIELDS).join('; ')}`);
  }
  return lines.join('\n');
}
function backlogKnowledge(lang) {
  const engine = require('../../../public/backlog-delivery-engine.js');
  const labels = engine.OUTCOME_LABELS || {};
  const outcomes = (engine.OUTCOMES || []).map(key => `- ${key}: ${(labels[lang] || labels.tr || {})[key] || key}`);
  return [
    lang === 'en'
      ? 'Backlog lists open orders not yet delivered. Each row gets a delivery assessment from loading date + transit-time rule against the target date (Retail or In Store).'
      : 'Backlog teslim edilmemiş açık siparişleri listeler. Her satır, yükleme tarihi + yol süresi kuralıyla hedef tarihe (Retail ya da In Store) göre teslimat değerlendirmesi alır.',
    lang === 'en' ? 'Delivery outcomes:' : 'Teslimat sonuçları:', ...outcomes,
  ].join('\n');
}

const STATIC_MODULES = Object.freeze({
  orders: { tr: 'Siparişler: ASAS sipariş satırları (PO, model, renk, tedarikçi, adet, FOB, tarihler). CP Tracker aynı siparişlerin üretim/yükleme takibidir.', en: 'Orders: ASAS order lines (PO, model, colour, supplier, quantity, FOB, dates). CP Tracker follows the production/loading of the same orders.' },
  collection: { tr: 'Koleksiyon: sezon geliştirme çalışma alanı; ürün/model satırları, PLM bağlantıları, görseller, durum kataloğu ve fiyat teklifleri. Fiyat Masası teklifleri Fiyat Defteri olaylarıyla (tarih, kişi, tur) saklar; onay ve fiyat Koleksiyon’a yansır.', en: 'Collection: season development workspace; product/model rows, PLM links, images, status catalogue and quotations. The Pricing Desk keeps offers as Price Ledger events (date, person, round); approvals and prices flow back to Collection.' },
});

function fxLayoutKnowledge(lang) {
  const engine=require('../../../public/fx-import-engine');
  return [lang==='en'
    ? 'Return only a table layout. Never return exchange-rate values. Read the unit direction from visible headings. Buyer Log reads the original cells, validates, previews differences, and requires user confirmation before saving.'
    : 'Yalnız tablo düzeni döndür. Asla kur değerleri üretme. Birim yönünü görünür başlıklardan oku. Buyer Log özgün hücreleri okur, doğrular, farkları önizler ve kaydetmeden önce kullanıcı onayı ister.',
    JSON.stringify(engine.FX_LAYOUT_GUIDE),JSON.stringify({monthJumpThreshold:engine.MONTH_JUMP_THRESHOLD,currentDifferenceThreshold:engine.CURRENT_DIFFERENCE_THRESHOLD,expectedCurrencies:engine.EXPECTED_CURRENCIES})].join('\n');
}
const MODULES = Object.freeze({
  'fx-kur-layout': {title:{tr:'Döviz tablosu düzeni',en:'FX table layout'},keywords:['kur tahmin','fx layout','exchange rate'],build:fxLayoutKnowledge},
  'calculated-column': { title: { tr: 'Hesaplanan Sütun formül dili', en: 'Calculated Column formula language' }, keywords: ['formül', 'formul', 'formula', 'hesaplanan sütun', 'calculated column', 'kolon', 'sütun', 'column'], build: formulaKnowledge },
  rules: { title: { tr: 'CP öncelik kural dili', en: 'CP priority rule language' }, keywords: ['kural', 'rule', 'öncelik', 'priority', 'kritik', 'critical'], build: rulesKnowledge },
  automations: { title: { tr: 'Otomasyon veri kataloğu', en: 'Automation data catalogue' }, keywords: ['otomasyon', 'automation', 'tetik', 'trigger', 'e-posta', 'email', 'mail at', 'bildirim', 'haber ver', 'hatırlat', 'notify'], build: automationKnowledge },
  backlog: { title: { tr: 'Backlog ve teslimat riski', en: 'Backlog and delivery risk' }, keywords: ['backlog', 'gecikme', 'delay', 'teslimat', 'delivery', 'yetiş', 'in store', 'retail'], build: backlogKnowledge },
  lfl: { title: { tr: 'LFL fiyat karşılaştırması', en: 'LFL price comparison' }, keywords: ['lfl', 'like for like', 'like-for-like'], build: lang => require('../../../public/lfl-calculation-engine').aiKnowledge(lang) },
  suppliers: { title: { tr: 'Üretici kıyaslaması', en: 'Supplier comparison' }, keywords: ['üretici', 'uretici', 'manufacturer', 'supplier', 'en uygun', 'cheapest', 'teklif'], build: lang => {
    const engine = require('../../../public/price-supplier-insights-engine');
    return (lang === 'en' ? 'Supplier analysis dimensions: ' : 'Üretici analizi boyutları: ') + engine.DIMENSIONS.join(', ') + '\n' + (lang === 'en'
      ? 'Most orders by units = sum quantity descending by manufacturer; number of POs = distinct order codes. Cheapest quoted supplier uses quotation observations, not placed-order FOB. Historical lowest FOB uses quantity-weighted FOB by supplier, within one currency and comparable product/period filters. Best supplier is not a universal score: ask whether price, volume or delivery matters when unspecified. Always identify source, period, currency, sample size and criterion; missing quality/delivery evidence cannot support an overall recommendation.'
      : 'En çok sipariş alan üretici, adet sorusunda üreticiye göre toplam adet azalan sıralamadır; PO sayısı farklı sipariş kodlarının sayısıdır. En uygun teklif veren üretici teklif gözlemlerinden bulunur; geçmiş sipariş FOB’u teklif değildir. Geçmiş en düşük FOB, aynı para birimi ve karşılaştırılabilir ürün/dönem filtrelerinde üretici bazında adet ağırlıklı FOB ile bulunur. En iyi üretici tek bir evrensel puan değildir; ölçüt belirtilmemişse fiyat, hacim veya teslimat önceliği sorulur. Kaynak, dönem, para birimi, örneklem ve ölçüt açıklanır; eksik kalite/teslimat verisiyle genel üstünlük iddia edilmez.');
  } },
  orders: { title: { tr: 'Siparişler ve CP', en: 'Orders and CP' }, keywords: ['sipariş', 'siparis', 'order', 'po ', 'cp ', 'cp tracker', 'tedarikçi', 'supplier'], build: lang => pick(lang, STATIC_MODULES.orders) },
  collection: { title: { tr: 'Koleksiyon', en: 'Collection' }, keywords: ['koleksiyon', 'collection', 'model geliştirme', 'quotation', 'teklif', 'fiyat masası', 'pricing desk', 'pazarlık', 'tur'], build: lang => pick(lang, STATIC_MODULES.collection) },
});

// Bağlam sağlayıcısının ekranı → ilgili modül bilgisi.
const SCREEN_MODULES = Object.freeze({ cp: 'orders', orders: 'orders', overview: 'rules', backlog: 'backlog', lfl: 'lfl', priceanalysis: 'suppliers', manufacturers: 'suppliers', koleksiyon: 'collection', collection: 'collection', automations: 'automations' });

const cache = new Map();
function moduleKnowledge(key, lang) {
  const module = MODULES[key];
  if (!module) return '';
  const cacheKey = `${key}:${lang}`;
  if (!cache.has(cacheKey)) {
    let text = '';
    try { text = clean(module.build(lang)); } catch (_) { text = ''; }
    cache.set(cacheKey, text.length > MODULE_BUDGET_CHARS ? `${text.slice(0, MODULE_BUDGET_CHARS)}…` : text);
  }
  return cache.get(cacheKey);
}

/* İstekle ilgili modüller. Sözleşmeli (bağlama özel) kaynak kendi modülünü
   alır; genel sohbette eklenen bağlamın ekranı ve metindeki anahtar
   kelimeler belirler. `exclude` zaten gönderilmiş/rehberle gelen modüllerdir. */
function selectModules({ source = '', task = '', screens = [], exclude = [] } = {}) {
  const skip = new Set(exclude);
  const chosen = [];
  const add = key => { if (MODULES[key] && !skip.has(key) && !chosen.includes(key) && chosen.length < MAX_MODULES) chosen.push(key); };
  if (MODULES[source]) add(source);
  if (clean(source) === 'plm-id-extract') add('collection');
  for (const screen of screens) add(SCREEN_MODULES[clean(screen)] || '');
  const text = ` ${lower(task)} `;
  if (text.trim()) {
    const scored = Object.entries(MODULES)
      .map(([key, module]) => [key, module.keywords.filter(word => text.includes(word)).length])
      .filter(([, score]) => score > 0)
      .sort((a, b) => b[1] - a[1]);
    for (const [key] of scored) add(key);
  }
  return chosen;
}

/* LCW Merch Calendar bilgisi GERÇEK takvimden türetilir (Veri Yönetimi ›
   Merch Calendar → server/lib/merch-calendar-store → BLDateDimension). Elle
   kopyalanmaz; takvim değişince bir sonraki istek yeni aralıkları görür.
   Bugünkü LCW dönemi ve LCW ay aralıkları (önceki/bu/sonraki LCW yılı)
   verilir ki LCW AI "bu ay", "geçen hafta", "Mart" gibi ifadeleri ve
   tarihleri LCW dönemine doğru eşlesin. */
function merchCalendarKnowledge(lang, { now = new Date(), dates = null } = {}) {
  const english = lang === 'en';
  let DD = dates;
  try { if (!DD) DD = require('../../../public/date-dimension'); } catch (_) { DD = null; }
  const head = english
    ? 'LCW Merch Calendar: in Buyer Log every month, week, quarter and year analysis uses the LCW Merch Calendar, not the Gregorian calendar, unless the user explicitly asks for calendar/Gregorian months. LCW weeks start on Monday and each LCW month is a run of whole LCW weeks, so an LCW month can start or end in a different Gregorian month. Never map a date to an LCW period by its Gregorian month; use the ranges below.'
    : 'LCW Merch Calendar: Buyer Log\'da ay, hafta, çeyrek ve yıl analizleri, kullanıcı açıkça miladi/takvim ayı istemedikçe LCW Merch Calendar\'a göre yapılır. LCW haftası pazartesi başlar; her LCW ayı tam LCW haftalarından oluşur, bu yüzden bir LCW ayı farklı bir miladi ayda başlayıp bitebilir. Bir tarihi LCW dönemine miladi ayına bakarak eşleme; aşağıdaki aralıkları kullan.';
  if (!DD || typeof DD.hasMerchCalendar !== 'function' || !DD.hasMerchCalendar()) {
    return `${head}\n${english
      ? 'The Merch Calendar is NOT loaded in Buyer Log, so exact LCW periods are unknown: do not guess LCW months or weeks; say that periods are approximate and that it can be uploaded under Data Management › Merch Calendar.'
      : 'Merch Calendar Buyer Log\'a YÜKLENMEMİŞ; kesin LCW dönemleri bilinmiyor: LCW ay veya haftası tahmin etme; dönemlerin yaklaşık olduğunu ve Veri Yönetimi › Merch Calendar\'dan yüklenebileceğini söyle.'}`;
  }
  const names = english ? DD.MONTHS_EN : DD.MONTHS_TR;
  const today = DD.describe(now);
  const lines = [head];
  if (today.businessValid) {
    lines.push(english
      ? `Today (${today.dateKey}) is LCW ${today.periodYear}, ${names[today.month - 1]} (LCW month ${today.monthKey}), LCW week ${today.lcwWeek} (${today.weekStart} … ${today.weekEnd}).`
      : `Bugün (${today.dateKey}) LCW ${today.periodYear} yılı, ${names[today.month - 1]} ayı (LCW ay ${today.monthKey}), LCW ${today.lcwWeek}. hafta (${today.weekStart} … ${today.weekEnd}).`);
  } else lines.push(english ? `Today (${today.dateKey}) is outside the loaded Merch Calendar.` : `Bugün (${today.dateKey}) yüklü Merch Calendar aralığının dışında.`);
  const base = today.businessValid ? today.periodYear : now.getFullYear();
  for (const year of [base - 1, base, base + 1]) {
    const months = [];
    for (let month = 1; month <= 12; month++) {
      const range = DD.businessMonthRange(year, month);
      if (!range) continue;
      const first = DD.describe(range.start).lcwWeek, last = DD.describe(range.end).lcwWeek;
      months.push(`${names[month - 1]} ${range.start}…${range.end} (${english ? 'wk' : 'hf'} ${first}–${last})`);
    }
    if (months.length) lines.push(`LCW ${year}: ${months.join('; ')}`);
  }
  return lines.join('\n');
}
function globalKnowledge(lang, options = {}) {
  const text = lang === 'en' ? GLOBAL_KNOWLEDGE.en : GLOBAL_KNOWLEDGE.tr;
  if (options.calendar === false) return text;
  return `${text}\n${merchCalendarKnowledge(lang, options)}`;
}

module.exports = { KNOWLEDGE_VERSION, MODULES, GLOBAL_KNOWLEDGE, SCREEN_MODULES, MODULE_BUDGET_CHARS, MAX_MODULES, globalKnowledge, merchCalendarKnowledge, moduleKnowledge, selectModules };
