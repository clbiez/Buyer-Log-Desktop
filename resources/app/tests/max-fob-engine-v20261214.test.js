'use strict';

/* Fiyat Masası — hedef markup'a göre azami FOB (v2026-12-14, prototip).
   Saf motor: PSF → KDV hariç → markup → kur → landed çarpanı → royalty/hologram
   tabanı → tedarikçi (Supp.) FOB sınırı. Her parametre açık girdidir; eksik
   kaynak 0 sayılmaz, "kaynak yok" olarak döner (ilke 02). */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const M = require(path.join(__dirname, '..', 'public', 'max-fob-engine.js'));
const Rules = require(path.join(__dirname, '..', 'public', 'business-rules.js'));

const base = {
  psf: 1100, psfIncludesVat: true, vatPct: 10, markup: 2.5, markupBasis: 'landed',
  fx: 40, landedMultiplier: 1.1, licensed: false,
};

test('lisanssız model: adımlar sırayla ve açık parametreyle hesaplanır', () => {
  const r = M.compute(base);
  assert.equal(r.ok, true);
  // 1100 / 1.10 = 1000 TRY KDV hariç; / 2.5 = 400 TRY landed; / 40 = 10 USD landed; / 1.1 = 9.0909 FOB
  assert.deepEqual(r.steps.map(s => s.key), ['psf', 'exVat', 'landedTry', 'landedUsd', 'finalFob', 'supplierFob']);
  assert.equal(r.steps.find(s => s.key === 'exVat').value, 1000);
  assert.equal(r.steps.find(s => s.key === 'landedTry').value, 400);
  assert.equal(r.steps.find(s => s.key === 'landedUsd').value, 10);
  assert.equal(r.value, 9.09);
  assert.equal(r.finalFob, 9.09);
});

test('PSF KDV hariç girildiyse KDV adımı atlanır; markup FOB tabanında landed çarpanı kullanılmaz', () => {
  const r = M.compute({ ...base, psf: 1000, psfIncludesVat: false, markupBasis: 'fob' });
  assert.equal(r.ok, true);
  assert.equal(r.steps.some(s => s.key === 'landedTry'), false);
  assert.equal(r.value, 10);
  assert.ok(r.steps.find(s => s.key === 'exVat').skipped);
});

test('lisanslı model: sınır tedarikçi tabanına royalty + hologram kuralıyla (business-rules) çevrilir', () => {
  const r = M.compute({ ...base, licensed: true, royaltyPct: 12, hologram: 0.05 });
  assert.equal(r.ok, true);
  const finalFob = 400 / 40 / 1.1;
  assert.equal(r.value, Rules.calculateSuppFobWithRule(finalFob, { royalty: 12, hologramCost: 0.05 }, ''));
  assert.equal(r.value, 7.96);
  // Geri dönüş tutarlılığı: Koleksiyon'un Supp. FOB → FOB yönü aynı sınırı verir (kuruş içinde).
  assert.ok(Math.abs(Rules.calculateFinalFobWithRule(r.value, { royalty: 12, hologramCost: 0.05 }, '') - finalFob) < 0.01);
});

test('eksik kaynak 0 sayılmaz: hangi girdinin olmadığı döner', () => {
  assert.deepEqual(M.compute({ ...base, psf: null }).missing, ['psf']);
  assert.deepEqual(M.compute({ ...base, markup: 0 }).missing, ['markup']);
  assert.deepEqual(M.compute({ ...base, fx: null }).missing, ['fx']);
  assert.deepEqual(M.compute({ ...base, landedMultiplier: null }).missing, ['landedMultiplier']);
  assert.deepEqual(M.compute({ ...base, licensed: true, royaltyPct: null, hologram: 0.05 }).missing, ['royalty']);
  assert.deepEqual(M.compute({ ...base, licensed: true, ruleMissing: true }).missing, ['royalty']);
  const r = M.compute({ ...base, psf: '', fx: undefined });
  assert.equal(r.ok, false);
  assert.equal(r.value, null);
  assert.deepEqual(r.missing, ['psf', 'fx']);
});

test('markup tabanı FOB iken landed çarpanı eksikliği hesabı durdurmaz', () => {
  const r = M.compute({ ...base, markupBasis: 'fob', landedMultiplier: null });
  assert.equal(r.ok, true);
});

