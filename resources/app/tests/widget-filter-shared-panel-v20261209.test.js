'use strict';
/* Genel Bakış widget değer filtreleri (OAB Küp, FOB Sonrası, TR/YD, INTAKE)
   CP sütun filtresiyle aynı paneli kullanır: Ara, Tümü/Temizle, Uygula,
   Geçerli Seçime Ekle, Filtreyi Kaldır. Modüllerin ayrı değer popover'ı yoktur.
   Ortak panelin bu iş için eklenen kuralları kaynak sözleşmesi olarak sabitlenir:
   - değerler sonradan gelir (setValues) — işaretler ve arama korunur,
   - liste eksikken "hepsi seçili = filtre yok" mevcut filtreyi kaldırmaz,
   - kayıt sınırını aşan seçim uygulanmaz, uyarı görünür (sessiz kesme yok). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PUBLIC = path.join(__dirname, '..', 'public');
const read = file => fs.readFileSync(path.join(PUBLIC, file), 'utf8');
const WIDGETS = ['oab-cube.js', 'postfob.js', 'tryd-advantage.js', 'intake.js'];

test('dört widget değer filtresi ortak CP panelini açar; ayrı değer popover\'ı kalmaz', () => {
  for (const file of WIDGETS) {
    const src = read(file);
    assert.match(src, /window\.openRemoteValueFilterPanel\(\{/, file);
    assert.doesNotMatch(src, /intakeFilterOption|data-[a-z-]+-apply|Değerlerde ara/, `${file}: eski değer popover'ı`);
    // Panel body'ye eklenir; widget filtre paneli içinde tıklama onu kapatmaz.
    assert.match(src, /\.intakeFilterPopover,\.colFilterPanel'\)\) setFilterPanelOpen\(false\)/, file);
  }
  // Kayıt sınırı panelde de uygulanır (sunucu normalizeFilterValues ile aynı).
  assert.match(read('oab-cube.js'), /maxSelected: 500,/);
  assert.match(read('postfob.js'), /maxSelected: 500,/);
  assert.match(read('tryd-advantage.js'), /maxSelected: 500,/);
  assert.match(read('intake.js'), /maxSelected: 1000,/);
});

test('ortak panel: Tümü/Temizle, Uygula, Geçerli Seçime Ekle, Filtreyi Kaldır ve uzak arama tek yerde', () => {
  const main = read('app-main.js');
  const from = main.indexOf('function openValueFilterPanel(opts){');
  const to = main.indexOf('let _openFilterPanel = null;', from);
  const code = main.slice(from, to);
  assert.ok(from > 0 && to > from);
  assert.match(code, /class="cfpAll" data-v="all">\$\{tr\?'Tümü':'All'\}/);
  assert.match(code, /class="cfpAddSelection">\$\{tr\?'Geçerli Seçime Ekle':'Add to Current'\}/);
  assert.match(code, /function openRemoteValueFilterPanel\(opts\)/);
  // Liste eksikken (yükleniyor/kesik) mevcut filtre "hepsi seçili" diye kaldırılmaz.
  assert.match(code, /next\.size===allVals\.length && \(listComplete \|\| selected\.size===0\)/);
  assert.match(code, /if\(needle===''\) baseComplete = !\(result && result\.truncated\);/);
});

test('distinct yanıtları kesilmeyi bildirir (panel eksik listeyi tam saymaz)', () => {
  const routes = fs.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'postfob-routes.js'), 'utf8');
  assert.match(routes, /res\.json\(\{ ok: true, key, values, truncated: \(result\.rows \|\| \[\]\)\.length >= plan\.limit, limit: plan\.limit \}\)/);
  const server = fs.readFileSync(path.join(__dirname, '..', 'server', 'server.js'), 'utf8');
  assert.match(server, /fieldId: field\.id, values, valueType, truncated: \(result\.rows \|\| \[\]\)\.length >= limit, limit,/);
});
