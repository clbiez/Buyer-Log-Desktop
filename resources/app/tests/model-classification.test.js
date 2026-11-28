'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const core = require('../public/model-classification-core');
const runner = require('../public/model-classification-runner');
const store = require('../server/lib/model-class-store');
const fabric = require('../server/lib/plm-fabric-info');
const prompt = require('../server/lib/lcwai/lcwai-prompt');

const BRUSHED = '900101-Three Thread Brushed,260 gsm,65% Cotton 35% Polyester';
const UNBRUSHED = '900102-Knitted,Three Thread Unbrushed,260 gsm,65% Cotton 35% Polyester';
const crewAi = { fam: 'top', neck: 'crew', clo: 'none', slv: 'set_in', sll: 'long', cuf: 'rib', hem: 'rib', con: 'plain', fit: 'regular', det: '', r: 'Bisiklet yaka' }; // i18n-ignore
const front = { placements: [{ placement: 'front_body', printType: 'Pigment' }] };
const rec = (over = {}) => core.buildRecord({ id: 'A', input: { productType: 'Sweat', fabricText: BRUSHED }, ai: crewAi, parsedFabric: store.parsedFabric(BRUSHED), bomEntry: front, ...over });

test('ürün ailesi ürün tanımından kuralla bulunur; en uzun ifade önce', () => {
  assert.equal(core.familyFromProduct('Sweat'), 'top');
  assert.equal(core.familyFromProduct('ESOFMAN ALTI'), 'bottom'); // i18n-ignore
  assert.equal(core.familyFromProduct('Eşofman Takımı'), 'set'); // i18n-ignore
  assert.equal(core.familyFromProduct('Kapüşonlu Sweatshirt'), 'top'); // i18n-ignore
  assert.equal(core.familyFromProduct('Aksesuar'), ''); // i18n-ignore
});

test('AI değerleri yalnız sözlükten; uydurma kod "?" olur ve not düşülür', () => {
  const n = core.normalizeAi({ neck: 'mandarin', slv: 'raglan', det: 'kangaroo_pocket+laser_cut+drawcord' }, { family: 'top' });
  assert.equal(n.values.neckline, '?');
  assert.equal(n.values.sleeveType, 'raglan');
  assert.deepEqual(n.values.details, ['drawcord', 'kangaroo_pocket']);
  assert.ok(n.notes.includes('invalid:neck:mandarin'));
  assert.ok(n.notes.includes('invalid:det:laser_cut'));
  // Aileye uymayan özellik (üst giyimde paça) hiç tutulmaz.
  assert.equal('legShape' in core.normalizeAi({ leg: 'wide' }, { family: 'top' }).values, false);
});

test('kumaş tipi, gramaj ve karışım kuraldan; AI kumaş tipi yalnız kural bilmiyorsa ve işaretli', () => {
  const r = rec({ ai: { ...crewAi, fab: 'SINGLE_JERSEY' } });
  assert.deepEqual([r.fabric.type, r.fabric.typeSource, r.fabric.brushing, r.fabric.gsm, r.fabric.compositionKey], ['THREE_THREAD', 'rule', 'BRUSHED', 260, 'COTTON:65|POLYESTER:35']);
  const unknownText = 'Kumaş: özel örgü 240 gsm'; // i18n-ignore
  const r2 = rec({ input: { productType: 'Sweat', fabricText: unknownText }, parsedFabric: store.parsedFabric(unknownText), ai: { ...crewAi, fab: 'RIB' } });
  assert.deepEqual([r2.fabric.type, r2.fabric.typeSource, r2.fabric.gsm], ['RIB', 'ai', 240]);
  assert.match(core.summary(r2, 'tr'), /Ribana\*/);
});

