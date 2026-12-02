'use strict';
/* Fiyat Masası — model silme istemci akışı (v2026-12-02). Gerçek kaynak dilimleri sahte sunucuya karşı:
   silme ekrandan hemen kalkar ve sunucuda `removed` olur; sunucudan gelen silinmiş satır istemcide
   görünmez; geri alma geri getirir; sunucu reddeder/ulaşılamazsa modeller geri yüklenir; bekleyen yapı
   kaydı varken silme yapılmaz (yoldaki tam kayıt satırı geri getirebilirdi). */
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'public', 'quotations.js'), 'utf8');
const slice = (from, to) => { const a = SOURCE.indexOf(from), b = SOURCE.indexOf(to, a + 1); assert.ok(a >= 0 && b > a, 'dilim bulunamadı: ' + from); return SOURCE.slice(a, b); };
const clone = value => JSON.parse(JSON.stringify(value));
// Gerçek normalleştirme (silinmiş satır süzgeci dahil); bağımlılıkları sade karşılıklarla verilir.
const NORMALIZE = `const qCurrentUser=()=>({id:'u1'}),qNow=()=>'2026-12-02T00:00:00.000Z',qId=p=>p+'-x',qNumOrNull=v=>v==null||v===''?null:Number(v),qNormalizeOptions=v=>Array.isArray(v)?v:[];
    ${slice('  const Q_MODEL_FIELDS', '\n')}
    ${slice('  function qModelSeed(', '\n  function qNormalizeModels(')}
    ${slice('  function qNormalizeModels(', '\n  function qPruneModels(')}
    ${slice('  function qNormalizeCarried(', '\n  /* Güncel kayıt kuralı')}
    ${slice('  function qNormalizeRequest(', '\n  /* Satır → talep sahibi.')}`;
function fakeServer(initial) {
  const server = { down: false, requests: new Map(initial.map(req => [req.id, clone(req)])), calls: [] };
  server.handle = (url, options = {}) => {
    const method = options.method || 'GET';server.calls.push(`${method} ${url}`);
    if (server.down) { const error = new TypeError('Failed to fetch'); throw error; }
    const body = options.body ? JSON.parse(options.body) : null;
    const fail = (status, code) => { server.calls.push(`${status} ${method} ${url}`);const error = new Error(code); error.status = status; error.code = code; throw error; };
    if (method === 'GET' && url === '/api/quotations') return { requests: [...server.requests.values()].map(clone), profiles: [], team: { members: {} }, collectionAccess: {} };
    let m = url.match(/^\/api\/quotations\/([^/]+)$/);
    if (m && method === 'PUT') {
      const id = decodeURIComponent(m[1]), current = server.requests.get(id);if (!current) fail(404, 'QUOTATION_NOT_FOUND');
      const known = new Map(current.items.map(item => [item.id, item]));
      // Gerçek sunucu kuralı (quotations-store reconcileLines): gönderilen rev sunucudakinden eskiyse satır sunucu değerinde kalır.
      const next = { ...current, ...body, items: body.items.map(item => { const prior = known.get(item.id);if (!prior) return { ...item, rev: item.price ? 1 : 0 };
        if (item.rev != null && Number(item.rev) < (prior.rev || 0)) return { ...item, price: prior.price, approved: prior.approved, dropped: prior.dropped, rev: prior.rev };
        const changed = prior.price !== item.price || !!prior.approved !== !!item.approved;return { ...item, rev: changed ? (prior.rev || 0) + 1 : prior.rev || 0 }; }) };
      // Gerçek sunucu (keepConcurrentLines): kayıtta gönderilmeyen satırlar (ör. silinmiş satırlar) korunur.
      const sent = new Set(body.items.map(item => item.id));next.items = [...next.items, ...current.items.filter(item => !sent.has(item.id))];
      server.requests.set(id, next);return { request: clone(next) };
    }
    m = url.match(/^\/api\/quotations\/([^/]+)\/lines\/removed$/);
    if (m && method === 'POST') {
      const req = server.requests.get(decodeURIComponent(m[1]));if (!req) fail(404, 'QUOTATION_NOT_FOUND');
      for (const id of body.lineIds) { const line = req.items.find(item => item.id === id);if (!line) fail(400, 'QUOTATION_REMOVE_INVALID');line.removed = body.removed;line.rev = (line.rev || 0) + 1; }
      return { request: clone(req), changed: true };
    }
    m = url.match(/^\/api\/quotations\/([^/]+)\/lines\/([^/]+)$/);
    if (m && method === 'PATCH') {
      const req = server.requests.get(decodeURIComponent(m[1]));const line = req && req.items.find(item => item.id === decodeURIComponent(m[2]));
      if (!line) fail(404, 'QUOTATION_LINE_NOT_FOUND');
      for (const key of ['price', 'approved', 'dropped']) if (key in body) line[key] = body[key];
      line.rev = (line.rev || 0) + 1;return { request: clone(req), affected: [] };
    }
    fail(400, 'UNEXPECTED ' + method + ' ' + url);
  };
  return server;
}

