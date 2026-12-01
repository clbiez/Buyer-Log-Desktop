'use strict';
// Sorgular kısa, satır aralıklı metin döndürür. Amaç: agent'ın büyük dosyayı
// okumadan doğru aralığa inmesi ve hangi testi koşacağını bilmesi.
const { execFileSync } = require('node:child_process');

const ABBR = { function: 'fn', method: 'm', class: 'class', object: 'obj', endpoint: 'api' };
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function symName(sy, i) {
  const s = sy[i];
  const p = s[4] >= 0 ? sy[s[4]] : null;
  return p && p[0] !== 'endpoint' ? p[1] + '>' + s[1] : s[1];
}
const range = (s, e) => (s === e ? String(s) : s + '-' + e);

function enclosing(ix, file, line) {
  const sy = ix.files[file] && ix.files[file].sy;
  if (!sy) return -1;
  let best = -1, span = Infinity;
  for (let i = 0; i < sy.length; i++) {
    const s = sy[i];
    if (s[2] <= line && line <= s[3] && s[3] - s[2] < span) { best = i; span = s[3] - s[2]; }
  }
  return best;
}

function allSymbols(ix, { tests = false } = {}) {
  const out = [];
  for (const id of ix.ids) {
    if (!tests && ix.isTest(id)) continue;
    const sy = ix.files[id].sy || [];
    for (let i = 0; i < sy.length; i++) out.push({ file: id, i, s: sy[i] });
  }
  return out;
}

function score(name, q) {
  const n = name.toLowerCase();
  if (n === q) return 0;
  if (n.startsWith(q)) return 1;
  if (n.includes(q)) return 2;
  return -1;
}

function find(ix, terms, o) {
  const qs = terms.map(t => t.toLowerCase());
  const lim = o.limit || 20;
  const lines = [];
  const match = name => { let best = 0; for (const q of qs) { const s = score(name, q); if (s < 0) return -1; best = Math.max(best, s); } return best; };
  const sy = allSymbols(ix).filter(x => x.s[0] !== 'endpoint').map(x => ({ ...x, sc: match(x.s[1]) })).filter(x => x.sc >= 0)
    .sort((a, b) => a.sc - b.sc || (a.s[4] >= 0) - (b.s[4] >= 0) || (b.s[3] - b.s[2]) - (a.s[3] - a.s[2]));
  const files = ix.ids.filter(id => qs.every(q => id.toLowerCase().includes(q))).sort((a, b) => ix.isTest(a) - ix.isTest(b) || a.length - b.length);
  const eps = ix.endpoints.filter(e => qs.every(q => e.name.toLowerCase().includes(q)));
  const gl = Object.keys(ix.globals).filter(g => match(g) >= 0);
  if (files.length) { lines.push(`files (${files.length})`); for (const f of files.slice(0, lim)) lines.push(`  ${f}  ${ix.files[f].L}L`); }
  if (gl.length) { lines.push(`globals (${gl.length})`); for (const g of gl.slice(0, lim)) lines.push(`  ${g}  ${ix.globals[g].map(([f, l]) => f + ':' + l).join(' ')}`); }
  if (eps.length) { lines.push(`endpoints (${eps.length})`); for (const e of eps.slice(0, lim)) lines.push(`  ${e.name}  ${e.file}:${range(e.start, e.end)}`); }
  if (sy.length) { lines.push(`symbols (${sy.length})`); for (const x of sy.slice(0, lim)) lines.push(`  ${ABBR[x.s[0]]} ${symName(ix.files[x.file].sy, x.i)}  ${x.file}:${range(x.s[2], x.s[3])}`); }
  const more = [files, gl, eps, sy].some(a => a.length > lim);
  if (more) lines.push(`(first ${lim} per group; --limit N for more)`);
  return lines.length ? lines : [`no match for "${terms.join(' ')}"`];
}