test('sınıf anahtarı: şardon ve baskı yeri ayırır; aynı model aynı sınıfa düşer', () => {
  const a = rec(), b = rec({ id: 'B' });
  assert.equal(a.classId, b.classId);
  const unbrushed = rec({ input: { productType: 'Sweat', fabricText: UNBRUSHED }, parsedFabric: store.parsedFabric(UNBRUSHED) });
  assert.notEqual(unbrushed.classId, a.classId);
  const backToo = rec({ bomEntry: { placements: [{ placement: 'front_body', printType: 'Pigment' }, { placement: 'back_body', printType: 'Pigment' }, { placement: 'both_sleeves', printType: 'Pigment' }] } });
  assert.notEqual(backToo.classId, a.classId);
  const hood = rec({ ai: { ...crewAi, neck: 'hood', det: 'kangaroo_pocket' } });
  assert.notEqual(hood.classId, a.classId);
  assert.equal(a.status, 'complete');
  assert.equal(core.summary(a, 'en'), 'Sweat · Crew neck · Long sleeve · 3-thread brushed 260 gsm · 65% CO 35% PES · Front Pigment');
});

test('çapraz kontrol: BOM kapüşon baskısıyla çelişen yaka okuması sınıfa girmez', () => {
  const r = rec({ bomEntry: { placements: [{ placement: 'front_body' }, { placement: 'hood' }] } });
  assert.deepEqual(r.conflicts.map(c => [c.attr, c.ai, c.rule]), [['neckline', 'crew', 'bom-hood-print']]);
  assert.equal(r.values.neckline, '?');
  assert.equal(r.status, 'partial');
});

test('görsel makbuzu: her paftanın kodu birebir dönmeli', () => {
  const sheets = [{ name: 's1.jpg', code: 'K7PX' }, { name: 's2.jpg', code: 'AC34' }];
  assert.equal(core.verifyReceipt(sheets, ['s1.jpg=K7PX', 's2.jpg=ac34']).ok, true);
  assert.deepEqual(core.verifyReceipt(sheets, ['s1.jpg=K7PX']).failed, ['s2.jpg']);
  assert.deepEqual(core.verifyReceipt(sheets, ['s1.jpg=K7PY', 's2.jpg=AC34']).failed, ['s1.jpg']);
  const code = core.sheetCode(() => 0.5);
  assert.match(code, /^[ACDEFHJKLMNPRTUVWXY3479]{4}$/);
});

function tempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buyerlog-model-class-'));
  return store.createStore(path.join(dir, 'model-classes.json'));
}
const items = [
  { id: 'P1', plmId: 'P1', key: 'M1', input: { productType: 'Sweat', fabricText: BRUSHED, imageRef: 'img-1', hasImage: true } },
  { id: 'P2', plmId: 'P2', key: 'M2', input: { productType: 'Sweat', fabricText: UNBRUSHED, imageRef: 'img-2', hasImage: true } },
];
const line = (k, extra = '') => `k=${k}|fam=top|neck=crew|clo=none|slv=set_in|sll=long|con=plain|det=${extra}|r=ok`;

test('depo: görsel makbuzu tutmazsa hiçbir sonuç kaydedilmez ve sayaç artar', () => {
  const s = tempStore();
  assert.throws(() => store.acceptAnswer(s, { items, sheets: [{ name: 's1.jpg', code: 'K7PX' }], answer: { sheetCodes: ['s1.jpg=XXXX'], assignments: [line('M1'), line('M2')] } }), err => err.code === 'VISION_NOT_CONFIRMED' && err.statusCode === 422);
  const payload = s.publicPayload(() => null);
  assert.equal(payload.count, 0);
  assert.equal(payload.stats.visionFailures, 1);
});

