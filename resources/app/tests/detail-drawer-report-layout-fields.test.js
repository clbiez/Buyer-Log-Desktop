'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const drawer = require('../public/detail-drawer.js');
const layout = require('../public/detail-report-layout.js');
const read = name => fs.readFileSync(path.join(__dirname, '..', 'public', name), 'utf8');
const cols = keys => keys.map(key => ({ key, label: key }));

test('Alt detay Alanlar sırası: kayıtlı sıra önce, yeni sütunlar kaynak sırasında sonra', () => {
  const columns = cols(['a', 'b', 'c', 'd']);
  assert.deepEqual(drawer.orderColumns(columns, ['c', 'x', 'a']).map(col => col.key), ['c', 'a', 'b', 'd']);
  assert.deepEqual(drawer.orderColumns(columns, null).map(col => col.key), ['a', 'b', 'c', 'd']);
  assert.deepEqual(drawer.orderColumns(columns, []).map(col => col.key), ['a', 'b', 'c', 'd']);
});

test('Alt detay görünüm listeleri: kullanıcının tikleri korunur, sonradan gelen sütun varsayılanına göre eklenir', () => {
  const columns = cols(['a', 'b', 'c', 'new']);
  const defaults = { focus: ['a', 'new'], extended: ['a', 'b', 'new'], all: ['a', 'b', 'c', 'new'] };
  const saved = { presets: { focus: ['b'], extended: ['a', 'c'], all: ['a', 'b'] }, known: ['a', 'b', 'c'] };
  const out = drawer.applyPresetOverrides(defaults, columns, saved);
  assert.deepEqual(out.focus, ['b', 'new'], 'a kullanıcı tarafından çıkarıldı; yeni sütun varsayılan Odak listesinde');
  assert.deepEqual(out.extended, ['a', 'c', 'new']);
  assert.deepEqual(out.all, ['a', 'b', 'new'], 'kullanıcının Tümü listesinden çıkardığı c geri gelmez');
  assert.deepEqual(drawer.applyPresetOverrides(defaults, columns, null), defaults, 'kayıt yoksa varsayılan');
  const empty = drawer.applyPresetOverrides(defaults, columns, { presets: { focus: ['gone'] }, known: ['a', 'b', 'c', 'new'] });
  assert.deepEqual(empty.focus, ['a', 'new'], 'boş görünüm temsil edilmez; varsayılana döner');
});

