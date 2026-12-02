'use strict';

/* License dolu ama License Royalty kuralı (dolayısıyla Licensor) yok.
 *
 * Kusur: Licensor boş kalıyor, boş Licensor DTR gibi işleniyordu; Final FOB =
 * Supp. FOB (royalty/hologram 0) sessizce yazılıyor, PS / LFL / Sezon Etkisi bu
 * düşük FOB ile hesaplanıyordu. Uyarı yalnız (çoğu zaman gizli) Licensor
 * hücresindeydi. Artık bu satırda Final FOB hesaplanmaz; kıyas hücreleri
 * "Final FOB hesaplanamadı" der. Kaynak siparişten (CP) Licensor gelen satır
 * ve lisanssız model etkilenmez. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const APP = fs.readFileSync(path.join(ROOT, 'public', 'app-main.js'), 'utf8');
const Business = require('../public/business-rules');
const { createPricingCalculation } = require('../server/lib/collection-pricing-service');

function loadFn(name, deps) {
  const start = APP.indexOf(`function ${name}(`);
  assert.ok(start > -1, `${name} bulunamadı`);
  const end = APP.indexOf('\n}', start);
  const src = APP.slice(start, end + 2);
  const keys = Object.keys(deps);
  return new Function(...keys, `${src} return ${name};`)(...keys.map(k => deps[k]));
}
const norm = v => String(v ?? '').trim();

test('tek tanım: kuralsız dolu License Final FOB kapısını kapatır, CP Licensor varsa kapatmaz', () => {
  assert.equal(typeof Business.collectionLicensorBlocksFob, 'function');
  assert.equal(Business.collectionLicensorBlocksFob('missing-rule', '', ''), true);
  assert.equal(Business.collectionLicensorBlocksFob('missing-rule', '', 'WARNER'), false, 'CP Licensor bağlamı yeterli');
  assert.equal(Business.collectionLicensorBlocksFob('missing-rule', 'DTR', ''), false, 'seçilmiş Licensor kapıyı açar');
  assert.equal(Business.collectionLicensorBlocksFob('ambiguous', '', ''), true);
  assert.equal(Business.collectionLicensorBlocksFob('manufacturer-conflict', '', 'X'), true, 'belirsizlik davranışı değişmez');
  assert.equal(Business.collectionLicensorBlocksFob('empty', '', ''), false, 'lisanssız model royaltysiz hesaplanır');
  assert.equal(Business.collectionLicensorBlocksFob('resolved', '', ''), false);
});

function clientState({ status, cpLicensor = '' }) {
  let contextCalls = 0;
  const fn = loadFn('kolLicensorUnresolvedState', {
    norm,
    window: { BLBusinessRules: Business },
    kolAutoLicensorState: () => ({ status, hasLicense: status !== 'empty' }),
    licensorStatusUnresolved: s => Business.isUnresolvedLicensorStatus(s),
    kolPricingRuleContext: () => { contextCalls += 1; return { licensor: cpLicensor }; },
  });
  return { fn, calls: () => contextCalls };
}

test('Koleksiyon: kuralsız dolu License satırı çözümsüz sayılır (FOB, royalty, landed durur)', () => {
  const missing = clientState({ status: 'missing-rule' });
  assert.ok(missing.fn({ lisans: 'NBA', licensor: '' }), 'Final FOB hesaplanmamalı');
  assert.equal(missing.fn({ lisans: 'NBA', licensor: 'DTR' }), null, 'seçilmiş Licensor');
  assert.equal(clientState({ status: 'missing-rule', cpLicensor: 'WARNER' }).fn({ lisans: 'NBA', licensor: '' }), null);
  const empty = clientState({ status: 'empty' });
  assert.equal(empty.fn({ lisans: '', licensor: '' }), null, 'lisanssız model');
  assert.equal(empty.calls(), 0, 'CP bağlamı yalnız kuralsız License için okunur');
});

const fx = { base: 'USD', months: { '2026-01': { TRY: 40 } }, currencies: ['TRY'], _revision: 1 };
const base = { id: 1, modelKod: 'DEMO', country: 'Pakistan', season: 'W26', pricing: { SupplierA: '2.9' }, trPrice: 400, exFactory: '2026-02-20', quantity: 10 };

test('Sunucu fiyat hesabı aynı kapıyı kullanır', () => {
  const calc = createPricingCalculation({ rows: [], overrides: { pricingRules: [] }, fx });
  const noRule = calc.calculate({ ...base, lisans: 'NBA', licensor: '' });
  assert.equal(noRule.finalFob, null, 'royaltysiz Final FOB üretilmez');
  assert.ok(noRule.issues.includes('ROYALTY_RULE_MISSING'));
  const unlicensed = calc.calculate({ ...base, lisans: '', licensor: '' });
  assert.equal(unlicensed.finalFob, 2.9, 'lisanssız model Supp. FOB ile devam eder');
  assert.ok(!unlicensed.issues.includes('ROYALTY_RULE_MISSING'));
  const dtr = calc.calculate({ ...base, lisans: 'NBA', licensor: 'DTR' });
  assert.equal(dtr.finalFob, 2.9, 'açık DTR seçimi royaltysiz hesaplanır');
});

/* --- LFL tooltip: uygulanan royalty/hologram görünür ---------------------- */
function lflHarness() {
  const Engine = require('../public/collection-lfl-engine');
  const source = [{ orderCode: 'O1', season: 'S6', mag: 'CU4E', classification: 'K', inStoreMonth: '2026-02', fob: 4, quantity: 100, country: 'CHINA' }];
  const context = { window: null, appLang: 'tr', state: { currentUser: { id: 'a' } }, document: { body: { dataset: { activeTab: 'overview' } } }, BLCollectionLflEngine: Engine,
    escapeHtml: v => String(v), kolFormatMoneyDisplay: v => Number(v).toFixed(2).replace('.', ','),
    kolEffectiveValue: (row, key) => row[key], kolSuppFob: row => ({ price: Number(row.targetPrice), source: 'best' }),
    kolParseMoneyNum: v => v === '' || v == null ? NaN : Number(String(v).replace(/[%\s$]/g, '').replace(',', '.')),
    kolLflCountryRuleFor: () => null,
    fetch: async () => ({ ok: true, json: async () => ({ version: 'v1', references: Engine.buildReferences(source) }) }) };
  context.window = context; vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'public', 'collection-lfl.js'), 'utf8'), context);
  return { ui: context.BLCollectionLfl, context };
}
const candidate = { id: 1, season: 'S7', mag: 'CU4E', urunTipi: 'K', inStoreMonth: 'FEBRUARY 2027', quantity: 100, targetPrice: 2.9 };

