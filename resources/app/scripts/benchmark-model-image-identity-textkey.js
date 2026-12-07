'use strict';
// Akış F (2026-12-06): model-image-identity-resolver textKey tek geçiş A/B. Yalnız sentetik veri.
// Main sürümü git'ten okunur; aynı 30k satırda ordersFromRuntime + buildIdentityIndex dönüşümlü koşar,
// çıktı (tekilleştirilmiş satırlar + üç indeks) sha256 ile karşılaştırılır.
//   node scripts/benchmark-model-image-identity-textkey.js [git-ref=main]
const fs = require('node:fs'), path = require('node:path'), Module = require('node:module'), crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const ref = process.argv[2] || 'HEAD'; if (!/^[\w./-]+$/.test(ref)) throw Error('bad ref');
const rel = 'resources/app/server/lib/model-image-identity-resolver.js', repo = path.resolve(__dirname, '../../..');
const load = (src, file) => { const m = new Module(file, module); m.filename = file; m.paths = Module._nodeModulePaths(path.dirname(file)); m._compile(src, file); return m.exports; };
const file = path.join(repo, rel);
const before = load(execFileSync('git', ['show', `${ref}:${rel}`], { cwd: repo, encoding: 'utf8' }), file);
const after = load(fs.readFileSync(file, 'utf8'), file);
let s = 7; const rnd = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
const words = ['GARFIELD', 'ŞAHİN', 'ÇİÇEK', 'ÖZGÜR', 'ĞÜNEŞ', 'barry', 'ışık', 'iğne', 'KK.BDY,GARFIELD-1-YD', 'PNT,BARRY-YD', 'Snoopy  Tee', 'MİCKEY'];
const rows = Array.from({ length: 30000 }, (_, i) => ({ orderCode: String(100000 + (i % 9000)) + (i % 5 ? '' : '.0'), styleName: words[i % words.length] + ' ' + (i % 700), colourCode: 'C' + (i % 13), plmId: String(880000 + (i % 4000)) }));
const runtime = { asasOrders: rows.slice(0, 20000), asasOrdersByTarget: { cp: rows.slice(15000) } };
const run = api => { const orders = api.ordersFromRuntime(runtime); const idx = api.buildIdentityIndex({ orders, collectionRows: rows.slice(0, 3000).map(r => ({ modelKod: r.styleName, plmId: r.plmId, colourCode: r.colourCode })) }); return { orders, idx }; };
const digest = o => crypto.createHash('sha256').update(JSON.stringify({ n: o.orders.length, k: o.orders.map(r => r.orderCode + r.styleName), i: Object.fromEntries(Object.entries(o.idx).map(([k, m]) => [k, [...m]])) })).digest('hex').slice(0, 16);
const hb = digest(run(before)), ha = digest(run(after));
const corpus = [...words, 'i', 'ı', 'İ', 'I', 'ş', 'ç', 'ö', 'ü', 'ğ', '  a  b ', 'ǅ', 'ß', 'ﬁ', 'İ̇', '', null, undefined, 12.0, 'ŞŞİİ\tÇç'];
const textKeyEqual = corpus.every(v => before.textKey(v) === after.textKey(v)) && corpus.every(v => before.orderCodeKey(v) === after.orderCodeKey(v));
const samples = { before: [], after: [] };
for (let i = 0; i < 7; i++) for (const side of i % 2 ? ['after', 'before'] : ['before', 'after']) { const t = process.hrtime.bigint(); run(side === 'before' ? before : after); samples[side].push(Number(process.hrtime.bigint() - t) / 1e6); }
const med = a => [...a].sort((x, y) => x - y)[a.length >> 1];
console.log(JSON.stringify({ ref, rows: rows.length, outputHash: { before: hb, after: ha }, outputsEqual: hb === ha, textKeyEqual, medianMs: { before: +med(samples.before).toFixed(1), after: +med(samples.after).toFixed(1) }, samplesMs: Object.fromEntries(Object.entries(samples).map(([k, v]) => [k, v.map(x => +x.toFixed(1))])) }, null, 1));
