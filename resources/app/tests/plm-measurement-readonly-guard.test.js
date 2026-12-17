'use strict';

/* PLM ölçü tarafı: tablo adaptörü ve fark modülü saf kalır (ağ, dosya, DOM, saat yok)
   ve CoreNectum'a yalnız temel katmanın fetcher'larıyla gidilir. Uç kaydının salt
   okunur olduğu temelin kendi bekçisindedir (plm-endpoints assertReadOnlyRegistry,
   tests/plm-data-layer.test.js); burada kopyalanmaz. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const codeOnly = file => fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

test('ölçü tablosu adaptörü ve fark modülü saf kalır', () => {
  const adapter = codeOnly('server/lib/plm-measurement-table.js');
  assert.doesNotMatch(adapter, /\brequire\s*\(/, 'adaptör bağımlılık yüklemez');
  assert.doesNotMatch(adapter, /https?:\/\/|coreNectumResultData/, 'adaptör ham PLM yanıtı ve uç noktası bilmez');
  const diff = codeOnly('public/plm-measurement-diff.js');
  assert.doesNotMatch(diff, /\b(require|fetch|XMLHttpRequest|localStorage|document|Date)\b\s*[.(]/, 'fark modülü ağ/DOM/saat kullanmaz');
});

test('ölçü route\'u PLM\'ye yalnız temel katmanın fetcher\'larıyla gider', () => {
  const routes = codeOnly('server/routes/plm-measurement-routes.js');
  assert.doesNotMatch(routes, /corenectum-api-client|https?:\/\/|\bfetch\s*\(/);
  for (const call of routes.matchAll(/\bapi\.(\w+)\(/g)) {
    assert.ok(['findStyleByPlmCode', 'modelInfo', 'measurementInfo', 'measurementDetail', 'patternMeasurementInfo', 'patternMeasurementDetail', 'patternWhereUsed'].includes(call[1]), call[1]);
  }
});
