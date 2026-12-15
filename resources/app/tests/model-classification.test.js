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
  // Kol tipi (reglan/düşük omuz) sınıflandırılmaz: karışıklık yaratıyordu.
  assert.equal('sleeveType' in n.values, false);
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
  // Kategori adı, varsayılan uzun kol ve baskı tekniği özete yazılmaz; baskı yeri kaba gruptur.
  assert.equal(core.summary(a, 'en'), 'Crew neck · 3-thread brushed 260 gsm · 65% CO 35% PES · Front');
  assert.equal(a.classId, 'CRW-3TB260-C65P35-F');
  assert.equal(backToo.classId, 'CRW-3TB260-C65P35-FBS');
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
  assert.deepEqual(after.print.places, ['front', 'back']);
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
  const status = await runner.run(deps, { concurrency: 1 });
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
  const status = await runner.run(a.deps, { busyWaitMs: 7, concurrency: 1 });
  assert.deepEqual(a.calls.sleeps, [7]);
  assert.ok(a.calls.post.length >= 3 && a.calls.post.every(p => p.items.length <= 4), 'sığmayan paket bölünerek gönderildi');
  assert.equal(status.state, 'done');
  const quota = fakeDeps({ ask: () => { throw Object.assign(new Error('q'), { code: 'LCWAI_QUOTA_EXCEEDED' }); } });
  const q = await runner.run(quota.deps, { concurrency: 1 });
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
  // 2026-12-15: filtre değeri sütun başına çözülen okuyucudan (kolFilterValueReader), gösterim kolFilterDisplayValue'dan.
  assert.match(app, /if\(key===KOL_MODEL_CLASS_FILTER_KEY\)return row=>window\.BLModelClassUI\?\.filterValue\(row\)\|\|'';/);
  assert.match(app, /if\(key===KOL_MODEL_CLASS_FILTER_KEY\) return \{k:key,label:kolSyntheticColLabel\(key\)\};/);
  assert.match(app, /d\.kind==='modelClass'\)\{\n\s*const key=KOL_MODEL_CLASS_FILTER_KEY[\s\S]{0,900}kolSyntheticFilterBtn/);
  assert.match(app, /if\(key===KOL_MODEL_CLASS_FILTER_KEY\)return window\.BLModelClassUI\?\.filterLabel\(raw\)\|\|value;/);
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
    // Etikette görünen kısa kod (karışım kartta yazdığı için kodda yok); değer ayırt edici tam kod.
    assert.equal(win.BLModelClassUI.filterLabel(id), 'CRW-3TB260-F · Bisiklet yaka · 3 İplik Şardonlu 260 gsm · 65% CO 35% PES · Ön');
  });
});

test('veri gelince tablo yeniden çizilmez, yalnız içeriği değişen sınıf hücreleri yerinde güncellenir; sınıf filtresi açıksa tam çizim', async () => {
  const vm = require('node:vm');
  const records = { revision: 7, models: { 2100106: core.buildRecord({ id: '2100106', input: { productType: 'Sweat', fabricText: BRUSHED }, ai: crewAi, parsedFabric: store.parsedFabric(BRUSHED), bomEntry: front }) } };
  const load = (filters) => {
    const box = { classList: { contains: k => k === 'kolMcBox' }, innerHTML: '<div class="blCellLine"><span class="blCellNone">—</span></div>' };
    const tds = [{ attrs: { 'data-mc': '2100106', 'data-mcv': 'none:tr:—' }, getAttribute(k) { return this.attrs[k]; }, setAttribute(k, v) { this.attrs[k] = v; }, title: '', firstElementChild: box, set innerHTML(v) { throw new Error('kutu korunmalı'); } }];
    const calls = { render: 0, urls: [] };
    const doc = { body: { dataset: { activeTab: 'koleksiyon' } }, documentElement: { lang: 'tr' }, querySelectorAll: () => tds };
    const win = { setTimeout: () => 0, BLModelClassCore: core, BLModelClassRunner: runner, document: doc };
    const ctx = vm.createContext({ window: win, globalThis: win, document: doc, appLang: 'tr', kolColFilters: filters, kolSort: { key: null }, renderKol: () => { calls.render++; },
      fetch: async url => { calls.urls.push(url); return { ok: true, json: async () => (url.includes('since=7') ? { unchanged: true, revision: 7 } : records) }; } });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'model-classification-ui.js'), 'utf8'), ctx);
    return { ui: win.BLModelClassUI, tds, box, calls };
  };
  const a = load({});
  await a.ui.ensure();
  assert.equal(a.calls.render, 0, 'tam tablo çizimi yapılmadı');
  // Kutu (contain:strict) yerinde kalır; yalnız içindeki kartlar yazılır. Kartlar ortak hücre sistemiyle ve tonludur.
  const id = records.models['2100106'].classId;
  assert.equal(a.box.innerHTML, core.cardsHtml(records.models['2100106'], 'tr'));
  assert.match(a.box.innerHTML, /<span class="blCellTag" data-tone="[1-5]">CRW-3TB260-F<\/span><span class="blCellTag" data-tone="5">Bisiklet yaka<\/span>/);
  assert.match(a.box.innerHTML, /<span class="blCellTag" data-tone="3">3 İplik Şardonlu 260 gsm<\/span><span class="blCellTag" data-tone="3">65% CO 35% PES<\/span><span class="blCellTag" data-tone="4">Ön<\/span>/);
  assert.equal(a.tds[0].attrs['data-mcv'], `${id}:tr:`, 'sürüm: sınıf + dil + elle düzeltme zamanı');
  assert.match(a.tds[0].title, /Bisiklet yaka/);
  // Sürüm aynıysa ikinci tazelemede kutuya dokunulmaz.
  a.box.innerHTML = 'değişmedi';
  a.ui.ensure();
  assert.equal(a.box.innerHTML, 'değişmedi');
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
  assert.match(ui.headerExtras(), /Sınıflandır: eksikler, işaretli modeller veya tümü/);
  assert.match(ui.headerExtras(), /aria-haspopup="menu"/);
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

