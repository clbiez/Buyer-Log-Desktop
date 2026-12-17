'use strict';

/* Direct CoreNectum API transport. No Edge, CDP, DOM or browser session is
 * involved. The request shape mirrors PLM_Image_Test_v2.ps1 supplied by the
 * user: Bearer Authorization + Origin/Referer and JSON POST bodies. */
const settings = require('./corenectum-api-settings');
const { createHash } = require('crypto');
const styleApi = require('./corenectum-style-api');
const requestApi = require('./corenectum-request-api');
const bomApi = require('./corenectum-bom-api');
const setStyleApi = require('./corenectum-set-style-api');
const measurementApi = require('./corenectum-measurement-api');

const ORIGIN = 'https://corenectum.lcwaikiki.com';
const REFERER = 'https://corenectum.lcwaikiki.com/';
const TECHNICAL_SHEET_URL = 'https://mym-api.lcwaikiki.com/lcw/live/corenectum/service/api/ReportOperations/CreateTechnicalSheetReport';
// Ölçü tablosu (GetStyleMeasurementDetail) salt okunur; sarfiyat aracı içindir.
const ALLOWED_ENDPOINTS = new Set([styleApi.GET_STYLE_LIST_URL, styleApi.GET_STYLE_IMAGES_URL, TECHNICAL_SHEET_URL, bomApi.GET_STYLE_BOM_INFORMATION_URL, setStyleApi.SET_STYLE_CHILD_ASSOCIATION_URL, measurementApi.GET_STYLE_MEASUREMENT_DETAIL_URL, requestApi.GET_REQUEST_LIST_URL]);
const DEFAULT_TIMEOUT_MS = 90000;
const DEFAULT_RETRIES = 3;
// Only overlap is shared: there is no completed-response cache or report reuse.
const SHARED_READ_ENDPOINTS = new Set([styleApi.GET_STYLE_LIST_URL, styleApi.GET_STYLE_IMAGES_URL, bomApi.GET_STYLE_BOM_INFORMATION_URL, setStyleApi.SET_STYLE_CHILD_ASSOCIATION_URL, requestApi.GET_REQUEST_LIST_URL, measurementApi.GET_STYLE_MEASUREMENT_DETAIL_URL]);
// Opt-in cancellation is limited to the BOM pipeline's read-only operations.
const BOM_READ_ENDPOINTS = new Set([styleApi.GET_STYLE_LIST_URL, bomApi.GET_STYLE_BOM_INFORMATION_URL, setStyleApi.SET_STYLE_CHILD_ASSOCIATION_URL]);
const pendingReads = new Map();
const MAX_PENDING_READS = 128;

