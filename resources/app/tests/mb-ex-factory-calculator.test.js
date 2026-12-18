'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { exToRetailDays, shiftDate, averageTransitDays } = require('../public/mb-ex-factory-engine');

test('Ex→Retail is Retail minus Ex-Factory in calendar days, like the CP column', () => {
  assert.equal(exToRetailDays('2027-03-01', '2027-03-29'), 28);
  assert.equal(exToRetailDays('2027-03-29', '2027-03-29'), 0);
  assert.equal(exToRetailDays('2027-03-30', '2027-03-29'), -1);
  assert.equal(exToRetailDays('2027-02-27', '2027-03-01'), 2);
  assert.equal(exToRetailDays('', '2027-03-29'), null);
  assert.equal(exToRetailDays('2027-02-29', '2027-03-29'), null);
});

test('a typed Ex→Retail moves Retail forward from Ex-Factory or Ex-Factory back from Retail', () => {
  assert.equal(shiftDate('2027-02-15', 45), '2027-04-01');
  assert.equal(shiftDate('2027-04-01', -45), '2027-02-15');
  assert.equal(shiftDate('2028-02-28', 1), '2028-02-29');
  assert.equal(shiftDate('', 10), '');
  assert.equal(shiftDate('2027-04-01', 2.5), '');
});

test('average days use country rules first, then general rules, then the shipping default', () => {
  const rules = [
    { countries: [], delType: 'Gemi', days: 60 },
    { countries: [], delType: 'Gemi', days: 50 },
    { countries: ['Bangladesh'], delType: 'Gemi', days: 45 },
    { countries: ['Bangladesh'], seasons: ['S7'], delType: 'Gemi', exfStart: '2027-03-01', exfEnd: '2027-03-05', days: 10 },
    { countries: ['Bangladesh', 'China'], delType: 'Uçak', days: 3 },
    { countries: ['China'], delType: 'Uçak', days: 4 },
    { countries: ['Türkiye'], delType: 'Truck', days: 4 },
  ];
  assert.deepEqual(averageTransitDays({ country: 'Bangladeş', delType: 'Sea', rules }), { days: 27.5, count: 2, source: 'country' });
  assert.deepEqual(averageTransitDays({ country: 'China', delType: 'Gemi', rules }), { days: 55, count: 2, source: 'general' });
  assert.deepEqual(averageTransitDays({ country: 'China', delType: 'Air', rules }), { days: 3.5, count: 2, source: 'country' });
  assert.deepEqual(averageTransitDays({ country: 'India', delType: 'Uçak', rules }), { days: 15, count: 0, source: 'default' });
  assert.deepEqual(averageTransitDays({ country: 'Turkey', delType: 'Truck', rules }), { days: 4, count: 1, source: 'country' });
  assert.equal(averageTransitDays({ country: 'China', delType: 'Truck', rules }), null);
  assert.equal(averageTransitDays({ country: 'China', delType: '', rules }), null);
  assert.deepEqual(averageTransitDays({ country: '', delType: 'Gemi', rules }), { days: 55, count: 2, source: 'general' });
});

test('the calculator is a Country / Ex-Factory / Ex→Retail / Retail table with country × vehicle averages below', () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/mb-ex-factory-calculator.js'), 'utf8');
  assert.match(source, /'Yol Süresi Hesaplama', 'Transit Time Calculator'/);
  const head = source.indexOf('mbCalcInputTable">');
  assert.ok(head > 0, 'the input row is a table');
  const order = ['data-label="country"', 'data-label="ex"', 'data-label="exRetail"', 'data-label="retail"'].map(token => source.indexOf(token, head));
  assert.ok(order.every((index, i) => index > 0 && (i === 0 || index > order[i - 1])), 'columns follow the CP order');
  assert.match(source, /class="mbCalcAverages/);
  assert.doesNotMatch(source, /targetDates|latestExFactory/);
});