test('çok anlamlı ürün adı ("BODY") kesin aile vermez: görselden LCW AI ailesi, yoksa üst giyim; alakasız alt giyim özellikleri yazılmaz', () => {
  assert.equal(core.familyFromProduct('KEY ORME BODY U.KOL-LİSANS'), ''); // i18n-ignore
  assert.equal(core.familyFallback('KEY ORME BODY U.KOL-LİSANS'), 'top'); // i18n-ignore
  assert.equal(core.familyFromProduct('BEBEK ZIBIN'), 'onepiece'); // i18n-ignore
  const ai = { neck: 'crew', clo: 'none', sll: 'long', wst: '?', leg: '?', lgl: '?', con: 'layered', det: 'contrast_sleeve+layered_sleeve', prt: 'front' };
  const r = core.buildRecord({ id: 'X', input: { productType: 'KEY ORME BODY U.KOL-LİSANS', hasImage: true }, ai }); // i18n-ignore
  assert.deepEqual([r.family, r.familySource], ['top', 'fallback']);
  assert.equal(core.buildRecord({ id: 'X', input: { productType: 'KEY ORME BODY' }, ai: { ...ai, fam: 'onepiece' } }).family, 'onepiece'); // i18n-ignore
  // Çıkma kol zaten katmanlı görünüm ve kontrast koldur: üçü birden yazılmaz.
  assert.equal(r.values.construction, 'plain');
  assert.deepEqual(r.values.details, ['layered_sleeve']);
  assert.equal(core.summary(r, 'tr'), 'Bisiklet yaka · Çıkma kol · Kumaş ? · Ön');
  assert.doesNotMatch(core.summary(r, 'en'), /Waist|Leg shape|Length|KEY ORME/);
});

test('bilinmeyen özellik kartta ve özette yer kaplamaz; ipucunda eksik olarak kalır', () => {
  const r = rec({ ai: { ...crewAi, clo: '?', con: '?' } });
  assert.doesNotMatch(core.cardsHtml(r, 'tr'), /\?/);
  assert.equal(r.classId, 'CRW-3TB260-C65P35-F');
  assert.ok(r.unknown.includes('closure'));
});

const SET_FABRIC = 'A - 3859-Knitted,Single Jersey,150 gsm,100% Cotton / B - 2832-Knitted,Single Jersey,200 gsm,100% Cotton';
const setInput = { productType: 'KEY ORME TAKIM-LİSANS', fabricText: SET_FABRIC, hasImage: true, imageRef: 'img-set' }; // i18n-ignore
const setLine = k => `k=${k}|fam=set|a.fam=top|a.neck=crew|a.sll=none|a.det=chest_pocket|b.fam=bottom|b.wst=elastic_drawcord|b.leg=straight|b.lgl=shorts|b.det=drawcord|prt=front|r=ok`;