function resolveTarget(ix, arg) {
  let m = /^(.+?):(\d+)(?:-(\d+))?$/.exec(arg);
  if (m && ix.files[m[1]]) return [{ file: m[1], start: +m[2], end: +(m[3] || m[2]), label: arg }];
  let file = null, name = arg;
  m = /^(.+)#(.+)$/.exec(arg);
  if (m) { file = fileArg(ix, m[1]); name = m[2]; }
  const want = name.split('>').pop();
  let hits = allSymbols(ix, { tests: !!file }).filter(x => (!file || x.file === file) && x.s[1] === want);
  if (!hits.length) hits = allSymbols(ix, { tests: !!file }).filter(x => (!file || x.file === file) && x.s[1].toLowerCase() === want.toLowerCase());
  if (name.includes('>')) hits = hits.filter(x => symName(ix.files[x.file].sy, x.i) === name);
  return hits.map(x => ({ file: x.file, start: x.s[2], end: x.s[3], label: `${ABBR[x.s[0]]} ${symName(ix.files[x.file].sy, x.i)}`, i: x.i }));
}

function fileArg(ix, arg) {
  if (ix.files[arg]) return arg;
  const a = arg.replace(/^resources\/app\//, '');
  if (ix.files[a]) return a;
  const hits = ix.ids.filter(id => id.endsWith('/' + a) || id === a);
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) throw new Error(`ambiguous file "${arg}": ${hits.join(', ')}`);
  throw new Error(`file not indexed: ${arg}`);
}

function show(ix, arg, o) {
  const hits = resolveTarget(ix, arg);
  if (!hits.length) return [`no symbol "${arg}" (try: find ${arg})`];
  if (hits.length > 1 && !o.all) {
    return [`${hits.length} definitions; qualify as file#name or outer>name:`, ...hits.slice(0, 15).map(h => `  ${h.label}  ${h.file}:${range(h.start, h.end)}`)];
  }
  const max = o.max || 150;
  const out = [];
  for (const h of hits.slice(0, o.all ? 5 : 1)) {
    const src = ix.read(h.file).split('\n').map(l => l.replace(/\r$/, ''));
    const end = Math.min(h.end, src.length);
    const len = end - h.start + 1;
    out.push(`== ${h.label}  ${h.file}:${range(h.start, end)} (${len}L)${ix.files[h.file].ok ? '' : '  [WARN parse unbalanced: range may be wrong, verify in the file]'}`);
    const stop = len > max ? h.start + max - 1 : end;
    for (let l = h.start; l <= stop; l++) out.push(o.numbers ? `${l}\t${src[l - 1]}` : src[l - 1]);
    if (stop < end) {
      out.push(`… truncated at ${max}/${len} lines. Nested symbols:`);
      const sy = ix.files[h.file].sy || [];
      sy.forEach((s, i) => { if (h.i !== undefined && s[4] === h.i) out.push(`  ${range(s[2], s[3])} ${ABBR[s[0]]} ${s[1]}`); });
      out.push(`  more: show ${h.file}:${stop + 1}-${end}`);
    }
  }
  return out;
}

function outline(ix, arg, o) {
  const file = fileArg(ix, arg);
  const f = ix.files[file];
  const sy = f.sy || [];
  const depth = o.depth || 1;
  const depthOf = i => { let d = 0; while (sy[i][4] >= 0) { i = sy[i][4]; d++; } return d; };
  const g = o.grep ? o.grep.toLowerCase() : null;
  const rows = [];
  sy.forEach((s, i) => {
    if (g ? !s[1].toLowerCase().includes(g) : depthOf(i) >= depth) return;
    if ((s[3] - s[2] + 1) < (o.min || 0)) return;
    rows.push(`  ${range(s[2], s[3])} ${ABBR[s[0]]} ${g ? symName(sy, i) : '  '.repeat(depthOf(i)) + s[1]}`);
  });
  const lim = o.limit || 120;
  const head = `${file}  ${f.L}L  ${sy.length} symbols${f.ok ? '' : '  [parse: unbalanced braces, ranges approximate]'}`;
  const out = [head, ...rows.slice(0, lim)];
  if (rows.length > lim) out.push(`… ${rows.length - lim} more (narrow with --grep TERM or --min LINES)`);
  return out;
}