test('depo: doğrulanan cevap kaydedilir, eksik anahtar döner; BOM sonradan değişince AI’a sorulmadan güncellenir', () => {
  const s = tempStore();
  const out = store.acceptAnswer(s, { items, sheets: [{ name: 's1.jpg', code: 'K7PX' }], answer: { sheetCodes: ['s1.jpg=K7PX'], assignments: [line('M1', 'kangaroo_pocket')] }, model: 'GPT-6 Sol' }, { bomEntryFor: () => front });
  assert.deepEqual(out.saved, ['P1']);
  assert.deepEqual(out.missing, ['M2']);
  assert.deepEqual(out.records.P1.values.details, ['kangaroo_pocket']);
  const before = s.publicPayload(() => front).models.P1;
  const after = s.publicPayload(() => ({ placements: [{ placement: 'front_body' }, { placement: 'back_body' }] })).models.P1;
  assert.deepEqual(after.print.places, ['front_body', 'back_body']);
  assert.notEqual(after.classId, before.classId);
  assert.equal(after.fp, core.fingerprint(items[0].input));
});

function fakeDeps(over = {}) {
  const calls = { ask: [], post: [], uploads: 0, sleeps: [] };
  const models = Array.from({ length: over.count || 20 }, (_, i) => ({
    id: 'P' + i, plmId: 'P' + i, imageSrc: i % 10 === 9 ? '' : 'img' + i,
    input: { productType: 'Sweat', fabricText: BRUSHED, imageRef: 'img' + i, modelName: 'M' + i },
    fields: [{ label: 'Model', value: 'M' + i }],
  }));
  let n = 0;
  const deps = {
    listModels: async () => models,
    fetchStored: async () => over.stored || {},
    fingerprint: core.fingerprint,
    sheetCode: () => 'K' + String(++n).padStart(3, '0').replace(/0/g, 'A'),
    drawSheets: async (list, { perSheet, codeOf }) => {
      const out = [];
      for (let i = 0; i < list.length; i += perSheet) { const part = list.slice(i, i + perSheet); out.push({ name: `s${out.length + 1}.jpg`, blob: {}, ids: part.map(x => x.id), code: codeOf() }); }
      return out;
    },
    upload: async (_b, name) => { calls.uploads++; return { fileId: name, contentType: 'image/jpeg' }; },
    ask: async payload => { calls.ask.push(payload); return over.ask ? over.ask(payload, calls) : { data: { sheetCodes: [], assignments: payload.context.models.map(m => line(m.k)) }, model: { label: 'GPT-6 Sol' } }; },
    post: async payload => { calls.post.push(payload); if (over.post) return over.post(payload, calls); return { saved: payload.items.map(x => x.id), missing: [] }; },
    sleep: async ms => { calls.sleeps.push(ms); },
  };
  return { deps, calls, models };
}

test('çalıştırıcı: yalnız değişen/yeni modeller; görselliler paftalı paketlerde, görselsizler ayrı', async () => {
  const { deps, calls, models } = fakeDeps();
  const stored = { P0: { fp: core.fingerprint(models[0].input) }, P1: { fp: 'old' } };
  const status = await runner.run({ ...deps, fetchStored: async () => stored }, { modelsPerSheet: 9, sheetsPerRequest: 1 });
  assert.equal(status.total, 19);
  assert.equal(status.done, 19);
  assert.equal(status.state, 'done');
  const sent = calls.post.flatMap(p => p.items.map(x => x.id));
  assert.ok(!sent.includes('P0'));
  // 17 görselli (P1–P18 içinden P9 hariç) → 2 paket; görselsiz P9, P19 → paftasız tek paket.
  assert.deepEqual(calls.post.map(p => p.sheets.length), [1, 1, 0]);
  assert.equal(calls.post[2].items.every(x => x.input.hasImage === false), true);
  assert.equal(calls.uploads, 2);
});

test('çalıştırıcı: görsel iki kez doğrulanamazsa durur; kaydedilmiş gibi saymaz', async () => {
  const { deps, calls } = fakeDeps({ post: () => { throw Object.assign(new Error('x'), { code: 'VISION_NOT_CONFIRMED' }); } });
  const status = await runner.run(deps);
  assert.equal(status.state, 'stopped');
  assert.equal(status.stopCode, 'VISION_NOT_CONFIRMED');
  assert.equal(status.done, 0);
  assert.equal(calls.post.length, 2);
});

