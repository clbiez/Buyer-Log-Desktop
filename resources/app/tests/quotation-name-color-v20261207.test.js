'use strict';

/* FİYAT TALEBİ ADI, RENGİ VE İSTEĞE BAĞLI KAYIT (v2026-12-07, ürün sahibi kararı):
   · Kayıt elle adlandırılır; ilk ad sezon + gündür, kişi sonra düzeltir.
   · Kayıt renklendirilir (dikkat işareti); renk tasarım tokenına bağlı sabit bir anahtardır.
   · Send to Pricing e-postası Fiyat Masası kaydını yalnız kullanıcı "kayıt oluştur"u seçerse açar. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.BUYER_LOG_SERVER_DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'buyerlog-quotation-name-color-'));
const store = require('../server/lib/quotations-store');
const ledger = require('../server/lib/quotation-ledger');
const engine = require('../public/pricing-workspace-engine');

test.after(() => fs.rmSync(process.env.BUYER_LOG_SERVER_DATA_ROOT, { recursive: true, force: true }));

const owner = { id: 'owner', role: 'buyer', displayName: 'Owner' };
const editor = { id: 'editor', role: 'buyer' };
const stranger = { id: 'stranger', role: 'buyer' };
const line = (modelKey, season, manufacturer = 'Üretici A') => ({ modelKey, modelCode: modelKey.toUpperCase(), manufacturer, season, price: '4,85' });
const find = id => store.loadStore().requests.find(request => request.id === id);
const localDay = iso => { const d = new Date(iso); return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.${d.getFullYear()}`; };

test('varsayılan ad: en sık sezon önce, ikiden fazlası +N, ardından yerel gün; sezon yoksa yalnız gün', () => {
  const createdAt = '2026-12-07T09:30:00.000Z';
  assert.equal(engine.defaultRequestName({ createdAt, items: [line('a', 'SS27'), line('b', 'SS27'), line('c', 'AW26')] }), `SS27, AW26 · ${localDay(createdAt)}`);
  assert.equal(engine.defaultRequestName({ createdAt, items: [line('a', 'SS27')], models: [{ modelKey: 'm', season: 'AW26' }, { modelKey: 'n', season: 'SS28' }, { modelKey: 'o', season: 'SS28' }] }), `SS28, AW26 +1 · ${localDay(createdAt)}`);
  assert.equal(engine.defaultRequestName({ createdAt, items: [line('a', '')] }), localDay(createdAt));
  assert.equal(engine.defaultRequestName({ createdAt, items: [{ ...line('x', 'SS27'), removed: true }, line('y', 'AW26')] }), `AW26 · ${localDay(createdAt)}`, 'silinmiş satır sayılmaz');
  assert.equal(engine.requestColor('RED'), 'red');
  assert.equal(engine.requestColor('#ff0000'), '', 'serbest renk kabul edilmez');
  assert.equal(engine.requestName(`  ${'x'.repeat(200)}  `).length, engine.REQUEST_NAME_MAX);
});

test('yeni kayıt ilk adını sunucuda alır; elle verilen ad korunur; elle fiyat kaydı sabit etiketini kullanır', () => {
  const auto = store.createRequest(owner, { source: 'collection', items: [line('m1', 'SS27')] });
  assert.equal(auto.name, `SS27 · ${localDay(auto.createdAt)}`);
  assert.equal(auto.nameUpdatedAt, auto.createdAt);
  const named = store.createRequest(owner, { source: 'collection', name: 'Ferit yaz', items: [line('m2', 'SS27')] });
  assert.equal(named.name, 'Ferit yaz');
  const manual = store.createRequest(owner, { source: 'collection', origin: 'manual-collection', items: [line('m3', 'SS27')] });
  assert.equal(manual.name, '');
});

test('setLabel ad ve rengi yetkiyle, nedensel damgayla yazar; tam kayıt kaydı (PUT) onları ezmez', () => {
  const request = store.createRequest(owner, { source: 'collection', items: [line('l1', 'SS27')] });
  store.setEditors(owner, request.id, ['editor'], ['owner', 'editor']);
  const renamed = store.setLabel(editor, request.id, { name: '  Acil   Ferit  ', color: 'red' });
  assert.equal(renamed.name, 'Acil Ferit');
  assert.equal(renamed.color, 'red');
  assert.ok(renamed.nameUpdatedAt > request.nameUpdatedAt || renamed.nameUpdatedAt >= request.createdAt);
  assert.ok(renamed.colorUpdatedAt);
  assert.throws(() => store.setLabel(stranger, request.id, { name: 'x' }), error => error.statusCode === 403);
  assert.throws(() => store.setLabel(owner, request.id, { color: 'pink' }), error => error.code === 'QUOTATION_COLOR_INVALID');

  // Eski istemci tam kaydı adsız/renksiz gönderse de ad ve renk korunur.
  const current = find(request.id);
  store.updateRequest(owner, request.id, { ...current, name: '', color: '', note: 'not' });
  assert.equal(find(request.id).name, 'Acil Ferit');
  assert.equal(find(request.id).color, 'red');
  assert.equal(find(request.id).note, 'not');

  // Renk kaldırma ve boş ad (varsayılan gösterime döner).
  const cleared = store.setLabel(owner, request.id, { name: '', color: '' });
  assert.equal(cleared.name, '');
  assert.equal(cleared.color, '');
});

test('cihazlar arası birleşim: biri adı, diğeri rengi aynı anda değiştirirse ikisi de korunur (değişmeli)', () => {
  const base = store.normalizeRequest({ id: 'q-merge', ownerId: 'owner', source: 'collection', createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z', name: 'SS27 · 01.12.2026', nameUpdatedAt: '2026-12-01T10:00:00.000Z' });
  const a = { ...base, name: 'Ferit acil', nameUpdatedAt: '2026-12-02T10:00:00.000Z', updatedAt: '2026-12-02T10:00:00.000Z' };
  const b = { ...base, color: 'amber', colorUpdatedAt: '2026-12-02T11:00:00.000Z', updatedAt: '2026-12-02T11:00:00.000Z' };
  const ab = store.normalizeRequest(ledger.mergeRequestCopies(a, b));
  const ba = store.normalizeRequest(ledger.mergeRequestCopies(b, a));
  assert.equal(ab.name, 'Ferit acil');
  assert.equal(ab.color, 'amber');
  assert.deepEqual(ab, ba);
  // Eski (damgası küçük) kopya yeni adı geri almaz.
  const stale = { ...base, updatedAt: '2026-12-03T10:00:00.000Z' };
  assert.equal(store.normalizeRequest(ledger.mergeRequestCopies(ab, stale)).name, 'Ferit acil');
});

test('istemci: Masa listesi adı ve rengi gösterir, detayda düzenlenir; TR/EN; dar /label ucu', () => {
  const Q = fs.readFileSync(path.join(__dirname, '..', 'public', 'quotations.js'), 'utf8');
  assert.match(Q, /name:qRequestNameValue\(req\?\.name\),color:qRequestColorValue\(req\?\.color\)/);
  assert.match(Q, /return qRequestDisplayName\(req\)\|\|qRequestTitle\(req\);/);
  assert.doesNotMatch(Q, /qRequestModelSummary/, 'kayıt adında/listede model adı gösterilmez');
  assert.match(Q, /data-q-color="\$\{qEsc\(color\)\}"/);
  assert.match(Q, /class="quotationNameInput" data-q-name/);
  assert.match(Q, /\$\{requestCanEdit\?qColorMenuItems\(req\):''\}/, 'renk seçimi Diğer menüsünde, yalnız düzenleme yetkisiyle');
  assert.match(Q, /data-q-set-color="\$\{qEsc\(key\)\}" aria-pressed=/);
  assert.match(Q, /qApi\(`\/api\/quotations\/\$\{encodeURIComponent\(req\.id\)\}\/label`,\{method:'PATCH'/);
  assert.match(Q, /red:\['Kırmızı','Red'\]/);
  // Değişmemiş varsayılan ad yazıya dökülmez.
  assert.match(Q, /if\(next===qRequestDisplayName\(req\)\|\|\(!next&&!qNorm\(req\.name\)\)\)/);
  const server = fs.readFileSync(path.join(__dirname, '..', 'server', 'server.js'), 'utf8');
  assert.match(server, /app\.patch\('\/api\/quotations\/:id\/label', userAccess\.requireCapability\('QUOTATIONS\.EDIT'\)/);
  assert.match(server, /withQuotationWriteRetry\(\(\) => quotationStore\.setLabel\(req\.currentUser, req\.params\.id, patch\)\)/);
  const shared = fs.readFileSync(path.join(__dirname, '..', 'public', 'ui-components.css'), 'utf8');
  for (const [key, token] of [['red', 'danger'], ['amber', 'warning'], ['green', 'success']]) assert.match(shared, new RegExp(`\\.quotationColorDot\\[data-q-color="${key}"\\] \\{background:var\\(--ui-${token}\\)\\}`));
  for (const key of engine.REQUEST_COLORS) {
    assert.match(shared, new RegExp(`\\.quotationNavItem\\[data-q-color="${key}"\\] \\{background:color-mix\\(in srgb,var\\(--ui-`), `${key}: kart tonlanır`);
  }
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', 'public', 'pricing-workspace.css'), 'utf8').slice(-1500), /border-radius|50%/, 'yuvarlak öğe yok');
});

test('Send to Pricing: e-posta Fiyat Masası kaydını yalnız "kayıt oluştur" işaretliyse açar (varsayılan kapalı)', () => {
  const APP = fs.readFileSync(path.join(__dirname, '..', 'public', 'app-main.js'), 'utf8');
  assert.match(APP, /<input type="checkbox" id="kolMfrCreateRecord"><span>\$\{escapeHtml\(appLang==='en'\?'Create Pricing Desk record':'Fiyat Masası’nda kayıt oluştur'\)\}/);
  assert.doesNotMatch(APP, /id="kolMfrCreateRecord" checked/);
  const read = APP.indexOf("const createDeskRecord=!existingRequestId&&modal.querySelector('#kolMfrCreateRecord')?.checked===true;");
  const closeAt = APP.indexOf('close(); if(SRC.persist) renderKol();', read);
  assert.ok(read > 0 && closeAt > read, 'seçim pencere kapanmadan okunur');
  assert.match(APP, /const quotationRequest=existingRequestId\?attachedRequest:\(createDeskRecord&&window\.BL_QUOTATIONS\?\.recordRequest\?/);
  // Yalnız Fiyat Masası'na gönder düğmesi kaydı her zaman açar (açık niyet).
  assert.match(APP, /try\{ request=await window\.BL_QUOTATIONS\.recordRequest\(SRC\.persist\?'collection':'cp',deskRows,checked\); \}/);
});
