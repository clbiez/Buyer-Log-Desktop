'use strict';
// Akış B L2 özeti: node summarize.js <dizin> → main-N.json / cand-N.json çiftlerinden medyan + ham örnekler + eşdeğerlik.
const fs = require('node:fs'), path = require('node:path');
const dir = path.resolve(process.argv[2] || __dirname);
const load = prefix => fs.readdirSync(dir).filter(f => new RegExp('^' + prefix + '-\\d+\\.json$').test(f)).sort().map(f => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
const mains = load('main'), cands = load('cand');
const median = values => { const s = [...values].sort((a, b) => a - b), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : Math.round((s[n / 2 - 1] + s[n / 2]) / 2)) : null; };
const GROUPS = [
  ['İlk açılış · CP', /^first:cp$/], ['İlk açılış · Siparişler', /^first:orders$/],
  ['Tekrar dönüş · CP (değişiklik yok)', /^repeat\d+:cp$/], ['Tekrar dönüş · Siparişler (değişiklik yok)', /^repeat\d+:orders$/],
  ['Dönüş · arama/sıralama/kaydırma sonrası (CP+Sip.)', /^(interact-open|return-after-(search|scroll|sort)):/],
  ['Dönüş · seçim varken (CP+Sip.)', /^return-after-select:/],
  ['Dönüş · gizliyken durum değişti (tam çizim; CP+Sip.)', /^inval-(?!open|lang|freeze|sort)[\w-]+:/],
  ['Dönüş · gizliyken dil değişti', /^inval-lang(-undo)?:/], ['Dönüş · gizliyken dondurma değişti', /^inval-freeze(-undo)?:/],
  ['Arama · CP (1/3 karakter, temizle)', /^cp:search-/], ['Arama · Siparişler (1/3 karakter, temizle)', /^orders:search-/],
  ['Sıralama · CP (3 tık)', /^cp:sort-header/], ['Sıralama · Siparişler (3 tık)', /^orders:sort-header/],
  ['Satır seçimi · CP', /^cp:select-row$/], ['Satır seçimi · Siparişler', /^orders:select-row$/],
  ['Kaydırma · CP+Sip. (dikey 5000 px)', /:scroll-5000px$/],
];
const METRICS = [['longTaskTotalMs', 'uzun görev toplamı'], ['longTaskMaxMs', 'en uzun görev'], ['firstFrameMs', 'ilk kare'], ['settledMs', 'yerleşme']];
const perRun = (run, re, metric) => run.steps.filter(s => re.test(s.label) && typeof s[metric] === 'number').map(s => s[metric]);
console.log(`Koşular: main=${mains.length} aday=${cands.length} · satır=${mains[0] && mains[0].rows} · tekrar=${mains[0] && mains[0].repeats}`);
console.log('Durum:', [...mains, ...cands].map(r => r.status).join(','), '· sayfa hatası:', [...mains, ...cands].reduce((a, r) => a + r.errors.length, 0));
for (const [title, re] of GROUPS) {
  console.log('\n## ' + title);
  for (const [metric, name] of METRICS) {
    const m = mains.map(r => median(perRun(r, re, metric))), c = cands.map(r => median(perRun(r, re, metric)));
    if (m.some(v => v === null)) continue;
    const mm = median(m), cm = median(c), delta = cm - mm;
    console.log(`  ${name.padEnd(20)} main ${String(mm).padStart(5)} ms [${m.join(', ')}]  aday ${String(cm).padStart(5)} ms [${c.join(', ')}]  fark ${delta > 0 ? '+' : ''}${delta} ms (${mm ? Math.round(delta * 100 / mm) : 0}%)`);
  }
  console.log('  ham (uzun görev toplamı) main:', mains.map(r => perRun(r, re, 'longTaskTotalMs').join('/')).join(' | '));
  console.log('  ham (uzun görev toplamı) aday:', cands.map(r => perRun(r, re, 'longTaskTotalMs').join('/')).join(' | '));
}
console.log('\n## Bellek (çöp toplama sonrası)');
for (const [key, name] of [['rendererHeapMiB', 'JS heap MiB'], ['domNodes', 'DOM düğümü'], ['jsListeners', 'JS dinleyici']]) console.log(`  ${name.padEnd(14)} main [${mains.map(r => r[key]).join(', ')}] medyan ${median(mains.map(r => r[key]))} · aday [${cands.map(r => r[key]).join(', ')}] medyan ${median(cands.map(r => r[key]))}`);
console.log('\n## Eşdeğerlik (adım adım tablo DOM özeti)');
const compare = (a, b) => { let n = 0, raw = 0, visible = 0, struct = 0, state = 0; const off = [];
  a.steps.forEach((x, i) => { const y = b.steps[i] || {}; if (!x.hash) return; n++;
    if (x.hash === y.hash) raw++; if (x.visibleHash === y.visibleHash) visible++; if (x.stateHash === y.stateHash) state++;
    if (x.structHash === y.structHash) struct++; else off.push(x.label); });
  return { n, raw, visible, struct, state, off }; };
const line = (label, r) => console.log(`  ${label}: adım ${r.n} · ham eşit ${r.raw} · görünür eşit ${r.visible} · yapısal eşit ${r.struct} · durum (seçim/kaydırma/sayaç) eşit ${r.state}${r.off.length ? ' · YAPISAL FARK: ' + r.off.join(', ') : ''}`);
mains.forEach((m, i) => cands.forEach((c, j) => line(`main-${i + 1} ↔ aday-${j + 1}`, compare(m, c))));
for (let i = 0; i < mains.length; i++) for (let j = i + 1; j < mains.length; j++) line(`main-${i + 1} ↔ main-${j + 1} (A/A)`, compare(mains[i], mains[j]));
for (let i = 0; i < cands.length; i++) for (let j = i + 1; j < cands.length; j++) line(`aday-${i + 1} ↔ aday-${j + 1} (A/A)`, compare(cands[i], cands[j]));
const tops = runs => runs.map(r => { const count = {}; r.steps.forEach(s => { if (s.colTop) count[s.colTop] = (count[s.colTop] || 0) + 1; }); return JSON.stringify(count); }).join(' ');
console.log('  sütun başlığı sticky üst sınırı dağılımı · main:', tops(mains), '· aday:', tops(cands));
