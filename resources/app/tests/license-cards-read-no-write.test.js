'use strict';
// Lisans Kartları ekranının GET'i (discover force:false) yalnız ilk keşifte yazar.
// Kartlar başlatıldıktan sonraki her açılış (yeniden başlatma / veri yenileme / başka
// kullanıcı) override'a yazmamalı: global _revision compute okuma kimliğine girer ve
// gereksiz bir artış Backlog / Global Flow hesaplarını baştan çalıştırır (C2, 2026-12-06).
const test = require('node:test'), assert = require('node:assert/strict');
const { createLicenseCardService } = require('../server/lib/license-card-service');

function harness(rows) {
  let stored = { _revision: 0, _revisions: {} }, writes = 0;
  const changes = [];
  const source = { rows };
  const service = createLicenseCardService({
    loadOverrides: () => JSON.parse(JSON.stringify(stored)),
    saveOverrides: (next, expected) => {
      assert.equal(expected, stored._revision);
      writes++; stored = { ...JSON.parse(JSON.stringify(next)), _revision: stored._revision + 1 };
      return JSON.parse(JSON.stringify(stored));
    },
    getDiscoveryRows: async () => ({ module: 'cp', rows: source.rows }),
    changed: (_profile, entity, detail) => changes.push({ entity, detail }),
  });
  return { service, source, changes, get writes() { return writes; }, get stored() { return stored; } };
}
const user = id => ({ id, enabled: true });

test('first License Cards GET discovers and records cards once; it bumps the revision and notifies', async () => {
  const h = harness([{ License: 'DEMO A', Licensor: 'LIC A' }]);
  const result = await h.service.discover(user('a'), { force: false });
  assert.equal(result.added, 1);
  assert.equal(h.writes, 1);
  assert.equal(h.stored._revisions.licenseCards, 1);
  assert.equal(h.stored.licenseCards.initialized, true);
  assert.deepEqual(h.changes.map(c => c.entity), ['licenseCards']);
});

test('License Cards GET after initialization never writes, even with new source rows or another user', async () => {
  const h = harness([{ License: 'DEMO A', Licensor: 'LIC A' }]);
  await h.service.discover(user('a'), { force: false });
  const revision = h.stored._revision, section = h.stored._revisions.licenseCards, notified = h.changes.length;
  await h.service.discover(user('a'), { force: false });
  h.source.rows = [{ License: 'DEMO A', Licensor: 'LIC A' }, { License: 'DEMO B', Licensor: 'LIC B' }];
  const other = await h.service.discover(user('b'), { force: false });
  assert.equal(other.added, 0);
  assert.equal(h.writes, 1);
  assert.equal(h.stored._revision, revision);
  assert.equal(h.stored._revisions.licenseCards, section);
  assert.equal(h.changes.length, notified);
});

test('explicit refresh still records a newly discovered card, bumps the revision and notifies', async () => {
  const h = harness([{ License: 'DEMO A', Licensor: 'LIC A' }]);
  await h.service.discover(user('a'), { force: false });
  h.source.rows = [{ License: 'DEMO A', Licensor: 'LIC A' }, { License: 'DEMO B', Licensor: 'LIC B' }];
  const result = await h.service.discover(user('a'), { force: true });
  assert.equal(result.added, 1);
  assert.equal(h.writes, 2);
  assert.equal(h.stored._revisions.licenseCards, 2);
  assert.equal(h.changes.at(-1).entity, 'licenseCards');
  assert.equal(h.changes.at(-1).detail.added, 1);
});
