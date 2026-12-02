'use strict';
// Koleksiyon: % etiketi taşıyan türetilmiş sütunlar (Teklif & Onay, Landed Özeti,
// Best/Approved fiyat, Previous Season / LFL / Sezon Etkisi, % ayrıntı sütunları)
// ekrandaki % değerine göre sıralanır. Birleşik referans hücresi üç ayrı alt
// başlıktan ayrı ayrı sıralanır.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(ROOT, 'public/app-main.js'), 'utf8');
const lfl = fs.readFileSync(path.join(ROOT, 'public/collection-lfl.js'), 'utf8');
const slice = (from, to) => { const a = app.indexOf(from); const b = app.indexOf(to, a); assert.ok(a >= 0 && b > a, from); return app.slice(a, b); };

function sandbox(values) {
  const percentHelpers = slice('const KOL_PERCENT_SORT_KEYS=', 'const kolSortArrow=');
  const comparator = slice('function kolCompareRowsForActiveSort(', 'function kolGroupMembersIndex(');
  const ctx = {
    kolSort: { key: null, dir: 1 },
    KOL_PRICE_DETAIL_BY_KEY: { __advantage__: { k: '__advantage__', type: 'pct' }, __suppFob__: { k: '__suppFob__', type: 'money' } },
    kolPriceStripModel: row => ({ delta: values.strip[row.id] == null ? null : { percent: values.strip[row.id] } }),
    kolLandedCalc: row => ({ profitPct: values.landed[row.id] ?? null }),
    kolGroupSummaryEffectiveLandedRow: row => row,
    kolBestPriceTargetDelta: () => null,
    kolConfirmedDisplay: () => null,
    kolPriceTargetDelta: () => null,
    kolPriceDetailRaw: (field, row) => values.detail[row.id] ?? null,
    window: { BLCollectionLfl: { modeForKey: key => key, percent: (row, mode) => { values.calls.push(mode); return values.lfl[mode]?.[row.id] ?? null; } } },
    kolColDefs: () => [], columnSchemaFor: () => null,
    BLBusinessRules: { compareChronologicalValues: (x, y, dir) => String(x).localeCompare(String(y)) * dir },
  };
  vm.runInNewContext(`${percentHelpers}\n${comparator}\nthis.api={kolIsPercentSortKey,kolPercentSortValue,kolCompareRowsForActiveSort,setCache:c=>{kolPercentSortCache=c;}};`, ctx);
  return ctx;
}

const rows = ['a', 'b', 'c', 'd'].map(id => ({ id }));
const order = (ctx, key, dir) => { ctx.kolSort.key = key; ctx.kolSort.dir = dir; return rows.slice().sort((x, y) => ctx.api.kolCompareRowsForActiveSort(x, y, rows)).map(r => r.id).join(''); };

test('combined Previous Season / LFL / Season Impact cell sorts by each of its three percentages separately', () => {
  const values = { strip: {}, landed: {}, detail: {}, calls: [], lfl: {
    __previousSeason__: { a: 59.2, b: 30.8, c: 22, d: null },
    __lfl__: { a: 67.9, b: 37.9, c: 28.6, d: -4 },
    __seasonImpact__: { a: null, b: 1.5, c: -2.25, d: 0.4 },
  } };
  const ctx = sandbox(values);
  assert.equal(order(ctx, '__previousSeason__', 1), 'cbad', 'ascending; row without % last');
  assert.equal(order(ctx, '__previousSeason__', -1), 'abcd', 'descending; row without % still last');
  assert.equal(order(ctx, '__lfl__', 1), 'dcba', 'negative % sorts before positive');
  assert.equal(order(ctx, '__seasonImpact__', -1), 'bdca');
});

test('Quotes & Approval, Landed Summary and % detail columns sort numerically by their %', () => {
  const values = { strip: { a: 34.3, b: 34.2, c: 27.5, d: 125 }, landed: { a: 15.7, b: 18, c: null, d: -3 }, detail: { a: 0.1, b: 0.02, c: 1.2, d: null }, lfl: {}, calls: [] };
  const ctx = sandbox(values);
  assert.equal(order(ctx, '__priceStrip__', 1), 'cbad', 'numeric, not text (125 > 34.3)');
  assert.equal(order(ctx, '__landedSummary__', -1), 'badc');
  assert.equal(order(ctx, '__advantage__', 1), 'bacd');
  assert.ok(ctx.api.kolIsPercentSortKey('__advantage__'));
  assert.equal(ctx.api.kolIsPercentSortKey('__suppFob__'), false, 'money detail column is not a % sort');
  assert.equal(ctx.api.kolIsPercentSortKey('quantity'), false, 'base columns keep their own sort');
});

test('a sort pass computes each row percentage once through the cache', () => {
  const values = { strip: {}, landed: {}, detail: {}, calls: [], lfl: { __lfl__: { a: 3, b: 1, c: 2, d: 4 } } };
  const ctx = sandbox(values);
  ctx.api.setCache(new Map());
  order(ctx, '__lfl__', 1);
  assert.equal(values.calls.length, rows.length);
});

test('headers expose sort buttons; combined reference header has three separately sortable labels', () => {
  const header = slice('function kolHeaderLabelHtml(', 'function kolPriceDetailValues(');
  assert.match(header, /d\.kind==='priceReferences'/);
  assert.match(header, /d\.folds\.map\(key=>kolPercentSortButtonHtml\(key,kolSyntheticColLabel\(key\)\)\)/);
  const button = slice('function kolPercentSortButtonHtml(', 'function kolHeaderLabelHtml(');
  assert.match(button, /appLang==='en'\?`Sort by %: \$\{label\}`:`%'ye göre sırala: \$\{label\}`/);
  assert.match(button, /data-kol-pct-sort=/);
  assert.match(app, /KOL_REFERENCE_SOURCES=Object\.freeze\(\{compact:Object\.freeze\(\['__previousSeason__','__lfl__','__seasonImpact__'\]\)\}\)/);
  const render = slice('function renderKol(){', 'function kolSpreadsheetFormulaInfo(');
  assert.match(render, /querySelectorAll\('\[data-kol-pct-sort\]'\)/);
  assert.match(render, /kolSort=\{key:sortKey,dir:kolSort\.key===sortKey\?-kolSort\.dir:1\}/);
  for (const kind of ['seasonImpact', 'lfl', 'best', 'confirmedPrice', 'priceDetail', 'priceStrip']) {
    const at = render.indexOf(`d.kind==='${kind}'`);
    assert.ok(at >= 0 && render.indexOf('${kolHeaderLabelHtml(d)}', at) > at, kind);
  }
  // Fiyat ayrıntısı önbelleği sıralamadan (filteredKol) önce tazelenir.
  assert.ok(render.indexOf('kolPriceDetailCache=new WeakMap()') < render.indexOf('filteredKol()'));
  // Kayıtlı görünüm % sıralamasını geri yükleyebilir.
  assert.match(app, /kolColDefs\(\)\.some\(c=>c\.k===v\.sorting\?\.key\)\|\|kolIsPercentSortKey\(v\.sorting\?\.key\)/);
});

test('collection LFL module exposes the cell percentage only when a reference exists', () => {
  assert.match(lfl, /function percent\(row,mode='month'\)\{const m=model\(row,mode\);return m\.reference&&Number\.isFinite\(m\.percent\)\?m\.percent:null;\}/);
  assert.match(lfl, /global\.BLCollectionLfl=\{ensure,percent,/);
});