test('Hücre içi düzen motoru CP/Orders Rapor görünümü ile alt detay raporunda ortaktır', () => {
  const inline = read('table-report-inline.js'), js = read('detail-drawer.js');
  for (const name of ['orderedLines', 'moveFieldLines', 'editorHtml', 'editorHint', 'bindEditor', 'groupProjection'])
    assert.equal(typeof layout[name], 'function', name);
  assert.match(inline, /engine\(\)\.bindEditor\(el,/);
  assert.match(inline, /engine\(\)\.moveFieldLines\(/);
  assert.doesNotMatch(inline, /function groupProjection\(/, 'ikinci kopya kalmaz');
  assert.match(js, /root\.BLDetailReportLayout\.bindEditor\(table,/);
  assert.match(js, /root\.BLDetailReportLayout\.moveFieldLines\(col,active\.layoutDraft,field,line,before\)/);
  assert.match(js, /root\.BLDetailReportLayout\.editorHtml\(col,index,L,escapeHtml\)/);
  assert.match(js, /projected\.forEach\(col=>\{col\.lines=layout\.orderedLines\(col,prefs\);\}\);/);
  // Başlık grupları Rapor görünümündeki gibi raporun sütunlarıdır; PLM eki tek başına grup kipini açmaz.
  assert.match(js, /current\.some\(col=>!col\.plmDetail&&clean\(col\.group\)\)\)projected=layout\.groupProjection\(current\)/);
});

test('Düzen taşıma: alan başka satıra geçer, gizli alanların kayıtlı yeri korunur', () => {
  const col = { key: 'g', layoutId: 'g', fields: cols(['a', 'b', 'c']) };
  const prefs = { g: [['a', 'hidden'], ['b'], ['c']] };
  assert.deepEqual(layout.moveFieldLines(col, prefs, 'c', 0, 'a'), [['c', 'hidden', 'a'], ['b'], []], 'gizli alan kayıtlı sırasında kalır');
  assert.equal(layout.moveFieldLines(col, prefs, 'zz', 0), null);
  assert.deepEqual(layout.orderedLines(col, {}).map(line => line.map(field => field.key)), [['a'], ['b', 'c'], []]);
});

test('Alt detay düzeni kişiye ve rapora özeldir; CP/Orders ortak düzenini değiştirmez', () => {
  const js = read('detail-drawer.js'), storage = read('user-storage.js');
  for (const prefix of ['buyerlog.detailDrawer.report.layout.v1.', 'buyerlog.detailDrawer.report.presetKeys.v1.', 'buyerlog.detailDrawer.report.order.v1.'])
    assert.ok(js.includes("'" + prefix + "'"), prefix);
  assert.ok(storage.includes("'buyerlog.detailDrawer.'"), 'kullanıcıya özel depolama kapsamı');
  assert.doesNotMatch(js, /\/api\/table-report-layouts/);
  assert.doesNotMatch(js, /buyerlog\.tableReportMode/);
  assert.match(js, /writeJson\(scopedKey\(LAYOUT_PREFIX,active\.scope,active\.pageScope\),active\.layoutDraft\)/);
});

test('Düzenleme sırasında hücre seçimi ve sanal kaydırma kapalı; düzenleyici satırı tablonun üstünde', () => {
  const js = read('detail-drawer.js'), css = read('detail-drawer.css');
  assert.match(js, /isActive:\(\)=>Boolean\(active&&!active\.layoutDraft&&document\.getElementById\(CLIPBOARD_TABLE_ID\)\)/);
  assert.match(js, /if\(!active\.layoutDraft&&active\.source==='backlog'&&rows\.length>RENDER_CHUNK/);
  assert.match(js, /tbody\.innerHTML=\(active\.layoutDraft\?'<tr class="blReportLayoutRow">'/);
  assert.match(js, /root\.BLMotionPlus\?\.play\?\.\('card',host\.querySelector\('\.blReportLayoutRow'\)\)/);
  assert.match(css, /\.blDetailTable \.blReportLayoutRow td\{white-space:normal;overflow:visible\}/);
});

test('Sütun seçimi CP/Orders Alanlar ekranının bileşenlerini kullanır; eski düz panel kalktı', () => {
  const js = read('detail-drawer.js'), css = read('detail-drawer.css'), visual = read('ui-components.css');
  assert.match(js, /menu\.className='tableFieldsMenu tableFieldsDrawer blDetailFieldsMenu'/);
  assert.match(js, /menu\.dataset\.uiMigrated='table-fields'/);
  for (const cls of ['tableFieldsHead', 'tableFieldsSearch', 'tableFieldsGridHead', 'tableFieldsPresetHead', 'tableFieldsGroupToggle', 'tableFieldsItemCount', 'tableFieldsChecks', 'tableFieldsColumn', 'tableFieldsDrag', 'tableFieldsEmpty', 'tableFieldsFoot'])
    assert.ok(js.includes(cls), cls);
  assert.match(js, /L\('Her görünümde en az bir sütun kalmalı\.','Each view needs at least one column\.'\)/);
  assert.match(js, /data-bl-detail-fields aria-haspopup="dialog"/);
  assert.doesNotMatch(js + css + visual, /blDetailColumnPanel|blDetailColumnList|renderColumnsPanel|data-bl-detail-columns/);
  // Escape önce Alanlar ekranını kapatır.
  assert.match(js, /function dismiss\(\)\{\n  if\(active\?\.fieldsOpen\)\{active\.fieldsOpen=false;renderFieldsMenu\(\);/);
  assert.match(js, /onClose:dismiss/, 'katman sistemi Escape\'i de aynı sırayla kapatır');
  assert.match(css, /\.blDetailDrawerPanel>\.blDetailFieldsMenu\{position:absolute;/);
});