test('set: A/B parçaları ayrı özellik ve ayrı kumaşla sınıflanır; kod, özet ve kartlar parça başına', () => {
  const s = tempStore();
  store.acceptAnswer(s, { items: [{ id: 'S1', plmId: 'S1', key: 'M1', input: setInput }], sheets: [{ name: 's1.jpg', code: 'K7PX' }], answer: { sheetCodes: ['s1.jpg=K7PX'], assignments: [setLine('M1')] } });
  const r = s.publicPayload(() => null).models.S1;
  assert.equal(r.classId, 'SET/A:CRW-SL-CHP-SJ150-C100/B:EDW-STR-SHO-SJ200-C100/F');
  assert.deepEqual(r.parts.map(p => [p.label, p.family, p.fabric.gsm]), [['A', 'top', 150], ['B', 'bottom', 200]]);
  assert.deepEqual(r.parts[1].values.details, [], 'lastikli + bağcıklı bel bağcığı zaten söyler');
  assert.equal(core.summary(r, 'tr'), 'A: Bisiklet yaka · Kolsuz · Göğüs cebi · Süprem 150 gsm · 100% CO | B: Lastikli + bağcıklı · Düz paça · Şort · Süprem 200 gsm · 100% CO · Ön');
  const html = core.cardsHtml(r, 'tr');
  assert.match(html, /^<div class="blCellLine"><span class="blCellPart">A<\/span><span class="blCellBody"><span class="blCellTag" data-tone="[1-5]">SET<\/span><span class="blCellTag" data-tone="5">Bisiklet yaka<\/span>/);
  assert.match(html, /<span class="blCellPart">B<\/span>[\s\S]*Süprem 200 gsm[\s\S]*data-tone="4">Ön<\/span><\/span><\/div>$/);
  // Sunum Stüdyosu modeli: parça harfi satır etiketi olur (çip "part" atomu).
  assert.deepEqual(core.chipLines(r, 'en').map(l => l.label), ['A', 'B']);
});

test('set: parçasız eski okuma aileye göre bölünür ve bir kez yeniden sorulmak üzere işaretlenir', () => {
  const pieces = require('../public/fabric-cards-engine').parts(SET_FABRIC).map(p => ({ label: p.label, parsedFabric: store.parsedFabric(p.raw) }));
  const old = { fam: 'set', neck: 'crew', sll: 'none', wst: 'elastic_drawcord', leg: 'straight', lgl: 'shorts', det: 'chest_pocket+drawcord+side_pockets' };
  const r = core.buildRecord({ id: 'S', input: setInput, ai: old, fabricPieces: pieces });
  assert.deepEqual(r.parts.map(p => [p.label, p.family]), [['A', 'top'], ['B', 'bottom']]);
  assert.deepEqual([r.parts[0].values.neckline, r.parts[0].values.sleeveLength, 'waist' in r.parts[0].values], ['crew', 'none', false]);
  assert.deepEqual([r.parts[1].values.waist, r.parts[1].values.legLength, 'neckline' in r.parts[1].values], ['elastic_drawcord', 'shorts', false]);
  assert.deepEqual([r.parts[0].values.details, r.parts[1].values.details], [['chest_pocket'], ['side_pockets']]);
  assert.equal(r.stale, true);
  // Yeni okuma (prt içerir) parçasız gelse de döngü olmaz.
  assert.equal(core.buildRecord({ id: 'S', input: setInput, ai: { ...old, prt: 'front' }, fabricPieces: pieces }).stale, false);
});

test('çok kumaşlı metin tek kumaş gibi okunmaz; kumaş kodu uzlaşısı parça başına', () => {
  const s = tempStore();
  const sweat = { productType: 'Sweat', fabricText: SET_FABRIC, hasImage: true, imageRef: 'img-x' };
  store.acceptAnswer(s, { items: [{ id: 'W1', plmId: 'W1', key: 'M1', input: sweat }, { id: 'W2', plmId: 'W2', key: 'M2', input: { ...sweat, fabricText: '2832-Single Jersey', imageRef: 'img-y' } }], sheets: [{ name: 's1.jpg', code: 'K7PX' }], answer: { sheetCodes: ['s1.jpg=K7PX'], assignments: [line('M1') + '|prt=', line('M2') + '|prt='] } });
  const models = s.publicPayload(() => null).models;
  assert.deepEqual([models.W1.fabric.type, models.W1.fabric.gsm, models.W1.fabric.compositionKey], ['SINGLE_JERSEY', 150, 'COTTON:100']);
  // W2'nin eksik yazılmış 2832 kumaşı, W1 setinin B parçasındaki 2832 okumasıyla tamamlanır.
  assert.deepEqual([models.W2.fabric.gsm, models.W2.fabric.compositionKey], [200, 'COTTON:100']);
});