test('LFL tooltip Final FOB kırılımında gerçekte uygulanan royalty ve hologramı gösterir', async () => {
  const { ui, context } = lflHarness(); await ui.ensure();
  const costed = ui.model({ ...candidate, lisans: 'MINECRAFT', licensor: 'WARNER', royalty: '20,00%', hologramCost: '0,05', fob: '3,68' }, 'season').detail;
  assert.match(costed, /Final FOB \$3,68 = Best Price \$2,90 ÷ \(1 − 20,00% royalty\) \+ \$0,05 hologram/);
  const dtr = ui.model({ ...candidate, lisans: 'NBA', licensor: 'DTR', royalty: '', hologramCost: '', fob: '2,90' }, 'season').detail;
  assert.match(dtr, /Final FOB \$2,90 = Best Price \$2,90 · Licensor DTR: royalty ve hologram yok/);
  assert.doesNotMatch(dtr, /\+ Royalty \+ Hologram/, 'uygulanmayan maliyet eklenmiş gibi gösterilmez');
  const unlicensed = ui.model({ ...candidate, lisans: '', licensor: '', fob: '2,90' }, 'season').detail;
  assert.match(unlicensed, /Lisanssız model: royalty ve hologram yok/);
  const blocked = ui.model({ ...candidate, lisans: 'NBA', licensor: '', fob: '' }, 'season');
  assert.equal(blocked.percent, null, 'Final FOB yoksa % üretilmez');
  assert.match(blocked.detail, /Final FOB hesaplanamadı/);
  context.appLang = 'en';
  const en = ui.model({ ...candidate, lisans: 'NBA', licensor: 'DTR', fob: '2,90' }, 'season').detail;
  assert.match(en, /Licensor DTR: no royalty or hologram/);
  assert.match(en, /Final FOB = Supp\. FOB ÷ \(1 − Royalty%\) \+ Hologram/);
});
