'use strict';

/* PLM ölçü / blok kalıp tarafı yalnız okur. CoreNectum'da bu alanda yazma uçları
   var (BulkProcess, Delete, Passive, Publish, LoadRevision…): sunucu kodunda
   ölçü veya kalıp ile ilgili bir CoreNectum yolu yalnız Get… okuması olabilir.
   Ayrıca ölçü normalizasyonu ve fark modülü saf kalır (ağ, dosya, DOM yok). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const WRITE_VERBS = /BulkProcess|Delete|Passive|Publish|LoadRevision|Save|Update|Upsert|Insert|Remove|Create|Copy|Import|Approve|Activate/;

function jsFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { if (entry.name !== 'node_modules' && entry.name !== 'data') out.push(...jsFiles(full)); }
    else if (entry.isFile() && /\.(c|m)?js$/.test(entry.name)) out.push(full);
  }
  return out;
}

test('sunucudaki ölçü/kalıp CoreNectum yolları yalnız Get… okumasıdır', () => {
  const offenders = [];
  for (const file of jsFiles(path.join(ROOT, 'server'))) {
    const source = fs.readFileSync(file, 'utf8');
    for (const match of source.matchAll(/\b(StyleMainInformation|PatternOperation|ModelMainInformation)\/([A-Za-z]+)/g)) {
      const [, area, action] = match;
      if (area !== 'PatternOperation' && !/Measurement|Pattern/.test(action)) continue;
      if (!/^Get[A-Z]/.test(action) || WRITE_VERBS.test(action)) offenders.push(`${path.relative(ROOT, file)}: ${area}/${action}`);
    }
  }
  assert.deepEqual(offenders, [], `yazma ucu: ${offenders.join(', ')}`);
});

test('bekçi deseni yazma uçlarını yakalar, okuma uçlarını geçirir', () => {
  const allowed = action => /^Get[A-Z]/.test(action) && !WRITE_VERBS.test(action);
  for (const action of ['GetStyleMeasurementInformation', 'GetStyleMeasurementDetail', 'GetPatternMeasurementInformation', 'GetPatternMeasurementDetail', 'GetPatternWhereUsedList']) {
    assert.equal(allowed(action), true, action);
  }
  for (const action of ['StyleMeasurementBulkProcess', 'DeleteStyleMeasurementPom', 'PassiveStyleMeasurementSize', 'PublishPatternMeasurement', 'LoadRevisionStyleMeasurement', 'GetAndDeletePattern', 'SaveStyleMeasurement']) {
    assert.equal(allowed(action), false, action);
  }
});

const codeOnly = file => fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

test('ölçü normalizasyonu ve fark modülü saf kalır', () => {
  const normalizeSource = codeOnly('server/lib/plm-measurement-normalize.js');
  assert.doesNotMatch(normalizeSource, /\brequire\s*\(/, 'normalize modülü bağımlılık yüklemez');
  assert.doesNotMatch(normalizeSource, /https?:\/\//, 'normalize modülü uç noktası bilmez');
  const diffSource = codeOnly('public/plm-measurement-diff.js');
  assert.doesNotMatch(diffSource, /\b(require|fetch|XMLHttpRequest|localStorage|document|Date)\b\s*[.(]/, 'fark modülü ağ/DOM/saat kullanmaz');
});
