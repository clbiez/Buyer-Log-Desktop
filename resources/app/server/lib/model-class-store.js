'use strict';

/* Model Sınıflandırma deposu (türetilmiş, yeniden üretilebilir).
 *
 * Asıl iş verisi değildir: Koleksiyon satırına yazılmaz, senkron yükü taşımaz.
 * Silinirse bir sonraki çalıştırma yeniden üretir. Saklanan şey LCW AI'ın
 * doğrulanmış görsel okuması (kod değerleri) ve girdi parmak izidir; kumaş ve
 * baskı fasetleri her okumada GÜNCEL PLM metni ve BOM'dan kuralla yeniden
 * hesaplanır (BOM değişince AI'a yeniden sorulmaz).
 */
const path = require('path');
const fs = require('fs');
const { SERVER_DATA_ROOT, atomicWriteBuffer } = require('../user-data');
const { readJsonWithValidatedBackup } = require('./safe-json-read');
const core = require('../../public/model-classification-core');
const fabricInfo = require('./plm-fabric-info');

const DEFAULT_FILE = path.join(SERVER_DATA_ROOT, 'model-classes.json');
const MAX_MODELS = 100000;
const MAX_TEXT = 2000;

const text = (value, max = 500) => String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);
function emptyStore() { return { schemaVersion: 1, models: {}, stats: { visionFailures: 0, lastVisionFailureAt: null, batches: 0 }, _revision: 0, _updatedAt: null }; }

/* Yalnız sözlükte tanınan kısa kodlar saklanır; serbest metin sınırlı. */
function normalizeAi(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  for (const [k, val] of Object.entries(raw)) {
    const key = text(k, 12).toLowerCase();
    if (!/^[a-z]{1,8}$/.test(key) || key === 'k' || key === 'key') continue;
    out[key] = text(val, key === 'r' ? 200 : key === 'new' ? 200 : 300);
  }
  return out;
}
function normalizeInput(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  return {
    productType: text(s.productType, 120), fabricText: text(s.fabricText, MAX_TEXT), imageRef: text(s.imageRef, 400),
    hasImage: s.hasImage === true, modelName: text(s.modelName, 160), extra: text(s.extra, 400), plmId: text(s.plmId, 40),
  };
}
function normalizeEntry(raw, fallbackId) {
  if (!raw || typeof raw !== 'object') return null;
  const id = text(raw.id || fallbackId, 120);
  if (!id) return null;
  const input = normalizeInput(raw.input);
  return { id, fp: text(raw.fp, 60) || core.fingerprint(input), input, ai: normalizeAi(raw.ai), model: text(raw.model, 60), at: text(raw.at, 40) || null };
}
function normalizeStore(raw) {
  const out = emptyStore();
  if (!raw || typeof raw !== 'object') return out;
  for (const [id, entry] of Object.entries(raw.models && typeof raw.models === 'object' ? raw.models : {})) {
    const n = normalizeEntry(entry, id);
    if (n) out.models[n.id] = n;
  }
  const st = raw.stats && typeof raw.stats === 'object' ? raw.stats : {};
  out.stats = { visionFailures: Math.max(0, Number(st.visionFailures) || 0), lastVisionFailureAt: text(st.lastVisionFailureAt, 40) || null, batches: Math.max(0, Number(st.batches) || 0) };
  out._revision = Math.max(0, Number(raw._revision) || 0);
  out._updatedAt = text(raw._updatedAt, 40) || null;
  return out;
}

/* Kaydın tam görünümü: AI okuması + güncel kural fasetleri (kumaş metni, BOM).
   Gereksiz işi kaldırmak (ilke 05): aynı kumaş metni binlerce modelde tekrar eder ve ayrıştırma
   pahalıdır; kayıt da depodaki giriş ve BOM kaydı (nesne kimliği) değişmedikçe yeniden kurulmaz.
   Ölçüm: 5.000 modelde önbelleksiz ~0,7–0,9 sn/istek. */
const CACHE_LIMIT = 20000;
const parseCache = new Map();
function parsedFabric(textValue) {
  if (!textValue) return null;
  let hit = parseCache.get(textValue);
  if (hit === undefined) {
    if (parseCache.size >= CACHE_LIMIT) parseCache.clear();
    // Ortak ayrıştırıcının çıktısı değiştirilmez (LFL/CP onu kullanır); sınıflandırmaya özel tip ve
    // şardon fasetleri ayrı fonksiyondan eklenir.
    const parsed = fabricInfo.parseMainFabricInfo(textValue), facets = fabricInfo.classificationFacets(parsed);
    hit = { ...parsed, kumasTipi: { ...parsed.kumasTipi, canonical: facets.type || parsed.kumasTipi.canonical || '' }, brushing: { value: facets.brushing, canonical: facets.brushing } };
    parseCache.set(textValue, hit);
  }
  return hit;
}
const recordCache = new WeakMap();
function recordOf(entry, bomEntryFor) {
  const bom = typeof bomEntryFor === 'function' ? bomEntryFor(entry.input.plmId || entry.id) : null;
  const hit = recordCache.get(entry);
  if (hit && hit.bom === bom) return hit.rec;
  const rec = core.buildRecord({ id: entry.id, input: entry.input, ai: entry.ai, parsedFabric: parsedFabric(entry.input.fabricText), bomEntry: bom, model: entry.model, at: entry.at });
  recordCache.set(entry, { bom, rec });
  return rec;
}
/* İstemciye giden görünüm: çizim, ipucu ve parmak izi için gerekenler (uzun anahtar/not yok). */
function publicRecord(rec) {
  return { id: rec.id, fp: rec.fp, classId: rec.classId, status: rec.status, productType: rec.productType, family: rec.family, values: rec.values, fabric: rec.fabric, print: rec.print, conflicts: rec.conflicts, unknown: rec.unknown, image: rec.image, reason: rec.reason };
}

