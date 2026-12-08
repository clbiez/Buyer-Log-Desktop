'use strict';

/* FOB SONRASI GERÇEKLEŞEN → SİPARİŞLER — saf katman.
 *
 * Buyer Log yenilemesi (server.js performRefresh) ASAS ve IAS'tan sonra
 * kullanıcının kendi sipariş kapsamı için FiyatMaliyetKontrolRapor küpünü
 * sorgular. Genel Bakış widget'ından farkı: sezon/ufuk seçimi yoktur, kapsam
 * kullanıcının yüklü sipariş kodlarıdır (sınırlı sorgu). Sorgu sipariş × model ×
 * renk düzeyindedir; satış ülkesi grain'e girmez (pivot dışı boyut adedi
 * çoğaltabilir, bkz. postfob-report.js DIMENSIONS).
 *
 * Eşleme anahtarı sipariş kodu (yalnız rakamlar, baştaki sıfırsız) + renk kodu.
 * Küpte özel kod yoktur; özel kod sipariş kodu üzerinden ASAS'tan gelir, bu
 * yüzden sipariş + renk eşleşmesi özel kodu da kapsar. Bir sipariş-renk için
 * birden çok model satırı gelirse adet ağırlıklı tek satıra indirgenir; hesap
 * Genel Bakış widget'ıyla AYNI fonksiyondur (public/postfob-analysis.js).
 */

const report = require('./postfob-report');
const intakeReport = require('./intake-report');
const filterValueTypes = require('./filter-value-types');
const Analysis = require('../../public/postfob-analysis');

const ORDER_BATCH_SIZE = 1500;
// Bir sipariş partisi × model × renk satırı. Sınır yalnız güvenlik ağıdır; aşılırsa
// sonuç "eksik" işaretlenir, sessizce kısaltılmaz.
const MAX_ROWS_PER_QUERY = 60000;
const GRAIN = Object.freeze(['order', 'model', 'colour']);
/* Siparişler satırına yazılan metrikler (public/postfob-analysis.js summarize
   çıktısının alt kümesi). Sıra Alanlar listesindeki sıradır. */
const LINE_METRICS = Object.freeze([
  'qty', 'fob', 'landedActual', 'landedForecast', 'postFob', 'landedToFob', 'forecastGap',
  'integralFirst', 'integralLast', 'integralToFob', 'financeCost', 'advanceCost',
  'customsRate', 'freightRate', 'extraRate', 'tpMultiplier',
]);

function clean(value) { return String(value == null ? '' : value).trim(); }
function orderKey(value) { return clean(value).replace(/\D+/g, '').replace(/^0+(?=\d)/, ''); }
function colourKey(value) { return clean(value).toLocaleUpperCase('tr-TR').replace(/\s+/g, ''); }
function lineKey(order, colour) {
  const o = orderKey(order), c = colourKey(colour);
  return o && c ? `${o}|${c}` : '';
}

/* Kullanıcının sipariş kodlarından partili sorgular. Kod küpteki sipariş
   kodunun tipine çevrilir; çevrilemeyen kod (ör. sayısal alanda harf) sorguya
   girmez ve `skippedOrders` ile raporlanır. */