test('yeniden sorma kararı görsel adresine bağlı değil; yalnız görselin varlığı ve içerik girer', () => {
  const base = { productType: 'Sweat', fabricText: BRUSHED, modelName: 'M1' };
  assert.equal(core.contentFingerprint({ ...base, imageRef: '/api/collection-images/a.jpg' }), core.contentFingerprint({ ...base, imageRef: 'https://shared/x/a.jpg?v=2' }));
  assert.equal(core.contentFingerprint({ ...base, imageRef: 'x' }), core.contentFingerprint({ ...base, hasImage: true }));
  assert.notEqual(core.contentFingerprint({ ...base, imageRef: 'x' }), core.contentFingerprint(base));
  // Kumaş kuralla okunur (LCW AI'a sorulmaz): kumaş farkı yeniden sordurmaz; ürün tipi farkı sordurur.
  assert.equal(core.contentFingerprint({ ...base, imageRef: 'x' }), core.contentFingerprint({ ...base, imageRef: 'x', fabricText: UNBRUSHED }));
  assert.notEqual(core.contentFingerprint({ ...base, imageRef: 'x' }), core.contentFingerprint({ ...base, imageRef: 'x', productType: 'Hoodie' }));
  const r = rec({ input: { ...base, imageRef: 'x' } });
  const payload = store.createStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bl-mc-')), 'm.json'));
  assert.equal(typeof payload.publicPayload, 'function');
  assert.equal(r.cfp, core.contentFingerprint({ ...base, imageRef: 'x' }));
});

test('kapsamlı çalıştırma: ▶ menüsü eksikler / işaretliler / tümü; sağ tık yalnız o modeli yeniden sorar', async () => {
  const vm = require('node:vm');
  const runs = [];
  const rows = [{ id: 'r1', plmId: '101' }, { id: 'r2', plmId: '101' }, { id: 'r3', plmId: '102' }, { id: 'r4', plmId: '103' }];
  const recs = { 101: { ...rec({ id: '101' }), cfp: 'old' }, 102: rec({ id: '102' }) };
  const doc = { body: { dataset: { activeTab: 'koleksiyon' } }, documentElement: { lang: 'tr' }, querySelectorAll: () => [], querySelector: () => null, addEventListener: () => {} };
  const win = {
    setTimeout: () => 0, document: doc, BLModelClassCore: core,
    BLModelClassRunner: { run: async deps => { const models = await deps.listModels(); const stored = await deps.fetchStored(); runs.push(JSON.stringify({ ids: models.map(m => m.id), stored: Object.keys(stored) })); return { state: 'done', done: 0, total: 0 }; } },
    BuyerLogAI: { ask() {}, uploadFile() {}, getStatus: async () => ({ connected: true }) },
    BLAIScreenData: { table: () => ({ rows, selectedIds: ['r3'], columns: [] }), rowImage: () => null },
  };
  const ctx = vm.createContext({ window: win, globalThis: win, document: doc, appLang: 'tr', AbortController, kolRows: rows, kolColFilters: {}, kolSort: { key: null }, renderKol() {}, fetch: async () => ({ ok: true, json: async () => ({ models: recs, revision: 1 }) }) });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'model-classification-ui.js'), 'utf8'), ctx);
  const ui = win.BLModelClassUI;
  await ui.ensure();
  await ui.runManual();
  assert.equal(runs.pop(), JSON.stringify({ ids: ['101', '102', '103'], stored: ['101', '102'] }), 'eksik/değişen: kayıtlılar karşılaştırılır');
  const act = ui.contextActions(rows[0], ['r1', 'r2']);
  assert.equal(act[0].label, 'Bu modeli yeniden sınıfla', 'aynı modelin renk satırları tek model');
  act[0].run(); await new Promise(r => setImmediate(r));
  assert.equal(runs.pop(), JSON.stringify({ ids: ['101'], stored: [] }), 'sağ tık: yalnız o model, kayıt yok sayılır');
  assert.equal(ui.contextActions(rows[0], ['r1', 'r3', 'r4'])[0].label, '3 modeli yeniden sınıfla');
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'model-classification-ui.js'), 'utf8');
  assert.match(src, /Eksik ve değişenleri sınıfla \(\$\{missing\}\)/);
  assert.match(src, /İşaretli \$\{checked\.size\} modeli yeniden sınıfla/);
  assert.match(src, /if \(ok\) void runManual\(\{ force: true \}\);/);
  assert.match(src, /fingerprint: Core\.contentFingerprint,/);
  const sheet = fs.readFileSync(path.join(__dirname, '..', 'public', 'collection-spreadsheet.js'), 'utf8');
  assert.match(sheet, /contextCoord\.key==='__modelClass__'\?global\.BLModelClassUI\?\.contextActions\?\.\(contextRow,viewRowIds\)/);
});

