'use strict';

/* 2026-12-15 · "Eksik adet olarak işaretle" tıklandığında hiçbir şey değişmiyor gibi görünüyordu.
   Kayıt ve sunucu yenilemesi doğruydu (demo ölçümü), ama:
   1) yeniden yükleme açık lojistik detayını kapatıyordu (state.cpLogisticExpanded.clear()): düğmenin
      "Geri al"a döndüğü ve işaret notu görünmüyor, ana STATUS hücresi aynı kalıyordu;
   2) kayıt + CP/Siparişler yenilemesi boyunca düğme geri bildirim vermiyor, yeniden basılabiliyordu;
   3) zorunlu yenileme, yazımdan önce başlamış bir okumayı yeniden kullanabiliyordu (eski veri).
   Bu dosya üç davranışı da canlı (vm) çalıştırarak sabitler. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const APP = fs.readFileSync(path.join(__dirname, '..', 'public', 'app-main.js'), 'utf8');

function extractFunction(source, name) {
  let start = source.indexOf(`async function ${name}(`);
  if (start < 0) start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `Missing function ${name}`);
  const open = source.indexOf('{', source.indexOf(')', start));
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') { depth -= 1; if (depth === 0) return source.slice(start, i + 1); }
  }
  throw new Error(`Unclosed function ${name}`);
}

const turknorm = value => String(value == null ? '' : value).trim().toUpperCase();
const row = (id, code, model, ccode, extra = {}) => ({ _id: id, 'Order Code': code, 'Model Name': model, 'C.Code': ccode, ...extra });

function context(extra = {}) {
  const ctx = {
    turknorm, escapeHtml: value => String(value), toNum: Number, fmtInt: String, appLang: 'tr',
    window: { SERVER_BACKED: true }, Map, Set, Promise, Boolean, Number, String, Array, Object, JSON,
    state: { cpLogisticExpanded: new Set(), ordersLogisticExpanded: new Set(), overrides: {} },
    ...extra,
  };
  vm.createContext(ctx);
  vm.runInContext(['lineKeyOfRow', 'cpLogisticExpandedSet', 'carryLogisticExpanded'].map(name => extractFunction(APP, name)).join('\n'), ctx);
  return ctx;
}

test('yeniden yükleme açık lojistik detayını satır anahtarıyla yeni satır kimliğine taşır', () => {
  const ctx = context();
  const before = [row(0, '3300123', 'MINECR', 'EQ'), row(1, '3300124', 'SONIC', 'AB'), row(2, '3300125', 'BARBIE', 'CD')];
  ctx.state.cpLogisticExpanded.add(1);
  // Durum değişince sıralama (ve _id = sıra) değişir.
  const after = [row(0, '3300124', 'SONIC', 'AB'), row(1, '3300125', 'BARBIE', 'CD'), row(2, '3300123', 'MINECR', 'EQ')];
  ctx.carryLogisticExpanded('cp', before, after);
  assert.deepEqual([...ctx.state.cpLogisticExpanded], [0]);
  // Satır yeni veride yoksa küme boşalır; Siparişler kendi kümesini kullanır.
  ctx.carryLogisticExpanded('cp', after, [row(0, '3300999', 'X', 'Y')]);
  assert.equal(ctx.state.cpLogisticExpanded.size, 0);
  ctx.state.ordersLogisticExpanded.add(2);
  ctx.carryLogisticExpanded('orders', after, before);
  assert.deepEqual([...ctx.state.ordersLogisticExpanded], [0]);
});

test('CP ve Siparişler yeniden yükleme noktalarında açık detay artık temizlenmez, taşınır', () => {
  assert.doesNotMatch(APP, /state\.cpLogisticExpanded\.clear\(\)/);
  assert.doesNotMatch(APP, /state\.ordersLogisticExpanded\.clear\(\)/);
  for (const name of ['ensureCpLoaded', 'ensureOrdersLoaded']) assert.match(extractFunction(APP, name), /carryLogisticExpanded\('(?:cp|orders)',previous(?:Cp|Order)Rows,rows\)/);
});

function shortageContext(extra = {}) {
  const ctx = context(extra);
  vm.runInContext('const cpShortagePending=new Map();\n' + ['cpShortageActionHtml', 'cpShortageBusyHtml', 'cpSetShortageMark'].map(name => extractFunction(APP, name)).join('\n'), ctx);
  return ctx;
}
const partial = { kind: 'partial', synthetic: false };

test('kayıt sürerken düğme meşgul ve basılamaz; yenilenen veri hedefi gösterince "Geri al" çizilir', () => {
  const ctx = shortageContext();
  const r = row(4, '3300123', 'MINECR', 'EQ');
  const production = { kind: 'production', quantity: 120 };
  assert.match(ctx.cpShortageActionHtml(r, production, [partial, production]), /data-shortage-action="mark"/);
  vm.runInContext("cpShortagePending.set('3300123|MINECR|EQ',true)", ctx);
  const busy = ctx.cpShortageActionHtml(r, production, [partial, production]);
  assert.match(busy, /disabled aria-busy="true"/);
  assert.match(busy, /Kaydediliyor…/);
  assert.doesNotMatch(busy, /data-shortage-action/);
  ctx.appLang = 'en';
  assert.match(ctx.cpShortageActionHtml(r, production, [partial, production]), /Saving…/);
  // Sunucu işareti yansıttı (yenileme sırasında çizim): hedefe ulaşıldı, normal geri alma düğmesi.
  const marked = { kind: 'shortage', userShortage: true, quantity: 120 };
  assert.match(ctx.cpShortageActionHtml(r, marked, [partial, marked]), /data-shortage-action="unmark"/);
});

test('ikinci tıklama yeni onay açmaz; kayıt düşerse meşgul düğme kalmaz', async () => {
  let confirms = 0, rerenders = 0, release;
  const busyNodes = [];
  const ctx = shortageContext({
    confirm: () => { confirms += 1; return true; },
    showToast: () => {},
    lineIdentity: r => ({ model: r['Model Name'], ccode: r['C.Code'] }),
    enqueueOverrideMutation: () => new Promise((_, reject) => { release = () => reject(new Error('offline')); }),
    cpReloadAfterLogisticWrite: async () => { throw new Error('reload must not run after a failed save'); },
    cpRerenderLogisticTables: () => { rerenders += 1; busyNodes.length = 0; },
    cpShortageShowBusy: () => { busyNodes.push(1); },
    document: { querySelector: () => (busyNodes.length ? {} : null) },
  });
  const r = row(4, '3300123', 'MINECR', 'EQ');
  const first = ctx.cpSetShortageMark(r, true, 120, {});
  await ctx.cpSetShortageMark(r, true, 120, {});
  assert.equal(confirms, 1, 'kayıt sürerken ikinci onay açılmaz');
  release();
  await first;
  assert.equal(rerenders, 1, 'başarısız kayıttan sonra satır yeniden çizilir');
  assert.equal(vm.runInContext('cpShortagePending.size', ctx), 0);
});

test('zorunlu yenileme yazımdan önce başlamış okumayı yeniden kullanmaz: biter, sonra yeniden okunur', async () => {
  const calls = [];
  let finishOld;
  const ctx = {
    state: { orders: { rows: [] } },
    cpLoadPromise: new Promise(resolve => { finishOld = () => { calls.push('old-done'); resolve(true); }; }),
    ordersLoadPromise: null,
    ensureCpLoaded: async options => { calls.push(['cp', options]); return true; },
    ensureOrdersLoaded: async options => { calls.push(['orders', options]); return true; },
  };
  vm.createContext(ctx);
  vm.runInContext(extractFunction(APP, 'cpReloadAfterLogisticWrite'), ctx);
  const pending = ctx.cpReloadAfterLogisticWrite();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [], 'eski okuma bitmeden yeni okuma başlamaz');
  finishOld();
  await pending;
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), ['old-done', ['cp', { force: true }], ['orders', { force: true }]]);
});

test('tıklama işleyicisi meşgul düğmeyi yok sayar ve düğmeyi kayda geçirir', () => {
  assert.match(extractFunction(APP, 'bindCpLogisticToggle'), /if\(cpShortageClick\(e,el,tableKey\)\)return;/);
  const handler = extractFunction(APP, 'cpShortageClick');
  assert.match(handler, /if\(shortage\.disabled\)return true;/);
  assert.match(handler, /cpSetShortageMark\(row,shortage\.dataset\.shortageAction==='mark',Number\(shortage\.dataset\.qty\)\|\|0,shortage\)/);
});