function apiError(message, code, statusCode = 502, details = null) {
  const error = new Error(message); error.code = code; error.statusCode = statusCode;
  if (details) error.details = details;
  return error;
}
function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
function safeRemoteBody(text) {
  return String(text == null ? '' : text).replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240);
}
function tokenFor(userId, override) {
  const token = settings.normalizeToken(override) || settings.getToken(userId);
  if (!token) throw apiError('CoreNectum API yetkilendirmesi hazır değil. Buyer Log otomatik kurumsal oturum açma ile yetkilendirmeyi yenilemelidir.','CORENECTUM_API_TOKEN_REQUIRED',409);
  return token;
}
function assertEndpoint(url) {
  const normalized = String(url || '');
  if (!ALLOWED_ENDPOINTS.has(normalized)) throw apiError('İzin verilmeyen CoreNectum API uç noktası.','CORENECTUM_API_ENDPOINT_NOT_ALLOWED',400);
  return normalized;
}
function endpointWithQuery(endpoint, query) {
  if (!query || typeof query !== 'object') return endpoint;
  const parsed = new URL(endpoint);
  for (const [key, value] of Object.entries(query)) {
    if (value == null || value === '') continue;
    parsed.searchParams.set(String(key), String(value));
  }
  return parsed.href;
}
async function request(userId, url, body, options = {}, decodeJson = false) {
  const generation = settings.currentTokenGeneration();
  const endpoint = assertEndpoint(url), token = tokenFor(userId, options.token);
  const method = String(options.method || 'POST').toUpperCase();
  if (!['GET', 'POST'].includes(method)) throw apiError('Desteklenmeyen CoreNectum API metodu.','CORENECTUM_API_METHOD_NOT_ALLOWED',400);
  const requestUrl = method === 'GET' ? endpointWithQuery(endpoint, options.query) : endpoint;
  const retries = Math.max(1, Math.min(5, Number(options.retries) || DEFAULT_RETRIES));
  const timeoutMs = Math.max(5000, Math.min(180000, Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS));
  const controlled = decodeJson && options.bomReadControl === true && BOM_READ_ENDPOINTS.has(endpoint);
  const accept = options.accept || 'application/json, text/plain, */*';
  let lastError = null;
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), timeoutMs);
    const external = controlled ? options.signal : null;
    const abort = () => controller.abort(external.reason);
    external?.addEventListener('abort', abort, { once: true });
    if (external?.aborted) abort();
    try {
      if (external?.aborted) throw external.reason;
      const response = await fetch(requestUrl, {
        method, signal:controller.signal, redirect:'follow', cache:'no-store',
        headers:{
          Accept:accept,
          Authorization:`Bearer ${token}`,
          Origin:ORIGIN,
          Referer:REFERER,
          ...(options.language==='tr'?{'Accept-Language':'tr-TR,tr;q=0.9,en;q=0.7'}:options.language==='en'?{'Accept-Language':'en-US,en;q=0.9,tr;q=0.6'}:{}),
          ...(method === 'POST' ? {'Content-Type':'application/json'} : {}),
        },
        ...(method === 'POST' ? { body:JSON.stringify(body == null ? {} : body) } : {}),
      });
      if (!controlled) clearTimeout(timer);
      if (response.status === 401 || response.status === 403) {
        if (controlled) await response.body?.cancel();
        // Açık test token'ı (options.token) masaüstü/oturum kuşağını işaretlemez.
        if (!options.token) settings.markTokenRejected(generation);
        throw apiError(`CoreNectum yetkilendirmesi reddedildi (HTTP ${response.status}). Kurumsal oturumun süresi dolmuş olabilir; Buyer Log otomatik yenileme yapmalıdır.`,'CORENECTUM_API_TOKEN_INVALID',409,{remoteStatus:response.status,tokenGeneration:generation});
      }
      if (!response.ok) {
        const text = await response.text().catch(error => { if (controlled) throw error; return ''; });
        const retryable = response.status === 408 || response.status === 429 || response.status >= 500;
        const err = apiError(`CoreNectum API isteği başarısız (HTTP ${response.status})${safeRemoteBody(text)?`: ${safeRemoteBody(text)}`:''}.`,'CORENECTUM_API_HTTP_ERROR',502,{remoteStatus:response.status,retryable});
        if (retryable && attempt < retries) { lastError = err; await sleep(350 * attempt * attempt); continue; }
        throw err;
      }
      // Decode under the same active controller; headers do not finish a read.
      const result = controlled ? await jsonResponse(response) : response;
      // The legacy job predicate can change between polls while decoding.
      if (controlled) options.bomReadCheck?.();
      if (external?.aborted) throw external.reason;
      return result;
    } catch (error) {
      clearTimeout(timer);
      if (external?.aborted) throw external.reason;
      if (error && ['CORENECTUM_API_TOKEN_INVALID','CORENECTUM_API_HTTP_ERROR','CORENECTUM_API_TOKEN_REQUIRED', ...(controlled ? ['CORENECTUM_API_INVALID_JSON'] : [])].includes(error.code)) throw error;
      const aborted = error && (error.name === 'AbortError' || /aborted|timeout/i.test(String(error.message||'')));
      lastError = apiError(aborted?'CoreNectum API isteği zaman aşımına uğradı.':`CoreNectum API bağlantısı kurulamadı: ${safeRemoteBody(error&&error.message||error)}`,
        aborted?'CORENECTUM_API_TIMEOUT':'CORENECTUM_API_NETWORK_ERROR',502,{attempt});
      if (attempt < retries) { await sleep(350 * attempt * attempt); continue; }
    } finally {
      clearTimeout(timer);
      external?.removeEventListener('abort', abort);
    }
  }
  throw lastError || apiError('CoreNectum API isteği başarısız.','CORENECTUM_API_NETWORK_ERROR',502);
}
async function jsonResponse(response) {
  const text = await response.text();
  try { return text ? JSON.parse(text) : {}; }
  catch (_) { throw apiError('CoreNectum API geçerli JSON döndürmedi.','CORENECTUM_API_INVALID_JSON',502,{remoteStatus:response.status}); }
}
async function readJson(userId, url, body, options) {
  const endpoint = assertEndpoint(url), token = tokenFor(userId, options.token);
  const scopedOptions = { ...options, token };
  // Separate opt-in BOM reads: cancelling one consumer must never cancel a
  // default shared read or another live BOM job. Default sharing is unchanged.
  if (options.bomReadControl === true && BOM_READ_ENDPOINTS.has(endpoint)) return request(userId, endpoint, body, scopedOptions, true);
  const load = async () => jsonResponse(await request(userId, endpoint, body, scopedOptions));
  if (!SHARED_READ_ENDPOINTS.has(endpoint)) return load();
  // Token rotation and owner changes must never join a previous authority's read.
  // The opaque key lives only in process memory and is never exposed or logged.
  const key = createHash('sha256').update(JSON.stringify([String(userId || ''), token,
    options.method, endpoint, body, options.query, options.language, options.accept,
    options.timeoutMs, options.retries])).digest('hex');
  let pending = pendingReads.get(key);
  if (!pending) {
    if (pendingReads.size >= MAX_PENDING_READS) return load();
    pending = load().finally(() => { if (pendingReads.get(key) === pending) pendingReads.delete(key); });
    pendingReads.set(key, pending);
  }
  // Callers normalize/enrich records independently; sharing mutable JSON would
  // let one operation corrupt another operation's cache or result.
  return structuredClone(await pending);
}
async function postJson(userId, url, body, options = {}) {
  return readJson(userId, url, body, { ...options, method:'POST', accept:options.accept || 'application/json, text/plain, */*' });
}
async function getJson(userId, url, query, options = {}) {
  return readJson(userId, url, null, { ...options, method:'GET', query, accept:options.accept || 'application/json, text/plain, */*' });
}
async function postBuffer(userId, url, body, options = {}) {
  const response = await request(userId, url, body, { ...options, accept:options.accept || 'application/pdf, application/octet-stream, */*' });
  return { buffer:Buffer.from(await response.arrayBuffer()), contentType:String(response.headers.get('content-type')||'').toLowerCase(), status:response.status };
}
async function testConnection(userId, tokenOverride) {
  const impossible = '999999999999999';
  const payload = await postJson(userId, styleApi.GET_STYLE_LIST_URL, styleApi.styleListBatchBody([impossible], { pageSize:150 }), { token:tokenOverride, retries:1, timeoutMs:30000 });
  const status = settings.publicSettings(userId);
  return { ok:true, records:styleApi.styleListRecords(payload).length, mode:status.mode, source:status.source };
}

module.exports = { ORIGIN, REFERER, TECHNICAL_SHEET_URL, postJson, getJson, postBuffer, testConnection };