function liveSearch(ix, word, { tests = false, files = null } = {}) {
  const re = new RegExp('(?<![\\w$])' + esc(word) + '(?![\\w$])');
  const call = new RegExp('(?<![\\w$])' + esc(word) + '\\s*\\(');
  const hits = [];
  for (const id of files || ix.ids.concat(ix.html || [])) {
    if (!tests && ix.isTest(id)) continue;
    const src = ix.read(id);
    if (!src.includes(word)) continue;
    const lines = src.split('\n');
    for (let l = 0; l < lines.length; l++) if (re.test(lines[l])) hits.push({ file: id, line: l + 1, call: call.test(lines[l]) });
  }
  return hits;
}

function callers(ix, name, o) {
  const defList = allSymbols(ix).filter(x => x.s[1] === name);
  const defs = new Set(defList.map(x => x.file + ':' + x.s[2]));
  const hits = liveSearch(ix, name, { tests: !!o.tests }).filter(h => !defs.has(h.file + ':' + h.line));
  const defNote = defList.length > 1 ? [`WARN ${defList.length} definitions share this name (${defList.slice(0, 4).map(x => x.file + ':' + x.s[2]).join(' ')}); refs below are not split by definition`] : [];
  if (!hits.length) return [...defNote, `no static references to "${name}" in JS/HTML${o.tests ? '' : ' (tests excluded; --tests to include)'}.`, 'NOT proof of dead code: window[name], strings built at runtime and callers outside resources/app are invisible. Verify before deleting.'];
  const groups = new Map();
  for (const h of hits) {
    const e = enclosing(ix, h.file, h.line);
    const key = h.file + '|' + e;
    if (!groups.has(key)) groups.set(key, { file: h.file, e, lines: [], calls: 0 });
    const g = groups.get(key); g.lines.push(h.line); g.calls += h.call;
  }
  const lim = o.limit || 30;
  const arr = [...groups.values()];
  const files = new Set(arr.map(g => g.file));
  const out = [...defNote, `${hits.length} refs (${hits.filter(h => h.call).length} calls) in ${files.size} files, ${arr.length} enclosing scopes`];
  for (const g of arr.slice(0, lim)) {
    const sy = (ix.files[g.file] && ix.files[g.file].sy) || [];
    const where = g.e >= 0 ? `${ABBR[sy[g.e][0]]} ${symName(sy, g.e)}` : (ix.files[g.file] ? '(top level)' : '(html)');
    out.push(`  ${g.file}:${g.lines.slice(0, 6).join(',')}${g.lines.length > 6 ? ',…' : ''}  in ${where}`);
  }
  if (arr.length > lim) out.push(`… ${arr.length - lim} more scopes (--limit N)`);
  return out;
}

function endpointMatches(ep, call) {
  const path = ep.name.split(' ')[1];
  const es = path.split('/'), cs = call[0].split('/');
  // Statik kısmı yalnız '/api/' olan dinamik çağrı her endpoint'e uyar; eşleme için anlamsız.
  if (cs.slice(2).every(c => !c || c === '*')) return false;
  if (call[2] ? cs.length > es.length : cs.length !== es.length) return false;
  for (let k = 0; k < cs.length; k++) {
    const e = es[k], c = cs[k];
    if (e.startsWith(':') || e === '*' || c === '*') continue;
    if (c.includes('*')) {
      const pre = c.slice(0, c.indexOf('*'));
      if (!e.startsWith(pre)) return false;
      continue;
    }
    const last = k === cs.length - 1 && call[2];
    if (last ? !e.startsWith(c) : e !== c) return false;
  }
  return true;
}

