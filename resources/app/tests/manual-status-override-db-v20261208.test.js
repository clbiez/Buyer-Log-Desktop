'use strict';
/* Manuel statü kaydı: sabit liste doğrulaması, satır anahtarı, yazar oturumdan, kaldırma; geçersiz değer haritalara
   dokunmadan reddedilir (yarım yazım yok). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'buyerlog-manual-status-'));
Object.assign(process.env, {
  BUYER_LOG_SERVER_DATA_ROOT: path.join(root, 'data'),
  BUYER_LOG_DATA_ROOT: path.join(root, 'app'),
  BUYER_LOG_LOCAL_DATA_ROOT: path.join(root, 'local'),
  BUYER_LOG_CONFIG_PATH: path.join(root, 'config.json'),
});
const db = require('../server/db');
const parse = require('../server/lib/parse');

const CODE = 2002, MODEL = 'MODEL-2', CCODE = 'C02';
const lineKey = parse.orderLineKey(CODE, MODEL, CCODE);
const TRANSIT = 'Yol Operasyonları'; // i18n-ignore

test('kaydedilir (yazar oturumdan, taban değerlerle), kaldırılır', () => {
  const actor = { id: 'u-1', name: 'Kullanıcı 1' };
  let saved = db.patchOrderOverride(CODE, { model: MODEL, ccode: CCODE, status: { status: 'yol operasyonları', note: ' gemiye yüklendi ', sourceStatus: 'Üretimde', sourceLoadedQty: 0, by: 'sahte' } }, null, null, { actor });
  const record = saved.overrides.statusmap[lineKey];
  assert.equal(record.status, TRANSIT, 'listedeki kanonik metin saklanır');
  assert.equal(record.note, 'gemiye yüklendi');
  assert.equal(record.sourceStatus, 'Üretimde');
  assert.equal(record.sourceLoadedQty, 0);
  assert.equal(record.by, 'u-1', 'istemcinin yazar alanı kabul edilmez');
  assert.equal(record.byName, 'Kullanıcı 1');
  saved = db.patchOrderOverride(CODE, { model: MODEL, ccode: CCODE, status: null }, null, null, { actor });
  assert.equal(saved.overrides.statusmap[lineKey], undefined);
});

test('liste dışı statü ve satır kimliği olmayan yazım reddedilir; başka alan da yazılmaz', () => {
  const before = db.loadOverrides();
  assert.throws(() => db.patchOrderOverride(CODE, { model: MODEL, ccode: CCODE, subManufacturer: 'X', status: { status: 'Uydurma' } }), { code: 'VALIDATION_ERROR' });
  assert.throws(() => db.patchOrderOverride(CODE, { status: { status: TRANSIT } }), { code: 'VALIDATION_ERROR' });
  const after = db.loadOverrides();
  assert.equal(after.submap[lineKey], before.submap[lineKey]);
  assert.equal(after._revisions.orders, before._revisions.orders);
});