test('Tools order: Transit Time Calculator → FOB (royalty) calculator → License Cards in every Tools list', () => {
  const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
  for (const menu of ['cpToolsMenu', 'ordersToolsMenu', 'kolToolsMenu']) {
    const start = html.indexOf(`id="${menu}"`);
    const end = html.indexOf('</div>', start);
    const lines = html.slice(start, end).split('\n').filter(line => /<button/.test(line));
    const at = token => lines.findIndex(line => line.includes(token));
    const transit = at('data-mb-ex-factory');
    assert.ok(transit >= 0, menu);
    assert.equal(at('data-license-fob'), transit + 1, `${menu}: FOB calculator follows the transit calculator`);
    assert.equal(at('data-license-royalty'), transit + 2, `${menu}: License Cards follows the FOB calculator`);
  }
  const dm = fs.readFileSync(path.join(__dirname, '../public/data-management.js'), 'utf8');
  const ids = [...dm.matchAll(/\{ id: '(mbExFactory|licenseFob|royalty)'/g)].map(match => match[1]);
  assert.deepEqual(ids, ['mbExFactory', 'licenseFob', 'royalty']);
  assert.ok(dm.indexOf("{ id: 'royalty'") - dm.indexOf("{ id: 'licenseFob'") < 600, 'adjacent in Calculation rules');
});

/* 2026-12-18: hesaplayıcının tarih alanı tek seçici (LCW/GLB) açar, çerçevesi
   zeminden ayrılır ve Ex-Factory takvimi seçili ülkenin üretim takvimini gösterir.
   Seçici davranışı tests/dual-week-datepicker.test.js'te gerçekten çalıştırılır. */
test('Ex-Factory calendar gets the selected country (canonical mapping); Retail does not', () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/mb-ex-factory-calculator.js'), 'utf8');
  // Raw native inputs are left to the LCW/GLB picker, not to app-main's text field enhancer.
  assert.equal((source.match(/<input type="date" data-date-native data-field="(?:ex|retail)"/g) || []).length, 2);
  assert.match(source, /const country = runtime\?\.rowCountry\(\{ country: field\('country'\)\.value \}, 'cp'\) \|\| '';/);
  assert.match(source, /const exInput = field\('ex'\);\s*if \(country\) exInput\.dataset\.exfCalCountry = country;\s*else delete exInput\.dataset\.exfCalCountry;/);
  assert.doesNotMatch(source, /field\('retail'\)\.dataset\.exfCal/);
  assert.match(source, /runtime\.calendarDay\(country, ex, \[\]\)/);
  assert.match(source, /addEventListener\('bl:production-calendar-change', \(\) => \{ if \(!body\.hidden\) renderStatus\(\); \}, \{ signal \}\)/);
});

test('the LCW/GLB picker has the shared floating frame and the shared production calendar day marks', () => {
  const css = fs.readFileSync(path.join(__dirname, '../public/ui-components.css'), 'utf8');
  const frame = css.match(/html\[data-ui-system="manifest"\] :is\(\.panel,\.cardBox,\.modalCard,[^{]*\{\s*border:1px solid var\(--ui-group-divider\) !important;/);
  assert.ok(frame && /[,(]\.blDualDatePicker[,)]/.test(frame[0]), 'picker edge uses the shared classic frame');
  assert.match(css, /html\[data-ui-system="manifest"\] \.dateCalendarPopup,html\[data-ui-system="manifest"\] \.blDualDatePicker,[^{]*\{background:var\(--ui-surface\) !important;box-shadow:var\(--ui-shadow-overlay\) !important/);
  for (const level of ['holiday', 'closure', 'weekly', 'restart']) {
    assert.ok(css.includes(`:is(.dateCalendarDay,.blDualDateDay)[data-cal-off="${level}"]`), level);
  }
  assert.ok(css.includes(':is(.dateCalendarDay.selected,.blDualDateDay.isSelected)[data-cal-off]'));
  // A weekly rest day (soft fill) must not look like an other-month day.
  assert.match(css, /\.blDualDateDay\.isOutside \{color:var\(--ui-text-muted\) !important\n\}/);
});
