'use strict';
/* Üretim takvimi Faz 2 (2026-12-15): üreticiye özel kapanış, tatil sonrası dönüş
 * riski, tatillerden kapanış önerisi, CP Araçlar › Takvim Çakışmaları paneli
 * (Ex-F. tatile denk / dönüş riski ve yaklaşan uzun tatil/kapanış × açık sipariş);
 * ayrıca yapıştırma önizlemesi tarih biçimi ve takvim açıkken Escape düzeltmeleri.
 * İstisna Kutusu 8.0.30'da Genel Bakış'tan kaldırıldığı için panel CP'dedir ve
 * yalnız açıldığında istemcide hesaplar (sunucu yükü yok).
 * Saf kural parçaları canlı, DOM'a bağlı parçalar kaynak sözleşmesiyle. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const PC = require('../public/production-calendar');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

// Bangladeş: 9–11 Mart 2027 bayram (tahmini), 12 Mart Cuma (haftalık), 26 Mart Bağımsızlık Günü (Cuma).
const BD_ROWS = ['2027-03-09', '2027-03-10', '2027-03-11'].map(date => ({ date, name: 'Eid ul-Fitr', holidayTypes: ['Public'], estimated: true }))
  .concat([{ date: '2027-03-26', name: 'Independence Day', holidayTypes: ['Public'] }]);
const bdHolidays = iso => BD_ROWS.filter(row => row.date === iso);
const holidaysByCountry = (code, iso) => (code === 'BD' ? bdHolidays(iso) : []);

test('üreticiye özel kapanış yalnız o üreticinin (Üretici ya da Alt Üretici) siparişine uygulanır', () => {
  const settings = PC.normalizeSettings({ closures: [{ country: 'BD', manufacturer: 'Abc Tekstil Ltd.', from: '2027-04-05', to: '2027-04-07', label: 'Bakım' }] });
  assert.equal(settings.closures[0].manufacturer, 'Abc Tekstil Ltd.');
  assert.equal(PC.makerKey('ABC TEKSTİL LTD'), PC.makerKey('abc tekstil ltd.'), 'harf, Türkçe karakter ve noktalama eşleşmeyi bozmaz');
  assert.equal(PC.assess({ country: 'BD', date: '2027-04-06', settings, makers: ['Başka Üretici'] }), null, 'diğer üretici etkilenmez');
  const hit = PC.assess({ country: 'BD', date: '2027-04-06', settings, makers: ['', 'ABC TEKSTİL LTD'] });
  assert.equal(hit.level, 'closure');
  assert.equal(hit.closures[0].manufacturer, 'Abc Tekstil Ltd.');
  assert.equal(PC.previousWorkingDay({ country: 'BD', date: '2027-04-06', settings, makers: ['abc tekstil ltd'] }), '2027-04-04', 'önceki iş günü üretici kapanışını atlar');
  const bad = PC.validateSettings({ closures: [{ country: 'BD', from: '2027-01-01', to: '2027-01-02', manufacturer: '...' }], restart: { minSpanDays: 1, rampWorkingDays: 11 } });
  assert.deepEqual(bad.errors.map(error => error.code + ':' + (error.field || error.index)), ['MANUFACTURER_INVALID:0', 'RESTART_INVALID:minSpanDays', 'RESTART_INVALID:rampWorkingDays']);
  assert.deepEqual(PC.normalizeSettings({ restart: { minSpanDays: 99, rampWorkingDays: 0 } }).restart, { minSpanDays: 3, rampWorkingDays: 0 }, 'geçersiz değer varsayılana döner, 0 geçerlidir');
});

test('tatil sonrası dönüş riski: uzun dönem sonrası ilk iş günleri; kısa dönem (hafta sonu) atlanır', () => {
  const base = { country: 'BD', holidays: bdHolidays, settings: {} };
  assert.equal(PC.restartRisk({ ...base, date: '2027-03-10' }), null, 'çalışılmayan gün dönüş riski değildir');
  const first = PC.restartRisk({ ...base, date: '2027-03-13' });
  assert.deepEqual([first.from, first.to, first.days, first.workingDay, first.kind], ['2027-03-09', '2027-03-12', 4, 1, 'holiday']);
  assert.equal(PC.restartRisk({ ...base, date: '2027-03-15' }).workingDay, 3);
  assert.equal(PC.restartRisk({ ...base, date: '2027-03-16' }), null, 'dönüş süresi (3 iş günü) bitti');
  // 18 Mart Perşembe, 19 Mart Cuma (haftalık): 20 Mart'ta kısa dönem atlanır, uzun dönem 3 iş günü geride kalmıştır.
  assert.equal(PC.restartRisk({ ...base, date: '2027-03-20' }), null);
  assert.equal(PC.restartRisk({ ...base, date: '2027-03-13', settings: { restart: { rampWorkingDays: 0 } } }), null, '0 iş günü uyarıyı kapatır');
  assert.equal(PC.restartRisk({ ...base, date: '2027-03-13', settings: { restart: { minSpanDays: 5 } } }), null, 'dönem eşiği altında risk yok');
  // Yalnız haftalık tatilden oluşan uzun dizi (ör. 3 gün dinlenme) uzun dönem sayılmaz.
  const weeklyOnly = { country: 'TR', holidays: [], settings: { weeklyRest: { TR: [5, 6, 0] } } };
  assert.equal(PC.restartRisk({ ...weeklyOnly, date: '2027-03-08' }), null);
});

test('tatillerden kapanış önerisi: uzun resmi tatil dönemi; mevcut ülke kapanışıyla çakışan önerilmez', () => {
  const list = PC.suggestClosures({ country: 'BD', from: '2027-01-01', to: '2027-12-31', holidays: bdHolidays, settings: {} });
  assert.deepEqual(list, [{ country: 'BD', from: '2027-03-09', to: '2027-03-12', days: 4, holidays: ['Eid ul-Fitr'], estimated: true }]);
  assert.deepEqual(PC.suggestClosures({ country: 'BD', from: '2027-01-01', to: '2027-12-31', holidays: bdHolidays, settings: { closures: [{ country: 'BD', from: '2027-03-11', to: '2027-03-14' }] } }), []);
  const makerOnly = PC.suggestClosures({ country: 'BD', from: '2027-01-01', to: '2027-12-31', holidays: bdHolidays, settings: { closures: [{ country: 'BD', manufacturer: 'X', from: '2027-03-11', to: '2027-03-14' }] } });
  assert.equal(makerOnly.length, 1, 'üreticiye özel kapanış ülke önerisini gizlemez');
  assert.deepEqual(PC.suggestClosures({ country: 'BD', from: '2027-01-01', to: '2027-12-31', holidays: bdHolidays, settings: { restart: { minSpanDays: 6 } } }), []);
});

test('toplu değerlendirici: ufuk, yaklaşan dönem, üretici kapsamı ve aynı girdi → aynı sonuç', () => {
  const settings = { closures: [{ country: 'BD', manufacturer: 'Abc', from: '2027-03-08', to: '2027-03-14', label: 'Bayram kapanışı' }] };
  const ev = PC.createEvaluator({ settings, holidays: holidaysByCountry, today: '2027-03-01' });
  assert.equal(ev.evaluate({ country: 'BD', date: '2027-02-28' }), null, 'geçmiş Ex-F. değerlendirilmez');
  assert.equal(ev.evaluate({ country: 'BD', date: '2028-03-10' }), null, 'ufuk 366 gün');
  const holiday = ev.evaluate({ country: 'BD', date: '2027-03-10', makers: [] });
  assert.equal(holiday.type, 'EXF_NON_WORKING_DAY');
  assert.equal(holiday.span.id, 'BD|2027-03-09|2027-03-12');
  assert.equal(holiday.span.upcoming, true);
  assert.equal(ev.evaluate({ country: 'BD', date: '2027-03-10' }), holiday, 'aynı kapsam ve gün tek kez hesaplanır');
  const restart = ev.evaluate({ country: 'BD', date: '2027-03-13' });
  assert.deepEqual([restart.type, restart.level, restart.workingDay, restart.span.id], ['EXF_RESTART_RISK', 'restart', 1, 'BD|2027-03-09|2027-03-12']);
  const maker = ev.evaluate({ country: 'BD', date: '2027-03-13', makers: ['ABC'] });
  assert.deepEqual([maker.type, maker.level, maker.span.id, maker.span.kind], ['EXF_NON_WORKING_DAY', 'closure', 'BD|2027-03-08|2027-03-14', 'closure']);
  const single = ev.evaluate({ country: 'BD', date: '2027-03-26' });
  assert.deepEqual([single.span.days, single.span.long, single.span.upcoming], [1, false, false], 'tek günlük tatil yaklaşan dönem listesine girmez');
  const later = PC.createEvaluator({ settings, holidays: holidaysByCountry, today: '2027-01-01' });
  assert.equal(later.evaluate({ country: 'BD', date: '2027-03-10' }).span.upcoming, false, 'dönem 60 günden uzakta');
});

const entry = (ref, extra = {}) => ({ ref, order: ref, model: 'M' + ref, country: 'BD', makers: ['Demo'], date: '2027-03-10', qty: 100, preLoad: true, loadingApproved: false, ...extra });

test('takvim çakışmaları özeti: yükleme öncesi sipariş, onaylıda dönüş riski yok; yaklaşan dönem sipariş/adet', () => {
  const settings = { closures: [{ country: 'BD', manufacturer: 'Nile Knit', from: '2027-03-20', to: '2027-03-22', label: 'Bakım' }] };
  const evaluator = PC.createEvaluator({ settings, holidays: holidaysByCountry, today: '2027-03-01' });
  const out = PC.summarizeConflicts(evaluator, [
    entry('1'), entry('1', { ref: '1b', qty: 50 }), entry('2', { date: '2027-03-13' }),
    entry('3', { loadingApproved: true }), entry('4', { preLoad: false }), entry('5', { date: '2027-02-20' }),
    entry('6', { date: '2027-03-16' }), entry('7', { country: 'TR', date: '2027-03-12' }), entry('8', { date: '2027-03-13', loadingApproved: true }),
    entry('9', { date: '2027-03-21', makers: ['NILE KNIT'] }), entry('10', { date: '2027-03-21' }),
  ]);
  assert.deepEqual(out.counts, { EXF_NON_WORKING_DAY: 4, EXF_RESTART_RISK: 1 }, 'onaylı dahil (tatil yüklemeyi engeller); yükleme sonrası, geçmiş ve başka üretici hariç');
  assert.deepEqual(out.items.map(item => [item.order, item.type, item.date]), [
    ['1', 'EXF_NON_WORKING_DAY', '2027-03-10'], ['1', 'EXF_NON_WORKING_DAY', '2027-03-10'], ['3', 'EXF_NON_WORKING_DAY', '2027-03-10'],
    ['2', 'EXF_RESTART_RISK', '2027-03-13'], ['9', 'EXF_NON_WORKING_DAY', '2027-03-21'],
  ]);
  const restart = out.items.find(item => item.type === 'EXF_RESTART_RISK');
  assert.deepEqual([restart.workingDay, restart.level, restart.model, restart.span.id], [1, 'restart', 'M2', 'BD|2027-03-09|2027-03-12']);
  assert.deepEqual(out.periods.map(period => [period.id, period.orders, period.qty, period.kind]), [
    ['BD|2027-03-09|2027-03-12|', 3, 350, 'holiday'], ['BD|2027-03-19|2027-03-22|NILE KNIT', 1, 100, 'closure'],
  ], 'sipariş sayısı tekil sipariş koduyla; üreticiye özel kapanış ayrı dönem (19.03 Cuma haftalık tatille birleşir)');
  assert.equal(out.items.find(item => item.order === '9').period, 'BD|2027-03-19|2027-03-22|NILE KNIT');
  assert.deepEqual(PC.summarizeConflicts(evaluator, null), { counts: { EXF_NON_WORKING_DAY: 0, EXF_RESTART_RISK: 0 }, items: [], periods: [], total: 0 });
  // Aynı girdi → aynı sonuç (yeni değerlendirici, aynı ayar ve gün).
  const again = PC.summarizeConflicts(PC.createEvaluator({ settings, holidays: holidaysByCountry, today: '2027-03-01' }), [entry('2', { date: '2027-03-13' })]);
  assert.deepEqual(again.items.map(item => [item.type, item.workingDay]), [['EXF_RESTART_RISK', 1]]);
});

test('istemci sözleşmesi: CP Araçlar girişi, satır kaynağı, panel TR/EN ve ayar/tatil olayında yeniden hesap', () => {
  const html = read('public/index.html');
  const menu = html.slice(html.indexOf('id="cpToolsMenu"'), html.indexOf('id="cpMoreWrap"'));
  assert.match(menu, /data-pc-conflicts aria-haspopup="dialog"[^>]*data-i18n-title-en="Check Ex-F\. days[^"]*"/);
  assert.match(menu, /<span data-i18n-tr="Takvim Çakışmaları" data-i18n-en="Calendar Conflicts">/);
  const app = read('public/app-main.js');
  const source = app.slice(app.indexOf('window.BLProductionCalendarConflictSource={'), app.indexOf("function cellHtml(c,r,cf,tableKey='cp'){"));
  assert.match(source, /async entries\(\)\{\s*if\(!state\.cp&&!\(await ensureCpLoaded\(\{deferRender:true\}\)\)\)return null;\s*const rows=state\.cp\?\.rows;/,
    'pencereli CP tam satırlar olmadan açıldıysa panel kullanıcı kapsamındaki tüm satırları yükler');
  assert.match(source, /toISODate\(fields\.value\(row,'cp','exFactory'\)\);if\(!date\|\|date<today\)return;/, 'geçmiş Ex-F. için satır girdisi kurulmaz');
  assert.match(source, /stage=BR\.operationalStageOf\(status\)/);
  assert.match(source, /preLoad:stage==='PRODUCTION'\|\|stage==='LOADING'\|\|stage==='SHORTAGE',loadingApproved:BR\.isLoadingApprovalGivenStatus\(status\)/);
  assert.match(source, /makers:runtime\.rowMakers\(row,'cp'\)/);
  assert.match(source, /window\.BLDetailDrawer\?\.open\(\{storageKey:'cp\.calendar-conflicts',moduleId:'cp'/);
  assert.match(app, /document\.querySelectorAll\('\[data-pc-conflicts\]'\)[\s\S]{0,320}window\.BLProductionCalendarRuntime\?\.openConflicts\(\);/);
  const runtime = read('public/production-calendar-runtime.js');
  const panel = runtime.slice(runtime.indexOf('  function openConflicts() {'), runtime.indexOf("  document.addEventListener('click', event => {"));
  assert.match(panel, /L\('Takvim Çakışmaları', 'Calendar Conflicts'\)/);
  assert.match(panel, /L\('Yaklaşan uzun tatil ve kapanışlar', 'Upcoming long holidays and closures'\)/);
  assert.match(panel, /PC\.summarizeConflicts\(evaluator\(track\), entries\)/);
  assert.match(panel, /requestAnimationFrame\(\(\) => setTimeout\(\(\) => \{ void refresh\(\); \}, 0\)\)/, 'modal önce çizilir, tarama sonra');
  assert.match(panel, /window\.addEventListener\('bl:production-calendar-change', onCalendarChange\)/);
  assert.match(panel, /window\.removeEventListener\('bl:production-calendar-change', onCalendarChange\)/);
  assert.match(runtime, /if \(!entry \|\| entry\.status === 'loading'\) track\.loading = true;/);
  assert.match(runtime, /calendarDay, calendarLegendHtml, confirmExFactory, openSettings, openConflicts,/);
  assert.match(runtime, /state\.changeReasons\.add\(reason\)/, 'kısa aralıkta gelen nedenler kaybolmaz');
  assert.match(runtime, /L\('Tatillerden kapanış önerisi', 'Closure suggestions from holidays'\)/);
  assert.match(runtime, /L\('Üretici \(isteğe bağlı\)', 'Manufacturer \(optional\)'\)/);
  assert.match(runtime, /L\('Tatil sonrası dönüş riski', 'Post-holiday restart risk'\)/);
  assert.match(runtime, /PC\.suggestClosures\(\{ country: code, from, to, holidays: holidaysFor\(code\), settings: working \}\)/);
  assert.doesNotMatch(runtime + read('public/production-calendar.js'), /İstisna Kutusu|Exception inbox/, 'kaldırılmış İstisna Kutusu’na atıf yok');
  // Regresyon: ilk şablon (dönüş riski alanları) ${disabled} kullanır; tanım şablondan
  // önce olmalı, yoksa ayar penceresi TDZ hatasıyla açılmaz.
  const settings = runtime.slice(runtime.indexOf('  async function openSettings(focusCountry) {'));
  const declared = settings.indexOf("const disabled = editable ? '' : ' disabled';"), template = settings.indexOf('overlay.innerHTML = `');
  assert.ok(declared > 0 && declared < template, 'disabled ayar şablonundan önce tanımlanır');
  assert.ok(settings.slice(template, settings.indexOf('document.body.appendChild(overlay);')).includes('${disabled}'));
});

// Tarayıcı çalışma zamanı sahte window/document/fetch ile canlı yüklenir.
function loadRuntime(holidayItems, env = {}) {
  const win = { addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, BLProductionCalendar: PC, ...(env.window || {}) };
  const fetch = url => {
    env.requests?.push(String(url));
    const body = String(url).startsWith('/api/production-calendar') && !String(url).includes('holiday')
      ? { settings: {}, revision: 1 }
      : { items: holidayItems.filter(item => String(url).includes(item.countryCode)) };
    return Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
  };
  const context = { window: win, document: { addEventListener() {}, querySelectorAll: () => [], getElementById: () => null, documentElement: { lang: 'tr' }, ...(env.document || {}) },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } }, fetch, setTimeout, clearTimeout, console,
    requestAnimationFrame: fn => setTimeout(fn, 0) };
  win.window = win;
  vm.createContext(context);
  vm.runInContext(read('public/production-calendar-runtime.js'), context);
  return win.BLProductionCalendarRuntime;
}
const settle = () => new Promise(resolve => setTimeout(resolve, 80));
const levelOf = parts => (/data-level="([a-z]+)"/.exec(parts.mark) || [])[1] || '';

test('hücre önbelleği: ayar değişince boşalır, üretici kapsamı karışmaz, yüklenirken saklanmaz', async () => {
  const rt = loadRuntime([
    { countryCode: 'BD', year: 2027, ok: true, source: 'nager', rows: BD_ROWS },
    { countryCode: 'CN', year: 2027, ok: true, source: 'nager', rows: [{ date: '2027-02-10', name: 'Spring Festival' }] },
  ]);
  await rt.reloadSettings();
  assert.equal(levelOf(rt.cellParts('CN', '2027-02-10', [])), '', 'tatil verisi gelmeden yalnız kapanış/haftalık tatil');
  rt.cellParts('BD', '2027-03-13', []);
  await settle();
  assert.equal(levelOf(rt.cellParts('CN', '2027-02-10', [])), 'holiday', 'yükleme sırasındaki sonuç önbelleğe girmez');
  assert.equal(levelOf(rt.cellParts('BD', '2027-03-13', [])), 'restart');
  assert.equal(levelOf(rt.cellParts('BD', '2027-03-13', [])), 'restart', 'önbellekten aynı sonuç');
  rt.setSettings({ restart: { minSpanDays: 3, rampWorkingDays: 0 } }, 2);
  assert.equal(levelOf(rt.cellParts('BD', '2027-03-13', [])), '', 'ayar değişince önbellek boşalır');
  rt.setSettings({ closures: [{ country: 'BD', manufacturer: 'Nile Knit', from: '2027-03-20', to: '2027-03-22', label: 'Bakım' }] }, 3);
  assert.equal(levelOf(rt.cellParts('BD', '2027-03-21', ['OTHER'])), '');
  assert.equal(levelOf(rt.cellParts('BD', '2027-03-21', ['NILE KNIT'])), 'closure', 'üreticiye özel kapanış başka üreticinin önbellek kaydına düşmez');
  assert.equal(levelOf(rt.cellParts('BD', '2027-03-21', ['OTHER', 'NILE KNIT'])), 'closure');
  assert.equal(levelOf(rt.cellParts('BD', '2027-03-21', [])), '');
});

// Panel için en küçük DOM: yalnız openConflicts'in dokunduğu yüzey.
function fakePanelDom() {
  const opened = [];
  const createElement = () => {
    const parts = new Map();
    const el = { dataset: {}, innerHTML: '', isConnected: false, addEventListener() {}, remove() { el.isConnected = false; },
      querySelector: selector => { if (!parts.has(selector)) parts.set(selector, { innerHTML: '', textContent: '' }); return parts.get(selector); } };
    return el;
  };
  return { opened, document: { createElement, body: { appendChild(el) { el.isConnected = true; opened.push(el); } } } };
}
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
const OPEN_ENTRY = { ref: 'r1', order: 'ORD-1', model: 'M', country: 'BD', makers: [], date: '2027-03-13', qty: 10, preLoad: true, loadingApproved: false };

test('Takvim Çakışmaları paneli: tam CP satırları beklenir, yüklenemezse açık hata, kapanınca geç yanıt çizilmez', async () => {
  const dom = fakePanelDom(), source = { entries: null, open() {} };
  const rt = loadRuntime([{ countryCode: 'BD', year: 2027, ok: true, source: 'nager', rows: BD_ROWS }],
    { window: { BLProductionCalendarConflictSource: source }, document: dom.document });
  await rt.reloadSettings();
  // 1) Pencereli CP: satırlar yüklenirken boş/eksik sonuç çizilmez; gelince tamamı taranır.
  let load = deferred(), calls = 0;
  source.entries = () => { calls++; return load.promise; };
  rt.openConflicts();
  let panel = dom.opened.at(-1), view = panel.querySelector('[data-pc-conflicts-body]'), status = panel.querySelector('[data-pc-status]');
  await settle();
  assert.equal(calls, 1);
  assert.match(view.innerHTML, /CP satırları hazırlanıyor ve hesaplanıyor…/, 'tam satırlar gelmeden sonuç çizilmez');
  load.resolve([OPEN_ENTRY, { ...OPEN_ENTRY, ref: 'r2', order: 'ORD-2' }]);
  await settle();
  assert.match(view.innerHTML, /Yaklaşan uzun tatil ve kapanışlar/);
  assert.match(status.textContent, /(2 CP satırı tarandı|tatil verisi yükleniyor)/);
  // 2) Yükleme başarısız (null): "veri yok" gibi sessiz boş liste değil, açık hata.
  source.entries = () => Promise.resolve(null);
  rt.openConflicts();
  panel = dom.opened.at(-1); view = panel.querySelector('[data-pc-conflicts-body]');
  await settle();
  assert.match(view.innerHTML, /CP satırları yüklenemedi; CP’yi yenileyip paneli yeniden açın\./);
  assert.doesNotMatch(view.innerHTML, /takvim çakışması yok/);
  // 3) Yükleme sürerken panel kapanırsa geç gelen yanıt çizim yapmaz.
  load = deferred(); source.entries = () => load.promise;
  rt.openConflicts();
  panel = dom.opened.at(-1); view = panel.querySelector('[data-pc-conflicts-body]');
  await settle();
  panel.remove();
  load.resolve([OPEN_ENTRY]);
  await settle();
  assert.match(view.innerHTML, /CP satırları hazırlanıyor/, 'kapalı panele geç sonuç yazılmaz');
});

test('düzeltme: yapıştırma önizlemesi tarihleri sütun biçimiyle; takvim açıkken Escape önce takvimi kapatır', () => {
  const app = read('public/app-main.js');
  assert.match(app, /function cpPastePreviewText\(target,column,value\)\{[\s\S]{0,200}columnDateText\('cp',column\.k,value\)/);
  assert.match(app, /value:cpPastePreviewText\(op\.target,op\.column,op\.target==='deltype'\?cpEditableDelType\(row\):row\?\.\[op\.column\.k\]\)/);
  assert.match(app, /before:value,after:cpPastePreviewText\(op\.target,op\.column,op\.value\)/);
  assert.doesNotMatch(app, /value:String\(\(op\.target==='deltype'\?cpEditableDelType\(row\):row\?\.\[op\.column\.k\]\)\?\?''\)/, 'ham Date metni yazılmaz');
  const keydown = app.slice(app.indexOf("  display.addEventListener('keydown',e=>{"), app.indexOf("  display.addEventListener('blur',e=>{"));
  assert.match(keydown, /if\(e\.key==='Escape'\)\{\s*e\.preventDefault\(\); e\.stopPropagation\(\);[\s\S]{0,260}if\(dateCalendarIsOpenFor\(display\)\)\{ closeDateCalendarPopup\(false\); return; \}/);
});

test('Ex-F. iki ülkeyi, Retail ve MB yalnız Türkiye genelindeki resmi tatilleri gösterir', async () => {
  const rt = loadRuntime([
    { countryCode: 'BD', year: 2027, ok: true, rows: [{ date: '2027-05-01', name: 'Labour Day' }] },
    { countryCode: 'TR', year: 2027, ok: true, rows: [
      { date: '2027-05-01', name: 'Emek' }, { date: '2027-05-19', name: 'Gençlik' },
      { date: '2027-05-20', name: 'Regional', global: false },
      { date: '2027-05-21', name: 'Optional', holidayTypes: ['Optional'] },
    ] },
  ]);
  rt.setSettings({ closures: [{ country: 'TR', from: '2027-05-03', to: '2027-05-04', label: 'Bakım' }] }, 1);
  rt.cellParts('BD', '2027-05-01', []);
  await settle();
  const both = rt.calendarDay('BD', '2027-05-01');
  assert.equal(both.level, 'holiday');
  assert.equal(both.turkey, true);
  assert.match(both.title, /Bangladeş.*Labour Day.*Türkiye.*Emek/s);
  assert.match(rt.cellParts('BD', '2027-05-01', []).mark, /data-cal-tr/);
  assert.equal(rt.calendarDay('BD', '2027-05-19').level, 'turkey');
  assert.equal(rt.assess('BD', '2027-05-19').result, null, 'üretim hedefleri değişmez');
  assert.equal(rt.previousWorkingDay('BD', '2027-05-20'), '2027-05-18');
  assert.equal(rt.calendarDay('TR', '2027-05-01').title.match(/Emek/g).length, 1);
  assert.equal(rt.calendarDay('TR', '2027-05-02').level, 'weekly');
  assert.equal(rt.calendarDay('TR', '2027-05-03').level, 'closure');
  for (const iso of ['2027-05-02', '2027-05-03', '2027-05-20', '2027-05-21']) {
    assert.equal(rt.calendarDay('', iso), null);
    assert.equal(rt.cellParts('', iso).mark, '');
  }
  assert.equal(levelOf(rt.cellParts('', '2027-05-19')), 'turkey');
  assert.doesNotMatch(rt.calendarLegendHtml('', ['2027-05-19']), /weekly|closure|restart|open-settings/);
  assert.match(rt.calendarLegendHtml('BD', ['2027-05-19']), /Bangladeş.*Türkiye/s);
});

test('aynı yıldaki tatiller tek istekte toplanır, Retail/MB yalnız girilen tarihi kontrol eder', async () => {
  const requests = [];
  const listeners = new Set();
  const rt = loadRuntime([
    { countryCode: 'TR', year: 2027, ok: true, rows: [{ date: '2027-01-01', name: 'New Year' }] },
    { countryCode: 'TR', year: 2026, ok: true, rows: [] },
    { countryCode: 'BD', year: 2026, ok: true, rows: [{ date: '2026-12-16', name: 'Victory Day' }] },
  ], {
    requests, document: { documentElement: { lang: 'en' } },
    window: {
      BLCanonicalFields: { normalizedValue: row => row.country, value: () => '' },
      addEventListener: (_, fn) => listeners.add(fn), removeEventListener: (_, fn) => listeners.delete(fn),
      dispatchEvent: () => listeners.forEach(fn => fn()),
    },
  });
  const row = { _id: 1, country: 'BD' };
  const app = read('public/app-main.js');
  const ctx = { appLang: 'en', state: { cp: { rows: [row] } }, window: { BLProductionCalendar: PC, BLProductionCalendarRuntime: rt } };
  vm.runInNewContext(app.slice(app.indexOf('function cpCalendarChecks('), app.indexOf('function bindEditHandlers(')), ctx);
  const ops = [
    { row, target: 'retail', value: '2026-12-18' }, // 14 gün sonrası tatil
    { row, target: 'instore', value: '2027-01-15' }, // 14 gün öncesi tatil
    { row, target: 'retail', value: '2026-12-16' }, // yalnız BD tatil
    { row, target: 'exfactory', value: '2026-12-16' },
    { row, target: 'retail', value: '2027-01-01' },
    { row, target: 'instore', value: '2027-01-01' },
  ];
  const out = await ctx.exfCalendarPasteConflicts(ops);
  assert.equal(out.has(ops[0]), false);
  assert.equal(out.has(ops[1]), false);
  assert.match(out.get(ops[4]), /Retail Date.*2027-01-01.*New Year/);
  assert.match(out.get(ops[5]), /MB Date.*2027-01-01.*New Year/);
  assert.equal(out.has(ops[2]), false);
  assert.match(out.get(ops[3]), /Bangladesh.*Victory Day/);
  assert.equal(requests.filter(url => url.includes('holidays')).length, 1);
  assert.equal(listeners.size, 0);
});

test('Yol görünümünde Türkiye bantları paylaşılır, üretici Türkiye ise çift tatil çizilmez', async () => {
  const rt = loadRuntime(['TR', 'BD'].map(countryCode => ({ countryCode, year: 2027, ok: true, rows: [
    { date: '2027-05-01', name: countryCode + ' May' },
    ...(countryCode === 'TR' ? [{ date: '2027-05-19', name: 'Youth Day' }] : []),
  ] })), { window: { BLCanonicalFields: { normalizedValue: row => row.country, value: () => '' } } });
  rt.calendarDay('BD', '2027-05-01');
  await settle();
  const view = read('public/cp-road-view.js');
  const R = require('../public/cp-road-engine');
  const ctx = { R, tableKey: 'cp', root: { BLProductionCalendarRuntime: rt }, scopes: new Map(), MAX_SPAN: 800, clean: String };
  vm.runInNewContext(view.slice(view.indexOf('function scopeOf('), view.indexOf('function axisOf(')), ctx);
  const axis = { min: R.ordinal('2027-05-01'), max: R.ordinal('2027-05-31') };
  const foreign = ctx.scopeOf({ country: 'BD' });
  const bands = ctx.bandsOf(foreign, axis);
  assert.deepEqual(Array.from(bands, band => band.level), ['holiday', 'turkey', 'turkey']);
  assert.equal(foreign.calendar.isOff('2027-05-19'), null);
  for (const country of ['TR', '']) {
    const scope = ctx.scopeOf({ country });
    assert.deepEqual(Array.from(ctx.bandsOf(scope, axis), band => band.level), ['turkey', 'turkey']);
  }
});

test('takvimde sabit Türkiye tatilleri kaynak kesintisinde de görünür, hesaplar değişmez', async () => {
  const rt = loadRuntime([{ countryCode: 'TR', year: 2026, ok: true, source: 'unavailable', rows: [] }]);
  const day = '2026-10-29';
  rt.calendarDay('', day);
  await settle();
  for (const code of ['', 'TR', 'BD']) {
    const off = rt.calendarDay(code, day);
    assert.ok(off?.turkey, code || 'genel');
    assert.match(off.title, /Cumhuriyet Bayramı/);
  }
  assert.equal(rt.calendarDay('', '2026-10-28'), null);
  assert.equal(rt.calendarDay('', '2015-07-15'), null);
  assert.equal(rt.calendarDay('', '2008-05-01'), null);
  assert.equal(rt.assess('TR', day).result, null);
  assert.equal(rt.calendarDay('', day, [], false), null);
  assert.equal(rt.calendarDay('TR', '2026-08-30').level, 'turkey'); // Pazar
  assert.equal(rt.calendarDay('TR', '2026-08-30').title.match(/Türkiye/g).length, 1);
  assert.match(rt.calendarLegendHtml('', [day]), /eksik olabilir/);
});