test('Sunum Stüdyosu: Model Sınıfı kart (çip) olarak çizilir; değer satırda saklanmadığı için anahtar BLCellChips.raw ile', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'app-main.js'), 'utf8');
  const studio = fs.readFileSync(path.join(__dirname, '..', 'public', 'presentation-studio.js'), 'utf8');
  assert.match(app, /if\(kind==='modelClass'\)return window\.BLModelClassUI\?\.chipModel\?\.\(row\)\|\|null;/);
  assert.match(app, /if\(kind==='modelClass'\)return window\.BLModelClassUI\?\.chipKey\?\.\(row\)\|\|'';/);
  assert.match(studio, /raw = root\.BLCellChips\.raw \? String\(root\.BLCellChips\.raw\(spec\.kind, m\.row, spec\.key\) \|\| ''\)/);
  const lines = core.chipLines(rec(), 'tr');
  assert.deepEqual(lines.map(l => l.items.map(i => [i.kind, i.t, i.tone])), [
    [['tag', 'CRW-3TB260-F', lines[0].items[0].tone], ['tag', 'Bisiklet yaka', '5']],
    [['tag', '3 İplik Şardonlu 260 gsm', '3'], ['tag', '65% CO 35% PES', '3'], ['tag', 'Ön', '4']],
  ]);
});

