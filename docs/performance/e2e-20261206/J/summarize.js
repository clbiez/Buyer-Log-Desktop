'use strict';
// Akış J L2 özeti: node summarize.js <dizin> [all|default]
// Değerler koşu değerlerinin medyanı; köşeli parantezde her koşunun değeri (taban/aday i. çift sırasıyla).
const fs = require('fs'), path = require('path');
const dir = process.argv[2], kind = process.argv[3] || 'all';
const load = p => { const j = JSON.parse(fs.readFileSync(path.join(dir, p))); if (j.status !== 'passed') throw Error(p + ' ' + j.status); return j; };
const files = fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort((a, b) => Number(a.match(/(\d+)\.json$/)[1]) - Number(b.match(/(\d+)\.json$/)[1]));
const B = files.filter(f => f.startsWith('base-')).map(load), C = files.filter(f => f.startsWith('cand-')).map(load);
const med = v => { const s = v.filter(x => x != null).sort((a, b) => a - b); if (!s.length) return null; const m = s.length >> 1; return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2); };
const sum = (run, re, f) => run.steps.filter(s => re.test(s.label || '')).reduce((a, s) => a + (f(s) || 0), 0);
const meanOf = (run, re, f) => { const v = run.steps.filter(s => re.test(s.label || '')).map(f).filter(x => x != null); return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null; };
const maxOf = (run, re, f) => Math.max(...run.steps.filter(s => re.test(s.label || '')).map(f));
const line = (name, f) => { const a = B.map(f), b = C.map(f), d = med(b) - med(a); console.log(name.padEnd(46), 'taban', String(med(a)).padStart(5), JSON.stringify(a).padEnd(32), 'aday', String(med(b)).padStart(5), JSON.stringify(b).padEnd(32), 'fark', (d > 0 ? '+' : '') + d); };
console.log('taban n', B.length, 'aday n', C.length);
if (kind === 'all') {
  const far = /:all-scroll-(50000|200000)px$/;
  line('Uzak kaydırma · uzun görev toplamı (4 adım)', r => sum(r, far, s => s.longTaskTotalMs));
  line('Uzak kaydırma · boyama adedi (4 adım)', r => sum(r, far, s => s.paint && s.paint.count));
  line('Uzak kaydırma · en uzun görev', r => maxOf(r, far, s => s.longTaskMaxMs));
  line('Uzak kaydırma · uzun görev adedi (4 adım)', r => sum(r, far, s => s.longTaskCount));
  line('Uzak kaydırma · boş kalma (görünür, ort. ms)', r => meanOf(r, far, s => s.paint && s.paint.blankVisibleMs));
  line('Uzak kaydırma · DOM düğümü (adım sonu, ort.)', r => meanOf(r, far, s => s.domNodes));
  line('Uzak kaydırma · yerleşme (ort. ms)', r => meanOf(r, far, s => s.settledMs));
  for (const [n, re] of [['CP 50000', /^cp:all-scroll-50000px$/], ['CP 200000', /^cp:all-scroll-200000px$/], ['Sip. 50000', /^orders:all-scroll-50000px$/], ['Sip. 200000', /^orders:all-scroll-200000px$/]]) {
    line('  ' + n + ' · uzun görev toplamı', r => sum(r, re, s => s.longTaskTotalMs));
    line('  ' + n + ' · boyama adedi', r => r.steps.find(x => re.test(x.label)).paint.count);
    line('  ' + n + ' · boş kalma (görünür ms)', r => r.steps.find(x => re.test(x.label)).paint.blankVisibleMs);
    line('  ' + n + ' · en uzun görev', r => r.steps.find(x => re.test(x.label)).longTaskMaxMs);
  }
  line('Kaydırma 5000 px + başa (4 adım) · UG toplamı', r => sum(r, /:all-scroll-(5000px|top)$/, s => s.longTaskTotalMs));
  line('Dönüş (Tümü) · UG toplamı (tüm tekrarlar)', r => sum(r, /^all-repeat\d+:/, s => s.longTaskTotalMs));
  line('Dönüş kaydırılmışken · UG toplamı', r => sum(r, /^all-return-after-scroll:/, s => s.longTaskTotalMs));
  line('Sıralama · UG toplamı', r => sum(r, /:all-sort-header$/, s => s.longTaskTotalMs));
  line('Arama + temizle · UG toplamı', r => sum(r, /:all-search-/, s => s.longTaskTotalMs));
  line('Sayfa boyutu Tümü↔50 · UG toplamı', r => sum(r, /:all-size-/, s => s.longTaskTotalMs));
  const tasks = (runs) => runs.flatMap(r => r.steps.filter(s => far.test(s.label || '')).flatMap(s => s.longTasks.map(t => t[1]).filter(d => d >= 120)));
  const a = tasks(B), b = tasks(C);
  console.log('Uzak kaydırma boyama görevleri (>=120 ms): taban n', a.length, 'medyan', med(a), '· aday n', b.length, 'medyan', med(b));
} else {
  for (const [n, re] of [['Dönüş · CP (repeat)', /^repeat\d+:cp$/], ['Dönüş · Siparişler (repeat)', /^repeat\d+:orders$/], ['Dönüş sonrası (arama/kaydırma/sıralama/seçim)', /^return-after-/], ['Arama (1+3 karakter + temizle)', /:search-/], ['Sıralama (3 tık)', /:sort-header/], ['Kaydırma 5000 px + yatay', /:scroll-/], ['Seçim + hücre', /:(select-row|click-cell|unselect-row)$/], ['İlk açılış', /^first:/]]) {
    line(n + ' · UG toplamı', r => sum(r, re, s => s.longTaskTotalMs));
    line(n + ' · ilk kare toplamı', r => sum(r, re, s => s.firstFrameMs));
  }
}
// Eşdeğerlik: adım adım yapısal + durum özeti (aynı etiketli adımlar sırayla eşleştirilir).
const key = r => r.steps.filter(s => s.structHash).map(s => [s.label, s.structHash, s.stateHash, s.hash]);
let st = 0, ss = 0, raw = 0, n = 0; const diff = [];
for (let i = 0; i < Math.min(B.length, C.length); i++) {
  const a = key(B[i]), b = key(C[i]);
  if (a.length !== b.length) { diff.push('çift ' + (i + 1) + ': adım sayısı ' + a.length + '/' + b.length); continue; }
  for (let k = 0; k < a.length; k++) { n++; if (a[k][1] === b[k][1]) st++; else diff.push((i + 1) + ':' + a[k][0] + ' yapısal'); if (a[k][2] === b[k][2]) ss++; else diff.push((i + 1) + ':' + a[k][0] + ' durum'); if (a[k][3] === b[k][3]) raw++; }
}
console.log('Eşdeğerlik: yapısal', st + '/' + n, 'durum', ss + '/' + n, 'ham', raw + '/' + n, diff.length ? 'farklar: ' + diff.join(', ') : '');
const mem = r => r.rendererHeapMiB != null ? r.rendererHeapMiB + ' MiB/' + r.domNodes + ' düğüm' : '-';
console.log('Bellek (GC sonrası): taban', B.map(mem).join(' | '), '· aday', C.map(mem).join(' | '));
