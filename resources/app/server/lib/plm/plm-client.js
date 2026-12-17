'use strict';

/* PLM (CoreNectum) tek istemcisi.
 *
 * Yetki: kullanıcının kendi CoreNectum oturumundan gelen Bearer yalnız backend
 * RAM'inde (corenectum-api-settings). Bu modül token'ı dosyaya, log'a veya
 * renderer'a yazmaz; hata metninde token geçmez.
 *
 * İki şerit:
 *   - Sıralı şerit (call): yeni veri katmanının fetcher'ları. İstekler tek tek
 *     gider (PLM'yi boğmaz); sonuç normalize edilip varlık başına (styleId,
 *     materialId, trimId, patternId, lookup) TTL'li önbelleğe girer.
 *   - Toplu şerit (postJson/getJson/postBuffer): görsel, teknik föy ve numune
 *     talebi gibi toplu işler. Bu işler kendi ölçülmüş sınırlı eşzamanlılığını
 *     taşır (Style List 3, görsel 5, talep 5 — kullanıcı kararı); şerit yalnız
 *     üst sınır koyar (BULK_MAX_CONCURRENT) ve yanıt önbelleği tutmaz; yalnız
 *     aynı anda uçan özdeş okumalar paylaşılır.
 */

const { createHash } = require('crypto');
const defaultSettings = require('../corenectum-api-settings');
const endpoints = require('./plm-endpoints');
const styleApi = require('../corenectum-style-api');

const ORIGIN = 'https://corenectum.lcwaikiki.com';
const REFERER = 'https://corenectum.lcwaikiki.com/';
const DEFAULT_TIMEOUT_MS = 90000;
const DEFAULT_RETRIES = 3;
const BULK_MAX_CONCURRENT = 8;
const SERIAL_CONCURRENCY = 1;
const MAX_PENDING_READS = 128;
const CACHE_MAX_ENTRIES = 300;
const CACHE_TTL_MS = Object.freeze({
  style: 10 * 60 * 1000,
  list: 2 * 60 * 1000,
  material: 30 * 60 * 1000,
  trim: 30 * 60 * 1000,
  pattern: 30 * 60 * 1000,
  lookup: 6 * 60 * 60 * 1000,
});
const PASS_THROUGH_CODES = new Set(['CORENECTUM_API_TOKEN_INVALID', 'CORENECTUM_API_HTTP_ERROR', 'CORENECTUM_API_TOKEN_REQUIRED', 'PLM_REQUEST_CANCELLED']);

