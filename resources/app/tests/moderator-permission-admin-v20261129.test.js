'use strict';

/* MODERATÖR YETKİ YÖNETİMİ (v2026-11-29): Moderatör hem Koleksiyon izinlerini
   (sahip adına görüntüleme/düzenleme) hem Fiyat Masası ekibini tek pencereden
   yönetir. Gerçek server.js süreci; demo kullanıcılar, gerçek iş verisi yok.
   - Tüm Koleksiyon izinleri yalnız Moderatör (+COLLECTIONS.MANAGE) tarafından
     listelenir; diğer kullanıcılar 403 alır ve başkasının izin listesini görmez.
   - Yazım mevcut sahip adına izin yolundan geçer (updateCollectionPermission).
   - Fiyat Masası ekibi rotası '/api/quotations/:id' rotasına düşmez. */

const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers/multi-user-access-server');

const USERS = [{ id: 'o1' }, { id: 'o2' }, { id: 'b1' }, { id: 'mgr', role: 'manager' }];

test('Moderatör Koleksiyon izinlerini ve Fiyat Masası ekibini yönetir; diğerleri 403 alır', { timeout: 120000 }, async t => {
  const server = await startServer(t, { users: USERS });
  const mod = await server.login('demo.admin'), o1 = await server.login('o1'), b1 = await server.login('b1'), mgr = await server.login('mgr');

  for (const user of [o1, b1, mgr]) {
    const denied = await user.get('/api/collection-permissions-admin');
    assert.equal(denied.status, 403, `${user.id} tüm izinleri listeleyemez`);
    assert.equal(JSON.stringify(denied.body).includes('granteeId'), false);
  }
  const empty = await mod.get('/api/collection-permissions-admin');
  assert.equal(empty.status, 200, JSON.stringify(empty.body));
  assert.deepEqual(empty.body.grants, []);
  assert.deepEqual(empty.body.users.map(user => user.id).sort(), ['b1', 'mgr', 'moderator', 'o1', 'o2']);

  // Sahip adına izin: mevcut yazım yolu; liste günceldir ve izin etkilidir.
  assert.equal((await mod.put('/api/collection-permissions/b1', { level: 'view', ownerId: 'o1' })).status, 200);
  assert.equal((await mod.put('/api/collection-permissions/o2', { level: 'edit', ownerId: 'o1' })).status, 200);
  const listed = await mod.get('/api/collection-permissions-admin');
  assert.deepEqual(listed.body.grants.map(({ ownerId, granteeId, level }) => [ownerId, granteeId, level]).sort(), [['o1', 'b1', 'view'], ['o1', 'o2', 'edit']]);
  assert.equal((await b1.get('/api/collection-workspaces/o1')).status, 200, 'verilen görüntüleme izni etkili');
  assert.equal((await mod.del('/api/collection-permissions/b1', { ownerId: 'o1' })).status, 200);
  assert.equal((await b1.get('/api/collection-workspaces/o1')).status, 403, 'geri alınan izin etkisiz');

  // Fiyat Masası ekibi: yalnız Moderatör; rota kayıt rotasına düşmez.
  const team = await mod.put('/api/quotations/team', { members: { o1: 'edit', b1: 'view' }, revision: 0 });
  assert.equal(team.status, 200, JSON.stringify(team.body));
  assert.deepEqual(team.body.team.members, { b1: 'view', o1: 'edit' });
  assert.equal((await mgr.put('/api/quotations/team', { members: { mgr: 'edit' }, revision: team.body.team._revision })).status, 403);
  assert.equal((await mod.put('/api/quotations/team', { members: {}, revision: 0 })).status, 409, 'eski revizyon reddedilir');
  const read = await b1.get('/api/quotations');
  assert.deepEqual(read.body.team, { members: { b1: 'view', o1: 'edit' }, _revision: 1 });
});