test('hologram maliyeti sınırı aşarsa negatif sınır üretilmez', () => {
  const r = M.compute({ ...base, psf: 11, licensed: true, royaltyPct: 10, hologram: 0.5 });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'nonPositive');
  assert.equal(r.value, null);
});

test('teklif sınıflandırması: altında / sınırda / üstünde (kuruş toleransı)', () => {
  assert.equal(M.compare(9.09, 9.09), 'at');
  assert.equal(M.compare(9.094, 9.09), 'at');
  assert.equal(M.compare(9.10, 9.09), 'over');
  assert.equal(M.compare(8.5, 9.09), 'under');
  assert.equal(M.compare(null, 9.09), null);
  assert.equal(M.compare(9, null), null);
  assert.equal(Math.round(M.headroomPct(10, 8) * 100) / 100, 25);
});

test('plan: talep varsayılanı + model ezmesi; kaynak etiketi döner', () => {
  const plan = M.normalizePlan({ psf: '1.099,90', markup: '2,4', models: { 'kol:1': { markup: 3 }, 'kol:2': { psf: 'abc' }, '': { psf: 5 } } });
  assert.equal(plan.psf, 1099.9);
  assert.equal(M.num('1.100'), 1100, 'TR binlik grup');
  assert.equal(M.num('2.5'), 2.5);
  assert.equal(M.num('1.100,50'), 1100.5);
  assert.equal(plan.markup, 2.4);
  assert.equal(plan.vatPct, M.DEFAULTS.vatPct);
  assert.equal(plan.psfIncludesVat, true);
  assert.equal(plan.markupBasis, 'landed');
  assert.deepEqual(Object.keys(plan.models), ['kol:1']);
  const one = M.resolveTargets(plan, 'kol:1');
  assert.deepEqual([one.psf, one.psfSource, one.markup, one.markupSource], [1099.9, 'request', 3, 'model']);
  const none = M.resolveTargets(M.normalizePlan(null), 'kol:9');
  assert.deepEqual([none.psf, none.psfSource, none.markup, none.markupSource], [null, null, null, null]);
});

test('plan doğrulaması: aralık dışı değer reddedilir, boş değer ezmeyi kaldırır', () => {
  assert.equal(M.normalizePlan({ psf: -5 }).psf, null);
  assert.equal(M.normalizePlan({ markup: 0.5 }).markup, null, 'markup < 1 zarar demektir; çarpan tanımında geçersiz');
  assert.equal(M.normalizePlan({ vatPct: 120 }).vatPct, M.DEFAULTS.vatPct);
  assert.equal(M.normalizePlan({ markupBasis: 'x' }).markupBasis, 'landed');
  const patched = M.applyPatch(M.normalizePlan({ psf: 999, models: { a: { psf: 5, markup: 2 } } }), { modelKey: 'a', psf: '' });
  assert.deepEqual(patched.models, { a: { markup: 2 } });
  const cleared = M.applyPatch(patched, { modelKey: 'a', markup: null });
  assert.deepEqual(cleared.models, {});
  assert.equal(M.applyPatch(cleared, { psf: '1200' }).psf, 1200);
});

/* Kalıcılık: talep düzeyi alan (maxFob), kendi damgası (maxFobUpdatedAt), dar
   PATCH ucu; mevcut quotation yazım yolu ve QUOTATIONS.EDIT yetkisi. */
const fs = require('node:fs');
const os = require('node:os');
process.env.BUYER_LOG_SERVER_DATA_ROOT = process.env.BUYER_LOG_SERVER_DATA_ROOT || fs.mkdtempSync(path.join(os.tmpdir(), 'buyerlog-max-fob-'));
const store = require('../server/lib/quotations-store');
const ledger = require('../server/lib/quotation-ledger');
test.after(() => fs.rmSync(process.env.BUYER_LOG_SERVER_DATA_ROOT, { recursive: true, force: true }));

const owner = { id: 'owner', role: 'buyer', displayName: 'Owner' };
const stranger = { id: 'stranger', role: 'buyer' };
const find = id => store.loadStore().requests.find(request => request.id === id);

