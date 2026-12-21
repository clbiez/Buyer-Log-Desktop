'use strict';
// Kullanıcı isteği (2026-12-15): CP / Orders Ex-Factory günü üretim ülkesinin
// resmi tatiline, fabrika kapanış dönemine veya haftalık tatiline denk gelirse
// UYARI verilir (engel yok). Bu dosya saf kuralı, ortak ayarın sunucu kaydını
// ve CP bağlantılarını sabitler.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'buyerlog-production-calendar-'));
Object.assign(process.env, {
  BUYER_LOG_SERVER_DATA_ROOT: path.join(root, 'data'),
  BUYER_LOG_DATA_ROOT: path.join(root, 'app'),
  BUYER_LOG_LOCAL_DATA_ROOT: path.join(root, 'local'),
  BUYER_LOG_CONFIG_PATH: path.join(root, 'config.json'),
});

const PC = require('../public/production-calendar');
const db = require('../server/db');
const policy = require('../server/lib/shared-sync-policy');
const summary = require('../server/lib/master-release-summary');

const read = rel => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const holiday = (date, name, extra = {}) => ({ date, name, localName: name, nationalHoliday: true, global: true, holidayTypes: ['Public'], ...extra });

// BD 2027: 21 Şubat Pazar (Shaheed Day), 26 Mart Cuma (Bağımsızlık + haftalık tatil).
const BD_2027 = [
  holiday('2027-02-21', 'Shaheed Day'),
  holiday('2027-03-09', 'Eid al-Fitr', { estimated: true }),
  holiday('2027-03-10', 'Eid al-Fitr'),
  holiday('2027-03-11', 'Bank Holiday', { holidayTypes: ['Bank'] }),
  holiday('2027-03-12', 'Regional day', { global: false }),
  holiday('2027-03-26', 'Independence Day'),
];

test('assess: resmi tatil, haftalık tatil ve kapanış dönemi önceliği', () => {
  assert.equal(PC.assess({ country: 'BD', date: '2027-02-22', holidays: BD_2027 }), null, 'Pazartesi BD için iş günü');

  const shaheed = PC.assess({ country: 'bd', date: '2027-02-21', holidays: BD_2027 });
  assert.equal(shaheed.level, 'holiday');
  assert.equal(shaheed.country, 'BD');
  assert.deepEqual(shaheed.holidays, [{ name: 'Shaheed Day', estimated: false }]);
  assert.equal(shaheed.weeklyRest, false, 'BD haftalık tatili Cuma; Pazar değil');

  const friday = PC.assess({ country: 'BD', date: '2027-02-19', holidays: BD_2027 });
  assert.equal(friday.level, 'weekly');
  assert.equal(friday.weeklyRest, true);

  const both = PC.assess({ country: 'BD', date: '2027-03-26', holidays: BD_2027 });
  assert.equal(both.level, 'holiday', 'resmi tatil haftalık tatilden önce gelir');
  assert.equal(both.weeklyRest, true);

  const settings = PC.normalizeSettings({ closures: [{ country: 'BD', from: '2027-03-08', to: '2027-03-14', label: 'Ramazan Bayramı kapanışı' }] });
  const closure = PC.assess({ country: 'BD', date: '2027-03-10', holidays: BD_2027, settings });
  assert.equal(closure.level, 'closure', 'kapanış dönemi en güçlü uyarıdır');
  assert.deepEqual(closure.closures.map(item => item.label), ['Ramazan Bayramı kapanışı']);
  assert.equal(PC.assess({ country: 'BD', date: '2027-03-10', holidays: BD_2027 }).level, 'holiday');
  assert.equal(PC.assess({ country: 'TR', date: '2027-03-10', holidays: [], settings }), null, 'kapanış yalnız kendi ülkesine uygulanır');
});

