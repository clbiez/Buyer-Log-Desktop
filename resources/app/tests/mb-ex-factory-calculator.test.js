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
