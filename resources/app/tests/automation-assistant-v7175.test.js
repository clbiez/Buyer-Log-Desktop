'use strict';

/*
 * v7.175 — OTOMASYONLAR: ACEMİ DOSTU KURULUM, ALAN DENETİMİ VE AI ASİSTANI
 *
 * Kullanıcı talebi (birebir):
 *   "Şimdi aynı mantıkla bir de otomasyonları uçtan uca ele al ve revize et.
 *    Otomasyon alanı da buna benzer kolaylıkta olsun, acemiler bile
 *    kolaylıkla kullanabilsin."
 *
 * BU DOSYANIN KORUDUĞU DAVRANIŞLAR
 *  1) Koşuldaki alan veride yoksa sessiz yanlış yok: "Boş" koşulu TÜM satırları,
 *     "eşittir" koşulu HİÇBİR satırı eşleştirirdi. Artık alan kanonik kayıttan
 *     onarılır; onarılamazsa çalıştırma sebebini söyleyerek durur.
 *  2) "Ne yapmak istiyorsunuz?" şablonları gerçek alanlarla, taslak teslimle kurulur.
 *  3) "Bu otomasyon ne yapacak?" düz dille; "Hazır mı?" eksikleri öneriyle listeler.
 *  4) (2026-12) Şablonlar ve "Automation Code" dili yerini Konuşarak otomasyona
 *     bıraktı: LCW AI planı sunucuda denetlenir (tests/ai-automation-platform.test.js).
 *     Bu dosya kalan sözleşmeleri korur: alan denetimi, düz dille özet,
 *     "Hazır mı?" ve elle kurulum editörü.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const A = require('../public/automation-assistant.js');
const fieldCheck = require('../server/lib/automation-field-check.js');
const { filterRows } = require('../server/lib/dataset-filters.js');
const lcwaiKnowledge = require('../server/lib/lcwai/lcwai-knowledge.js');
const composer = require('../public/automation-composer.js');
const SERVER = read('server/server.js');
const UI = read('public/automations.js');
const COMPOSER = read('public/automation-composer.js');
const RUNTIME = read('public/perf-runtime.js');
const CSS = read('public/app.css');

const CP_ROWS = [
  { 'Order Code': 'A1', Manufacturer: 'ABC Tekstil', 'Ex-factory': '2026-10-02', Status: 'Üretimde' },
  { 'Order Code': 'A2', Manufacturer: 'XYZ Örme', 'Ex-factory': '', Status: 'Yüklendi' },
];

/* ------------------------------------------------------------------ */
/* 1) ALAN DENETİMİ — sessiz yanlışın kapatılması                      */
/* ------------------------------------------------------------------ */

test('v7.175 · KUSUR KANITI: olmayan alana "Boş" koşulu eskiden TÜM satırları seçerdi', () => {
  // Filtre motoru olmayan alanı boş sayar; denetim olmadan planlı bir e-posta
  // bütün siparişleri taslağa koyardı.
  assert.equal(filterRows(CP_ROWS, [{ field: 'Eski Başlık', operator: 'empty' }]).length, CP_ROWS.length);
  assert.equal(filterRows(CP_ROWS, [{ field: 'Eski Başlık', operator: 'eq', value: 'x' }]).length, 0);
});

test('v7.175 · olmayan koşul alanı çalıştırmayı DURDURUR ve en yakın alanı önerir', () => {
  const recipe = { source: 'cp', purpose: 'email', filters: [{ field: 'Manufacturr', operator: 'empty' }] };
  const check = fieldCheck.inspect(CP_ROWS, recipe);
  assert.equal(check.missing.length, 1);
  assert.equal(check.missing[0].suggestion, 'Manufacturer');
  const error = fieldCheck.blockingError(check);
  assert.equal(error.code, 'AUTOMATION_FIELD_MISSING');
  assert.equal(error.statusCode, 409);
  assert.match(error.message, /“Manufacturr” \(belki “Manufacturer”\?\)/);
});

