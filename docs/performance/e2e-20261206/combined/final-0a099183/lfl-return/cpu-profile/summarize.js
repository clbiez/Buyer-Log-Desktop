'use strict';
// LFL'ye dönüş (shipping → lfl) CPU profili özeti. Her koşu: 3 ısınma + 40 dönüş, 100 µs örnekleme.
// Değerler dönüş başına ortalama self süre (ms). (idle) hariç; (program) = tarayıcı içi iş (stil/yerleşim/boyama).
const fs = require('node:fs'), path = require('node:path');
const dir = process.argv[2] || __dirname, names = ['main-1', 'main-2', 'cand-1', 'cand-2'];
const J = names.map(n => JSON.parse(fs.readFileSync(path.join(dir, n + '.json'))));
const per = (j, test) => Object.entries(j.profileSelf).filter(([k]) => test(k)).reduce((a, [, v]) => a + v, 0) / j.profileN;
const rows = [
  ['JS + GC toplamı ((idle),(program) hariç)', k => !/^\((idle|program)\)/.test(k)],
  ['(program)', k => /^\(program\)/.test(k)],
  ['(garbage collector)', k => /^\(garbage collector\)/.test(k)],
  ['lfl.js', k => /\/lfl\.js:/.test(k)],
  ['table-column-resize.js', k => /\/table-column-resize\.js:/.test(k)],
  ['querySelectorAll (yerel)', k => /^querySelectorAll /.test(k)],
  ['app-main.js', k => /\/app-main\.js:/.test(k)],
];
const out = ['| kalem | ' + names.join(' | ') + ' |', '|---|' + names.map(() => '---').join('|') + '|'];
for (const [label, test] of rows) out.push('| ' + label + ' | ' + J.map(j => per(j, test).toFixed(1)).join(' | ') + ' |');
console.log(out.join('\n'));
