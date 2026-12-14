'use strict';

/* "Son bakışımdan beri ne değişti?" saf motoru (public/refresh-changes-engine.js).
   Yenileme geçmişi kayıtları (yeni → eski) kullanıcının işaretine göre seçilir,
   aynı sipariş/alan için birden çok yenilemedeki değişiklikler net farka
   indirilir ve önem sırasına dizilir. DOM/ağ yok. */
const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../public/refresh-changes-engine');

const base = { source: 'ASAS', colourCode: '001', colour: 'Siyah', modelName: 'Demo Model', buyer: 'Ece B.' }; // i18n-ignore
const exf = (ocode, before, after, extra = {}) => ({ ...base, ocode, changeType: 'Ex-Factory değişti', field: 'Ex-Factory', before, after, ...extra }); // i18n-ignore
const item = (id, createdAt, details) => ({ id, createdAt, details });

test('alan sınıflama: Ex-Factory ileri/geri ve gün farkı, Retail/OPD, kaybolan/yeni; diğer alanlar listelenmez', () => {
  assert.deepEqual(engine.classify(exf('1', '01.03.2027', '11.03.2027')), { type: 'EX_FACTORY_LATER', dayDiff: 10 });
  assert.deepEqual(engine.classify(exf('1', '11.03.2027', '01.03.2027')), { type: 'EX_FACTORY_EARLIER', dayDiff: -10 });
  // Eksik taraf 0 gün değildir: kaynakta yok (ilke 02).
  assert.deepEqual(engine.classify(exf('1', '', '01.03.2027')), { type: 'EX_FACTORY_UNDATED', dayDiff: null });
  assert.deepEqual(engine.classify({ ...base, field: 'Retail', before: '01.05.2027', after: '15.05.2027' }), { type: 'RETAIL', dayDiff: 14 });
  assert.deepEqual(engine.classify({ ...base, field: 'OPD', before: '01.02.2027', after: '25.01.2027' }), { type: 'OPD', dayDiff: -7 });
  assert.deepEqual(engine.classify({ ...base, changeType: 'Artık görünmüyor', field: 'Sipariş kaydı' }), { type: 'DISAPPEARED', dayDiff: null }); // i18n-ignore
  assert.deepEqual(engine.classify({ ...base, changeType: 'Yeni görünen', field: 'Sipariş kaydı' }), { type: 'APPEARED', dayDiff: null }); // i18n-ignore
  assert.equal(engine.classify({ ...base, field: 'Kalan adet', before: '5', after: '3' }), null);
  assert.equal(engine.classify({ ...base, source: 'Antrepo', field: 'Ex-Factory', before: '01.01.2027', after: '02.01.2027' }), null);
  // Yaz saati geçişi gün farkını kaydırmaz (UTC gün sayısı).
  assert.equal(engine.classify(exf('1', '25.03.2027', '01.04.2027')).dayDiff, 7);
});

test('pencere: ilk kullanımda son N yenileme; işaret varsa ondan yeniler; işaret geçmişten düşmüşse tamamı', () => {
  const items = [item('r4', '2027-01-04T00:00:00Z', []), item('r3', '2027-01-03T00:00:00Z', []), item('r2', '2027-01-02T00:00:00Z', []), item('r1', '2027-01-01T00:00:00Z', [])];
  assert.deepEqual(engine.selectWindow(items, { lastSeenId: null, firstUseCount: 2 }), { mode: 'first-use', items: items.slice(0, 2) });
  assert.deepEqual(engine.selectWindow(items, { lastSeenId: 'r2' }), { mode: 'since-seen', items: items.slice(0, 2) });
  assert.deepEqual(engine.selectWindow(items, { lastSeenId: 'r4' }), { mode: 'up-to-date', items: [] });
  assert.deepEqual(engine.selectWindow(items, { lastSeenId: 'gone' }), { mode: 'marker-expired', items });
  assert.equal(engine.selectWindow([], { lastSeenId: null }).mode, 'no-history');
  assert.equal(engine.DEFAULT_FIRST_USE_COUNT, 3);
});

test('net fark: aynı sipariş/alan birden çok yenilemede değişirse ilk önceki → son sonraki; geri dönen değişiklik düşer', () => {
  const items = [
    item('r3', '2027-01-03T00:00:00Z', [exf('100', '05.03.2027', '20.03.2027'), exf('200', '10.03.2027', '01.03.2027')]),
    item('r2', '2027-01-02T00:00:00Z', [exf('100', '01.03.2027', '05.03.2027'), exf('200', '01.03.2027', '10.03.2027')]),
  ];
  const result = engine.build(items, { lastSeenId: 'r1' });
  assert.equal(result.mode, 'marker-expired');
  assert.equal(result.entries.length, 1, '200 aynı tarihe döndü: net değişiklik yok');
  const [entry] = result.entries;
  assert.equal(entry.ocode, '100');
  assert.equal(entry.before, '01.03.2027'); assert.equal(entry.after, '20.03.2027');
  assert.equal(entry.dayDiff, 19); assert.equal(entry.changeCount, 2);
  assert.equal(result.latestId, 'r3');
});