function client(server) {
  const timers = [], toasts = [], listeners = {};let now = 0;
  const ctx = {
    console, JSON, Map, Set, WeakMap, Promise, Object, Array, Number, String, Math, Error, TypeError, Date,
    window: { addEventListener: (name, fn) => { listeners[name] = fn; }, dispatchEvent() {} }, navigator: { onLine: true }, CustomEvent: function () {},
    document: { addEventListener() {}, getElementById: () => null, body: { dataset: {} } },
    BLStorage: { getItem: () => '1', setItem() {} },
    setTimeout: (fn, delay) => { timers.push({ at: now + (delay || 0), fn });return timers.length; }, clearTimeout() {},
    showToast: message => toasts.push(String(message)),
  };
  ctx.globalThis = ctx;vm.createContext(ctx);
  vm.runInContext(`
    var MIGRATION_KEY='m',qState={version:2,requests:[]},qHydrated=false,qProfiles=[],qTeam={members:{}},qCollectionAccess={},qSaveQueue=Promise.resolve(),qSaveFailureSerial=0,qSaveFailureError=null;
    const qNorm=v=>String(v??'').trim(),qLang=tr=>tr,qMoneyNumber=v=>{const t=String(v??'').trim();return t===''?NaN:Number(t.replace(',','.'));};
    const qTrackOwners=req=>req,qPersistLocal=()=>true,qCanEditRequest=()=>this.__canEdit!==false,qViewOnlyNotice=()=>{this.__viewOnly=(this.__viewOnly||0)+1;},qRenderDetail=()=>{this.__renders=(this.__renders||0)+1;};
    ${NORMALIZE}
    function qLoad(){return qState;}
    function qQueue(task){qSaveQueue=qSaveQueue.then(task,task);return qSaveQueue;}
    async function qApi(url,options){return this.__server(url,options);}
    const qOpenWorkspaceSignature=()=>'',qRefreshOpenWorkspace=()=>{},qProjectForeignLineEdits=()=>{};
    ${slice('  function qMergeRequestInPlace(', '\n  // Quotation içeriği ile durum')}
    this.api={qSave,qHydrateShared,qLoad,qHasUnsavedWork,qSyncStatus,qLineUnsaved,qRemoveModels,qRestoreModels,serverState:qServerState};`, ctx);
  ctx.__server = async (url, options) => server.handle(url, options);
  const flush = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); };
  // Sahte saat: zamanlayıcıları sırayla çalıştırır (yeniden denemeler), her adımda kuyruğu boşaltır.
  const advance = async (ms) => { const end = now + ms;await flush();for (;;) { timers.sort((a, b) => a.at - b.at);const next = timers[0];if (!next || next.at > end) break;timers.shift();now = next.at;next.fn();await flush(); }now = end;await flush(); };
  return { api: ctx.api, toasts, advance, flush, timers, listeners, ctx };
}