test('setMaxFob yetkiyle yazar, damgayı ilerletir; tam kayıt kaydı (PUT) planı ezmez', () => {
  const request = store.createRequest(owner, { source: 'collection', items: [{ modelKey: 'kol:1', manufacturer: 'A', price: '5' }] });
  assert.equal(request.maxFob, null, 'yeni talepte plan yok (kaynak yok)');
  const saved = store.setMaxFob(owner, request.id, { psf: '1.099,90', markup: '2,5' });
  assert.equal(saved.maxFob.psf, 1099.9);
  assert.equal(saved.maxFob.markup, 2.5);
  assert.ok(saved.maxFobUpdatedAt);
  const model = store.setMaxFob(owner, request.id, { modelKey: 'kol:1', markup: 3 });
  assert.deepEqual(model.maxFob.models, { 'kol:1': { markup: 3 } });
  assert.ok(model.maxFobUpdatedAt >= saved.maxFobUpdatedAt);
  assert.throws(() => store.setMaxFob(stranger, request.id, { psf: 1 }), error => error.statusCode === 403);
  const current = find(request.id);
  store.updateRequest(owner, request.id, { ...current, maxFob: null, note: 'not' });
  assert.equal(find(request.id).maxFob.psf, 1099.9);
  assert.equal(find(request.id).note, 'not');
});

