'use strict';
/* PLM'den yeni Koleksiyon satırı oluşturan her yol aynı son adımdan geçer.
   Eskiden beş yol ayrı evrildi: kural fiyatı (Royalty/Hologram/FOB) yalnız
   sürükle-bırak ve PLM ID ile Ekle'de hemen hesaplanıyordu; PLM'de seçili
   modeller, PLM Excel ve PLM Sync yeni renk satırları bir sonraki çizimi
   bekliyordu. Sürükle-bırak / PLM Kartı alt modeli ise eksik kumaş kartını
   hiç oluşturmuyor, görselini tablo filtresine takılarak istiyordu.
   Ortak adım: kolPlmFinalizeNewRows (yeni renk bağlama → kural fiyatı). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const APP = fs.readFileSync(path.join(__dirname, '../public/app-main.js'), 'utf8');
const DRAG = fs.readFileSync(path.join(__dirname, '../public/collection-plm-drag-import.js'), 'utf8');

function functionSource(src, header) {
  const start = src.indexOf(header);
  assert.ok(start >= 0, `${header} bulunamadı`);
  // Parametre listesi atlanır: varsayılan değerler ({}={}) gövde sanılmasın.
  let depth = 0, close = -1;
  for (let i = src.indexOf('(', start); i < src.length && close < 0; i++) {
    if (src[i] === '(') depth++;
    else if (src[i] === ')' && --depth === 0) close = i;
  }
  for (let i = src.indexOf('{', close); i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error(`${header} kapanmadı`);
}

const count = (text, re) => (text.match(re) || []).length;

// Yol → gövde. Sıra önemli değil; her biri ayrı bir kullanıcı girişidir.
const PATHS = {
  'PLM ID ile Ekle': functionSource(APP, 'async function kolPlmListImportRun('),
  "PLM'de Seçili Modelleri Aktar": functionSource(APP, 'async function importSelectedKolPlmModels('),
  'PLM Excel': functionSource(APP, 'async function importKolPlmExcelFile('),
  'PLM Sync yeni renk': functionSource(APP, 'function kolPlmSyncAddNewColours('),
  'Sürükle-bırak / PLM Kartı': functionSource(DRAG, 'async function createFromPlmIds('),
};

test('ortak son adım: önce yeni rengi modele bağlar, sonra GÜNCEL satırları kuraldan fiyatlar', () => {
  const calls = [];
  const ctx = {
    kolRows: [],
    kolPlmJoinColourRowsToModels(ids) {
      calls.push(['join', ids.slice()]);
      // mergeGroups gibi: bağlanan satırlar KOPYALANIR, model değeri devralınır.
      const joined = new Set(ids.map(String));
      ctx.kolRows = ctx.kolRows.map(row => (joined.has(String(row.id)) ? { ...row, licensor: 'MODEL' } : row));
    },
    kolApplyRulePricing(row) { calls.push(['price', row.id, row.licensor || '']); row.royalty = 'rule'; return true; },
  };
  vm.createContext(ctx);
  vm.runInContext(`${functionSource(APP, 'function kolPlmNewColourRowIds(')}\n${functionSource(APP, 'function kolPlmFinalizeNewRows(')}\nthis.finalize=kolPlmFinalizeNewRows;`, ctx);

  const existing = { id: 1, plmId: '100', royalty: 'old' };
  const fresh = { id: 2, plmId: '200' };
  const colour = { id: 3, plmId: '100', _plmNewColour: true };
  ctx.kolRows = [fresh, colour, existing];
  const result = ctx.finalize([fresh, colour]);

  assert.deepEqual(calls[0], ['join', [3]], 'yalnız mevcut modelin yeni rengi bağlanır');
  assert.equal(colour._plmNewColour, undefined, 'geçici işaret kayda gitmez');
  // Fiyat bağlamadan SONRA ve devralınan değer üzerinde hesaplanır.
  assert.deepEqual(calls.slice(1), [['price', 2, ''], ['price', 3, 'MODEL']]);
  assert.deepEqual(result.map(row => row.id), [2, 3], 'giriş sırası korunur');
  assert.strictEqual(result[1], ctx.kolRows[1], 'kopyalanan satırın güncel hali döner, eski referans değil');
  assert.equal(ctx.kolRows[1].royalty, 'rule', 'fiyat kolRows içindeki güncel satıra yazılır');
  assert.equal(existing.royalty, 'old', 'mevcut satır burada yeniden fiyatlanmaz');
  assert.equal(ctx.finalize([]).length, 0); // vm dizisi farklı realm: içerik karşılaştırılır
});

test('PLM’den yeni satır oluşturan her yol ortak son adımı tam bir kez çağırır', () => {
  for (const [name, body] of Object.entries(PATHS)) {
    assert.equal(count(body, /kolPlmFinalizeNewRows\(/g), 1, `${name}: ortak son adım`);
    // Kural fiyatı ve renk bağlama yalnız ortak adımda (tek kural, tek yer).
    assert.doesNotMatch(body, /kolApplyRulePricing\(/, `${name}: satır satır ayrı fiyatlama yok`);
    assert.doesNotMatch(body, /kolPlmJoinColourRowsToModels\(/, `${name}: ayrı renk bağlama yok`);
    // Satırlar Koleksiyon'a girdikten sonra, ilk kayıttan önce.
    const at = body.indexOf('kolPlmFinalizeNewRows(');
    assert.ok(body.lastIndexOf('kolRows', at) >= 0, `${name}: satırlar önce kolRows'a eklenir`);
    const save = body.indexOf('saveKolRows()');
    assert.ok(save < 0 || save > at, `${name}: kayıttan önce`);
  }
  const helper = functionSource(APP, 'function kolPlmFinalizeNewRows(');
  assert.match(helper, /kolPlmJoinColourRowsToModels\(kolPlmNewColourRowIds\(list\)\);[\s\S]*kolApplyRulePricing\(row\)/);
});

test('her yol eksik kumaş kartlarını yeni satırlar için arka planda oluşturur', () => {
  for (const [name, body] of Object.entries(PATHS)) {
    if (name === 'PLM Sync yeni renk') continue; // çağıran kolPlmSyncButtonRun addedColours'u kuyruğa verir
    assert.match(body, /kolFabricCardsAfterImport\(\[?(?:\.\.\.)?created\b/, `${name}: kumaş kartı`);
  }
  assert.match(APP, /kolFabricCardsAfterImport\(\[\.\.\.targetRows,\.\.\.summary\.changed\.map\(item=>item\.target\),\.\.\.addedColours\]\);/);
});

test('sürükle-bırak görseli yeni satırların kendisi için ister (tablo filtresine takılmaz)', () => {
  const body = PATHS['Sürükle-bırak / PLM Kartı'];
  assert.match(body, /updateModelImages\(\{ source: MODEL_ASSET_SOURCE_PLM, mode: 'selected', button: null, scope: kolImportedRowsImageScope\(created\) \}\)/);
});