const SERVER_REQUEST = { id: 'q1', source: 'collection', status: 'active', ownerId: 'u1', note: '', capacityConfirmed: false, sortOrder: 0, models: [{ modelKey: 'kol:9', modelCode: 'M-9' }],
  manufacturers: [{ name: 'A', email: '' }, { name: 'B', email: '' }],
  items: ['1', '2'].flatMap(m => ['A', 'B'].map(mfr => ({ id: `l${m}${mfr}`, modelKey: 'kol:' + m, manufacturer: mfr, price: mfr === 'A' ? '3' : '', approved: false, dropped: false, rev: 1, history: [] }))) };
async function setup(extra = {}) {
  const server = fakeServer([{ ...SERVER_REQUEST, ...extra }]), c = client(server);
  await c.api.qHydrateShared(true);
  if (!c.api.qLoad().requests[0]) throw new Error('hydrate failed: ' + c.toasts.join(' | '));
  return { server, c, req: c.api.qLoad().requests[0] };
}
const ids = req => req.items.map(item => item.id).sort().join(',');

test('sunucunun gönderdiği silinmiş satır istemcide görünmez', async () => {
  const { c } = await setup({ items: [...SERVER_REQUEST.items, { id: 'gone', modelKey: 'kol:3', manufacturer: 'A', price: '5', removed: true, rev: 2, history: [] }] });
  assert.equal(c.api.qLoad().requests[0].items.some(item => item.id === 'gone'), false);
});

test('model silinir: ekrandan hemen kalkar, sunucuda removed olur, yenilemede geri gelmez; geri alma geri getirir', async () => {
  const { server, c, req } = await setup();
  const result = c.api.qRemoveModels(req, ['kol:1']);
  assert.equal(ids(req), 'l2A,l2B', 'hemen kalkar');
  assert.equal(await result.done, true);
  assert.deepEqual(server.requests.get('q1').items.filter(item => item.removed).map(item => item.id).sort(), ['l1A', 'l1B']);
  await c.api.qHydrateShared(true);assert.equal(ids(c.api.qLoad().requests[0]), 'l2A,l2B', 'yenileme silinmiş satırı geri getirmez');
  assert.equal(c.api.qHasUnsavedWork(), false);
  const restore = c.api.qRestoreModels(result.record);assert.equal(await restore.done, true);
  assert.equal(ids(c.api.qLoad().requests[0]), 'l1A,l1B,l2A,l2B');
  assert.equal(server.requests.get('q1').items.find(item => item.id === 'l1A').removed, false);
  assert.equal(c.api.qLoad().requests[0].items.find(item => item.id === 'l1A').price, '3', 'fiyat korunur');
});

test('üreticisi olmayan bekleyen model tam kayıtla listeden çıkar ve geri alınır', async () => {
  const { server, c, req } = await setup();
  const result = c.api.qRemoveModels(req, ['kol:9']);await result.done;await c.advance(5000);
  assert.equal(server.requests.get('q1').models.some(model => model.modelKey === 'kol:9'), false);
  await c.api.qRestoreModels(result.record).done;await c.advance(5000);
  assert.equal(server.requests.get('q1').models.some(model => model.modelKey === 'kol:9'), true);
});

test('sunucuya ulaşılamazsa silinen modeller tabloya geri yüklenir ve kullanıcı bilgilendirilir', async () => {
  const { server, c, req } = await setup();
  server.down = true;const result = c.api.qRemoveModels(req, ['kol:1']);
  assert.equal(await result.done, false);
  assert.equal(ids(req), 'l1A,l1B,l2A,l2B', 'yarım hâl kalmaz');
  assert.ok(c.toasts.some(text => text.includes('silinemedi')));
  assert.equal(server.requests.get('q1').items.some(item => item.removed), false);
});