function buildQueries({ liveFields = [], orderCodes = [], horizon = null, batchSize = ORDER_BATCH_SIZE } = {}) {
  const resolved = report.resolveFields(liveFields);
  const byKey = new Map(resolved.dimensions.map(item => [item.key, item.field]));
  const orderField = byKey.get('order');
  const codes = [...new Set((Array.isArray(orderCodes) ? orderCodes : []).map(code => clean(code).replace(/\D+/g, '')).filter(Boolean))].sort();
  const type = intakeReport.intakeFieldValueType({ ...orderField, defaultLabel: orderField.name });
  const { literals, invalid } = filterValueTypes.daxValueList(codes, type);
  let horizonArgs = [];
  if (horizon) {
    try {
      const modelHorizon = require('./modelHorizon');
      const filter = modelHorizon.buildHorizonFilter(horizon, null, { columnType: intakeReport.intakeColumnTypeIndex(liveFields) });
      horizonArgs = modelHorizon.summarizeFilterArgs(filter, '');
    } catch (cause) {
      throw Object.assign(new Error(`FOB sonrası maliyet ufku uygulanamadı: ${cause && cause.message || cause}`), { code: 'POSTFOB_HORIZON_INVALID', statusCode: 400 });
    }
  }
  const groups = GRAIN.map(key => ({ key, field: byKey.get(key) }));
  const measures = resolved.measures.map(item => ({ key: item.key, field: item.field }));
  const headerMap = {};
  for (const item of groups) {
    for (const alias of [item.field.sourceUniqueName, `'${item.field.table.replace(/'/g, "''")}'[${item.field.name}]`, `${item.field.table}[${item.field.name}]`, `[${item.field.table}].[${item.field.name}]`, `[${item.field.table}].[${item.field.name}].[${item.field.name}]`, item.field.name]) headerMap[alias] = item.key;
  }
  measures.forEach(item => { headerMap[item.key] = item.key; headerMap[`[${item.key}]`] = item.key; });
  const size = Math.max(1, Math.floor(Number(batchSize) || ORDER_BATCH_SIZE));
  const queries = [];
  for (let i = 0; i < literals.length; i += size) {
    const batch = literals.slice(i, i + size);
    const args = [
      ...groups.map(item => intakeReport.daxRef(item.field)),
      ...horizonArgs,
      `TREATAS({ ${batch.join(', ')} }, ${intakeReport.daxRef(orderField)})`,
      ...measures.map(item => `"${item.key}", ${intakeReport.daxRef(item.field)}`),
    ];
    queries.push({
      query: `EVALUATE\nTOPN(${MAX_ROWS_PER_QUERY},\n  SUMMARIZECOLUMNS(\n    ${args.join(',\n    ')}\n  )\n)`,
      headerMap, maxRows: MAX_ROWS_PER_QUERY, orderCount: batch.length,
      dimensions: GRAIN.slice(), measures: measures.map(item => item.key),
    });
  }
  return { queries, missing: resolved.missing, skippedOrders: invalid.length, orderCount: literals.length };
}

function round(value, digits) {
  if (value == null || !Number.isFinite(value)) return null;
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

function num(value) { return typeof value === 'number' && Number.isFinite(value) ? value : null; }

/* Oranların alt satır ağırlıkları. Tablo altındaki ağırlıklı ortalama
   Σ(değer×ağırlık)/Σ(ağırlık) ile hesaplanır; oran için ağırlık paydanın adet
   ağırlıklı toplamı olunca sonuç oranların ortalaması değil, Genel Bakış'taki
   Σ(adet×pay)/Σ(adet×payda) oranının kendisi olur. */
/* Birim metriklerin ağırlığı küp adedidir (`qty`); ayrı alan yazılmaz. */
const WEIGHT_KEYS = Object.freeze(['wFob', 'wForecast', 'wIntegral', 'wPostFob']);
function lineWeights(list) {
  const out = { wFob: 0, wForecast: 0, wIntegral: 0, wPostFob: 0 };
  for (const row of list) {
    const q = num(row.qty);
    if (!(q > 0)) continue;
    const fob = num(row.fob), landed = num(row.landedActual), predicted = num(row.landedForecast), integral = num(row.integralLast);
    if (fob != null && fob > 0 && landed != null) { out.wFob += q * fob; out.wPostFob += q; }
    if (predicted != null && predicted > 0 && landed != null) out.wForecast += q * predicted;
    if (fob != null && fob > 0 && integral != null) out.wIntegral += q * fob;
  }
  return { wFob: round(out.wFob, 2), wForecast: round(out.wForecast, 2), wIntegral: round(out.wIntegral, 2), wPostFob: round(out.wPostFob, 3) };
}

/* Saklama hassasiyeti: ekranda gösterilenin iki basamak fazlası (USD 2 → 4,
   oran 3 → 5, sapma %0,1 → kesir 5 ondalık). Ham kayan nokta kuyruğu bilgi
   taşımaz ama sıkışmaz; 30k satırda ekran önbelleğini ~%50 büyütüyordu. */
const PRECISION = Object.freeze({
  qty: 3, fob: 4, landedActual: 4, landedForecast: 4, postFob: 4, landedToFob: 5, forecastGap: 5,
  integralFirst: 4, integralLast: 4, integralToFob: 5, financeCost: 4, advanceCost: 4,
  customsRate: 5, freightRate: 5, extraRate: 5, tpMultiplier: 5,
});

/* Küp satırlarını sipariş+renk anahtarına indirger. Çıktı kompakttır: yalnız
   metrikler, ağırlıklar, katkı veren model listesi ve satır sayısı (hover). */
function summarizeLines(rows) {
  const groups = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const key = lineKey(row && row.order, row && row.colour);
    if (!key) continue;
    const list = groups.get(key);
    if (list) list.push(row); else groups.set(key, [row]);
  }
  const out = new Map();
  for (const [key, unsorted] of groups) {
    // Aynı girdi → aynı sonuç: kaynak satır sırası toplama sırasını (kayan nokta) değiştirmez.
    const list = unsorted.slice().sort((a, b) => clean(a.model).localeCompare(clean(b.model)) || (Number(a.qty) || 0) - (Number(b.qty) || 0));
    const metrics = Analysis.summarize(list);
    const entry = { lines: list.length, models: [...new Set(list.map(row => clean(row.model)).filter(Boolean))].slice(0, 8).join(', ') };
    for (const name of LINE_METRICS) {
      const value = metrics[name];
      entry[name] = name === 'qty' ? round(Number(value) || 0, PRECISION.qty) : round(value, PRECISION[name]);
    }
    Object.assign(entry, lineWeights(list));
    out.set(key, entry);
  }
  return out;
}

