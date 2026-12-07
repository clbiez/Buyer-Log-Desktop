'use strict';
/* E2E hızlandırma 2026-12-06 (akış F): textKey tek geçişli katlama, eski
   7× split/join zinciriyle birebir aynı anahtarı üretir (görsel kimliği
   eşleşmesi değişmez). */
const test = require('node:test');
const assert = require('node:assert/strict');
const resolver = require('../server/lib/model-image-identity-resolver');

function referenceTextKey(value) {
  let text = String(value == null ? '' : value).trim().toUpperCase();
  [['İ', 'I'], ['I', 'I'], ['Ş', 'S'], ['Ç', 'C'], ['Ö', 'O'], ['Ü', 'U'], ['Ğ', 'G']] // i18n-ignore
    .forEach(([a, b]) => { text = text.split(a).join(b); });
  return text.replace(/\s+/g, ' ').trim();
}

test('textKey eski split/join katlamasıyla birebir aynı', () => {
  const corpus = ['GARFIELD-1-YD', 'KK.BDY,GARFIELD-1-YD', 'şahin çiçek', 'ÖZGÜR ĞÜNEŞ', 'ışık iğne', 'İ', 'ı', 'i', // i18n-ignore
    '  a \t b  ', 'ǅ', 'ß', 'ﬁ', 'İ̇', '', null, undefined, 12, '0012.0', 'ŞŞİİ\tÇç']; // i18n-ignore
  for (const value of corpus) assert.equal(resolver.textKey(value), referenceTextKey(value), JSON.stringify(value));
  assert.equal(resolver.orderCodeKey('0012.0'), '12');
});
