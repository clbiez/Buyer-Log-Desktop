'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const dates = require('../public/date-dimension');
const rulesApi = require('../public/business-rules');
const { targetDates, latestExFactory, availableDays } = require('../public/mb-ex-factory-engine');

test('MB dates and months use the shared Retail offset and Merch Calendar month end', () => {
  assert.deepEqual(targetDates('date', '2027-03-01'), { mb: '2027-03-01', retail: '2027-02-15' });
  assert.equal(targetDates('date', '2027-02-29'), null);
  assert.deepEqual(targetDates('month', '2028-02'), { mb: '2028-02-29', retail: '2028-02-15' });

  dates.setMerchCalendar({ weeks: [
    { year: 2027, month: 3, week: 9, monthWeek: 1, start: '2027-02-22', end: '2027-02-28' },
    { year: 2027, month: 3, week: 10, monthWeek: 2, start: '2027-03-01', end: '2027-03-07' },
  ] });
  try {
    assert.deepEqual(targetDates('month', '2027-03'), { mb: '2027-03-07', retail: '2027-02-21' });
    assert.equal(targetDates('month', '2027-04'), null);
    assert.deepEqual(targetDates('date', '2027-04-01'), { mb: '2027-04-01', retail: '2027-03-18' });
  } finally {
    dates.clearMerchCalendar();
  }
});

test('latest Ex-Factory finds a later window with a shorter route and uses the canonical matching policy', () => {
  const rules = [
    { countries: [], delType: 'Gemi', days: 60 },
    { countries: ['Bangladesh'], delType: 'Gemi', days: 45 },
    { countries: ['Bangladesh'], seasons: ['S7'], delType: 'Gemi', exfStart: '2027-03-01', exfEnd: '2027-03-05', days: 10 },
    { countries: ['Bangladesh'], seasons: ['S7'], delType: 'Uçak', days: 3 },
  ];
  const input = { retail: '2027-03-17', country: 'Bangladeş', season: 'S7', delType: 'Sea', rules };
  assert.deepEqual(latestExFactory(input), { date: '2027-03-05', days: 10, source: 'country' });
  assert.deepEqual(latestExFactory({ ...input, season: '' }), { date: '2027-01-31', days: 45, source: 'country' });
  assert.deepEqual(latestExFactory({ ...input, country: 'China' }), { date: '2027-01-16', days: 60, source: 'general' });
  assert.deepEqual(latestExFactory({ ...input, rules: [] }), { date: '2027-01-06', days: 70, source: 'default' });
  assert.equal(latestExFactory({ ...input, delType: '' }), null);
});

test('latest Ex-Factory respects open-ended boundaries, fractional duration and zero days', () => {
  const rules = [
    { countries: ['China'], delType: 'Air', exfEnd: '2027-03-09', days: 0 },
    { countries: ['China'], delType: 'Air', exfStart: '2027-03-10', days: 2.5 },
  ];
  const input = { retail: '2027-03-12', country: 'China', delType: 'Air', rules };
  assert.deepEqual(latestExFactory(input), { date: '2027-03-09', days: 0, source: 'country' });
  assert.deepEqual(latestExFactory({ ...input, retail: '2027-03-13' }), { date: '2027-03-10', days: 2.5, source: 'country' });
});

test('a configured shipping type without a default requires a matching route', () => {
  const rules = [{ countries: ['Türkiye'], delType: 'Truck', days: 4 }];
  const input = { retail: '2027-03-21', delType: 'Truck', rules };
  assert.deepEqual(latestExFactory({ ...input, country: 'Turkey' }), { date: '2027-03-17', days: 4, source: 'country' });
  assert.equal(latestExFactory({ ...input, country: 'China' }), null);
});

test('the scenario reports available calendar days, including zero and negative values', () => {
  assert.equal(availableDays('2027-03-29', '2027-03-27'), 2);
  assert.equal(availableDays('2027-03-29', '2027-03-29'), 0);
  assert.equal(availableDays('2027-03-29', '2027-03-30'), -1);
  assert.equal(availableDays('2027-03-29', ''), null);
});

test('date-window search produces the same result as evaluating each day with the shared resolver', () => {
  const rules = [
    { countries: ['China'], delType: 'Sea', days: 35 },
    { countries: ['China'], delType: 'Sea', exfEnd: '2027-03-08', days: 12 },
    { countries: ['China'], delType: 'Sea', exfStart: '2027-03-04', exfEnd: '2027-03-06', days: 4 },
    { countries: ['China'], delType: 'Sea', exfStart: '2027-03-11', days: 7 },
  ];
  for (let day = 1; day <= 31; day += 1) {
    const retail = '2027-03-' + String(day).padStart(2, '0');
    const input = { retail, country: 'China', delType: 'Sea', rules };
    let expected;
    const trial = new Date(retail + 'T00:00:00Z');
    for (let gap = 0; gap <= 70; gap += 1) {
      const date = trial.toISOString().slice(0, 10);
      const transit = rulesApi.resolveTransitDays({ ...input, exFactory: date, forceRules: true });
      if (gap >= transit.days) {
        expected = { date, days: transit.days, source: 'country' };
        break;
      }
      trial.setUTCDate(trial.getUTCDate() - 1);
    }
    assert.deepEqual(latestExFactory(input), expected, retail);
  }
});