/* Kalıcı biçim (model snapshot'ı): sütunsal, JSON'a dönüşebilir. 100k satırda
   nesne haritası yerine düz dizi ~10 kat daha az bellek tutar. `revision`
   içerik kimliğidir; Siparişler projeksiyon anahtarı bunu okur (bütün diziyi
   her anahtar hesabında hash'lemek gerekmez). */
// 2: yuvarlanmış değerler, wQty yok (adet = qty). Eski paket geçersiz sayılır; sonraki yenileme doldurur.
const PACK_VERSION = 2;
const PACKED_FIELDS = Object.freeze([...LINE_METRICS, ...WEIGHT_KEYS]);
function pack(lines, meta = {}) {
  const map = lines instanceof Map ? lines : new Map();
  const keys = [...map.keys()].sort();
  const width = PACKED_FIELDS.length;
  const values = new Array(keys.length * width), counts = new Array(keys.length), models = new Array(keys.length);
  keys.forEach((key, index) => {
    const entry = map.get(key);
    for (let j = 0; j < width; j += 1) { const value = entry[PACKED_FIELDS[j]]; values[index * width + j] = value == null ? null : value; }
    counts[index] = entry.lines || 0;
    models[index] = entry.models || '';
  });
  const body = { version: PACK_VERSION, fields: PACKED_FIELDS.slice(), keys, values, counts, models };
  const revision = require('node:crypto').createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 24);
  return {
    ...body, revision,
    fetchedAt: meta.fetchedAt || new Date().toISOString(),
    orderCount: Number(meta.orderCount) || 0,
    cubeRows: Number(meta.cubeRows) || 0,
    truncated: Boolean(meta.truncated),
    skippedOrders: Number(meta.skippedOrders) || 0,
    missing: Array.isArray(meta.missing) ? meta.missing.slice(0, 20) : [],
  };
}
function isPacked(value) {
  return Boolean(value && value.version === PACK_VERSION && Array.isArray(value.keys) && Array.isArray(value.values) && Array.isArray(value.fields));
}

/* Siparişler projeksiyon satırına yazılan alanlar. Görünen sütun anahtarı
   `PF <metrik>`; `_pf…` alanları gizli (hover/ağırlık). Öngörü sapması yüzde
   puanı olarak yazılır (0,14 değil 14): filtre ve sıralama ekrandaki sayıyla
   aynı ölçekte çalışır. */
