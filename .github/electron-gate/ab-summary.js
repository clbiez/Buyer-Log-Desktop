'use strict';
// Aynı makinede dönüşümlü A/B koşularının özeti (CI-only). Farklı runner'lar farklı
// CPU'lara düşebildiği (ör. EPYC 7763 / 9V45) için main–aday karşılaştırması yalnız
// aynı iş içinde anlamlıdır. Kullanım: node ab-summary.js <kök> → <kök>/<kol>-<tur>/gate-report.json
const fs = require('fs');
const path = require('path');
const root = process.argv[2];
const runs = fs.readdirSync(root).map(name => {
  const m = /^(.+)-(\d+)$/.exec(name);
  const file = path.join(root, name, 'gate-report.json');
  if (!m || !fs.existsSync(file)) return null;
  const r = JSON.parse(fs.readFileSync(file, 'utf8'));
  const g = id => ((r.gates || []).find(x => x.id === id) || {}).detail || {};
  const t = (r.memory && r.memory.jobTransfer) || {};
  return { arm: m[1], round: Number(m[2]), cpus: r.env && r.env.cpus, failed: (r.gates || []).filter(x => x.status === 'FAIL' || x.status === 'BLOCKED').map(x => x.id),
    coldMs: g('G01').coldMs, warmMs: g('G01').warmMs, refreshMs: g('G01').refreshMs, cpOpenMs: g('G01').cpOpenMs, ordersOpenMs: g('G01').ordersMs,
    cpSoakMedMs: g('G13').cpMedianMs, ordersSoakMedMs: g('G13').ordersMedianMs, transferP50Ms: t.overheadP50Ms, transferSumMs: t.overheadSumMs, mode: (t.modes || []).join('+') };
}).filter(Boolean).sort((a, b) => a.round - b.round || a.arm.localeCompare(b.arm));
const keys = ['coldMs', 'warmMs', 'refreshMs', 'cpOpenMs', 'ordersOpenMs', 'cpSoakMedMs', 'ordersSoakMedMs', 'transferP50Ms', 'transferSumMs'];
const median = list => { const s = list.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };
const arms = [...new Set(runs.map(r => r.arm))];
const med = Object.fromEntries(arms.map(arm => [arm, Object.fromEntries(keys.map(k => [k, median(runs.filter(r => r.arm === arm).map(r => r[k]))]))]));
const base = arms.includes('base') ? med.base : null;
const lines = ['### A/B (aynı makine, dönüşümlü)', '', `CPU: ${[...new Set(runs.map(r => r.cpus))].join(' / ')}`, '', '| Kol | ' + keys.join(' | ') + ' |', '|---|' + keys.map(() => '---').join('|') + '|'];
for (const arm of arms) lines.push(`| ${arm} (medyan) | ` + keys.map(k => { const v = med[arm][k]; const d = base && arm !== 'base' && Number.isFinite(v) && base[k] ? ` (${v >= base[k] ? '+' : ''}${Math.round((v / base[k] - 1) * 100)}%)` : ''; return v == null ? '-' : `${v}${d}`; }).join(' | ') + ' |');
lines.push('', 'Ham koşular:', '', '| Tur | Kol | mod | ' + keys.join(' | ') + ' | FAIL |', '|---|---|---|' + keys.map(() => '---').join('|') + '|---|');
for (const r of runs) lines.push(`| ${r.round} | ${r.arm} | ${r.mode || '-'} | ` + keys.map(k => r[k] ?? '-').join(' | ') + ` | ${r.failed.join(',') || '-'} |`);
const md = lines.join('\n') + '\n';
console.log(md);
console.log('AB_JSON ' + JSON.stringify({ medians: med, runs }));
if (process.env.GITHUB_STEP_SUMMARY) { try { fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md); } catch (_) {} }