test('istem: aile görselden, çıkma kol tek değer, set parçaları harf önekiyle', () => {
  const text = prompt.buildInstructions ? '' : fs.readFileSync(path.join(__dirname, '..', 'server', 'lib', 'lcwai', 'lcwai-prompt.js'), 'utf8');
  assert.match(text, /Decide "fam" from the image/);
  assert.match(text, /A layered \(2-in-1\) sleeve is "det=layered_sleeve" alone/);
  assert.match(text, /For "fam=set" describe EVERY piece separately/);
  assert.match(text, /"fam=set" ise HER parçayı ayrı yaz/);
  // Depo önekli parça kodlarını saklar.
  const s = fs.readFileSync(path.join(__dirname, '..', 'server', 'lib', 'model-class-store.js'), 'utf8');
  assert.match(s, /\/\^\(\?:\[a-z\]\\\.\)\?\[a-z\]\{1,8\}\$\//);
});

test('kısa sınıf kodu: karışım ve set parça yapısı koda girmez; ayırt edici tam kod filtre değeri olarak kalır', () => {
  const a = rec();
  assert.deepEqual([a.code, a.classId], ['CRW-3TB260-F', 'CRW-3TB260-C65P35-F']);
  const hood = rec({ ai: { ...crewAi, neck: 'hood', det: 'kangaroo_pocket' }, bomEntry: { placements: [{ placement: 'front_body' }, { placement: 'back_body' }] } });
  assert.equal(hood.code, 'HOD-KP-3TB260-FB');
  const pieces = require('../public/fabric-cards-engine').parts(SET_FABRIC).map(p => ({ label: p.label, parsedFabric: store.parsedFabric(p.raw) }));
  const set = core.buildRecord({ id: 'S', input: setInput, ai: core.parseLine(setLine('M1')), fabricPieces: pieces });
  assert.deepEqual([set.code, set.classId], ['SET-SJ150/SJ200-F', 'SET/A:CRW-SL-CHP-SJ150-C100/B:EDW-STR-SHO-SJ200-C100/F']);
  // Karışımı farklı iki sınıf kısa kodu paylaşabilir ama filtrede ayrı kalır.
  const other = '900109-Three Thread Brushed,260 gsm,80% Cotton 20% Polyester';
  const b = rec({ input: { productType: 'Sweat', fabricText: other }, parsedFabric: store.parsedFabric(other) });
  assert.equal(b.code, a.code);
  assert.notEqual(b.classId, a.classId);
});

test('Sunum Stüdyosu: "Sınıf kodu" kapatılınca Model Sınıfı kartından yalnız kod çipi çıkar', () => {
  const studio = fs.readFileSync(path.join(__dirname, '..', 'public', 'presentation-studio.js'), 'utf8');
  const engine = require('../public/presentation-studio-engine');
  assert.equal(engine.createDoc({}).style.classCode, true);
  assert.equal(engine.normalizeStyle({ classCode: false }).classCode, false);
  assert.match(studio, /<label class="psToggle" data-ps="classCodeWrap"><input type="checkbox" data-ps="classCode"><span data-l="classCode"><\/span><\/label>/);
  assert.match(studio, /\['classCode', 'Sınıf kodu', 'Class code'\]/);
  assert.match(studio, /if \(ps === 'classCode'\) return commit\(\(\) => \{ S\.doc\.style\.classCode = t\.checked; \}\);/);
  assert.match(studio, /if \(model && spec\.kind === 'modelClass' && !S\.doc\.style\.classCode\) \{ model = model\.map\(l => \(\{ \.\.\.l, items: \(l\.items \|\| \[\]\)\.filter\(it => !it\.code\) \}\)\)/);
  // Kod çipi işaretlidir, diğerleri değil.
  const lines = core.chipLines(rec(), 'tr');
  assert.deepEqual(lines.map(l => l.items.filter(i => i.code).map(i => i.t)), [['CRW-3TB260-F'], []]);
});

test('çalıştırıcı paralel: en çok 2 istek aynı anda; meşgulde bir işçi çekilir, hız sınırında hepsi bekler, durdurmada hepsi durur', async () => {
  assert.equal(runner.DEFAULTS.concurrency, 2);
  // lcwai-config: kullanıcı başına 3 eşzamanlı istek; biri sohbete/BOM analizine kalır.
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'server', 'lib', 'lcwai', 'lcwai-config.js'), 'utf8'), /maxConcurrentPerOwner: 3,/);
  let inFlight = 0, peak = 0;
  const gate = () => new Promise(r => setImmediate(r));
  const par = fakeDeps({ count: 40, ask: async p => { inFlight++; peak = Math.max(peak, inFlight); await gate(); await gate(); inFlight--; return { data: { sheetCodes: [], assignments: p.context.models.map(m => line(m.k)) } }; } });
  const st = await runner.run(par.deps);
  assert.equal(peak, 2, 'iki istek aynı anda');
  assert.deepEqual([st.state, st.done], ['done', 40]);
  // Meşgul (kullanıcı da LCW AI kullanıyor): ikinci işçi işini bırakıp çekilir; iş kaybolmaz, bekleme yapılmaz.
  let busyOnce = true;
  const b = fakeDeps({ count: 40, ask: async p => { await gate(); if (busyOnce && p.context.models[0].k === 'M1' && b.calls.ask.length === 2) { busyOnce = false; throw Object.assign(new Error('busy'), { code: 'LCWAI_BUSY' }); } return { data: { sheetCodes: [], assignments: p.context.models.map(m => line(m.k)) } }; } });
  const bs = await runner.run(b.deps, { staggerMs: 0 });
  assert.deepEqual([bs.state, bs.done], ['done', 40]);
  assert.equal(busyOnce, false, 'meşgul cevabı gerçekten geldi');
  assert.equal(b.calls.ask.length, 6, '5 paket + meşgul dönen paketin bir kez yeniden sorulması');
  assert.equal(b.calls.sleeps.includes(runner.DEFAULTS.busyWaitMs), false, 'çekilen işçi beklemez');
  // Kota: en çok iki istek gider (ikincisi zaten yoldaydı), hiçbir şey kaydedilmez, hepsi durur.
  const quota = fakeDeps({ ask: async () => { await gate(); throw Object.assign(new Error('q'), { code: 'LCWAI_QUOTA_EXCEEDED' }); } });
  const q = await runner.run(quota.deps);
  assert.deepEqual([q.state, q.stopCode, q.done, q.remaining], ['stopped', 'LCWAI_QUOTA_EXCEEDED', 0, 20]);
  assert.ok(quota.calls.ask.length <= 2);
});

