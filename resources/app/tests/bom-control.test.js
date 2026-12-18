'use strict';

/* CP BOM Kontrol: kayıtlı BOM → PLM BOM Kontrol motoru sözleşmesi ve arayüz
   bağlantısı. Motor kuralları tests/plm-bom-control-engine.test.js'tedir. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const E = require('../public/plm-bom-control-engine.js');
const bomStore = require('../server/lib/plm-bom-store');

const label = code => ({ componentCode: code, componentName: 'Brand Label', mainCategoryName: 'Trims', categoryGroupName: 'Label', categoryName: 'Woven Label', quantity: 1 });
const print = code => ({ componentCode: code, componentName: 'Front Print', mainCategoryName: 'Embellishment', categoryGroupName: 'Artwork', categoryName: 'Print', quantity: 1 });

test('stored BOM records map to the engine input: full, empty-but-read and legacy print-only records', () => {
  const full = bomStore.bomControlModel({ plmId: '5', fullComponents: [label('L1')], components: [], fetchedAt: 'x' });
  assert.equal(full.bom.status, 'full');
  assert.equal(full.bom.components[0].componentCode, 'L1');
  assert.equal(full.bom.components[0].quantity, 1);
  // Eski kayıt yalnız baskı içerir: karşılaştırmaya girmez, kalem gönderilmez.
  const legacy = bomStore.bomControlModel({ plmId: '6', components: [print('P')] });
  assert.deepEqual(legacy.bom, { status: 'partial', components: [] });
  // PLM SYNC'in başarıyla okuduğu boş BOM eski kayıt değildir.
  const empty = bomStore.bomControlModel({ plmId: '7', fullCoverage: 'all-normalized', fullComponents: [], components: [] });
  assert.deepEqual(empty.bom, { status: 'full', components: [] });
  const stored = bomStore.bomControlModel(bomStore.normalizeEntry({ plmId: '8', styleId: '1', fullCoverage: 'all-normalized', fullComponents: [] }, '8'));
  assert.equal(stored.bom.status, 'full');
  assert.equal(bomStore.bomControlModel(null), null);
});

test('BOM Check payload carries only checked items with a validated PLM image address', () => {
  const plmImage = 'https://mym-api.lcwaikiki.com/lcw/live/corenectum/service/api/Attachment/GetAttachment/abc';
  const entry = { plmId: '5', fullCoverage: 'all-normalized', fullComponents: [
    { ...label('L1'), componentType: 'Trim', imageUrl: plmImage },
    { ...label('L2'), componentType: 'Trim', imageUrl: 'https://tracker.example.com/pixel.png' },
    { ...print('P'), componentType: 'Embellishment', imageUrl: plmImage },
    { componentType: 'Material', componentCode: 'F1', mainCategoryName: 'Fabric' },
  ] };
  const model = bomStore.bomControlModel(entry, { include: E.isCheckedItem });
  assert.deepEqual(model.bom.components.map(item => [item.componentCode, item.componentType, item.imageUrl]), [['L1', 'Trim', plmImage], ['L2', 'Trim', undefined]]);
  // Süzgeç verilmezse bütün satırlar gelir (eski sözleşme).
  assert.equal(bomStore.bomControlModel(entry).bom.components.length, 4);
});

test('BOM Check response carries each item image once and skips unknown styles', () => {
  const plmImage = 'https://mym-api.lcwaikiki.com/lcw/live/corenectum/service/api/Attachment/GetAttachment/';
  const stored = id => ({ plmId: id, fullCoverage: 'all-normalized', fullComponents: [
    { ...label('L1'), componentType: 'Trim', imageUrl: plmImage + 'l1' },
    { ...label('L2'), componentType: 'Trim', imageUrl: plmImage + 'l2-' + id },
    { ...print('P'), componentType: 'Embellishment', imageUrl: plmImage + 'p' },
  ] });
  const models = bomStore.bomControlModels({ 5: stored('5'), 6: stored('6') }, ['5', '6', '7'], { include: E.isCheckedItem });
  assert.deepEqual(Object.keys(models), ['5', '6']);
  const images = id => models[id].bom.components.map(item => [item.componentCode, (item.imageUrl || '').replace(plmImage, '')]);
  assert.deepEqual(images('5'), [['L1', 'l1'], ['L2', 'l2-5']]);
  // Aynı kalemin aynı görseli ikinci modelde taşınmaz; farklı adres taşınır.
  // Motor kalem görselini ilk dolu kayıttan alır.
  assert.deepEqual(images('6'), [['L1', ''], ['L2', 'l2-6']]);
  const matrix = E.itemMatrix(['5', '6'].map(plmId => ({ plmId, ...models[plmId] })));
  assert.deepEqual(matrix.items.map(item => [item.code, item.imageUrl.replace(plmImage, '')]), [['L1', 'l1'], ['L2', 'l2-5']]);
  assert.deepEqual(bomStore.bomControlModels(null, ['5']), {});
});

test('stored set parts keep their part label and are compared per part by the engine', () => {
  const entry = part => bomStore.bomControlModel({ plmId: part.id, isSetStyle: true, fullCoverage: 'all-normalized', fullComponents: [{ ...label(part.a), setPart: 'A' }, { ...label(part.b), setPart: 'B' }] });
  const models = [{ id: '1', a: 'L-A', b: 'L-B' }, { id: '2', a: 'L-A', b: 'L-B' }, { id: '3', a: 'L-A', b: 'L-OLD' }]
    .map(part => ({ plmId: part.id, ...entry(part) }));
  const result = E.analyze(models, {});
  assert.deepEqual(result.slots.map(slot => slot.part).sort(), ['A', 'B']);
  assert.deepEqual(result.slots.find(slot => slot.part === 'B').findings.map(item => [item.plmId, item.kind]), [['3', 'different']]);
  // Kaydı olmayan model 'missing', eski kayıt 'partial' olarak kapsam dışında listelenir.
  const scope = [...models, { plmId: '9', bom: { status: 'missing', components: [] } }, { plmId: '10', ...bomStore.bomControlModel({ plmId: '10', components: [print('P')] }) }];
  const scoped = E.analyze(scope, {});
  assert.deepEqual(scoped.noBom, ['9', '10']);
  assert.deepEqual(scoped.partial, ['10']);
});

test('BOM Check is wired lazily into CP tools with CP-only access and synced personal marks', () => {
  const routes = read('server/routes/plm-sync-routes.js');
  assert.match(routes, /app\.post\('\/api\/plm-sync\/bom\/control', userAccess\.requireAnyArea\('cp'\)/);
  assert.match(routes, /plmBomStore\.bomControlModels\(store\.models, plmIds, \{ include: bomControlEngine\.isCheckedItem \}\)/);
  assert.doesNotMatch(routes, /controlEntry/);
  const perf = read('public/perf-runtime.js');
  assert.match(perf, /bomControl:\['plm-bom-control-engine\.js\?rev=2','bom-control\.js\?rev=3'\]/);
  assert.match(perf, /bomControl:\['bom-control\.css'\]/);
  const html = read('public/index.html');
  assert.match(html, /id="cpBomControlBtn"[^>]*data-i18n-title-en=/);
  assert.match(html, /data-i18n-tr="BOM Kontrol" data-i18n-en="BOM Check"/);
  assert.doesNotMatch(html, /<script src="(?:plm-)?bom-control/);
  const main = read('public/app-main.js');
  assert.match(main, /getElementById\('cpBomControlBtn'\)[\s\S]{0,1400}ensureFeature\('bomControl'\)/);
  assert.match(read('public/user-storage.js'), /'lcw\.cp\.bomControl\.'[\s\S]*'lcw\.cp\.bomControl\.'/);
  assert.match(read('server/lib/user-preferences.js'), /'lcw\.cp\.bomControl\.'/);
  const ui = read('public/bom-control.js');
  // Kullanıcıların mevcut Ortak / Model bazlı işaretleri aynı anahtarda kalır.
  assert.match(ui, /PREF_KEY = 'lcw\.cp\.bomControl\.v1'/);
  assert.match(ui, /window\.BLPlmBomControlEngine/);
  assert.match(ui, /payload\.models/);
  // Model kimliği ve adı canonical registry'den okunur (Plm Kod / plmId bağlamaları dahil).
  assert.match(ui, /canonical\.value\(row, 'cp', fieldId\)/);
  assert.match(ui, /canonicalValue\(row, 'plmId'\)/);
  assert.match(ui, /canonicalValue\(row, 'modelName'\)/);
  assert.doesNotMatch(ui, /row\['PLM ID'\]|row\['Model Name'\]/);
  assert.match(ui, /BLMotionPlus\.play\('overlay'/);
  assert.match(ui, /bindDialogKeyboard/);
  assert.deepEqual([...ui.matchAll(/fetch\('([^']+)'/g)].map(m => m[1]), ['/api/plm-sync/bom/control']);
  assert.doesNotMatch(ui, /BuyerLogAI|\/api\/lcwai|\/api\/plm\//);
  // Eski motor kaldırıldı; paralel ikinci motor yok.
  assert.equal(fs.existsSync(path.join(ROOT, 'public/bom-control-engine.js')), false);
  assert.doesNotMatch(ui + read('public/plm-bom.js'), /BLBomControlEngine\b/);
});

test('BOM Check window: items, styles and rules views on one screen with canonical grouping and rule fields', () => {
  const ui = read('public/bom-control.js');
  // Gruplama/kural alanları ortak alan sözlüğündendir; tablo sütununa veya ham başlığa bağlı değildir.
  const canonical = require('../public/canonical-fields.js');
  const dims = [...ui.matchAll(/\{ id: '(\w+)', tr: '[^']+', en: '[^']+' \}/g)].map(m => m[1]);
  assert.deepEqual(dims.slice(0, 3), ['category', 'license', 'season']);
  for (const id of dims) assert.ok(canonical.field(id) && canonical.field(id).modules.cp, `${id}: CP bağlaması yok`);
  assert.match(ui, /getValue: \(row, field\) => canonicalValue\(row, field\)/);
  assert.doesNotMatch(ui, /cellPlainText|columns\.filter|options\.columns/);
  // Varsayılan gruplama klasmandır; kararlar motordadır (matris, kural, kalem kimliği).
  assert.match(ui, /DIMENSION_IDS\.includes\(src\.groupBy\) \? src\.groupBy : 'category'/);
  for (const fn of ['itemMatrix', 'evaluateRules', 'normalizeRules', 'normalizeMarks', 'itemIdOf', 'checkedComponents', 'ruleKey']) assert.match(ui, new RegExp(`(?:E|engine\\(\\))\\.${fn}\\(`), fn);
  assert.doesNotMatch(ui, /\.aggregate\(|\.evaluate\(|buildTree/);
  // Eski sürüm alanları (levels, slotLevel) kaydederken silinmez; kurallar aynı senkron anahtarda.
  assert.match(ui, /\.\.\.readRawPrefs\(\),/);
  assert.match(ui, /onlyDeviations: prefs\.onlyIssues/);
  assert.match(ui, /rules: prefs\.rules\.map/);
  // PLM görseli tembel yüklenir, yönlendiren bilgisi gitmez, açılmazsa yer tutucuya döner.
  assert.match(ui, /loading="lazy" decoding="async" referrerpolicy="no-referrer"/);
  assert.match(ui, /addEventListener\('error', event => \{[\s\S]{0,200}HTMLImageElement/);
  // Büyük kapsam: matris sınırlı satırla çizilir; seçim tabloyu yeniden çizmez.
  assert.match(ui, /const shown = visible\.slice\(0, view\.itemRowLimit\);/);
  assert.match(ui, /data-more-items/);
  const selectFn = ui.slice(ui.indexOf('function select(next)'), ui.indexOf('function select(next)') + 220);
  assert.match(selectFn, /syncSelection\(\);/);
  assert.doesNotMatch(selectFn, /renderMain\(\)/);
  // Görünüm seçici ortak segment, ayrıntı paneli adlandırılmış bölge.
  assert.match(ui, /class="cpaSeg" role="group"[^>]*data-bomc-views/);
  assert.match(ui, /<aside class="bomcDetail" data-bomc-detail aria-label=/);
  const main = read('public/app-main.js');
  assert.match(main, /window\.BLBomControl\.open\(\{rows:selected\.length\?selected:visible,scope:selected\.length\?'selected':'filtered',trigger:/);
  // Modül CSS'i yalnız yerleşim taşır; görünüm ortak bileşen dosyasındadır.
  const css = read('public/bom-control.css');
  assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, ''), /(?:^|[;{])\s*(?:color|background|border|font|z-index|outline|box-shadow)[\w-]*\s*:/);
  assert.match(read('public/ui-components.css'), /\.bomcMatrix thead th \{z-index:var\(--ui-z-sticky\)/);
});

test('right-click BOM detail lists all stored BOM items with read-only BOM Check marks', () => {
  const ui = read('public/plm-bom.js');
  assert.match(ui, /void renderFullBom\(body, entry\)/);
  // Başarıyla okunmuş boş BOM eski kayıt mesajı almaz.
  assert.match(ui, /!full\.length && entry && entry\.fullCoverage === 'all-normalized'/);
  assert.match(ui, /BOM_CONTROL_PREF_KEY = 'lcw\.cp\.bomControl\.v1'/);
  // Motor perf-runtime 'bomControl' özelliğiyle aynı dizeyle yüklenir (tek kez).
  assert.match(ui, /_loadScript\?\.\('plm-bom-control-engine\.js\?rev=2'\)/);
  assert.match(read('public/perf-runtime.js'), /'plm-bom-control-engine\.js\?rev=2'/);
  // İşaretler pencereyle aynı kalem yerinde (kategori düzeyi) gösterilir.
  assert.match(ui, /const level = 'category';/);
  // Pencere işaret yazmaz ve sapma hesaplamaz.
  assert.doesNotMatch(ui, /setItem\(BOM_CONTROL_PREF_KEY/);
  assert.doesNotMatch(ui, /\.evaluate\(|\.analyze\(/);
  assert.match(read('public/index.html'), /plm-bom\.js\?v=__BL_ASSET_VERSION__&rev=4/);
});
