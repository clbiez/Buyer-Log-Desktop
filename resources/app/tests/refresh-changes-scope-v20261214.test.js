'use strict';

/* P1 kapsam sınırı: "Son bakışımdan beri ne değişti" ucu (/api/refresh-changes)
   gerçek server/server.js sürecinde, yalıtılmış veri kökleriyle denenir.
   · Aynı ortak ASAS çıktısını yenileyen iki buyer: her biri yalnız kendi
     veri kapsamındaki (CP satır yetkisi) değişiklikleri görür; diğerinin
     sipariş kodu, model adı veya sayacı yanıta sızmaz.
   · 'source' yetkisi olmayan kullanıcı eski /api/refresh-history ucuna
     erişemez (403), yeni uca ise yalnız kendi (boş) geçmişiyle erişir.
   · "Gördüm" işareti kullanıcı başınadır ve yalnız var olan kayda ilerler. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startServer } = require('./helpers/multi-user-access-server');

const meta = buyer => ({ source: 'ASAS', colour: 'Siyah', colourCode: '001', buyer, mag: 'Demo', mmyg: 'Demo', buyingGroup: 'Demo', season: '27Y' }); // i18n-ignore
const ECE = 'Ece B.', MERT = 'Mert Y.';
const history = {
  _revision: 2,
  items: [
    { id: 'refresh_b', createdAt: '2027-01-02T09:00:00.000Z', details: [
      { ...meta(ECE), ocode: 7100001, modelName: 'ECE-MODEL-1', changeType: 'Ex-Factory değişti', field: 'Ex-Factory', before: '01.03.2027', after: '15.03.2027' }, // i18n-ignore
      { ...meta(MERT), ocode: 7200001, modelName: 'MERT-MODEL-1', changeType: 'Ex-Factory değişti', field: 'Ex-Factory', before: '01.03.2027', after: '30.03.2027' }, // i18n-ignore
      { ...meta(MERT), ocode: 7200002, modelName: 'MERT-MODEL-2', changeType: 'Artık görünmüyor', field: 'Sipariş kaydı', before: 'Mevcut kayıt', after: '' }, // i18n-ignore
      // Eşleşmeyen Antrepo satırı (meta boş): kapsamlı kullanıcıda hiç görünmez.
      { source: 'Antrepo', ocode: 7300001, modelName: 'ORPHAN-ANTREPO', changeType: 'Statü değişti', field: 'Statü', before: 'A', after: 'B' }, // i18n-ignore
    ] },
    { id: 'refresh_a', createdAt: '2027-01-01T09:00:00.000Z', details: [
      { ...meta(ECE), ocode: 7100002, modelName: 'ECE-MODEL-2', changeType: 'Retail değişti', field: 'Retail', before: '01.05.2027', after: '10.05.2027' }, // i18n-ignore
      { ...meta(MERT), ocode: 7200003, modelName: 'MERT-MODEL-3', changeType: 'Yeni görünen', field: 'Sipariş kaydı', before: '', after: 'Yeni kayıt' }, // i18n-ignore
    ] },
  ],
};
function seedHistory(server, userId) {
  const dir = path.join(server.auth, 'user-source-data', userId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'source-refresh-history.json'), JSON.stringify(history));
}
const leaks = (body, codes) => codes.filter(code => JSON.stringify(body).includes(code));

test('iki buyer aynı geçmişte yalnız kendi kapsamını görür; source yetkisiz kullanıcı eski uca erişemez', async t => {
  const server = await startServer(t, {
    users: [
      { id: 'b1', dataScope: { mode: 'CUSTOM', buyers: [ECE], mags: [], mmygs: [], buyingGroups: [] } },
      { id: 'b2', dataScope: { mode: 'CUSTOM', buyers: [MERT], mags: [], mmygs: [], buyingGroups: [] } },
      { id: 'nosrc', role: 'manager', dataScope: { mode: 'CUSTOM', buyers: [ECE], mags: [], mmygs: [], buyingGroups: [] } },
    ],
    transform: store => {
      // nosrc: Genel Bakış var, Veri Yönetimi (SOURCE_DATA.*) yok.
      const user = store.users.find(item => item.id === 'nosrc');
      user.systemRole = 'manager'; user.role = 'manager';
      store.iam.roles.manager.permissions = store.iam.roles.manager.permissions.filter(code => !code.startsWith('SOURCE_DATA.'));
    },
  });
  for (const id of ['b1', 'b2', 'nosrc']) seedHistory(server, id);
  const [b1, b2, nosrc] = await Promise.all(['b1', 'b2', 'nosrc'].map(id => server.login(id)));

  const [r1, r2] = await Promise.all([b1.get('/api/refresh-changes'), b2.get('/api/refresh-changes')]);
  assert.equal(r1.status, 200, JSON.stringify(r1.body)); assert.equal(r2.status, 200, JSON.stringify(r2.body));
  assert.equal(r1.body.mode, 'first-use');
  assert.deepEqual(r1.body.page.items.map(item => `${item.ocode}:${item.type}`), ['7100001:EX_FACTORY_LATER', '7100002:RETAIL']);
  assert.deepEqual(r2.body.page.items.map(item => `${item.ocode}:${item.type}`), ['7200001:EX_FACTORY_LATER', '7200002:DISAPPEARED', '7200003:APPEARED']);
  assert.deepEqual(leaks(r1.body, ['7200001', '7200002', '7200003', 'MERT-MODEL', MERT, '7300001', 'ORPHAN']), [], 'b1 yanıtında b2 kapsamı yok');
  assert.deepEqual(leaks(r2.body, ['7100001', '7100002', 'ECE-MODEL', ECE, '7300001', 'ORPHAN']), [], 'b2 yanıtında b1 kapsamı yok');
  assert.equal(r1.body.total, 2); assert.equal(r1.body.counts.DISAPPEARED, 0, 'b2 kaybolan siparişi b1 sayacına girmez');
  assert.equal(r1.body.otherChangeCount, 0, 'kapsam dışı/Antrepo satırları "diğer" sayacına da girmez');

  // source yetkisiz kullanıcı: eski uç kapalı kalır; yeni uç yalnız kendi kapsamını verir.
  assert.equal((await nosrc.get('/api/refresh-history')).status, 403);
  assert.equal((await nosrc.del('/api/refresh-history')).status, 403);
  const own = await nosrc.get('/api/refresh-changes');
  assert.equal(own.status, 200);
  assert.deepEqual(leaks(own.body, ['7200001', 'MERT-MODEL', 'ORPHAN']), []);
  // Varsayılan buyer rolü SOURCE_DATA.VIEW taşır: eski uç bu kullanıcılar için değişmeden açık.
  assert.equal((await b1.get('/api/refresh-history')).status, 200);

  // Sayfalama ve tür filtresi sunucuda uygulanır.
  const paged = await b2.get('/api/refresh-changes?type=DISAPPEARED&limit=1');
  assert.deepEqual(paged.body.page, { ...paged.body.page, type: 'DISAPPEARED', limit: 1, total: 1 });

  // Gördüm: kullanıcı başına; bilinmeyen kimlik reddedilir.
  assert.equal((await b1.post('/api/refresh-changes/seen', { id: 'refresh_x' })).status, 409);
  assert.equal((await b1.post('/api/refresh-changes/seen', { id: 'refresh_b' })).status, 200);
  const after = await Promise.all([b1.get('/api/refresh-changes'), b2.get('/api/refresh-changes')]);
  assert.equal(after[0].body.mode, 'up-to-date'); assert.equal(after[0].body.total, 0);
  assert.equal(after[1].body.mode, 'first-use', 'b1 işareti b2yi etkilemez');
  assert.equal((await b1.post('/api/refresh-changes/seen', { id: 'refresh_a' })).status, 200);
  const since = await b1.get('/api/refresh-changes');
  assert.equal(since.body.mode, 'since-seen');
  assert.deepEqual(since.body.page.items.map(item => item.ocode), ['7100001']);
});