test('detay: kontrast astar gibi renk/kumaş farkı, süsleme ve yıkama efektleri sınıflandırılmaz; eski okumada da düşer', () => {
  const det = core.ATTRIBUTES.find(a => a.id === 'details').values.map(v => v[0]);
  for (const gone of ['lining_contrast', 'contrast_rib', 'contrast_tape', 'piping', 'contrast_sleeve', 'embroidery', 'applique', 'badge', 'sequins', 'raw_edge', 'distressed']) assert.equal(det.includes(gone), false, gone);
  for (const kept of ['kangaroo_pocket', 'drawcord', 'layered_sleeve', 'side_slit', 'pleats']) assert.equal(det.includes(kept), true, kept);
  // Kayıtlı eski okuma ("kontrast astar") LCW AI'a sorulmadan yeniden hesaplanınca detay düşer, kod kısalır.
  const old = rec({ ai: { ...crewAi, neck: 'hood', det: 'kangaroo_pocket+lining_contrast', prt: 'front+back' }, bomEntry: null });
  assert.deepEqual(old.values.details, ['kangaroo_pocket']);
  assert.equal(old.code, 'HOD-KP-3TB260-FB');
  assert.doesNotMatch(core.cardsHtml(old, 'en'), /Contrast lining/);
  const text = fs.readFileSync(path.join(__dirname, '..', 'server', 'lib', 'lcwai', 'lcwai-prompt.js'), 'utf8');
  assert.match(text, /Write only details whose shape is clearly visible on the sketch/);
  assert.match(text, /Yalnız çizimde biçimi açıkça görünen detayları yaz/);
});

test('elle düzeltme: yalnız sözlükteki değerler; düzeltme ayrı dosyada, AI yeniden sınıflasa da kalır; AI sonucuna dönülebilir', () => {
  assert.deepEqual(core.sanitizeManual({ family: 'set', values: { neckline: 'mandarin', details: ['kangaroo_pocket', 'lining_contrast'], fabricType: 'RIB' } }), { values: { details: ['kangaroo_pocket'] } });
  assert.equal(core.sanitizeManual({ values: { neckline: 'bogus' } }), null);
  const s = tempStore();
  assert.throws(() => s.setManual('P1', { values: { neckline: 'stand' } }, 'Ali', () => null), err => err.code === 'MODEL_CLASS_NOT_FOUND');
  store.acceptAnswer(s, { items: items.slice(0, 1), sheets: [{ name: 's1.jpg', code: 'K7PX' }], answer: { sheetCodes: ['s1.jpg=K7PX'], assignments: [line('M1', 'kangaroo_pocket') + '|prt=front'] } });
  const rev0 = s.revision();
  const out = s.setManual('P1', { values: { neckline: 'stand', details: ['chest_pocket'] } }, 'Ali', () => null);
  assert.equal(out.record.code, 'STD-CHP-3TB260-F');
  assert.deepEqual([out.record.manual.attrs, out.record.manual.by, out.record.auto.values.neckline], [['neckline', 'details'], 'Ali', 'crew']);
  assert.ok(s.revision() > rev0, 'düzeltme revizyonu artırır (koşullu okuma tazelenir)');
  // Ayrı dosya: türetilmiş sınıf deposuna yazılmaz.
  assert.ok(fs.existsSync(store.overrideFileFor(s.file)));
  assert.equal(JSON.stringify(s.load().models.P1).includes('stand'), false);
  // AI yeniden sınıflar (kapüşonlu der): elle düzeltilen yaka ve detay kalır.
  store.acceptAnswer(s, { items: items.slice(0, 1), sheets: [{ name: 's1.jpg', code: 'K7PX' }], answer: { sheetCodes: ['s1.jpg=K7PX'], assignments: ['k=M1|fam=top|neck=hood|clo=none|sll=long|con=plain|det=kangaroo_pocket|prt=front|r=ok'] } });
  const again = s.publicPayload(() => null).models.P1;
  assert.equal(again.code, 'STD-CHP-3TB260-F');
  assert.equal(again.auto.values.neckline, 'hood');
  // Yeni süreç (önbelleksiz) aynı dosyalardan aynı sonucu okur.
  assert.equal(store.createStore(s.file).publicPayload(() => null).models.P1.code, 'STD-CHP-3TB260-F');
  // AI sonucuna dön: düzeltme silinir, son AI okuması görünür.
  const reset = s.setManual('P1', null, 'Ali', () => null);
  assert.equal(reset.record.code, 'HOD-KP-3TB260-F');
  assert.equal(reset.record.manual, undefined);
});

test('elle düzeltme: set modelde parça bazında; aile değişince uymayan özellik düşer', () => {
  const pieces = require('../public/fabric-cards-engine').parts(SET_FABRIC).map(p => ({ label: p.label, parsedFabric: store.parsedFabric(p.raw) }));
  const set = core.buildRecord({ id: 'S', input: setInput, ai: core.parseLine(setLine('M1')), fabricPieces: pieces, manual: core.sanitizeManual({ parts: { B: { values: { legShape: 'wide' } }, a: { values: { neckline: 'polo' } } } }) });
  assert.deepEqual([set.parts[0].values.neckline, set.parts[1].values.legShape], ['polo', 'wide']);
  assert.deepEqual(set.manual.attrs, ['A.neckline', 'B.legShape']);
  const r = rec({ manual: core.sanitizeManual({ family: 'bottom', values: { waist: 'elastic', neckline: 'crew' } }) });
  assert.equal(r.family, 'bottom');
  assert.equal('neckline' in r.values, false, 'alt giyimde yaka yok');
  assert.equal(r.values.waist, 'elastic');
});

