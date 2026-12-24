'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const APP = fs.readFileSync(path.join(ROOT, 'public', 'app-main.js'), 'utf8');
const HTML = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
const CSS = fs.readFileSync(path.join(ROOT, 'public', 'app.css'), 'utf8');

function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}`);
  assert.ok(start >= 0, `${name} bulunmalı`);
  const parenStart = source.indexOf('(', start);
  let pdepth = 0, parenEnd = -1;
  for (let i = parenStart; i < source.length; i += 1) {
    if (source[i] === '(') pdepth += 1;
    else if (source[i] === ')') {
      pdepth -= 1;
      if (pdepth === 0) { parenEnd = i; break; }
    }
  }
  assert.ok(parenEnd >= 0, `${name} parametre listesi kapanmıyor`);
  const open = source.indexOf('{', parenEnd);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  assert.fail(`${name} kapanmıyor`);
}

test('CP ve Orders görünümünde Partial View, görünüm menüsünde simgeli ve iki dilli toggle olarak bulunur', () => {
  for (const tableKey of ['cp', 'orders']) {
    assert.match(
      HTML,
      new RegExp(
        `data-table-view-preset="all" data-table-key="${tableKey}"[\\s\\S]*?data-partial-view-toggle="${tableKey}" aria-pressed="false"[\\s\\S]*?<span data-i18n-tr="Kısmi Görünüm" data-i18n-en="Partial View">Kısmi Görünüm<\\/span>`
      )
    );
  }
  assert.match(APP, /const partialViewState=\{cp:false,orders:false\};/);
  assert.match(APP, /function setPartialView\(tableKey,enabled\)/);
  assert.match(APP, /data-partial-view-toggle/);
  assert.match(APP, /setPartialView\(tableKey,!partialViewEnabled\(tableKey\)\)/);
  assert.match(CSS, /\.tablePartialViewToggle\{/);
});

test('Partial View sütun presetinden bağımsızdır; preset uygulama yolu değiştirilmez', () => {
  const toggle = extractFunction(APP, 'setPartialView');
  assert.doesNotMatch(toggle, /colmgr|kolHiddenCols|applyTableViewPreset|TABLE_VIEW_PRESETS/);
  assert.match(toggle, /partialViewState\[tableKey\]=!!enabled/);
  assert.match(APP, /root\.querySelectorAll\('\[data-table-view-preset\]'\)[\s\S]*?data-partial-view-toggle/);
});

test('Partial View tüm lojistik segmentlerini status bazında tek satıra toplar', () => {
  const block = [
    "function norm(v){return String(v==null?'':v).trim();}",
    "function turknorm(v){return norm(v).toLocaleUpperCase('tr-TR');}",
    "function toNum(v){const n=Number(v);return Number.isFinite(n)?n:null;}",
    "function cpLogisticSegments(row){return Array.isArray(row&&row._logisticSegments)?row._logisticSegments:[];}",
    extractFunction(APP, 'partialViewStatusGroups'),
  ].join('\n');
  const { partialViewStatusGroups } = new Function(`${block}; return {partialViewStatusGroups};`)();

  const groups = partialViewStatusGroups({
    STATUS: 'Üretimde',
    'Order Quantity': 10000,
    _logisticSegments: [
      {kind:'production', status:'Üretimde', quantity:3000, priority:1},
      {kind:'partial', status:'In Transit', quantity:2000, priority:2},
      {kind:'partial', status:'In Transit', quantity:1500, priority:2},
      {kind:'partial', status:'Awaiting Retail', quantity:3500, priority:3},
    ],
  });

  assert.deepEqual(groups.map(group => [group.status, group.quantity]), [
    ['Üretimde', 3000],
    ['In Transit', 3500],
    ['Awaiting Retail', 3500],
  ]);
  assert.equal(groups.reduce((sum, group) => sum + group.quantity, 0), 10000);
});

test('CP ve Orders filtreleri Partial View açıkken çoğaltılmış satırlar üzerinde çalışır', () => {
  const cp = extractFunction(APP, 'filteredCP');
  const orders = extractFunction(APP, 'filteredOrders');
  assert.match(cp, /const source=(?:ensurePlmSampleAccessors\()?partialViewRows\('cp',(?:ensurePlmSampleAccessors\()?state\.cp\.rows\)/);
  assert.match(cp, /source\.filter\(r=>cpRowPasses/);
  assert.match(orders, /const source=(?:ensurePlmSampleAccessors\()?partialViewRows\('orders',(?:ensurePlmSampleAccessors\()?state\.orders\.rows\)/);
  assert.match(orders, /source\.filter\(row=>ordersRowPasses/);
  assert.match(APP, /key==='STATUS'&&r&&r\._partialViewActive\) vals\.add\(norm\(r\.STATUS\)\)/);
});

test('Partial View status hücresi tek etiket gösterir ve açılır çoklu lojistik özetini kullanmaz', () => {
  assert.match(APP, /case 'status': return r&&r\._partialViewActive \? partialViewStatusCellHtml\(r\)/);
  const cell = extractFunction(APP, 'partialViewStatusCellHtml');
  assert.match(cell, /_partialViewStatusQuantity/);
  assert.match(cell, /cpLogisticSummaryItem/);
  assert.doesNotMatch(cell, /cpLogisticToggle/);
  const detail = extractFunction(APP, 'cpLogisticDetailRowHtml');
  assert.match(detail, /if\(row&&row\._partialViewActive\)return '';/);
});

test('Status footer alt toplamı split status adedini kullanır; diğer sayısal toplamlar sipariş bazında tekilleştirilir', () => {
  const footer = extractFunction(APP, 'renderQuantityTotalsFooter');
  assert.match(footer, /const statusRows=Array\.isArray\(options\.statusRows\)\?options\.statusRows:rows;/);
  assert.match(footer, /if\(Array\.isArray\(options\.totalRows\)\)rows=options\.totalRows;/);
  assert.match(footer, /statusSubtotal&&c\.k===statusSubtotal\.key/);
  assert.match(footer, /partialStatusSubtotalLabel/);
  assert.match(footer, /appLang==='en'\?'Subtotal':'Alt toplam'/);
  // Pagination must not limit partial-status subtotals or deduplicated totals
  // to the currently displayed page.
  assert.match(APP, /const footerRows=partialViewEnabled\(tableKey\)\?partialViewUniqueSourceRows\(fullRows\):fullRows;/);
  assert.match(APP, /totalRows:footerRows,statusRows:fullRows/);
  assert.match(APP, /statusSubtotal:partialViewEnabled\(tableKey\)\?\{key:'STATUS',getQty:row=>row&&row\._partialViewStatusQuantity\}:null/);
  assert.match(CSS, /\.partialStatusSubtotalLabel\{/);
});

test('Partial View üst özetleri satırları çoğaltsa da Order Qty ve model/opsiyon metriklerini iki kez saymaz', () => {
  assert.match(APP, /const metricRows=partialViewEnabled\('cp'\)\?partialViewUniqueSourceRows\(rows\):rows;/);
  assert.match(APP, /const qtySumCP = metricRows\.reduce/);
  assert.match(APP, /const cpStats=pageModelOptionStats\(metricRows\)/);
  assert.match(APP, /const metricRows=partialViewEnabled\('orders'\)\?partialViewUniqueSourceRows\(rows\):rows;/);
  assert.match(APP, /const qty=metricRows\.reduce/);
  assert.match(APP, /const ordersStats=pageModelOptionStats\(metricRows\)/);
});

test('app-main.js sözdizimi geçerlidir', () => {
  assert.doesNotThrow(() => new Function(APP));
});

test('IAS ek sütunları normal görünümde adetleri toplar, kısmi görünümde aynı statülü parsiyelleri ayırır', () => {
  const block = [
    "const norm=v=>String(v??'').trim(),turknorm=v=>norm(v).toUpperCase(),toNum=Number;",
    "const partialViewEnabled=()=>true,normalizeTransitDelType=norm,coerceDateLoose=v=>v||null;",
    "const fmtInt=String,columnSchemaFor=col=>({dataType:col.dataType,format:norm});",
    ...['cpLogisticSegments','partialViewStatusGroups','partialViewRows','partialViewUniqueSourceRows',
      'cpIasValueGroups','cpIasTextGroups','cpIasSummaryText','cellPlainText','preparedColFilterPasses']
      .map(name=>extractFunction(APP,name)),
  ].join('\n');
  const {partialViewRows,partialViewUniqueSourceRows,cpIasValueGroups,cellPlainText,preparedColFilterPasses} = new Function(
    'BLBusinessRules', block + '; return {partialViewRows,partialViewUniqueSourceRows,cpIasValueGroups,cellPlainText,preparedColFilterPasses};')(require('../public/business-rules'));
  const source = {
    _id: 'demo', __CPX_port: 'Mersin', __CPX_count: 15, __CPX_asas: 'A',
    _logisticSegments: [
      {kind:'production',status:'Üretimde',quantity:20,priority:1},
      ...['Mersin','İzmir',' Mersin ',''].map((port,i)=>({
        kind:'partial',status:'Yolda',priority:2,quantity:(i+1)*10,
        iasExtra:{__CPX_port:port,__CPX_count:i},
      })),
    ],
  };
  assert.deepEqual(cpIasValueGroups(source,'__CPX_port'), [
    {value:'Mersin',quantity:40},{value:'İzmir',quantity:20},
  ]);
  assert.deepEqual(cpIasValueGroups(source,'__CPX_asas'), []);
  const col = {k:'__CPX_port',modelCustom:true,role:'antrepo',dataType:'text'};
  const filter = {kind:'value',col,set:new Set(['İzmir'])};
  assert.equal(cellPlainText(col,source),'Mersin 40 | İzmir 20');
  assert.equal(cellPlainText({...col,k:'__CPX_count',dataType:'integer'},source),'15');
  assert.equal(preparedColFilterPasses(filter,col.k,source),true);
  const rows = partialViewRows('cp',[source]);
  assert.deepEqual(rows.filter(r=>preparedColFilterPasses(filter,col.k,r)).map(r=>r._partialViewStatusQuantity),[20]);
  assert.deepEqual(rows.map(r=>[r._partialViewStatusQuantity,String(r.__CPX_port??'').trim(),r.__CPX_count]), [
    [20,'',null],[10,'Mersin',0],[20,'İzmir',1],[30,'Mersin',2],[40,'',3],
  ]);
  assert.ok(rows.every(r=>r.__CPX_asas==='A'));
  assert.equal(partialViewUniqueSourceRows(rows).length,1);
  assert.equal(source.__CPX_port,'Mersin');
  assert.equal(source.__CPX_count,15);
});