test('v7.175 · başlığı değişmiş alan KANONİK kayıttan onarılır ("Sipariş Kodu" → "Order Code")', () => {
  const recipe = { source: 'cp', purpose: 'analysis', filters: [{ field: 'Sipariş Kodu', operator: 'eq', value: 'A1' }] };
  const check = fieldCheck.inspect(CP_ROWS, recipe);
  assert.deepEqual(check.missing, []);
  assert.deepEqual(check.remapped, [{ from: 'Sipariş Kodu', to: 'Order Code', where: 'filter' }]);
  assert.equal(check.filters[0].field, 'Order Code');
  assert.equal(filterRows(CP_ROWS, check.filters).length, 1, 'onarılan koşul doğru satırı seçer');
  assert.equal(recipe.filters[0].field, 'Sipariş Kodu', 'kayıtlı tarif değiştirilmez');
  assert.equal(fieldCheck.blockingError(check), null);
});

test('v7.175 · büyük/küçük harf farkı hata sayılmaz; alıcı alanı da denetlenir', () => {
  const recipe = { source: 'cp', purpose: 'email', filters: [{ field: 'manufacturer', operator: 'not_empty' }], email: { recipientMode: 'field', recipientField: 'Üretici Adı' } };
  const check = fieldCheck.inspect(CP_ROWS, recipe);
  assert.equal(check.filters[0].field, 'Manufacturer');
  assert.equal(check.missing.length, 1);
  assert.equal(check.missing[0].where, 'recipient');
  assert.ok(fieldCheck.blockingError(check), 'alıcı alanı yoksa e-posta kimseye gitmez; durmalı');
});

test('v7.175 · veri yoksa denetim yapılmaz (alanın varlığı bilinemez)', () => {
  const check = fieldCheck.inspect([], { source: 'cp', filters: [{ field: 'Herhangi', operator: 'eq', value: '1' }] });
  assert.equal(check.checked, false);
  assert.equal(fieldCheck.blockingError(check), null);
});

test('v7.175 · sunucu: denetim filtre uygulanmadan ÖNCE çalışır, önizleme sonucu bildirir', () => {
  const start = SERVER.indexOf('async function automationDataset(');
  const body = SERVER.slice(start, SERVER.indexOf('const AUTOMATION_EMAIL_RE', start));
  assert.ok(body.indexOf('automationFieldCheck.inspect(rows,recipe') < body.indexOf('automationApplyFilters(rows,checkedRecipe'), 'denetim önce');
  assert.match(body, /if\(fieldError\)throw fieldError;/);
  assert.match(body, /fieldCheck:\{remapped:fieldCheck\.remapped,missing:fieldCheck\.missing\}/);
  assert.match(SERVER, /if\(data\.fieldCheck\)result\.fieldCheck=data\.fieldCheck;/);
  assert.match(UI, /function fieldCheckHtml\(check\)/);
});

/* ------------------------------------------------------------------ */
/* 2) ŞABLONLAR                                                        */
/* ------------------------------------------------------------------ */

test('v7.175 → 2026-12 · örnek istekler iki dilde ve hiçbiri tek tıkla otomasyon kurmaz', () => {
  assert.ok(composer.EXAMPLES.length >= 3);
  for (const item of composer.EXAMPLES) assert.ok(item.tr && item.en, 'TR/EN örnek');
  // Örnek yalnız kutuyu doldurur ve LCW AI'a sorar; kayıt "Kur" onayıyla olur.
  assert.match(COMPOSER, /data-composer-example/);
  const exampleClick = COMPOSER.slice(COMPOSER.indexOf('[data-composer-example]'), COMPOSER.indexOf('[data-composer-example]') + 400);
  assert.doesNotMatch(exampleClick, /plan\/create/);
});