test('assess: bölgesel/banka tatili sayılmaz, tahmini bayram ayrı işaretlenir', () => {
  assert.equal(PC.assess({ country: 'BD', date: '2027-03-11', holidays: BD_2027 }), null, 'banka tatili fabrika tatili değildir');
  assert.equal(PC.assess({ country: 'BD', date: '2027-03-12', holidays: BD_2027 }).level, 'weekly', 'bölgesel kayıt yok sayılır; yalnız Cuma kalır');

  const estimated = PC.assess({ country: 'BD', date: '2027-03-09', holidays: BD_2027 });
  assert.equal(estimated.estimatedOnly, true);
  assert.equal(PC.assess({ country: 'BD', date: '2027-03-10', holidays: BD_2027 }).estimatedOnly, false);

  const fridayEstimate = PC.assess({ country: 'BD', date: '2027-03-05', holidays: [holiday('2027-03-05', 'Shab-e-Barat', { estimated: true })] });
  assert.equal(fridayEstimate.estimatedOnly, false, 'Cuma zaten tatil: ±1 gün notu yanıltıcı olurdu');

  const byFunction = PC.assess({ country: 'BD', date: '2027-02-21', holidays: iso => BD_2027.filter(row => row.date === iso) });
  assert.equal(byFunction.level, 'holiday', 'tatil girdisi iso → satırlar fonksiyonu da olabilir');
  const duplicate = PC.assess({ country: 'BD', date: '2027-02-21', holidays: [...BD_2027, holiday('2027-02-21', 'shaheed day')] });
  assert.equal(duplicate.holidays.length, 1, 'aynı adlı satır tekrar listelenmez');
});

test('haftalık tatil: ön tanım, açık ayar ve bilinmeyen ülke', () => {
  assert.deepEqual(PC.weeklyRestFor(null, 'BD'), [5]);
  assert.deepEqual(PC.weeklyRestFor(null, 'EG'), [5]);
  assert.deepEqual(PC.weeklyRestFor(null, 'TR'), [0]);
  assert.deepEqual(PC.weeklyRestFor(null, 'US'), [], 'listede olmayan ülke için uyarı üretilmez');
  assert.deepEqual(PC.weeklyRestFor({ weeklyRest: { TR: [] } }, 'TR'), [], 'boş liste açık "haftalık tatil yok" demektir');
  assert.deepEqual(PC.weeklyRestFor({ weeklyRest: { TR: [6, 0] } }, 'TR'), [0, 6]);
  assert.equal(PC.assess({ country: 'TR', date: '2027-02-21', holidays: [], settings: { weeklyRest: { TR: [] } } }), null);
  assert.equal(PC.assess({ country: 'XX', date: '2027-02-21', holidays: [] }), null);
});

test('previousWorkingDay geriye doğru ilk çalışılan günü verir', () => {
  // 26 Mart 2027 Cuma (tatil + haftalık): 25 Mart Perşembe iş günü.
  assert.equal(PC.previousWorkingDay({ country: 'BD', date: '2027-03-26', holidays: BD_2027 }), '2027-03-25');
  const settings = PC.normalizeSettings({ closures: [{ country: 'BD', from: '2027-03-08', to: '2027-03-14' }] });
  // 8–14 Mart kapanış, 7 Mart Pazar iş günü (BD), 5 Mart Cuma tatil.
  assert.equal(PC.previousWorkingDay({ country: 'BD', date: '2027-03-12', holidays: BD_2027, settings }), '2027-03-07');
  const longClosure = PC.normalizeSettings({ closures: [
    { country: 'BD', from: '2027-01-01', to: '2027-03-03' },
    { country: 'BD', from: '2026-11-01', to: '2026-12-31' },
  ] });
  assert.equal(PC.previousWorkingDay({ country: 'BD', date: '2027-03-01', holidays: [], settings: longClosure }), '', 'sınır içinde iş günü yoksa öneri verilmez');
  assert.equal(PC.previousWorkingDay({ country: '', date: '2027-03-01' }), '');
});