test('elle düzeltme arayüzü: hücreye çift tık (seçim katmanı üstünde olsa da), PUT/DELETE uçları Koleksiyon yetkisiyle', () => {
  const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'model-classification-ui.js'), 'utf8');
  assert.match(ui, /document\.addEventListener\('dblclick', event => \{/);
  assert.match(ui, /document\.elementsFromPoint\(event\.clientX, event\.clientY\)\.map\(el => el\.closest && el\.closest\('#kolTable td\[data-mc\]'\)\)/);
  assert.match(ui, /global\.BLLayerSystem\?\.openDialog\?\.\(modal, \{ trigger, onClose: close, initialFocus: 'select' \}\)/);
  assert.match(ui, /method: body \? 'PUT' : 'DELETE'/);
  const routes = fs.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'model-class-routes.js'), 'utf8');
  assert.match(routes, /app\.put\('\/api\/model-classes\/manual\/:id', guard, express\.json\(\{ limit: '32kb' \}\)/);
  assert.match(routes, /app\.delete\('\/api\/model-classes\/manual\/:id', guard,/);
});

test('kumaş: sınıflandırıcıya ham PLM metni gider; görünen metin (takımda "A · kod · özet") parçalanamazdı', () => {
  // Kök neden: Kumaş hücresinin görünen metni PLM parça biçiminde değil → takım tek kumaş gibi okunuyor, iki gramaj → "?".
  const shown = 'A · 900103 · Single Jersey | 150 gsm | 100% Cotton / B · 900104 · Single Jersey | 200 gsm | 100% Cotton';
  assert.equal(require('../public/fabric-cards-engine').parts(shown).length, 0);
  const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'model-classification-ui.js'), 'utf8');
  assert.match(ui, /fabricText: rawFabric\(row\),/);
  assert.match(ui, /kolEffectiveValue\(row, 'fabric'\)/);
  assert.doesNotMatch(ui, /fabricText: read\(row, 'fabric'\)/);
});

test('kumaş metni LCW AI yeniden sorma kararına girmez; kayıtlı metin LCW AI\'sız eşitlenir ve takım parçaları düzelir', () => {
  const base = { productType: 'Sweat', modelName: 'M1', imageRef: 'x' };
  assert.equal(core.contentFingerprint({ ...base, fabricText: 'Three Thread Brushed | 260 gsm' }), core.contentFingerprint({ ...base, fabricText: '900101-Knitted,Three Thread Brushed,260 gsm' }));
  const s = tempStore();
  const shown = 'A · 900103 · Single Jersey | 150 gsm | 100% Cotton / B · 900104 · Single Jersey | 200 gsm | 100% Cotton';
  store.acceptAnswer(s, { items: [{ id: 'S1', plmId: 'S1', key: 'M1', input: { ...setInput, fabricText: shown } }], sheets: [{ name: 's1.jpg', code: 'K7PX' }], answer: { sheetCodes: ['s1.jpg=K7PX'], assignments: [setLine('M1')] } });
  const before = s.publicPayload(() => null).models.S1;
  assert.match(before.code, /FAB\?/, 'hata yeniden üretildi');
  const rev = s.revision();
  const out = s.syncInputs([{ id: 'S1', fabricText: SET_FABRIC }, { id: 'NOPE', fabricText: 'x' }], () => null);
  assert.deepEqual(Object.keys(out.records), ['S1']);
  assert.equal(out.records.S1.code, 'SET-SJ150/SJ200-F');
  assert.equal(out.records.S1.ffp, core.fabricKey(SET_FABRIC));
  assert.ok(s.revision() > rev);
  assert.equal(s.load().models.S1.ai.fam, 'set', 'AI okuması korunur');
  // Aynı metin yeniden gelirse yazma yok.
  assert.deepEqual(s.syncInputs([{ id: 'S1', fabricText: SET_FABRIC }], () => null).records, {});
  const routes = fs.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'model-class-routes.js'), 'utf8');
  assert.match(routes, /app\.post\('\/api\/model-classes\/inputs', guard, express\.json\(\{ limit: '2mb' \}\)/);
});