test('v7.175 · gecikme kodu alanı sunucuda dilden bağımsız üretilir', () => {
  assert.match(read('server/lib/backlog-automation.js'), /outcomeCode: 'Teslimat Sonucu Kodu'/, 'alan sunucuda bu adla üretiliyor');
  const rows = [{ 'Teslimat Sonucu Kodu': 'AT_RISK' }, { 'Teslimat Sonucu Kodu': 'ON_TRACK' }, { 'Teslimat Sonucu Kodu': 'ALREADY_LATE' }];
  assert.equal(filterRows(rows, [{ field: 'Teslimat Sonucu Kodu', operator: 'in', value: 'AT_RISK,ALREADY_LATE' }]).length, 2);
  assert.equal(filterRows(rows, [{ field: 'Teslimat Sonucu Kodu', operator: 'not_in', value: 'AT_RISK,ALREADY_LATE' }]).length, 1);
});

test('v7.175 · CP şablon alanları sunucunun ürettiği alanlardır', () => {
  const cp = read('server/lib/cp-automation.js');
  assert.match(cp, /priorityCode: 'Aksiyon Önceliği Kodu'/);
  assert.match(read('public/cp-readiness-engine.js'), /CRITICAL: 'Kritik', ACTION_TODAY: 'Bugün Aksiyon'/);
});

/* ------------------------------------------------------------------ */
/* 3) DÜZ DİLLE ÖZET ve "HAZIR MI?"                                    */
/* ------------------------------------------------------------------ */

test('v7.175 · özet otomasyonu düz cümleyle anlatır; göreli tarih okunur', () => {
  const recipe = {
    purpose: 'email', source: 'cp', limit: 50,
    filters: [{ field: 'Ex-factory', operator: 'lte', value: '@today+7d' }, { field: 'Status', operator: 'neq', value: 'Yüklendi' }],
    email: { recipientMode: 'group', groupId: 'g1', deliveryMode: 'draft' },
    schedule: { enabled: true, mode: 'weekly', time: '09:00', weekdays: [1, 2, 3, 4, 5] },
  };
  const text = A.summarize(recipe, { lang: 'tr', sourceLabel: () => 'CP', groupName: () => 'Merch Ekibi' }).map(line => line.text).join(' | ');
  assert.match(text, /Her iş günü 09:00’da/);
  assert.match(text, /“Ex-factory” en fazla \/ o gün ya da önce “bugünden 7 gün sonra”/);
  assert.match(text, / VE /);
  assert.match(text, /“Merch Ekibi” grubuna tek e-posta TASLAK olarak hazırlanır/);
  assert.equal(A.valueLabel('@today-3d', 'en'), '3 days before today');
});

test('v7.175 · "Hazır mı?" eksikleri ve yanlış yazılmış alanı öneriyle bulur', () => {
  const recipe = {
    name: '', purpose: 'email', source: 'cp',
    filters: [{ field: 'Manufaturer', operator: 'eq', value: '' }, { field: '', operator: 'changed', value: '' }],
    email: { recipientMode: 'group', groupId: '', subject: '' },
    schedule: { enabled: true, mode: 'weekly', weekdays: [] },
  };
  const issues = A.readiness(recipe, { fields: ['Manufacturer', 'Order Code'], fieldsLoaded: true, groups: [] });
  const text = issues.map(item => `${item.level}:${item.tr}`).join('\n');
  assert.match(text, /error:Otomasyona bir ad verin/);
  assert.match(text, /error:1\. koşuldaki “Manufaturer” alanı bu veride yok/);
  assert.equal(issues.find(item => item.field === 'Manufaturer').suggestion, 'Manufacturer');
  assert.match(text, /error:1\. koşulda değer boş/);
  assert.match(text, /error:2\. koşulda alan seçilmedi/);
  assert.match(text, /error:E-postanın gideceği grubu seçin/);
  assert.match(text, /warn:E-posta konusu boş/);
  assert.match(text, /error:Haftalık çalışma için en az bir gün seçin/);
});