function apiError(message, code, statusCode = 502, details = null) {
  const error = new Error(message); error.code = code; error.statusCode = statusCode;
  if (details) error.details = details;
  return error;
}
function safeRemoteBody(text) {
  return String(text == null ? '' : text).replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240);
}
function stableJson(value) {
  if (value == null || typeof value !== 'object') return JSON.stringify(value === undefined ? null : value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
}
function digest(parts) {
  return createHash('sha256').update(stableJson(parts)).digest('hex');
}
function cancelledError(signal) {
  const reason = signal && signal.reason;
  if (reason instanceof Error && reason.code) return reason;
  return apiError('PLM isteği iptal edildi.', 'PLM_REQUEST_CANCELLED', 499);
}

/* Zarf: {data:{coreNectumResultData, message, statusType, success}}.
   success === false açık hatadır; zarf yoksa (genericlookup gibi) yük olduğu
   gibi döner. */
function unwrapEnvelope(payload) {
  const data = payload && typeof payload === 'object' ? payload.data : null;
  if (data && typeof data === 'object' && !Array.isArray(data)
    && ('coreNectumResultData' in data || 'success' in data || 'statusType' in data)) {
    if (data.success === false) {
      throw apiError(`PLM isteği başarısız döndü${safeRemoteBody(data.message) ? `: ${safeRemoteBody(data.message)}` : '.'}`,
        'PLM_API_UNSUCCESSFUL', 502, { statusType: safeRemoteBody(data.statusType).slice(0, 60) });
    }
    return data.coreNectumResultData === undefined ? null : data.coreNectumResultData;
  }
  return payload;
}

function createLimiter(limit) {
  let active = 0;
  const queue = [];
  const next = () => {
    while (active < limit && queue.length) {
      const job = queue.shift();
      if (job.signal && job.signal.aborted) { job.reject(cancelledError(job.signal)); continue; }
      active += 1;
      // Kapasite varsa iş aynı adımda başlar (eski istemciyle aynı zamanlama);
      // senkron hata da reddedilmiş söz olarak döner.
      let started;
      try { started = Promise.resolve(job.task()); } catch (error) { started = Promise.reject(error); }
      started.then(job.resolve, job.reject).finally(() => { active -= 1; next(); });
    }
  };
  return {
    run(task, signal) {
      return new Promise((resolve, reject) => {
        if (signal && signal.aborted) { reject(cancelledError(signal)); return; }
        queue.push({ task, resolve, reject, signal });
        next();
      });
    },
    get active() { return active; },
    get queued() { return queue.length; },
  };
}

function createTtlCache({ maxEntries = CACHE_MAX_ENTRIES, now = Date.now } = {}) {
  const entries = new Map();
  return {
    get(key) {
      const entry = entries.get(key);
      if (!entry) return undefined;
      if (entry.expiresAt <= now()) { entries.delete(key); return undefined; }
      entries.delete(key); entries.set(key, entry); // LRU tazele
      return structuredClone(entry.value);
    },
    set(key, value, ttlMs, tags) {
      entries.delete(key);
      entries.set(key, { value: structuredClone(value), expiresAt: now() + Math.max(1, ttlMs), tags: new Set(tags || []) });
      while (entries.size > maxEntries) entries.delete(entries.keys().next().value);
    },
    invalidate(tag) {
      let removed = 0;
      for (const [key, entry] of entries) if (entry.tags.has(tag)) { entries.delete(key); removed += 1; }
      return removed;
    },
    clear() { entries.clear(); },
    get size() { return entries.size; },
  };
}

function entityTag(userId, type, idValue) {
  return `${String(userId || '')}\u0000${type}:${String(idValue == null ? '' : idValue)}`;
}

function createPlmClient(deps = {}) {
  const settings = deps.settings || defaultSettings;
  const fetchImpl = deps.fetch || ((...args) => globalThis.fetch(...args));
  const sleep = deps.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const now = deps.now || Date.now;
  const serialLane = createLimiter(Math.max(1, Number(deps.serialConcurrency) || SERIAL_CONCURRENCY));
  const bulkLane = createLimiter(Math.max(1, Number(deps.bulkConcurrency) || BULK_MAX_CONCURRENT));
  const cache = createTtlCache({ maxEntries: Number(deps.cacheMaxEntries) || CACHE_MAX_ENTRIES, now });
  const pendingReads = new Map();
  const pendingCalls = new Map();

  function tokenFor(userId, override) {
    const token = settings.normalizeToken(override) || settings.getToken(userId);
    if (!token) throw apiError('CoreNectum API yetkilendirmesi hazır değil. Buyer Log otomatik kurumsal oturum açma ile yetkilendirmeyi yenilemelidir.', 'CORENECTUM_API_TOKEN_REQUIRED', 409);
    return token;
  }
  function assertEndpoint(keyOrUrl) {
    const def = endpoints.endpoint(keyOrUrl);
    if (!def || !endpoints.ALLOWED_ENDPOINTS.has(def.url)) throw apiError('İzin verilmeyen CoreNectum API uç noktası.', 'CORENECTUM_API_ENDPOINT_NOT_ALLOWED', 400);
    return def;
  }
  function requestUrl(def, query) {
    if (def.method !== 'GET' || !query || typeof query !== 'object') return def.url;
    const parsed = new URL(def.url);
    for (const [key, value] of Object.entries(query)) {
      if (value == null || value === '') continue;
      parsed.searchParams.set(String(key), String(value));
    }
    return parsed.href;
  }

  /* Tek HTTP alışverişi + yeniden deneme. Yanıt nesnesi döner; gövde okuması
     çağıranın işidir. */
  async function transport(userId, def, options = {}) {
    const generation = settings.currentTokenGeneration();
    const token = tokenFor(userId, options.token);
    const method = def.method;
    if (!['GET', 'POST'].includes(method)) throw apiError('Desteklenmeyen CoreNectum API metodu.', 'CORENECTUM_API_METHOD_NOT_ALLOWED', 400);
    const url = requestUrl(def, options.query);
    const retries = Math.max(1, Math.min(5, Number(options.retries) || DEFAULT_RETRIES));
    const timeoutMs = Math.max(5000, Math.min(180000, Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS));
    const accept = options.accept || (def.binary ? 'application/pdf, application/octet-stream, */*' : 'application/json, text/plain, */*');
    const external = options.signal || null;
    let lastError = null;
    for (let attempt = 1; attempt <= retries; attempt += 1) {
      if (external && external.aborted) throw cancelledError(external);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const abort = () => controller.abort();
      if (external) external.addEventListener('abort', abort, { once: true });
      try {
        const response = await fetchImpl(url, {
          method, signal: controller.signal, redirect: 'follow', cache: 'no-store',
          headers: {
            Accept: accept,
            Authorization: `Bearer ${token}`,
            Origin: ORIGIN,
            Referer: REFERER,
            ...(options.language === 'tr' ? { 'Accept-Language': 'tr-TR,tr;q=0.9,en;q=0.7' } : options.language === 'en' ? { 'Accept-Language': 'en-US,en;q=0.9,tr;q=0.6' } : {}),
            ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(method === 'POST' ? { body: JSON.stringify(options.body == null ? {} : options.body) } : {}),
        });
        if (response.status === 401 || response.status === 403) {
          // Açık test token'ı (options.token) masaüstü/oturum kuşağını işaretlemez.
          if (!options.token) settings.markTokenRejected(generation);
          throw apiError(`CoreNectum yetkilendirmesi reddedildi (HTTP ${response.status}). Kurumsal oturumun süresi dolmuş olabilir; Buyer Log otomatik yenileme yapmalıdır.`, 'CORENECTUM_API_TOKEN_INVALID', 409, { remoteStatus: response.status, tokenGeneration: generation });
        }
        if (!response.ok) {
          const body = await response.text().catch(() => '');
          const retryable = response.status === 408 || response.status === 429 || response.status >= 500;
          const err = apiError(`CoreNectum API isteği başarısız (HTTP ${response.status})${safeRemoteBody(body) ? `: ${safeRemoteBody(body)}` : ''}.`, 'CORENECTUM_API_HTTP_ERROR', 502, { remoteStatus: response.status, retryable });
          if (retryable && attempt < retries) { lastError = err; await sleep(350 * attempt * attempt); continue; }
          throw err;
        }
        return response;
      } catch (error) {
        if (external && external.aborted) throw cancelledError(external);
        if (error && PASS_THROUGH_CODES.has(error.code)) throw error;
        const aborted = error && (error.name === 'AbortError' || /aborted|timeout/i.test(String(error.message || '')));
        lastError = apiError(aborted ? 'CoreNectum API isteği zaman aşımına uğradı.' : `CoreNectum API bağlantısı kurulamadı: ${safeRemoteBody(error && error.message || error)}`,
          aborted ? 'CORENECTUM_API_TIMEOUT' : 'CORENECTUM_API_NETWORK_ERROR', 502, { attempt });
        if (attempt < retries) { await sleep(350 * attempt * attempt); continue; }
      } finally {
        clearTimeout(timer);
        if (external) external.removeEventListener('abort', abort);
      }
    }
    throw lastError || apiError('CoreNectum API isteği başarısız.', 'CORENECTUM_API_NETWORK_ERROR', 502);
  }

  async function decodeJson(response) {
    const textBody = await response.text();
    try { return textBody ? JSON.parse(textBody) : {}; }
    catch (_) { throw apiError('CoreNectum API geçerli JSON döndürmedi.', 'CORENECTUM_API_INVALID_JSON', 502, { remoteStatus: response.status }); }
  }

  /* ---- Toplu şerit: eski istemciyle aynı imza ve ham yük. ---- */
  async function readJson(userId, url, options) {
    const def = assertEndpoint(url);
    const token = tokenFor(userId, options.token);
    const scoped = { ...options, token };
    const load = () => bulkLane.run(async () => decodeJson(await transport(userId, def, scoped)), options.signal);
    // Rapor üretimi (ikili uç) asla paylaşılmaz.
    if (def.binary) return load();
    // Yetki/sahip/dil/gövde değişirse önceki okumaya katılınmaz. Anahtar
    // yalnız süreç belleğinde, opaktır; açığa çıkmaz, loglanmaz.
    const key = digest([String(userId || ''), token, def.method, def.url, options.body, options.query, options.language, options.accept, options.timeoutMs, options.retries]);
    let pending = pendingReads.get(key);
    if (!pending) {
      if (pendingReads.size >= MAX_PENDING_READS) return load();
      pending = load().finally(() => { if (pendingReads.get(key) === pending) pendingReads.delete(key); });
      pendingReads.set(key, pending);
    }
    // Çağıranlar sonucu bağımsız işler: paylaşılan değişken JSON bir işin
    // diğerinin sonucunu bozmasına izin verirdi.
    return structuredClone(await pending);
  }
  function postJson(userId, url, body, options = {}) {
    return readJson(userId, url, { ...options, body, query: undefined });
  }
  function getJson(userId, url, query, options = {}) {
    const def = assertEndpoint(url);
    if (def.method !== 'GET') throw apiError('Bu PLM ucu GET ile okunmaz.', 'CORENECTUM_API_METHOD_NOT_ALLOWED', 400);
    return readJson(userId, url, { ...options, body: undefined, query });
  }
  async function postBuffer(userId, url, body, options = {}) {
    const def = assertEndpoint(url);
    return bulkLane.run(async () => {
      const response = await transport(userId, def, { ...options, body, accept: options.accept || 'application/pdf, application/octet-stream, */*' });
      return { buffer: Buffer.from(await response.arrayBuffer()), contentType: String(response.headers.get('content-type') || '').toLowerCase(), status: response.status };
    }, options.signal);
  }

  /* ---- Sıralı şerit: yeni fetcher'lar. ----
     normalize zorunludur: önbellekte ham PLM yanıtı (kişi adları dahil)
     tutulmaz, yalnız normalize edilmiş sonuç tutulur. */
  async function call(userId, keyOrUrl, options = {}) {
    const def = assertEndpoint(keyOrUrl);
    if (typeof options.normalize !== 'function') throw apiError('PLM çağrısı normalize işlevi olmadan yapılamaz.', 'PLM_NORMALIZE_REQUIRED', 500);
    const entity = options.entity && options.entity.type ? options.entity : { type: def.entity, id: '' };
    const useCache = options.cache !== false && !def.binary;
    const ttlMs = Math.max(1, Number(options.ttlMs) || CACHE_TTL_MS[entity.type] || CACHE_TTL_MS.style);
    const key = digest([String(userId || ''), def.key, options.body == null ? null : options.body, options.query == null ? null : options.query, options.language || '', options.variant || '']);
    if (useCache && !options.fresh) {
      const hit = cache.get(key);
      if (hit !== undefined) return hit;
      const shared = pendingCalls.get(key);
      if (shared) return structuredClone(await shared);
    }
    const task = serialLane.run(async () => {
      if (useCache && !options.fresh) {
        const hit = cache.get(key);
        if (hit !== undefined) return hit;
      }
      const response = await transport(userId, def, { body: options.body, query: options.query, language: options.language, timeoutMs: options.timeoutMs, retries: options.retries, signal: options.signal });
      const value = options.normalize(unwrapEnvelope(await decodeJson(response)));
      if (useCache) cache.set(key, value, ttlMs, [entityTag(userId, entity.type, entity.id)]);
      return value;
    }, options.signal);
    // İptal edilebilir çağrı paylaşılmaz: sahibinin iptali, aynı veriyi bekleyen
    // başka bir isteği (ör. açık PLM kartı) iptal hatasıyla düşürmesin.
    if (!options.signal) pendingCalls.set(key, task);
    try { return structuredClone(await task); }
    finally { if (pendingCalls.get(key) === task) pendingCalls.delete(key); }
  }

  function invalidate(userId, ids = {}) {
    let removed = 0;
    if (ids.styleId != null) removed += cache.invalidate(entityTag(userId, 'style', ids.styleId));
    if (ids.materialId != null) removed += cache.invalidate(entityTag(userId, 'material', ids.materialId));
    if (ids.trimId != null) removed += cache.invalidate(entityTag(userId, 'trim', ids.trimId));
    if (ids.patternId != null) removed += cache.invalidate(entityTag(userId, 'pattern', ids.patternId));
    return removed;
  }

  /* Bağlantı testi eski istemciyle aynı ölçülmüş Style List gövdesini kullanır
     (olmayan tek PLM kodu; sonuç boş döner). */
  async function testConnection(userId, tokenOverride) {
    const impossible = '999999999999999';
    const payload = await postJson(userId, endpoints.ENDPOINTS.STYLE_LIST.url, styleApi.styleListBatchBody([impossible], { pageSize: 150 }), { token: tokenOverride, retries: 1, timeoutMs: 30000 });
    const status = settings.publicSettings(userId);
    return { ok: true, records: styleApi.styleListRecords(payload).length, mode: status.mode, source: status.source };
  }

  return {
    ORIGIN, REFERER,
    TECHNICAL_SHEET_URL: endpoints.ENDPOINTS.TECHNICAL_SHEET.url,
    postJson, getJson, postBuffer, testConnection,
    call, invalidate,
    clearCache: () => cache.clear(),
    stats: () => ({ cacheEntries: cache.size, serialActive: serialLane.active, serialQueued: serialLane.queued, bulkActive: bulkLane.active, bulkQueued: bulkLane.queued, pendingReads: pendingReads.size }),
  };
}

/* Uygulama genelinde tek örnek. Modül dışa aktarımı düz nesnedir: eski
   testler/çağıranlar postJson'u modül üzerinden geç bağlamayla çağırır. */
const shared = createPlmClient();
module.exports = {
  ...shared,
  ALLOWED_ENDPOINTS: endpoints.ALLOWED_ENDPOINTS,
  CACHE_TTL_MS,
  BULK_MAX_CONCURRENT,
  SERIAL_CONCURRENCY,
  createPlmClient,
  createLimiter,
  createTtlCache,
  unwrapEnvelope,
};