test('cihazlar arası birleşim: plan kendi damgasıyla seçilir; ad değişikliğiyle çakışmaz', () => {
  const base = store.normalizeRequest({ id: 'q-mf', ownerId: 'owner', source: 'collection', createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z' });
  const a = { ...base, maxFob: { psf: 999, markup: 2.5 }, maxFobUpdatedAt: '2026-12-02T10:00:00.000Z', updatedAt: '2026-12-02T10:00:00.000Z' };
  const b = { ...base, name: 'Ad', nameUpdatedAt: '2026-12-02T11:00:00.000Z', updatedAt: '2026-12-02T11:00:00.000Z' };
  const ab = store.normalizeRequest(ledger.mergeRequestCopies(a, b));
  const ba = store.normalizeRequest(ledger.mergeRequestCopies(b, a));
  assert.equal(ab.maxFob.psf, 999);
  assert.equal(ab.name, 'Ad');
  assert.deepEqual(ab, ba);
});

test('istemci ve sunucu bağlantısı: dar uç, normalize, Masa sütunu ve lazy yükleme', () => {
  const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  const server = read('server/server.js');
  assert.match(server, /app\.patch\('\/api\/quotations\/:id\/max-fob', userAccess\.requireCapability\('QUOTATIONS\.EDIT'\)/);
  const Q = read('public/quotations.js');
  assert.match(Q, /maxFob:req\?\.maxFob&&typeof req\.maxFob==='object'/);
  assert.match(Q, /\/api\/quotations\/\$\{encodeURIComponent\(req\.id\)\}\/max-fob`/);
  const perf = read('public/perf-runtime.js');
  assert.ok(perf.indexOf("'max-fob-engine.js") > 0 && perf.indexOf("'max-fob-engine.js") < perf.indexOf("'pricing-desk.js"), 'motor masadan önce, aynı lazy grupta');
  const desk = read('public/pricing-desk.js');
  assert.match(desk, /HIDEABLE_FIXED=\['summary','target','quotes','maxfob','refs'\]/);
  assert.match(desk, /isOverMax/);
  assert.match(desk, /Olağan dışı · emin misin\?/, 'mevcut olağan dışı işareti korunur');
});

/* Masa: plan varken sütun görünür; aşan teklif "olağan dışı"dan ayrı işaret alır;
   eksik kaynak 0 değil "Kaynak yok" yazar; ipucu formül adımlarını verir. */
const vm = require('node:vm');
const DeskE = require('../public/pricing-desk-engine');
function desk(rows) {
  const window = { BLPricingDeskEngine: DeskE, BLMaxFobEngine: M, BL_QUOTATIONS: { desk: { canEdit: () => true, findRow: item => rows[item.modelKey] || null, rowValue: (row, key) => row[key], itemCategory: () => 'Knit', itemTarget: () => '', itemFabric: () => '', ownerLabel: () => '', imageSrc: () => '', thumb: () => '', selectedColumns: () => [], columnLabel: key => key, fieldValue: () => '', isCurrentLine: () => true, requests: () => [], profiles: () => [], team: () => ({ members: {} }) } } };
  const ctx = { window, document: { addEventListener() {}, getElementById: () => null }, BLStorage: { getItem: () => null, setItem() {} }, appLang: 'en',
    kolAutoFx: () => ({ rate: 40, resolvedMonth: '2027-03' }), kolDefaultLandedMultipliers: () => ({ tr: 1.05, overseas: 1.1 }),
    kolLandedIsNonDtr: row => Boolean(row.licensor && row.licensor !== 'DTR'), kolLicenseRuleMissing: () => false, kolParseMoneyNum: v => { const n = M.num(v); return n == null ? NaN : n; } };
  vm.createContext(ctx); vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'pricing-desk.js'), 'utf8'), ctx);
  return window.BLPricingDesk._test;
}
const deskRequest = plan => ({ id: 'mf', source: 'collection', maxFob: plan, manufacturers: [{ name: 'A' }, { name: 'B' }, { name: 'C' }], items: [
  { id: 'a1', modelKey: 'm1', manufacturer: 'A', price: '8,50' }, { id: 'b1', modelKey: 'm1', manufacturer: 'B', price: '9,09' }, { id: 'c1', modelKey: 'm1', manufacturer: 'C', price: '9,80' },
  { id: 'a2', modelKey: 'm2', manufacturer: 'A', price: '7,00' },
] });

test('masa: sütun yalnız plan varken; aşım ayrı işaret; eksik kaynak açıkça', () => {
  const rows = { m1: { modelKod: 'M1', licensor: 'DTR' }, m2: { modelKod: 'M2', licensor: 'MARVEL', royalty: '12', hologramCost: '0,05' } };
  const api = desk(rows);
  const ctx = { summary: [], extra: [] }, layout = { visible: [{ name: 'A' }], other: [] };
  const none = deskRequest(null);
  api.matrixClipboardText(none, { matrix: { ...DeskE.requestMatrix(none), manufacturers: [] }, layout, canEdit: false });
  assert.equal(api.matrixColumnKeys(ctx, layout, false).includes('maxfob'), false, 'plan yokken sütun yok');
  const req = deskRequest({ psf: 1100, markup: 2.5 });
  api.matrixClipboardText(req, { matrix: { ...DeskE.requestMatrix(req), manufacturers: [] }, layout, canEdit: false });
  assert.deepEqual(Array.from(api.matrixColumnKeys(ctx, layout, false)), ['model', 'target', 'quotes', 'maxfob', 'refs', 'mfr:A']);
  const matrix = DeskE.requestMatrix(req), m1 = matrix.models[0], m2 = matrix.models[1], stats = DeskE.rowStats(m1.lines);
  const info1 = { row: rows.m1, model: 'M1' };
  const cell = api.maxFobCellHtml(req, m1, info1, true);
  assert.match(cell, /\$9,09/);
  assert.match(cell, /1 above/); assert.match(cell, /1 at limit/); assert.match(cell, /1 below/);
  assert.match(cell, /Assumption/);
  const over = api.cellHtml(req, m1, 'C', stats, { mi: 0, ci: 2, canEdit: true });
  assert.match(over, /class="pdCell[^"]*isOverMax/);
  assert.doesNotMatch(over, /isOutlier/, 'sınır aşımı olağan dışı fiyat değildir');
  assert.match(over, /data-pos="over"/);
  assert.match(api.cellHtml(req, m1, 'B', stats, { mi: 0, ci: 1, canEdit: true }), /isAtMax/);
  assert.doesNotMatch(api.cellHtml(req, m1, 'A', stats, { mi: 0, ci: 0, canEdit: true }), /isOverMax|isAtMax/);
  const tip = api.maxFobTip(api.maxFobOf(req, m1, info1), m1);
  assert.match(tip, /1\. PSF/); assert.match(tip, /Excl\. VAT/); assert.match(tip, /Markup/); assert.match(tip, /Landed multiplier/); assert.match(tip, /Not licensed/);
  // Lisanslı: royalty + hologram düşülür (Supp. FOB tabanı).
  const r2 = api.maxFobOf(req, m2, { row: rows.m2, model: 'M2' });
  assert.equal(r2.value, 7.96);
  assert.match(api.maxFobTip(r2, m2), /Royalty 12% \+ hologram \$0,05 removed/);
  // Eksik kaynak: Koleksiyon satırı yok → "No source", 0 değil.
  const missing = api.maxFobCellHtml(req, m1, { row: null, model: 'M1' }, false);
  assert.match(missing, /No source: Collection row/);
  assert.doesNotMatch(missing, /\$0/);
});