const COLUMN_PREFIX = 'PF ';
const PERCENT_METRICS = new Set(['forecastGap']);
const ROW_WEIGHT_FIELDS = Object.freeze({ wFob: '_pfWFob', wForecast: '_pfWForecast', wIntegral: '_pfWIntegral', wPostFob: '_pfWPostFob' });
function columnKey(metric) { return COLUMN_PREFIX + metric; }

/* Satırları yerinde zenginleştirir (projeksiyon işçisinde, satırlar o görev için
   yeni üretilmiştir). Eşleşmeyen satıra yalnız `_pfState:'missing'` yazılır:
   "küpte yok", "küpte var ama gerçekleşen henüz yok" (`PF landedActual` yok) ve
   "veri hiç gelmedi" (hiçbir alan yok) ayrı kalır. */
function attachToOrders(rows, packed) {
  if (!Array.isArray(rows) || !rows.length || !isPacked(packed)) return { matched: 0, total: Array.isArray(rows) ? rows.length : 0 };
  const index = new Map(packed.keys.map((key, i) => [key, i]));
  const width = packed.fields.length;
  const at = Object.fromEntries(packed.fields.map((name, i) => [name, i]));
  let matched = 0;
  for (const row of rows) {
    const key = lineKey(row && row['Order Code'], row && row['C.Code']);
    const i = key ? index.get(key) : undefined;
    if (i === undefined) { if (row) row._pfState = 'missing'; continue; }
    matched += 1;
    const base = i * width;
    // Boş değer ve sıfır ağırlık yazılmaz (satırlar her projeksiyonda yeniden üretilir).
    // Eşleşen satırın durumu türetilir: `PF qty` var → küpte; `PF landedActual` yok → bekliyor.
    for (const metric of LINE_METRICS) {
      if (at[metric] === undefined) continue;
      const value = packed.values[base + at[metric]];
      if (value != null) row[columnKey(metric)] = PERCENT_METRICS.has(metric) ? round(value * 100, PRECISION[metric] - 2) : value;
    }
    for (const [name, field] of Object.entries(ROW_WEIGHT_FIELDS)) {
      if (at[name] === undefined) continue;
      const value = packed.values[base + at[name]];
      if (value > 0) row[field] = value;
    }
    if (packed.models[i]) row._pfModels = packed.models[i];
  }
  return { matched, total: rows.length };
}

/* Partili sorgu yürütücüsü. runRows(plan) → { rows }. Hata ilk partide atılır;
   çağıran taraf önceki başarılı sonucu korur (kısmi veri yayınlanmaz). */
async function fetchLines({ plan, runRows, concurrency = 2, signal = null, onProgress = null } = {}) {
  const queries = plan && Array.isArray(plan.queries) ? plan.queries : [];
  const rows = [];
  let next = 0, done = 0, truncated = false;
  const worker = async () => {
    while (next < queries.length) {
      if (signal && signal.aborted) throw Object.assign(new Error('Yenileme kullanıcı tarafından durduruldu.'), { code: 'REFRESH_CANCELLED' });
      const query = queries[next++];
      const result = await runRows(query);
      const normalized = report.normalizeRows(result && result.rows, query);
      if (normalized.length >= query.maxRows) truncated = true;
      for (const row of normalized) rows.push(row);
      done += 1;
      if (typeof onProgress === 'function') onProgress({ done, total: queries.length });
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, queries.length)) }, worker));
  return { rows, truncated, queryCount: queries.length };
}

module.exports = {
  ORDER_BATCH_SIZE, MAX_ROWS_PER_QUERY, GRAIN, LINE_METRICS, WEIGHT_KEYS, PACKED_FIELDS, ROW_WEIGHT_FIELDS, COLUMN_PREFIX,
  orderKey, colourKey, lineKey, buildQueries, summarizeLines, fetchLines, pack, isPacked, columnKey, attachToOrders,
};