test('kaybolup geri gelen sipariş listelenmez; net kaybolan siparişin tarih değişiklikleri gizlenir', () => {
  const gone = { ...base, ocode: '300', changeType: 'Artık görünmüyor', field: 'Sipariş kaydı' }; // i18n-ignore
  const back = { ...base, ocode: '300', changeType: 'Yeni görünen', field: 'Sipariş kaydı' }; // i18n-ignore
  const items = [item('r3', '2027-01-03T00:00:00Z', [back]), item('r2', '2027-01-02T00:00:00Z', [gone])];
  assert.equal(engine.build(items, { lastSeenId: null, firstUseCount: 5 }).entries.length, 0);
  const lost = [item('r3', '2027-01-03T00:00:00Z', [{ ...gone, ocode: '400' }]), item('r2', '2027-01-02T00:00:00Z', [exf('400', '01.03.2027', '09.03.2027')])];
  const result = engine.build(lost, { lastSeenId: null, firstUseCount: 5 });
  assert.deepEqual(result.entries.map(entry => `${entry.ocode}:${entry.type}`), ['400:DISAPPEARED']);
});

test('önem sırası: Ex-Factory gecikmesi büyükten küçüğe, sonra öne çekilen, Retail, OPD, kaybolan, yeni; sayaçlar ve diğer alanlar', () => {
  const details = [
    { ...base, ocode: '9', changeType: 'Yeni görünen', field: 'Sipariş kaydı' }, // i18n-ignore
    { ...base, ocode: '8', changeType: 'Artık görünmüyor', field: 'Sipariş kaydı' }, // i18n-ignore
    { ...base, ocode: '7', field: 'OPD', before: '01.02.2027', after: '03.02.2027' },
    { ...base, ocode: '6', field: 'Retail', before: '01.05.2027', after: '20.05.2027' },
    exf('5', '20.03.2027', '10.03.2027'),
    exf('4', '01.03.2027', '04.03.2027'),
    exf('3', '01.03.2027', '30.03.2027'),
    exf('2', '', '01.03.2027'),
    { ...base, ocode: '1', field: 'Kalan adet', before: '5', after: '3' },
  ];
  const result = engine.build([item('r1', '2027-01-01T00:00:00Z', details)], {});
  assert.deepEqual(result.entries.map(entry => entry.ocode), ['3', '4', '5', '2', '6', '7', '8', '9']);
  assert.equal(result.counts.EX_FACTORY_LATER, 2); assert.equal(result.counts.DISAPPEARED, 1); assert.equal(result.total, 8);
  assert.equal(result.otherChangeCount, 1);
  assert.equal(result.refreshes.length, 1);
});

test('sayfalama: tür filtresi, ofset ve üst sınır (200) uygulanır', () => {
  const details = Array.from({ length: 260 }, (_, i) => exf(String(1000 + i), '01.03.2027', '10.03.2027'));
  const result = engine.build([item('r1', '2027-01-01T00:00:00Z', details)], {});
  const page = engine.page(result, { type: 'EX_FACTORY_LATER', offset: 10, limit: 999 });
  assert.equal(page.items.length, 200); assert.equal(page.offset, 10); assert.equal(page.limit, 200); assert.equal(page.total, 260);
  assert.equal(engine.page(result, { type: 'RETAIL' }).total, 0);
  assert.equal(engine.page(result, {}).limit, 50);
});

test('kırpılmış geçmiş kaydı "eksik olabilir" olarak işaretlenir; toplam ham sayı sızdırılmaz', () => {
  const result = engine.build([{ ...item('r1', '2027-01-01T00:00:00Z', [exf('1', '01.03.2027', '02.03.2027')]), detailsTotal: 5000 }], {});
  assert.equal(result.possiblyIncomplete, true);
  assert.equal(JSON.stringify(result).includes('5000'), false);
  // Sunucu süzmeden önce hesapladığı bayrağı verir: süzülmüş kısa liste tek başına "eksik" sayılmaz.
  const scoped = engine.build([{ ...item('r1', '2027-01-01T00:00:00Z', [exf('1', '01.03.2027', '02.03.2027')]), detailsTotal: 5000, truncated: false }], {});
  assert.equal(scoped.possiblyIncomplete, false);
});

test('temel yükleme (önceki sipariş sayısı 0): "yeni görünen" kayıtları yeni sipariş sayılmaz, bilgi olarak bildirilir', () => {
  const appear = ocode => ({ ...base, ocode, changeType: 'Yeni görünen', field: 'Sipariş kaydı' }); // i18n-ignore
  const items = [
    { ...item('r2', '2027-01-02T00:00:00Z', [appear('2'), exf('1', '01.03.2027', '05.03.2027')]) },
    { ...item('r1', '2027-01-01T00:00:00Z', [appear('1'), appear('3')]), baseline: true },
  ];
  const result = engine.build(items, { lastSeenId: null });
  assert.deepEqual(result.entries.map(entry => `${entry.ocode}:${entry.type}`), ['1:EX_FACTORY_LATER', '2:APPEARED']);
  assert.equal(result.baselineRefreshCount, 1);
});