function createStore(file = DEFAULT_FILE) {
  let cached = null, cachedIdentity = '';
  const identity = () => { try { const s = fs.statSync(file); return `${s.mtimeMs}:${s.size}:${s.ino}`; } catch (_) { return ''; } };
  const write = value => atomicWriteBuffer(file, Buffer.from(JSON.stringify(value), 'utf8'));
  function remember(value) { cachedIdentity = identity(); cached = cachedIdentity ? value : null; return value; }
  function load() {
    const id = identity();
    if (cached && id && id === cachedIdentity) return cached;
    return remember(readJsonWithValidatedBackup(file, { fallback: emptyStore, normalize: normalizeStore, restore: restored => write(restored) }));
  }
  function save(entries, now = new Date().toISOString()) {
    const current = load();
    const store = { ...current, models: { ...current.models }, stats: { ...current.stats } };
    const saved = [];
    for (const raw of Array.isArray(entries) ? entries : []) {
      const n = normalizeEntry({ ...raw, at: raw && raw.at || now });
      if (!n) continue;
      store.models[n.id] = n; saved.push(n.id);
    }
    if (Object.keys(store.models).length > MAX_MODELS) throw Object.assign(new Error(`Model sınıflandırma sınırı aşıldı (${MAX_MODELS}). / Model classification limit exceeded (${MAX_MODELS}).`), { statusCode: 413, code: 'MODEL_CLASS_LIMIT' });
    store.stats.batches += 1;
    store._revision += 1; store._updatedAt = now;
    write(store); remember(store);
    return { saved, revision: store._revision };
  }
  function noteVisionFailure(now = new Date().toISOString()) {
    const current = load();
    const store = { ...current, stats: { ...current.stats, visionFailures: current.stats.visionFailures + 1, lastVisionFailureAt: now } };
    write(store); remember(store);
    return store.stats;
  }
  /* İstemciye: yalnız parmak izleri (hangi model yeniden sorulacak) ve hesaplanmış kayıtlar. */
  function publicPayload(bomEntryFor, ids = null) {
    const store = load();
    const want = Array.isArray(ids) && ids.length ? new Set(ids.map(x => text(x, 120))) : null;
    const models = {};
    for (const entry of Object.values(store.models)) {
      if (want && !want.has(entry.id)) continue;
      models[entry.id] = publicRecord(recordOf(entry, bomEntryFor));
    }
    return { models, count: Object.keys(store.models).length, taxonomy: core.TAXONOMY_VERSION, stats: store.stats, revision: store._revision, updatedAt: store._updatedAt };
  }
  const revision = () => load()._revision;
  return { file, load, save, noteVisionFailure, publicPayload, revision };
}

/* LCW AI paket cevabını kabul eder.
 * 1) Görsel makbuzu: pafta gönderildiyse her paftanın kodu birebir dönmeli; tutmazsa HİÇBİR
 *    sonuç kaydedilmez (VISION_NOT_CONFIRMED) — görseli görmeden yapılmış okuma kabul edilmez.
 * 2) Her anahtar tam bir kez; eksik/çift anahtarlar çağırana döner (bir kez yeniden sorar).
 * 3) Değerler sözlükle doğrulanır (core.normalizeAi, okumada); depo yalnız kodları saklar. */
function acceptAnswer(store, payload, { bomEntryFor = null, now = new Date().toISOString() } = {}) {
  const items = Array.isArray(payload && payload.items) ? payload.items.slice(0, 60) : [];
  const sheets = (Array.isArray(payload && payload.sheets) ? payload.sheets : []).slice(0, 5).map(sh => ({ name: text(sh && sh.name, 120), code: text(sh && sh.code, 8) }));
  const answer = payload && payload.answer && typeof payload.answer === 'object' ? payload.answer : {};
  if (!items.length) throw Object.assign(new Error('Sınıflandırılacak model yok. / No models to classify.'), { statusCode: 400, code: 'VALIDATION_ERROR' });
  if (sheets.length) {
    const receipt = core.verifyReceipt(sheets, answer.sheetCodes);
    if (!receipt.ok) {
      store.noteVisionFailure(now);
      throw Object.assign(new Error('LCW AI paftalardaki kontrol kodunu okuyamadı; görsel görülmeden yapılan sınıflandırma kaydedilmedi. / LCW AI could not read the sheet check codes; a classification made without seeing the images was not saved.'), { statusCode: 422, code: 'VISION_NOT_CONFIRMED', failedSheets: receipt.failed });
    }
  }
  const keys = items.map(it => text(it && it.key, 12));
  const parsed = core.parseAnswer(answer.assignments, keys);
  const entries = [];
  items.forEach((it, i) => {
    const line = parsed.byKey.get(keys[i]);
    if (!line) return;
    const input = normalizeInput({ ...(it && it.input), plmId: it && it.plmId });
    entries.push({ id: it.id, fp: core.fingerprint(input), input, ai: line, model: payload.model, at: now });
  });
  const result = entries.length ? store.save(entries, now) : { saved: [], revision: null };
  const records = {};
  for (const e of entries) records[e.id] = publicRecord(recordOf(normalizeEntry(e), bomEntryFor));
  return { saved: result.saved, missing: parsed.missing, duplicate: parsed.duplicate, unknown: parsed.unknown.slice(0, 20), records, revision: result.revision };
}

const defaultStore = createStore();
module.exports = { DEFAULT_FILE, MAX_MODELS, emptyStore, normalizeStore, normalizeEntry, parsedFabric, recordOf, publicRecord, acceptAnswer, createStore, defaultStore };