test('v7.175 · hazır bir otomasyonda HATA yoktur; planlama yalnız e-posta ve bildirimde', () => {
  const ready = { name: 'X', purpose: 'email', source: 'cp', enabled: true, filters: [{ field: 'Manufacturer', operator: 'eq', value: 'ABC' }], email: { recipientMode: 'group', groupId: 'g1', subject: 'S' }, schedule: { enabled: false } };
  assert.deepEqual(A.readiness(ready, { fields: ['Manufacturer'], fieldsLoaded: true, groups: [{ id: 'g1', name: 'G' }] }).filter(item => item.level === 'error'), []);
  const scheduledAnalysis = { name: 'Y', purpose: 'analysis', source: 'cp', filters: [], schedule: { enabled: true, mode: 'daily' } };
  assert.ok(A.readiness(scheduledAnalysis, {}).some(item => /yalnız E-posta ve “Bana haber ver”/.test(item.tr)), 'sunucu kuralıyla aynı');
  const scheduledNotify = { name: 'Z', purpose: 'notify', source: 'cp', filters: [], notify: { channels: ['bell'] }, schedule: { enabled: true, mode: 'daily', time: '09:00' } };
  assert.equal(A.readiness(scheduledNotify, {}).some(item => /yalnız E-posta/.test(item.tr)), false);
});

/* ------------------------------------------------------------------ */
/* 4) AI ASİSTANI ve SÖZLÜK                                            */
/* ------------------------------------------------------------------ */

test('v7.175 → 2026-12 · LCW AI otomasyon bilgisi alan ADLARINI içerir; şirket verisi ve adres içermez', () => {
  for (const lang of ['tr', 'en']) {
    const text = lcwaiKnowledge.moduleKnowledge('automations', lang);
    assert.match(text, /Ex-Factory \(date\)/);
    assert.match(text, /Manufacturer = Üretici/);
    assert.doesNotMatch(text, /@[a-z0-9.-]+\.[a-z]{2,}/i, 'e-posta adresi yok');
  }
});

/* ------------------------------------------------------------------ */
/* 5) EKRAN SÖZLEŞMESİ                                                 */
/* ------------------------------------------------------------------ */

test('v7.175 → 2026-12 · "Yeni Otomasyon" doğal dil kutusuna gider; elle kurulum ikincil yol olarak durur', () => {
  assert.match(UI, /<div id="autoComposer"><\/div>/);
  assert.match(UI, /data-auto-manual>\$\{esc\(tr\('Elle kur \(gelişmiş\)','Set up manually \(advanced\)'\)\)\}/);
  assert.match(COMPOSER, /tr\('Ne olsun\?', 'What should happen\?'\)/);
  assert.match(RUNTIME, /automations:\['automation-assistant\.js','automation-composer\.js','automations\.js'\]/);
});

test('v7.175 · editörde özet + "Hazır mı?" paneli var; HATA varken Çalıştır başlamaz', () => {
  assert.match(UI, /id="autoGuide"/);
  assert.match(UI, /function renderGuide\(\)/);
  assert.match(UI, /function markDirty\(v=true\)\{dirty=Boolean\(v\);renderSaveState\(\);renderGuide\(\);\}/);
  assert.match(UI, /async function runDraft\(\)\{const blocking=readinessIssues\(\)\.filter\(item=>item\.level==='error'\);if\(blocking\.length\)/);
  assert.match(CSS, /\.autoGuide\{display:grid;/);
});

test('v7.175 · koşullarda tarih kısayolları ve bağlanan ikinci kaynağın alanları var', () => {
  assert.match(UI, /data-filter-date="\$\{token\}"/);
  assert.match(UI, /\['@today\+7d',tr\('7 gün sonra','in 7 days'\)\]/);
  assert.match(UI, /data-filter-fix=/);
  assert.match(UI, /host\.innerHTML=fieldListHtml\(fieldKey,listId\)/, 'zincirlenen kaynağın alanları da listede olmalı');
  assert.match(UI, /<details class="autoAdvanced"/);
});

test('v7.175 → 2026-12 · LCW AI ile kurulan otomasyon kart listesinde hemen görünür', () => {
  // Eski kusur: oluşturma olayını dinleyen yoktu. Şimdi kurulum kancası sunucunun
  // döndürdüğü durumu yazar ve listeyi yeniden çizer.
  assert.match(UI, /onCreated:async\(recipe,next,options\)=>\{if\(next\)state=next;renderAll\(\);/);
  assert.match(COMPOSER, /hooks\.onCreated\(data\.recipe, data\.state/);
});