test('ayar doğrulama hatayı döndürür; normalizasyon deterministiktir', () => {
  assert.deepEqual(PC.validateSettings({ weeklyRest: { BD: [5] }, closures: [] }), { ok: true, errors: [] });
  const bad = PC.validateSettings({
    weeklyRest: { Bangladesh: [5], TR: [7] },
    closures: [
      { country: 'BD', from: '2027-03-10', to: '2027-03-01' },
      { country: 'BD', from: '2027-01-01', to: '2027-04-30' },
      { country: 'B', from: '2027-02-30', to: '2027-03-01' },
    ],
  });
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.errors.map(error => error.code), ['COUNTRY_INVALID', 'WEEKDAY_INVALID', 'RANGE_REVERSED', 'RANGE_TOO_LONG', 'COUNTRY_INVALID', 'DATE_INVALID']);
  assert.equal(PC.validateSettings({ closures: new Array(PC.MAX_CLOSURES + 1).fill({ country: 'BD', from: '2027-01-01', to: '2027-01-01' }) }).errors[0].code, 'CLOSURES_TOO_MANY');

  const input = { weeklyRest: { tr: [0, 0, 6], BD: [5] }, closures: [
    { country: 'tr', from: '2027-06-01', to: '2027-06-03', label: '  Kurban   Bayramı ' },
    { country: 'BD', from: '2027-05-15', to: '2027-05-20' },
    { country: 'BD', from: 'bozuk', to: '2027-05-20' },
  ] };
  const first = PC.normalizeSettings(input);
  assert.deepEqual(first, {
    version: 1,
    weeklyRest: { BD: [5], TR: [0, 6] },
    closures: [
      { id: 'BD-2027-05-15-2027-05-20', country: 'BD', manufacturer: '', from: '2027-05-15', to: '2027-05-20', label: '' },
      { id: 'TR-2027-06-01-2027-06-03', country: 'TR', manufacturer: '', from: '2027-06-01', to: '2027-06-03', label: 'Kurban Bayramı' },
    ],
    restart: { minSpanDays: 3, rampWorkingDays: 3 },
  });
  assert.deepEqual(PC.normalizeSettings(first), first, 'normalizasyon idempotent');
  assert.deepEqual(PC.normalizeSettings(null), { version: 1, weeklyRest: {}, closures: [], restart: { minSpanDays: 3, rampWorkingDays: 3 } });
});

test('sunucu: ortak ayar revizyonla kaydedilir, geçersiz ayar reddedilir', () => {
  assert.equal(db.loadOverrides()._revisions.productionCalendar, 0);
  const saved = db.replaceProductionCalendar({ weeklyRest: { TR: [] }, closures: [{ country: 'BD', from: '2027-06-14', to: '2027-06-22', label: 'Eid' }] }, 0);
  assert.equal(saved.revision, 1);
  assert.deepEqual(saved.settings.weeklyRest, { TR: [] });
  assert.equal(db.loadOverrides().productionCalendar.closures[0].id, 'BD-2027-06-14-2027-06-22');

  assert.throws(() => db.replaceProductionCalendar({ closures: [] }, 0), error => error.name === 'RevisionConflictError' || /revizyon|revision/i.test(error.message));
  assert.equal(db.loadOverrides()._revisions.productionCalendar, 1, 'çakışmada yazılmaz');

  assert.throws(() => db.replaceProductionCalendar({ closures: [{ country: 'BD', from: '2027-06-22', to: '2027-06-14' }] }, 1), error => {
    assert.equal(error.code, 'VALIDATION_ERROR');
    assert.equal(error.statusCode, 400);
    assert.deepEqual(error.details.map(item => item.code), ['RANGE_REVERSED']);
    return true;
  });
  assert.equal(db.loadOverrides().productionCalendar.closures.length, 1, 'geçersiz ayar mevcut kaydı silmez');

  assert.ok(policy.MASTER_OVERRIDE_FIELDS.has('productionCalendar'), 'ayar Moderatör yayımıyla dağılır');
  assert.equal(summary.ENTITY_LABELS.productionCalendar.en, 'Production calendar');
});