test('çalıştırıcı: meşgulde bekler, sığmayanı böler, eksik kalanı bir kez yeniden sorar, kotada durur', async () => {
  let busy = 1;
  const a = fakeDeps({ count: 9, ask: (p) => {
    if (busy-- > 0) throw Object.assign(new Error('busy'), { code: 'LCWAI_BUSY' });
    if (p.context.models.length > 4) throw Object.assign(new Error('big'), { code: 'LCWAI_CONTEXT_TOO_LARGE' });
    return { data: { sheetCodes: [], assignments: p.context.models.slice(1).map(m => line(m.k)) } };
  }, post: (p) => ({ saved: p.items.slice(1).map(x => x.id), missing: p.items.length > 1 ? [p.items[0].key] : [] }) });
  const status = await runner.run(a.deps, { busyWaitMs: 7 });
  assert.deepEqual(a.calls.sleeps, [7]);
  assert.ok(a.calls.post.length >= 3 && a.calls.post.every(p => p.items.length <= 4), 'sığmayan paket bölünerek gönderildi');
  assert.equal(status.state, 'done');
  const quota = fakeDeps({ ask: () => { throw Object.assign(new Error('q'), { code: 'LCWAI_QUOTA_EXCEEDED' }); } });
  const q = await runner.run(quota.deps);
  assert.deepEqual([q.state, q.stopCode, q.remaining], ['stopped', 'LCWAI_QUOTA_EXCEEDED', 20]);
  assert.equal(quota.calls.ask.length, 1);
});

test('LCW AI istemi: sözlük, görsel makbuzu talimatı ve kesintisiz sözleşme', () => {
  const r = prompt.buildPrompt({ source: 'model-classification', task: 'Classify', context: { models: [{ k: 'M1', image: 's1.jpg', fields: ['Model: X'] }] }, lang: 'en' });
  assert.equal(r.contract, 'model-classification');
  assert.equal(r.truncated, false);
  assert.match(r.prompt, /MODEL VOCABULARY/);
  assert.match(r.prompt, /kangaroo_pocket/);
  assert.match(r.prompt, /4-character code printed in the top band/);
  assert.doesNotMatch(r.prompt, /\[object Object\]/);
  const ok = prompt.parseStructured(JSON.stringify({ sheetCodes: ['s1.jpg=K7PX'], assignments: [line('M1')] }), 'model-classification');
  assert.equal(ok.ok, true);
  // Makbuzsuz cevap: biçim denetimi geçse de sunucu paftalı paketi kabul etmez.
  const noReceipt = prompt.parseStructured(JSON.stringify({ assignments: [line('M1')] }), 'model-classification');
  assert.throws(() => store.acceptAnswer(tempStore(), { items: items.slice(0, 1), sheets: [{ name: 's1.jpg', code: 'K7PX' }], answer: noReceipt.data }), err => err.code === 'VISION_NOT_CONFIRMED');
});

test('API: sonuç uçları Koleksiyon yetkisiyle korunur ve görsel doğrulanamazsa 422 döner', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'model-class-routes.js'), 'utf8');
  assert.match(src, /requireAnyArea\('koleksiyon'\)/);
  assert.match(src, /VISION_NOT_CONFIRMED[^\n]*status\(422\)/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'server', 'server.js'), 'utf8'), /require\('\.\/routes\/model-class-routes'\)\(app, \{\n  apiError/);
});

test('çalıştırıcı: görseli olup paftaya çizilemeyen model metinden sınıflanmaz, atlanır', async () => {
  const { deps, calls } = fakeDeps({ count: 4 });
  const draw = deps.drawSheets;
  deps.drawSheets = async (list, opts) => draw(list.filter(x => x.id !== 'P1'), opts);
  const status = await runner.run(deps);
  const sent = calls.post.flatMap(p => p.items.map(x => x.id));
  assert.ok(!sent.includes('P1'));
  assert.deepEqual([status.done, status.imageFailed], [3, 1]);
});