test('gönderilmemiş yapı kaydı varken silme yapılmaz; görüntüleme yetkisinde silinemez', async () => {
  const { server, c, req } = await setup();
  server.down = true;req.manufacturers.push({ name: 'C', email: '' });req.items.push({ id: 'l1C', modelKey: 'kol:1', manufacturer: 'C', price: '', approved: false, dropped: false, rev: 0, history: [] });c.api.qSave(req);await c.flush();
  assert.equal(c.api.qRemoveModels(req, ['kol:1']), null);assert.ok(req.items.some(item => item.id === 'l1A'));
  assert.ok(c.toasts.some(text => text.includes('kaydediliyor')));
  const v = await setup();v.c.ctx.__canEdit = false;assert.equal(v.c.api.qRemoveModels(v.req, ['kol:1']), null);assert.equal(v.c.ctx.__viewOnly, 1);
});

/* ---------- Arayüz sözleşmesi (pricing-desk.js, selection-action-bar.js) ---------- */
const DESK = fs.readFileSync(path.join(__dirname, '..', 'public', 'pricing-desk.js'), 'utf8');
const BAR = fs.readFileSync(path.join(__dirname, '..', 'public', 'selection-action-bar.js'), 'utf8');
const UI_CSS = fs.readFileSync(path.join(__dirname, '..', 'public', 'ui-components.css'), 'utf8');
test('seçim CP gibi: satır seçici şerit, başlıkta tümünü seç, Shift aralığı, Ctrl+C, Delete onaylı, Esc temizler, Ctrl+Z geri alır', () => {
  assert.match(DESK, /<input type="checkbox" class="rowChk pdRowChk" data-pd-select="\$\{esc\(model\.modelKey\)\}" tabindex="-1"/);
  assert.match(DESK, /<span class="pdSelectAllWrap"><input type="checkbox" class="rowChk pdSelectAll" data-pd-select-all/, 'başlık kutusu sarmalayıcıda (ortak :has(>input) kuralı başlık dolgusunu sıfırlamaz)');
  assert.match(DESK, /anchor=models\.findIndex\(model=>model\.modelKey===state\.selectAnchor\.get\(req\.id\)\);/, 'Shift çapası model anahtarı (sıralama/filtre sonrası yanlış aralık yok)');
  assert.match(DESK, /state\.selectAnchor\.set\(req\.id,box\.dataset\.pdSelect\);/);
  assert.match(DESK, /if\(count&&mod&&key==='c'&&!textSelected\)\{event\.preventDefault\(\);event\.stopPropagation\(\);void copySelected\(view\);return;\}/);
  assert.match(DESK, /if\(count&&event\.key==='Delete'&&!mod\)\{event\.preventDefault\(\);deleteSelected\(view\);return;\}/);
  assert.doesNotMatch(DESK, /Backspace'\)&&!mod/, 'Backspace yanlışlıkla silmez');
  assert.match(DESK, /if\(!window\.confirm\(L\(`\$\{models\.length\} model fiyat talebinden silinsin mi\?/, 'silme her zaman onay sorar');
  assert.match(DESK, /input:not\(:disabled\):not\(\.pdRowChk\),button/, 'sanal Tab gezinmesi seçim kutusuna takılmaz');
  assert.match(DESK, /function pruneSelection\(req,models\)/);assert.match(DESK, /pruneSelection\(req,matrix\.models\);/, 'filtreyle gizlenen model seçimden düşer (gizli satır silinmez)');
  assert.match(DESK, /if\(group\.kind==='remove'\)\{\n\s*const restored=api\.restoreModels\(group\.record\)/);
  assert.match(UI_CSS, /tr\.pdRowSelected>td:not\(\.isBest\):not\(\.isApproved\) \{background-color:var\(--ui-selected\) !important\}/, 'seçili satır tonu ortak Manifest katmanında');
});
test('ortak seçim çubuğu Fiyat Masası için "model seçili · Kopyala · Sil" gösterir; × seçimi temizler', () => {
  assert.match(BAR, /if\(key==='quotations'\)return Number\(root\.BLPricingDesk\?\.selectedCount\?\.\(\)\)\|\|0;/);
  assert.match(BAR, /quotations:\{unit:\['model seçili','models selected'\],actions:\[\['copy','pdCopySelectedBtn'\],\['delete','pdDeleteSelectedBtn'\]\]\}/);
  assert.match(BAR, /delete:\{icon:'#i-trash',label:\['Sil','Delete'\]\}/);
  assert.match(BAR, /if\(lastKey==='quotations'\)root\.BLPricingDesk\?\.clearSelection\?\.\(\);else root\.BLManagedSelection\?\.clear\(lastKey\);/);
  assert.match(DESK, /id="pdCopySelectedBtn"/);assert.match(DESK, /\$\{canEdit\?`<button type="button" id="pdDeleteSelectedBtn"/, 'görüntüleme yetkisinde Sil yok');
});
test('seçim çubuğunun sayım sorgusu seçim yokken sıfır maliyetlidir (yerleşim ölçümü / matris eşlemesi yok)', () => {
  const fn = DESK.slice(DESK.indexOf('  function selectedCountNow(){'), DESK.indexOf('\n  }', DESK.indexOf('  function selectedCountNow(){')));
  assert.match(fn, /if\(!state\.selection\.size\)return 0;/);
  assert.doesNotMatch(fn, /matrixCurrent|getClientRects|getBoundingClientRect|offsetParent/);
  assert.doesNotMatch(DESK.slice(DESK.indexOf('  function activeMatrixView(){'), DESK.indexOf('\n', DESK.indexOf('  function activeMatrixView(){'))), /getClientRects|offsetParent/);
  assert.match(DESK, /selectedCount:selectedCountNow,/);
});

/* ---------- Analiz filtreleri (v2026-12-02) ---------- */
test('Analiz filtreleri BL genelindeki düğme + ortak panel; tek panel, dışarı tıklama/Esc kapatır; MB Ay boyutu', () => {
  assert.doesNotMatch(DESK, /<details class="pdFilter/, 'yerel <details> listeleri yok (üst üste açılıp kapanmıyordu)');
  assert.match(DESK, /class="navActionBtn dimFilterBtn\$\{chosen\.length\?' hasFilter':''\}" data-pd-afilter-open=/);
  assert.match(DESK, /function openValueFilter\(\{anchor,label,values,current=null/);
  assert.match(DESK, /openValueFilter\(\{anchor:button,label:filterDimLabel\(dim\),current,extraClass:'pdAnalysisFilterPanel'/);
  assert.match(DESK, /openValueFilter\(\{anchor,label:matrixFilterLabel\(dim\),values:values\.map/, 'matris başlık filtresi aynı paneli kullanır');
  const open = DESK.slice(DESK.indexOf('  function openValueFilter('), DESK.indexOf('  function openMatrixFilter('));
  assert.match(open, /closeMatrixFilter\(\);/, 'yeni panel açılmadan önceki kapanır');
  assert.match(open, /matrixFilterDocHandler=event=>\{if\(matrixFilterPanel&&!matrixFilterPanel\.contains\(event\.target\)&&!anchor\?\.contains\?\.\(event\.target\)\)closeMatrixFilter\(\);\};/);
  assert.match(open, /if\(event\.key==='Escape'\)/);
  assert.match(DESK, /const FILTER_DIMS=\['season','inStoreMonth','classification'/);
  assert.match(DESK, /inStoreMonth:mbMonthKey\(req,line\)/);
  assert.match(UI_CSS, /html\[data-ui-system="manifest"\] \.pdFilters \.dimFilterBtn\.hasFilter/, 'düğme görünümü CP/Siparişler ile ortak');
});
test('MB Ay değeri dilden bağımsız YYYY-MM; panelde aktif dilde ay adı', () => {
  const block = DESK.slice(DESK.indexOf('  const mbMonthFormats='), DESK.indexOf('  function filterDimLabel('));
  const make = (lang, monthCode) => new Function('Q', 'isEn', `${block};return {mbMonthKey,mbMonthDisplay};`)(() => ({ fieldRaw: (req, line) => line.inStoreMonth, monthCode }), () => lang === 'en');
  const tr = make('tr', raw => ({ '202706': '202706', 'HAZİRAN 2027': '202706', 'x': '' })[raw] || '');
  assert.equal(tr.mbMonthKey({}, { inStoreMonth: 'HAZİRAN 2027' }), '2027-06');
  assert.equal(tr.mbMonthKey({}, { inStoreMonth: '202706' }), '2027-06', 'farklı yazımlar tek değerde birleşir');
  assert.equal(tr.mbMonthKey({}, { inStoreMonth: 'x' }), '—');
  assert.match(tr.mbMonthDisplay('2027-06'), /Haziran 2027/i);
  assert.match(make('en', () => '').mbMonthDisplay('2027-06'), /June 2027/);
  assert.equal(tr.mbMonthDisplay('—'), '—');
});

/* ---------- Codex incelemesi (PR #1324) ---------- */
test('karışık seçim: satırlı ve bekleyen model birlikte silinir ve geri alınır (sunucu yanıtı bekleyen modeli geri getirmez)', async () => {
  const { server, c, req } = await setup();
  const result = c.api.qRemoveModels(req, ['kol:1', 'kol:9']);assert.equal(await result.done, true);await c.advance(5000);
  assert.equal(server.requests.get('q1').models.some(model => model.modelKey === 'kol:9'), false, 'bekleyen model sunucuda da kalkar');
  assert.equal(c.api.qLoad().requests[0].models.some(model => model.modelKey === 'kol:9'), false);
  await c.api.qRestoreModels(result.record).done;await c.advance(5000);
  assert.equal(server.requests.get('q1').models.some(model => model.modelKey === 'kol:9'), true);
  assert.ok(c.api.qLoad().requests[0].items.some(item => item.id === 'l1A'));
});
test('yolda olan silme isteği bekleyen iştir (kapanış koruması uyarır)', async () => {
  const { server, c, req } = await setup();
  let release;const gate = new Promise(resolve => { release = resolve; });const handle = server.handle;
  server.handle = async (url, options) => { if (/lines\/removed$/.test(url)) await gate; return handle(url, options); };
  c.ctx.__server = async (url, options) => server.handle(url, options);
  const result = c.api.qRemoveModels(req, ['kol:1']);await c.flush();
  assert.equal(c.api.qHasUnsavedWork(), true);
  release();await result.done;await c.flush();
  assert.equal(c.api.qHasUnsavedWork(), false);
});

/* ---------- Turlar ve Geçmiş kaldırıldı (v2026-12-02, kullanıcı kararı) ---------- */
test('Fiyat Masası yalnız Masa ve Analiz; tur işlevi (rozet, pazarlık çipi, yeni tur) ve H kısayolu yok; eski geçmiş penceresi Koleksiyon/CP için kalır', () => {
  assert.match(DESK, /const TABS=\['desk','analysis'\];/);
  assert.match(DESK, /const TAB_LABELS=\{desk:\['Masa','Desk'\],analysis:\['Analiz','Analysis'\]\};/);
  for (const gone of ['renderRounds', 'renderHistory', 'openRoundPanel', 'data-pd-round', 'pdRoundBadge', 'requestGain', "openTab('history'", 'setHistoryContext', "'first','İlk tur teklifi'"]) assert.equal(DESK.includes(gone), false, gone);
  const Q_SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'quotations.js'), 'utf8');
  assert.match(Q_SRC, /async function openPricingHistoryWorkspace\(rows=null\)\{if\(Array\.isArray\(rows\)&&rows\.length\)return openPriceHistory\(rows\);/);
  assert.equal(Q_SRC.includes('data-q-open-history'), false);
});