test('rotalar: tatil uç noktası CP/Orders kullanıcısına açık, yazma iş kuralı yetkisi ister', () => {
  const routes = read('server/routes/holiday-routes.js');
  assert.match(routes, /app\.get\('\/api\/production-calendar\/holidays', userAccess\.requireAnyArea\('cp', 'orders', 'overview'\)/);
  assert.match(routes, /app\.get\('\/api\/production-calendar', userAccess\.requireAnyArea\('cp', 'orders', 'overview'\)/);
  assert.match(routes, /app\.put\('\/api\/production-calendar', userAccess\.requireAnyArea\('cp', 'orders'\), userAccess\.requirePermission\('manageBusinessRules'\)/);
  assert.match(routes, /publishSharedMasterChange\('productionCalendar', req\)/);
  assert.match(routes, /PRODUCTION_CALENDAR_UPDATE/);
  const server = read('server/server.js');
  assert.match(server, /replaceProductionCalendar/);
  assert.match(read('server/lib/master-release-summary.js'), /productionCalendar:\s*\{\s*tr:\s*'Üretim takvimi',\s*en:\s*'Production calendar'\s*\}/);
});

test('CP bağlantıları: hücre işareti, takvim lejantı, kayıt onayı ve yapıştırma uyarısı', () => {
  const app = read('public/app-main.js');
  const html = read('public/index.html');
  assert.ok(html.indexOf('production-calendar.js?v=') > 0 && html.indexOf('production-calendar.js?v=') < html.indexOf('production-calendar-runtime.js?v='));
  assert.ok(html.indexOf('production-calendar-runtime.js?v=') < html.indexOf('app-main.js?v='), 'çalışma zamanı app-main\'den önce yüklenir');

  const cell = app.slice(app.indexOf("    case 'exfactory': {"), app.indexOf("    case 'exfactory': {") + 2200);
  assert.match(cell, /exfCalendarCellParts\(r,tableKey,v\)/);
  assert.equal((cell.match(/\$\{cal\.attr\}/g) || []).length, 2, 'otomatik ve düzenlenebilir hücre');
  assert.match(cell, /viewOnly\(dateText, body\+cal\.mark, '', cal\.attr\)/);

  assert.match(app, /if\(kind==='exfactory'\)\{const runtime=window\.BLProductionCalendarRuntime,country=runtime\?\.rowCountry\(row,'cp'\);if\(country\)\{input\.dataset\.exfCalCountry=country;input\.dataset\.exfCalMakers=runtime\.makerKeys\(runtime\.rowMakers\(row,'cp'\)\)\.join\('~'\);\}\}/);
  assert.match(app, /calRuntime\.calendarDay\(calCountry,iso,calMakers\)/);
  assert.match(app, /calRuntime\.calendarLegendHtml\(calCountry,/);
  assert.match(app, /bl:production-calendar-change/);

  const handler = app.slice(app.indexOf('function bindEditHandlers(tableId){'), app.indexOf('function bindEditHandlers(tableId){') + 400);
  assert.match(handler, /commitCpEditor\(t, \{refresh:true\}\);/);
  const gate = app.slice(app.indexOf('function cpCalendarChecks('), app.indexOf('function exfCalendarPasteConflicts('));
  assert.match(gate, /checks.every\(item=>runtime\.settled\(item.country,item.iso\)\)/);
  assert.match(gate, /if\(ready&&!warnings.length\)return false;/, 'çakışma yoksa kayıt eşzamanlı kalır');
  assert.match(gate, /makers:runtime.rowMakers\(row,'cp'\)/);
  assert.match(gate, /runtime\.confirmExFactory\(\{country,makers,date:iso,warnings,orderLabel\}\)/, 'üreticiye özel kapanış önceki iş günü önerisine de girer');
  assert.match(gate, /editor\._exfCalendarPending=true/);
  assert.match(gate, /choice\.action==='keep'\)commitCpEditor\(snapshot/);
  assert.match(gate, /choice\.action==='previous'&&choice\.date\)commitCpEditor\(\{\.\.\.snapshot,value:choice\.date\}/);
  const commit = app.slice(app.indexOf('function commitCpEditor(t, options={}){'), app.indexOf('function commitCpEditor(t, options={}){') + 1700);
  assert.match(commit, /t\._nativeDateInput && \['exfactory','retail','instore'\].includes\(kind\) && exfCalendarGate\(t\)/, 'change ve odak kaybı ortak kapıdan geçer');
  assert.match(commit, /if\(t\._exfCalendarPending\)return false;/, 'güvenlik ağı yolları onayı atlayamaz');

  assert.match(app, /const calendarConflicts=await exfCalendarPasteConflicts\(plan\.ops\);/);
  assert.match(app, /hint:\(appLang==='en'\?'Date dependencies follow the same rules as cell editing\.':'Tarih bağımlılıkları hücre düzenlemeyle aynı kuralları izler\.'\)\+calendarHint/);
  assert.match(app, /if\(area==='productionCalendar'\)return Promise\.resolve\(window\.BLProductionCalendarRuntime\?\.reloadSettings\?\.\(\)\);/);
});

test('çalışma zamanı: TR/EN metinler, yetki ve uyarı (engel değil) sözleşmesi', () => {
  const runtime = read('public/production-calendar-runtime.js');
  assert.match(runtime, /L\('Önceki iş gününe al', 'Move to previous working day'\)/);
  assert.match(runtime, /L\('Yine de kaydet', 'Save anyway'\)/);
  assert.match(runtime, /L\('Vazgeç', 'Cancel'\)/);
  assert.match(runtime, /Kayıt engellenmez/);
  assert.match(runtime, /BLHasPermission\('manageBusinessRules'\)/);
  assert.match(runtime, /'If-Match': String\(baseRevision\)/);
  assert.match(runtime, /res\.status === 409/);
  assert.match(read('public/data-management.js'), /id: 'productionCalendar'[\s\S]{0,900}BLProductionCalendarRuntime\?\.openSettings/);
});