test('Koleksiyon bağlantısı: Model Sınıfı salt okunur sentetik sütun, LFL kalıbıyla çizilir ve dışa aktarılır', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'app-main.js'), 'utf8');
  assert.match(app, /__modelClass__:\{kind:'modelClass',label:'Model Class',tr:'Model Sınıfı',en:'Model Class',group:'Model Detayları'\}/);
  assert.match(app, /'fabric','__modelClass__','assortment'/);
  for (const rx of [
    /if\(col\.kind==='modelClass'\)return window\.BLModelClassUI\?\.text\(row\)/,
    /d\.kind==='modelClass'\)\)void window\.BLModelClassUI\?\.ensure\(\)/,
    /if\(d\.kind==='modelClass'\)\{html\+=window\.BLModelClassUI\?\.cell\(r,rc\)/,
    /d\.kind==='seasonImpact'\|\|d\.kind==='modelClass'\)return \{key,label:d\.label,type:'text',access:'derived',editable:false/,
    /if\(d\.kind==='modelClass'\)\{cell\.value=window\.BLModelClassUI\?\.text\(r\)/,
  ]) assert.match(app, rx);
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const order = ['model-classification-core.js', 'model-classification-runner.js', 'model-classification-ui.js'].map(f => html.indexOf(f));
  assert.ok(order.every(i => i > 0) && order[0] < order[1] && order[1] < order[2]);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'public', 'collection-model-groups.js'), 'utf8'), /'__modelClass__'/);
});

test('otonom köprü: yalnız LCW AI zaten bağlıyken ve Koleksiyon açıkken çalışır; giriş açmaz, pafta 10 MB altında', () => {
  const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'model-classification-ui.js'), 'utf8');
  // Otomatik yol LCW AI'a sessiz (pencere açmayan) bağlanmayı dener; giriş akışını yalnız elle başlatma açar.
  assert.match(ui, /const st = await ai\.getStatus\(\); return Boolean\(st && st\.connected\)/);
  const auto = ui.slice(ui.indexOf('async function runAuto('), ui.indexOf('async function runManual('));
  assert.ok(auto.length > 0);
  assert.doesNotMatch(auto, /\.connect\(|showToast|confirm\(/);
  assert.match(ui, /activeTab !== 'koleksiyon'/);
  assert.match(ui, /maxBytes: 9\.5 \* 1024 \* 1024/);
  assert.match(ui, /CHECK CODE: \$\{code\}/);
  assert.match(ui, /code: data\.code \|\| 'HTTP_' \+ res\.status/);
});

