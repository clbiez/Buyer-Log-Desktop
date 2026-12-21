'use strict';
/* Fiyat Masası — sunucu kesintisinde elle eklenen üretici ve fiyatlarının silinmesi (P0, v2026-12-01).

   Saha: sunucu bellek yetersizliğiyle ~1,5 dakikada bir çöküp yeniden başlarken kullanıcı Fiyat
   Masası'nda tablodan üretici ekledi ve fiyatlarını girdi; kayıtlar üç kez silindi.

   Kök neden (istemci kayıt kuyruğu, public/quotations.js):
   1) Üretici ekleme yapısal kayıttır (tam PUT). Ağ hatasında PUT yeniden denenmiyordu; sayaç
      düşüyor, beklenen hâl (qExpectedState) ise üretici gönderilmiş gibi kalıyordu.
   2) Yeni satıra girilen fiyat satır olayı (PATCH) olarak gidiyordu; sunucu satırı tanımadığı
      için 404 → istemci kalıcı hata sayıp sunucu hâline dönüyordu: üretici ve fiyatlar silindi.
   3) Satır olayı geçici hatada 8 denemeden (~2,5 dk) sonra vazgeçip yine sunucu hâline dönüyordu;
      sunucunun ardışık çöküşlerinde girilen fiyat kayboluyordu.

   Bu dosya istemci kodunu (gerçek kaynak dilimleri) sahte bir sunucuya karşı çalıştırır. */
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'public', 'quotations.js'), 'utf8');
const slice = (from, to) => { const a = SOURCE.indexOf(from), b = SOURCE.indexOf(to, a + 1); assert.ok(a >= 0 && b > a, 'dilim bulunamadı: ' + from); return SOURCE.slice(a, b); };
const clone = value => JSON.parse(JSON.stringify(value));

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
      server.requests.set(id, next);return { request: clone(next) };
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
    const qNormalizeRequest=req=>JSON.parse(JSON.stringify(req)),qTrackOwners=req=>req,qPersistLocal=()=>true;
    function qLoad(){return qState;}
    function qQueue(task){qSaveQueue=qSaveQueue.then(task,task);return qSaveQueue;}
    async function qApi(url,options){return this.__server(url,options);}
    const qOpenWorkspaceSignature=()=>'',qRefreshOpenWorkspace=()=>{},qProjectForeignLineEdits=()=>{};
    ${slice('  function qMergeRequestInPlace(', '\n  // Quotation içeriği ile durum')}
    this.api={qSave,qHydrateShared,qLoad,qHasUnsavedWork,qSyncStatus,qLineUnsaved,serverState:qServerState};`, ctx);
  ctx.__server = async (url, options) => server.handle(url, options);
  const flush = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); };
  // Sahte saat: zamanlayıcıları sırayla çalıştırır (yeniden denemeler), her adımda kuyruğu boşaltır.
  const advance = async (ms) => { const end = now + ms;await flush();for (;;) { timers.sort((a, b) => a.at - b.at);const next = timers[0];if (!next || next.at > end) break;timers.shift();now = next.at;next.fn();await flush(); }now = end;await flush(); };
  return { api: ctx.api, toasts, advance, flush, timers, listeners, ctx };
}

const SERVER_REQUEST = { id: 'q1', source: 'collection', status: 'active', ownerId: 'u1', note: '', capacityConfirmed: false, sortOrder: 0, models: [],
  manufacturers: [{ name: 'A', email: '' }], items: [{ id: 'a1', modelKey: 'kol:1', manufacturer: 'A', price: '3', approved: false, dropped: false, rev: 1, history: [] }] };

async function setup() {
  const server = fakeServer([SERVER_REQUEST]), c = client(server);
  await c.api.qHydrateShared(true);
  return { server, c, req: c.api.qLoad().requests[0] };
}
function addManufacturer(req, name, lineId) {
  req.manufacturers.push({ name, email: '' });
  req.items.push({ id: lineId, modelKey: 'kol:1', manufacturer: name, price: '', approved: false, dropped: false, rev: 0, history: [] });
}

test('sunucu çökükken eklenen üretici ve fiyatı sunucu dönünce kaydedilir, silinmez', async () => {
  const { server, c, req } = await setup();
  server.down = true;
  addManufacturer(req, 'B', 'b1');c.api.qSave(req);await c.flush();
  req.items.find(item => item.id === 'b1').price = '5';c.api.qSave(req);await c.flush();
  assert.equal(c.api.qHasUnsavedWork(), true, 'kaydedilemeyen yapı/fiyat bekleyen iş olarak görünür (kapanış uyarısı)');
  assert.equal(c.api.qLineUnsaved('q1', 'b1'), true, 'yeni üreticinin hücresi kaydedilmedi olarak işaretlenir');assert.equal(c.api.qLineUnsaved('q1', 'a1'), false);
  await c.advance(60000);           // sunucu hâlâ çökük: denemeler sürer, yerel kayıt durur
  assert.ok(c.api.qLoad().requests[0].items.some(item => item.id === 'b1'), 'çökükken yerel üretici satırı silinmez');
  server.down = false;
  await c.advance(120000);
  const saved = server.requests.get('q1');
  assert.ok(saved.manufacturers.some(m => m.name === 'B'), 'üretici sunucuya ulaşır');
  assert.equal(saved.items.find(item => item.id === 'b1')?.price, '5', 'yeni satırın fiyatı sunucuya ulaşır');
  const local = c.api.qLoad().requests[0];
  assert.equal(local.items.find(item => item.id === 'b1')?.price, '5', 'ekrandaki kayıt korunur');
  assert.equal(c.api.qHasUnsavedWork(), false);
  assert.ok(!server.calls.includes('404 PATCH /api/quotations/q1/lines/b1'), 'sunucunun tanımadığı satır için PATCH gönderilmez (404 olmaz)');
});

test('yapısal kayıt bekliyorken sunucudan gelen yenileme (hydrate) yerel üreticiyi ezmez', async () => {
  const { server, c, req } = await setup();
  server.down = true;addManufacturer(req, 'B', 'b1');c.api.qSave(req);await c.flush();
  server.down = false;await c.api.qHydrateShared(true);
  assert.ok(c.api.qLoad().requests[0].items.some(item => item.id === 'b1'), 'hydrate gönderilmemiş üreticiyi silmez');
  await c.advance(120000);
  assert.ok(server.requests.get('q1').items.some(item => item.id === 'b1'));
});

test('mevcut satırın fiyatı uzun kesintide (ardışık çöküşler) vazgeçilmeden kaydedilir', async () => {
  const { server, c, req } = await setup();
  server.down = true;req.items[0].price = '4';c.api.qSave(req);await c.flush();
  await c.advance(10 * 60 * 1000);  // 10 dakika kesinti (eski kod ~2,5 dk sonra sunucu hâline dönüp fiyatı siliyordu)
  assert.equal(c.api.qLoad().requests[0].items[0].price, '4', 'kesinti boyunca fiyat ekranda kalır');
  assert.equal(c.api.qLineUnsaved('q1', 'a1'), true, 'kaydedilmedi olarak işaretli');
  server.down = false;await c.advance(60000);
  assert.equal(server.requests.get('q1').items[0].price, '4');assert.equal(c.api.qHasUnsavedWork(), false);
});

test('başka cihazda silinmiş (sunucunun bildiği) satırda 404 eskisi gibi sunucu hâline döner', async () => {
  const { server, c, req } = await setup();
  server.requests.get('q1').items = [];   // satır sunucuda kalıcı olarak yok (sunucu hâlinde biliniyordu)
  req.items[0].price = '9';c.api.qSave(req);await c.advance(5000);
  assert.equal(c.api.qLoad().requests[0].items.length, 0, 'kalıcı 404 gerçek sunucu hâlini gösterir');
  assert.equal(c.api.qHasUnsavedWork(), false);
});

test('çevrimdışıyken art arda başarısız kayıtlar tek bekleyen iş bırakır; bağlantı gelince kaydedilir ve sayaç sıfırlanır', async () => {
  const { server, c, req } = await setup();
  server.down = true;c.ctx.navigator.onLine = false;
  addManufacturer(req, 'B', 'b1');c.api.qSave(req);await c.flush();
  req.items.find(item => item.id === 'b1').price = '5';c.api.qSave(req);await c.flush();
  req.items.find(item => item.id === 'b1').price = '6';c.api.qSave(req);await c.flush();
  await c.advance(60000);assert.equal(c.api.qHasUnsavedWork(), true);
  server.down = false;c.ctx.navigator.onLine = true;c.listeners.online();
  await c.advance(5000);
  assert.equal(server.requests.get('q1').items.find(item => item.id === 'b1')?.price, '6');
  assert.equal(c.api.qHasUnsavedWork(), false, 'bekleyen yapı sayacı sızmaz (kapanış uyarısı takılı kalmaz)');
});

test('kalıcı hata (422) bekleyen denemeyi de bırakır; reddedilen değişiklik kaydedilmiş gibi ekranda kalmaz', async () => {
  const { server, c, req } = await setup();
  server.down = true;addManufacturer(req, 'B', 'b1');c.api.qSave(req);await c.flush();
  server.down = false;const handle = server.handle;
  server.handle = (url, options) => { if (options?.method === 'PUT') { const error = new Error('Geçersiz'); error.status = 422; throw error; } return handle(url, options); };
  await c.advance(5000);
  assert.equal(c.api.qHasUnsavedWork(), false, 'kalıcı hatada sayaç sıfırlanır');
  assert.ok(c.toasts.some(text => text.includes('Geçersiz')), 'kullanıcı kalıcı hatayı görür');
  assert.equal(c.api.qLoad().requests[0].items.some(item => item.id === 'b1'), false, 'sunucunun reddettiği satır gerçek sunucu hâline döner');
});

test('yarış: sunucu döndüğünde PUT bir kez daha 503 alırsa yeni satırın fiyatı PATCH ile 404’e gitmez, kayıp olmaz', async () => {
  const { server, c, req } = await setup();
  server.down = true;addManufacturer(req, 'B', 'b1');c.api.qSave(req);await c.flush();
  req.items.find(item => item.id === 'b1').price = '7';c.api.qSave(req);await c.flush();
  server.down = false;const handle = server.handle;let busy = 1;
  server.handle = (url, options) => { if (busy && options?.method === 'PUT') { busy--;server.calls.push('503 PUT ' + url);const error = new Error('busy');error.status = 503;throw error; } return handle(url, options); };
  await c.advance(120000);
  assert.ok(!server.calls.includes('404 PATCH /api/quotations/q1/lines/b1'), 'sunucunun tanımadığı satıra PATCH gönderilmez');
  assert.equal(server.requests.get('q1').items.find(item => item.id === 'b1')?.price, '7');
  assert.equal(c.api.qLoad().requests[0].items.find(item => item.id === 'b1')?.price, '7');
  assert.equal(c.api.qHasUnsavedWork(), false);
});

test('yapı kaydı beklerken başka kullanıcının girdiği fiyat yeniden denenen PUT ile eski değere ezilmez', async () => {
  const { server, c, req } = await setup();
  server.down = true;addManufacturer(req, 'B', 'b1');c.api.qSave(req);await c.flush();
  server.down = false;
  const line = server.requests.get('q1').items.find(item => item.id === 'a1');line.price = '8';line.rev = 2;   // B kullanıcısının PATCH'i
  await c.api.qHydrateShared(true);   // A canlı senkronla sunucu hâlini alır (yerel talep bekleyen yapı kaydı yüzünden birleşmez)
  await c.advance(120000);
  const saved = server.requests.get('q1');
  assert.equal(saved.items.find(item => item.id === 'a1').price, '8', "B'nin fiyatı korunur");
  assert.ok(saved.items.some(item => item.id === 'b1'), "A'nın eklediği üretici yine kaydedilir");
});

test('tarayıcı çevrimdışı bildirse de yerel sunucu dönünce kayıt zamanlayıcıyla tamamlanır', async () => {
  const { server, c, req } = await setup();
  server.down = true;c.ctx.navigator.onLine = false;
  addManufacturer(req, 'B', 'b1');c.api.qSave(req);await c.flush();
  req.items[0].price = '4';c.api.qSave(req);await c.flush();
  server.down = false;await c.advance(120000);   // "online" olayı gelmeden
  assert.ok(server.requests.get('q1').items.some(item => item.id === 'b1'));
  assert.equal(server.requests.get('q1').items[0].price, '4');
  assert.equal(c.api.qHasUnsavedWork(), false);
});

test('uzun kesintide kullanıcı bir kez açıkça uyarılır; değişiklik bırakılmaz', async () => {
  const { server, c, req } = await setup();
  server.down = true;req.items[0].price = '4';c.api.qSave(req);await c.flush();
  await c.advance(15 * 60 * 1000);
  assert.equal(c.toasts.filter(text => text.includes('uzun süredir')).length >= 1, true);
  assert.equal(c.api.qLoad().requests[0].items[0].price, '4');
});

// Opsiyon penceresi açıkken hydrate ve önceki fiyatın PATCH yanıtı satır nesnesini değiştirir.
function optionsClient(c) {
  vm.runInContext(`
    const qCanEditLine=()=>true,qViewOnlyNotice=()=>{},qNow=()=>new Date().toISOString(),qRefreshCollection=()=>{},qWritePriceToCollection=(req,line)=>{this.projected=line.price;};
    const qValidPrice=v=>qMoneyNumber(v)>0,qMoneyDisplay=v=>qMoneyNumber(v).toFixed(2);
    ${slice('  function qNormalizeOptions(', '  /* Üreticisi')}
    ${slice('  async function qFlushSaves(', '\n  qReady=')}
    ${slice('  function qApplyPrice(', '  /* Tablodan')}
    ${slice('  function qSaveLineOptions(', '  async function qApplyPricesBatch')}
    this.commit=qCommitLineOptions;
  `, c.ctx);
  return c.ctx.commit;
}
const draft = { priceLabel: 'Standart', priceNote: '250 gsm', options: [{ id: 'x', label: 'Hafif', price: '2,35', note: '230 gsm' }] };

test('opsiyon kaydı önceki fiyatın yanıtını bekler ve güncel satıra bir kez yazar', async () => {
  const { server, c, req } = await setup(), commit = optionsClient(c);
  const line = req.items[0];
  line.price='2.45';c.api.qSave(req);
  assert.equal(await commit(req, line, draft), 'saved');
  assert.notEqual(line,req.items[0]);
  const saved = server.requests.get(req.id).items[0];
  assert.equal(saved.price,'2.45');
  assert.deepEqual(saved.options,[{...draft.options[0],price:'2.35'}]);
  assert.equal(server.calls.filter(x=>x.startsWith('PUT')).length,1);
  await c.api.qHydrateShared(true);
  assert.equal(req.items[0].priceNote,'250 gsm');
});

test('ana fiyat yap, yeni taslağı tek PUT ile değiştirir ve eski fiyatı saklar', async () => {
  const { server, c, req } = await setup(), commit = optionsClient(c);
  const line = req.items[0];
  await c.api.qHydrateShared(true);
  assert.equal(await commit(req,line,draft,'x'),'saved');
  assert.deepEqual(server.calls.filter(x=>/^(PUT|PATCH)/.test(x)),['PUT /api/quotations/q1']);
  const saved = server.requests.get(req.id).items[0];
  assert.equal(saved.price,'2.35');
  assert.equal(saved.priceNote,'230 gsm');
  assert.deepEqual(saved.options,[{id:'x',label:'Standart',price:'3.00',note:'250 gsm'}]);
});

test('uzaktan değişmiş opsiyon ezilmez, bağlantı hatası başarılı kayıt sayılmaz', async () => {
  const { server, c, req } = await setup(), commit = optionsClient(c);
  const line = req.items[0];
  server.requests.get(req.id).items[0].priceNote='remote';
  await c.api.qHydrateShared(true);
  assert.equal(await commit(req,line,draft),'conflict');
  assert.equal(server.calls.filter(x=>x.startsWith('PUT')).length,0);
  server.down=true;
  assert.equal(await commit(req,req.items[0],draft),'pending');
  server.down=false;
  await c.advance(5000);
  assert.equal(server.requests.get(req.id).items[0].options[0].price,'2.35');
});

test('bağlantı geri geldiğinde ana fiyat sunucuda doğrulanıp Koleksiyona yansır', async () => {
  const { server, c, req } = await setup(), commit = optionsClient(c);
  server.down=true;
  assert.equal(await commit(req,req.items[0],draft,'x'),'pending');
  assert.equal(c.ctx.projected,undefined);
  server.down=false;
  await c.advance(5000);
  assert.equal(c.ctx.projected,'2.35');
});