function api(ix, frag, o) {
  const f = frag.toLowerCase();
  const eps = ix.endpoints.filter(e => e.name.toLowerCase().includes(f));
  const calls = [];
  for (const id of ix.ids) if (!ix.isTest(id)) for (const c of ix.files[id].api || []) calls.push({ file: id, c });
  // '/api/lfl' + query → 'lfl*': tam segment eşleşmesi (lfl) varsa önek eşleşmeleri (lfl-source) elenir.
  const exactness = (ep, c) => { const es = ep.name.split(' ')[1].split('/'); return c[0].split('/').reduce((n, seg, k) => n + (seg.includes('*') && seg !== '*' && es[k] === seg.slice(0, seg.indexOf('*')) ? 1 : 0), 0); };
  const targets = new Map();
  const targetsOf = x => {
    if (!targets.has(x)) {
      const m = ix.endpoints.filter(e => endpointMatches(e, x.c));
      const best = Math.max(0, ...m.map(e => exactness(e, x.c)));
      targets.set(x, new Set(m.filter(e => exactness(e, x.c) === best)));
    }
    return targets.get(x);
  };
  const out = [];
  const lim = o.limit || 25;
  for (const ep of eps.slice(0, lim)) {
    out.push(`${ep.name}  ${ep.file}:${range(ep.start, ep.end)}`);
    const users = calls.filter(x => !ix.endpoints.some(e => e.file === x.file && e.start <= x.c[1] && x.c[1] <= e.end) && endpointMatches(ep, x.c) && targetsOf(x).has(ep));
    for (const u of users.slice(0, 8)) {
      const e = enclosing(ix, u.file, u.c[1]);
      out.push(`  <- ${u.file}:${u.c[1]}${e >= 0 ? '  in ' + symName(ix.files[u.file].sy, e) : ''}`);
    }
    if (users.length > 8) out.push(`  <- … ${users.length - 8} more`);
  }
  if (eps.length > lim) out.push(`… ${eps.length - lim} more endpoints (--limit N)`);
  return out.length ? out : [`no endpoint contains "${frag}"`];
}