test('Model Sınıfı sütunu filtrelenebilir: dilden bağımsız sınıf kodu değeri, kod + özet etiketi', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'app-main.js'), 'utf8');
  assert.match(app, /const KOL_MODEL_CLASS_FILTER_KEY = '__modelClass__';/);
  assert.match(app, /if\(key===KOL_MODEL_CLASS_FILTER_KEY\)return window\.BLModelClassUI\?\.filterValue\(row\)\|\|'';/);
  assert.match(app, /if\(key===KOL_MODEL_CLASS_FILTER_KEY\) return \{k:key,label:kolSyntheticColLabel\(key\)\};/);
  assert.match(app, /d\.kind==='modelClass'\)\{\n\s*const key=KOL_MODEL_CLASS_FILTER_KEY[\s\S]{0,900}kolSyntheticFilterBtn/);
  assert.match(app, /key===KOL_MODEL_CLASS_FILTER_KEY\?\(window\.BLModelClassUI\?\.filterLabel\(raw\)\|\|raw\)/);
  // Çalışma zamanı: değer sınıf kodu, etiket aktif dilde kod + özet.
  const records = { models: { 2100106: core.buildRecord({ id: '2100106', input: { productType: 'Sweat', fabricText: BRUSHED }, ai: crewAi, parsedFabric: store.parsedFabric(BRUSHED), bomEntry: front }) } };
  const win = { appLang: 'tr', setTimeout: () => 0, BLModelClassCore: core, BLModelClassRunner: runner, document: { body: { dataset: { activeTab: 'koleksiyon' } }, documentElement: { lang: 'tr' } } };
  const vm = require('node:vm');
  const ctx = vm.createContext({ window: win, globalThis: win, document: win.document, setTimeout: () => 0, fetch: async () => ({ ok: true, json: async () => records }), appLang: 'tr' });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'model-classification-ui.js'), 'utf8'), ctx);
  return win.BLModelClassUI.ensure().then(() => {
    const id = records.models['2100106'].classId;
    assert.equal(win.BLModelClassUI.filterValue({ plmId: '2100106' }), id);
    assert.equal(win.BLModelClassUI.filterValue({ plmId: '999' }), '');
    assert.equal(win.BLModelClassUI.filterLabel(id), `${id} · Sweat · Bisiklet yaka · Uzun kol · 3 İplik Şardonlu 260 gsm · 65% CO 35% PES · Ön Pigment`);
  });
});

test('veri gelince tablo yeniden çizilmez, yalnız sınıf hücreleri yerinde güncellenir; sınıf filtresi açıksa tam çizim', async () => {
  const vm = require('node:vm');
  const records = { revision: 7, models: { 2100106: core.buildRecord({ id: '2100106', input: { productType: 'Sweat', fabricText: BRUSHED }, ai: crewAi, parsedFabric: store.parsedFabric(BRUSHED), bomEntry: front }) } };
  const load = (filters) => {
    const text = data => ({ nodeType: 3, data });
    const nodes = [{ nodeType: 1, firstChild: text('—') }, text('\u200b'), { nodeType: 1 }, text('\u200b')];
    const tds = [{ attrs: { 'data-mc': '2100106' }, getAttribute(k) { return this.attrs[k]; }, title: '', firstElementChild: { childNodes: nodes }, set outerHTML(v) { throw new Error('yapı değişmemeli'); } }];
    const calls = { render: 0, urls: [] };
    const doc = { body: { dataset: { activeTab: 'koleksiyon' } }, documentElement: { lang: 'tr' }, querySelectorAll: () => tds };
    const win = { setTimeout: () => 0, BLModelClassCore: core, BLModelClassRunner: runner, document: doc };
    const ctx = vm.createContext({ window: win, globalThis: win, document: doc, appLang: 'tr', kolColFilters: filters, kolSort: { key: null }, renderKol: () => { calls.render++; },
      fetch: async url => { calls.urls.push(url); return { ok: true, json: async () => (url.includes('since=7') ? { unchanged: true, revision: 7 } : records) }; } });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'model-classification-ui.js'), 'utf8'), ctx);
    return { ui: win.BLModelClassUI, tds, calls };
  };
  const nodesOf = x => x.tds[0].firstElementChild.childNodes;
  const a = load({});
  await a.ui.ensure();
  assert.equal(a.calls.render, 0, 'tam tablo çizimi yapılmadı');
  // Yalnız metin düğümü içerikleri ve title değişir; öğe eklenmez/çıkarılmaz (stil hesabı tetiklenmez).
  assert.deepEqual([nodesOf(a)[0].firstChild.data, nodesOf(a)[1].data, nodesOf(a)[3].data], [records.models['2100106'].classId, 'Sweat · Bisiklet yaka · Uzun kol', '3 İplik Şardonlu 260 gsm · 65% CO 35% PES · Ön Pigment']);
  assert.match(a.tds[0].title, /Bisiklet yaka/);
  const b = load({ __modelClass__: new Set(['x']) });
  await b.ui.ensure();
  assert.equal(b.calls.render, 1, 'sınıf filtresi açıkken satır kümesi değişebilir: tam çizim');
  const src = fs.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'model-class-routes.js'), 'utf8');
  assert.match(src, /since === store\.revision\(\)\) return res\.set\('Cache-Control', 'no-store'\)\.json\(\{ unchanged: true, revision: since \}\)/);
});

test('elle başlatma: başlıkta ▶ düğmesi ve ilerleme; LCW AI bağlı değilse giriş akışı açılır, sonra çalışır', async () => {
  const vm = require('node:vm');
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'app-main.js'), 'utf8');
  assert.match(app, /window\.BLModelClassUI\?\.headerExtras\?\.\(\)\|\|''/);
  const calls = { connect: 0, run: 0, status: 0, toasts: [] };
  let connected = false;
  const doc = { body: { dataset: { activeTab: 'koleksiyon' } }, documentElement: { lang: 'tr' }, querySelectorAll: () => [], querySelector: () => null, addEventListener: () => {} };
  const win = {
    setTimeout: () => 0, document: doc, BLModelClassCore: core, showToast: (m) => calls.toasts.push(m),
    BLModelClassRunner: { run: async () => { calls.run++; return { state: 'done', done: 0, total: 0 }; } },
    BuyerLogAI: { ask() {}, uploadFile() {}, getStatus: async () => { calls.status++; return { connected }; }, connect: async () => { calls.connect++; connected = true; return { connected: true }; } },
  };
  const ctx = vm.createContext({ window: win, globalThis: win, document: doc, appLang: 'tr', AbortController, kolColFilters: {}, kolSort: { key: null }, renderKol() {}, fetch: async () => ({ ok: true, json: async () => ({ models: {}, revision: 1 }) }) });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'model-classification-ui.js'), 'utf8'), ctx);
  const ui = win.BLModelClassUI;
  assert.match(ui.headerExtras(), /data-mc-run/);
  assert.match(ui.headerExtras(), /Şimdi sınıflandır/);
  await ui.runManual();
  assert.equal(calls.connect, 1, 'bağlı değilken giriş akışı açıldı');
  assert.equal(calls.run, 1, 'girişten sonra sınıflandırma başladı');
  // Otomatik yol: bağlı değilse giriş açmaz, çalışmaz.
  connected = false; calls.connect = 0; calls.run = 0;
  await ui.runNow();
  assert.deepEqual([calls.connect, calls.run], [0, 0]);
  // Başarısız bağlantıdan sonra otomatik yol hemen yeniden denemez (her tablo çiziminde değil).
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'model-classification-ui.js'), 'utf8');
  assert.match(src, /if \(!\(await aiReady\(\)\)\) \{ S\.lastAutoAt = Date\.now\(\) - RECHECK_MS \+ RETRY_MS; return null; \}/);
  assert.match(src, /RETRY_MS = 10 \* 60 \* 1000/);
});

test('her LCW AI isteğinde en çok TEK pafta: ayrı yüklenen paftalar farklı oturuma düşer ve LCW AI onları yok sayar', async () => {
  // lcwai-client.fileIdFields: sessionId yalnız tüm ekler aynı oturumdaysa gönderilir; her yükleme ayrı
  // oturum açar. Gerçek kullanımda 2 paftalı istek "contact sheets were not available" ile döndü.
  assert.equal(runner.DEFAULTS.sheetsPerRequest, 1);
  const { deps, calls } = fakeDeps({ count: 40 });
  await runner.run(deps);
  assert.ok(calls.ask.length >= 4);
  assert.ok(calls.ask.every(p => p.attachments.length <= 1), 'istek başına en çok bir ek');
  assert.ok(calls.ask.every(p => p.context.models.length <= runner.DEFAULTS.modelsPerSheet));
});