function fileInfo(ix, arg) {
  const file = fileArg(ix, arg);
  const f = ix.files[file];
  const out = [`${file}  ${f.L}L  ${(f.sy || []).length} symbols${f.ok ? '' : '  [unbalanced parse]'}`];
  const feats = ix.feat[file];
  if (ix.eager.has(file)) out.push('load: eager (index.html)');
  if (feats) out.push('load: lazy feature ' + feats.join(', '));
  const list = (label, arr, lim = 12) => { if (arr && arr.length) out.push(`${label} (${arr.length}): ${arr.slice(0, lim).join(' ')}${arr.length > lim ? ' …' : ''}`); };
  list('requires', ix.deps[file]);
  list('required by', (ix.rdeps[file] || []).filter(x => !ix.isTest(x)));
  const defs = (f.gd || []).map(g => g[0]);
  if (defs.length) {
    const uniq = [...new Set(defs)];
    const users = new Set();
    for (const g of uniq.slice(0, 10)) for (const h of liveSearch(ix, g)) if (h.file !== file) users.add(h.file);
    out.push(`defines globals: ${uniq.slice(0, 10).join(' ')}${uniq.length > 10 ? ' …' : ''}`);
    list('globals used by', [...users]);
  }
  const eps = ix.endpoints.filter(e => e.file === file);
  list('endpoints', eps.map(e => e.name), 15);
  const calls = [...new Set((f.api || []).map(c => c[0] + (c[2] ? '*' : '')))];
  list('calls api', calls, 15);
  list('tests', (ix.testsOf[file] || []).map(t => t.replace(/^tests\//, '')));
  return out;
}

const SUBSET_NOTE = 'note: dev-time subset (~70% recall on past commits); full `npm test` before merge is still required.';

function testCommand(tests) {
  return `cd resources/app && npm test -- ${tests.map(t => t.split('/').pop()).join(' ')}`;
}

function relatedTests(ix, files, names, others = []) {
  const score = new Map();
  const add = (t, w) => score.set(t, (score.get(t) || 0) + w);
  // İndekste olmayan (css/html/json/md/yml veya app dışı) dosyalar: testte adı geçiyor mu
  for (const o of others) for (const t of (ix.testsByName || {})[o.split('/').pop()] || []) add(t, 5);
  for (const f of files) {
    if (ix.isTest(f) && f.endsWith('.test.js')) add(f, 10);
    const stem = f.split('/').pop().replace(/\.m?js$/, '');
    const refs = ix.testsOf[f] || [];
    // Yüzlerce teste bağlı hub dosyada (app-main/server.js) dosya referansı ayırt edici değildir.
    const base = refs.length > 100 ? 0.5 : 3;
    for (const t of refs) add(t, t.split('/').pop().startsWith(stem) ? 6 : t.includes(stem) ? 4 : base);
  }
  const testFiles = ix.ids.filter(id => ix.isTest(id) && id.endsWith('.test.js'));
  for (const n of names) {
    if (n.length < 6) continue;
    for (const h of liveSearch(ix, n, { tests: true, files: testFiles })) add(h.file, 2);
  }
  return [...score.entries()].sort((a, b) => b[1] - a[1]).map(([t]) => t);
}

function tests(ix, args, o) {
  const files = [], names = [], others = [];
  for (const a of args) {
    try { files.push(fileArg(ix, a)); } catch { (/\.\w{1,5}$/.test(a) ? others : names).push(a); }
  }
  const t = relatedTests(ix, files, names, others);
  if (!t.length) return ['no related tests found'];
  const lim = o.limit || 15;
  return [`${t.length} related tests (strongest first)`, ...t.slice(0, lim).map(x => '  ' + x), `run: ${testCommand(t.slice(0, lim))}`, SUBSET_NOTE];
}

function git(ix, args) {
  return execFileSync('git', args, { cwd: ix.repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
}

function changes(ix, o) {
  let base = o.base, warn = null;
  if (!base) {
    for (const ref of ['origin/main', 'main']) {
      try { base = git(ix, ['merge-base', 'HEAD', ref]).trim(); break; } catch { /* sıradaki aday */ }
    }
    if (!base) { base = 'HEAD'; warn = 'WARN origin/main and main not found: only uncommitted changes are listed (git fetch origin main, or --base REF).'; }
  }
  const prefix = 'resources/app/';
  const diff = git(ix, ['diff', '-U0', '--no-color', '--no-ext-diff', '--no-renames', base]);
  const ranges = {}, others = new Set();
  let cur = null;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ') || line.startsWith('--- ')) {
      const p = line.slice(4).replace(/^[ab]\//, '');
      if (p === '/dev/null') continue;
      if (!p.startsWith(prefix)) { others.add(p); cur = null; continue; }
      cur = p.slice(prefix.length);
      if (line.startsWith('+++ ')) ranges[cur] ||= [];
      continue;
    }
    const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (m && cur && ranges[cur]) { const s = +m[1], n = m[2] === undefined ? 1 : +m[2]; ranges[cur].push([s, Math.max(s, s + n - 1)]); }
  }
  for (const p of git(ix, ['ls-files', '--others', '--exclude-standard']).split('\n')) {
    if (!p) continue;
    if (p.startsWith(prefix)) ranges[p.slice(prefix.length)] = [[1, Infinity]]; else others.add(p);
  }
  // Silinen app dosyaları: yalnız '---' tarafında görünür
  for (const p of others) if (p.startsWith(prefix)) others.delete(p);
  const changed = Object.keys(ranges);
  if (!changed.length && !others.size) return [warn, `no changes vs ${base.slice(0, 12)}`].filter(Boolean);
  const out = [warn, `changes vs ${base.slice(0, 12)}: ${changed.length} app files${others.size ? `, ${others.size} outside resources/app` : ''}`].filter(Boolean);
  const names = new Set();
  for (const file of changed) {
    const f = ix.files[file];
    if (!f) { out.push(`  ${file}  (not indexed)`); others.add(prefix + file); continue; }
    if (!f.ok) out.push(`  WARN ${file}: parse unbalanced, symbol mapping may be wrong`);
    const sy = f.sy || [];
    const hit = new Set();
    for (const [s, e] of ranges[file]) {
      const inner = [];
      sy.forEach((x, i) => { if (x[2] <= e && s <= x[3]) inner.push(i); });
      // en içteki çakışan semboller (çocuğu da çakışanlar elenir)
      for (const i of inner) if (!inner.some(j => sy[j][4] === i)) hit.add(i);
    }
    const labels = [...hit].map(i => symName(sy, i));
    labels.forEach(l => { const n = l.split('>').pop(); if (!n.includes('.')) names.add(n); });
    out.push(`  ${file}${labels.length ? ': ' + labels.slice(0, 8).join(', ') + (labels.length > 8 ? ` +${labels.length - 8}` : '') : ''}`);
  }
  const dependents = new Set();
  for (const file of changed) for (const d of ix.rdeps[file] || []) if (!ix.isTest(d) && !changed.includes(d)) dependents.add(d);
  // Yalnız değişen satırlarda (veya değişen sembolün içinde) tanımlanan global'ler yayılır.
  for (const file of changed) {
    const f = ix.files[file];
    if (!f || !f.gd) continue;
    const touched = ([, line]) => ranges[file].some(([s, e]) => s <= line && line <= e) || (f.sy || []).some(x => x[2] <= line && line <= x[3] && ranges[file].some(([s, e]) => x[2] <= e && s <= x[3]) && x[3] - x[2] < 400);
    for (const g of new Set(f.gd.filter(touched).map(x => x[0]))) for (const h of liveSearch(ix, g)) if (!changed.includes(h.file)) dependents.add(h.file);
  }
  if (dependents.size) out.push(`dependents (${dependents.size}): ${[...dependents].slice(0, 15).join(' ')}${dependents.size > 15 ? ' …' : ''}`);
  const generic = n => allSymbols(ix).filter(x => x.s[1] === n).length > 3;
  for (const p of others) if (!p.startsWith(prefix)) out.push(`  ../../${p}`);
  const t = relatedTests(ix, changed.filter(f => ix.files[f]), [...names].filter(n => !generic(n)), [...others]);
  const lim = o.limit || 15;
  if (t.length) { out.push(`related tests (${t.length}, strongest first): ${t.slice(0, lim).map(x => x.replace(/^tests\//, '')).join(' ')}`); out.push(`run: ${testCommand(t.slice(0, lim))}`); out.push(SUBSET_NOTE); }
  else out.push('related tests: none found; run the module filter by hand and the full suite before merge');
  return out;
}

function stats(ix) {
  const src = ix.ids.filter(id => !ix.isTest(id));
  const bad = ix.ids.filter(id => !ix.files[id].ok);
  const sy = src.reduce((a, id) => a + (ix.files[id].sy || []).length, 0);
  return [
    `indexed ${src.length} source + ${ix.ids.length - src.length} test files, ${sy} symbols, ${ix.endpoints.length} endpoints, ${Object.keys(ix.globals).length} globals`,
    `refreshed ${ix.parsed} files in ${ix.ms} ms; ${(ix.html || []).length} html files searched by callers${ix.cacheError ? '; cache not written (' + ix.cacheError + '), every call rescans' : ''}`,
    `parse health: ${bad.length ? bad.length + ' unbalanced: ' + bad.slice(0, 10).join(' ') : 'all balanced'}`
  ];
}

module.exports = { find, show, outline, callers, api, fileInfo, tests, changes, stats, endpointMatches, enclosing, relatedTests };
