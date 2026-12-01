'use strict';
// Artımlı indeks: her çağrıda dosya listesi + stat alınır; yalnız mtime/boyutu
// değişen dosyalar yeniden taranır. Önbellek türetilmiş veridir, git dışında
// (.cache/) durur ve silinirse bir sonraki sorguda yeniden üretilir.
const fs = require('node:fs');
const path = require('node:path');
const { scanJs } = require('./js-scan');

const VERSION = 6; // tarayıcı/şema değişince artır → tam yeniden tarama
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const SCAN_DIRS = ['server', 'public', 'electron', 'shared', 'scripts', 'tests'];
const SKIP_DIRS = new Set(['node_modules', 'vendor', 'fixtures', 'release-notes', 'dist', 'data', 'test-results']);

function walk(base, dir, out, html) {
  let entries;
  try { entries = fs.readdirSync(path.join(base, dir), { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const rel = dir ? dir + '/' + e.name : e.name;
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) walk(base, rel, out, html); }
    else if (e.isFile() && /\.(m?js)$/.test(e.name) && !/\.min\.js$/.test(e.name)) out.push(rel);
    else if (e.isFile() && html && /\.html$/.test(e.name) && !rel.startsWith('tests/')) html.push(rel);
  }
}

const isTest = rel => rel.startsWith('tests/');

function parseFeatures(src) {
  const start = src.indexOf('const features={');
  if (start < 0) return {};
  const block = src.slice(start, src.indexOf('};', start));
  const out = {};
  for (const m of block.matchAll(/(\w+):\[([^\]]*)\]/g)) {
    for (const f of m[2].matchAll(/'([^'?]+\.js)/g)) (out['public/' + f[1]] ||= []).push(m[1]);
  }
  return out;
}

function parseEager(html) {
  return [...html.matchAll(/<script[^>]*\ssrc="\/?([^"?]+\.js)/g)].map(m => 'public/' + m[1]);
}

function load(opts = {}) {
  const t0 = Date.now();
  const repoRoot = opts.repoRoot || REPO_ROOT;
  const appRoot = opts.appRoot || path.join(repoRoot, 'resources', 'app');
  const cacheFile = opts.cacheFile || path.join(repoRoot, '.cache', 'codebase-index', 'index.json');
  let cache = null;
  if (!opts.noCache) {
    try { cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch { cache = null; }
    if (!cache || cache.v !== VERSION || cache.app !== appRoot) cache = null;
  }
  const prev = cache ? cache.files : {};
  const list = [], html = [];
  for (const d of SCAN_DIRS) walk(appRoot, d, list, html);
  const files = {};
  let parsed = 0, changed = !cache || Object.keys(prev).length !== list.length;
  for (const rel of list) {
    let st;
    try { st = fs.statSync(path.join(appRoot, rel)); } catch { continue; }
    const old = prev[rel];
    if (old && old.m === st.mtimeMs && old.s === st.size) { files[rel] = old; continue; }
    const src = fs.readFileSync(path.join(appRoot, rel), 'utf8');
    const r = scanJs(src, { collectStrings: isTest(rel) });
    const lines = src.length ? src.split('\n').length : 0;
    files[rel] = isTest(rel)
      ? { m: st.mtimeMs, s: st.size, L: lines, ok: r.ok, rq: r.requires, sr: r.strRefs }
      : { m: st.mtimeMs, s: st.size, L: lines, ok: r.ok, sy: r.symbols, rq: r.requires, api: r.api, gd: r.globals, rt: r.routes };
    parsed++; changed = true;
  }
  const special = cache && cache.special ? cache.special : {};
  for (const [key, rel, fn] of [['feat', 'public/perf-runtime.js', parseFeatures], ['eager', 'public/index.html', parseEager]]) {
    let st;
    try { st = fs.statSync(path.join(appRoot, rel)); } catch { special[key] = { m: 0, d: key === 'feat' ? {} : [] }; continue; }
    if (!special[key] || special[key].m !== st.mtimeMs) {
      special[key] = { m: st.mtimeMs, d: fn(fs.readFileSync(path.join(appRoot, rel), 'utf8')) };
      changed = true;
    }
  }
  let cacheError = null;
  if (changed && !opts.noCache) {
    // Önbellek isteğe bağlıdır: yazılamazsa (salt-okunur disk, Windows'ta açık
    // dosya, eşzamanlı agent) sorgu yine taze indeksle yanıt verir.
    const tmp = cacheFile + '.' + process.pid + '.tmp';
    try {
      fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify({ v: VERSION, app: appRoot, files, special }));
      fs.renameSync(tmp, cacheFile);
    } catch (e) {
      cacheError = e.code || e.message;
      try { fs.unlinkSync(tmp); } catch { /* yoksa sorun değil */ }
    }
  }
  return buildIndex({ repoRoot, appRoot, files, special, html, parsed, cacheError, ms: Date.now() - t0 });
}

function resolveSpec(from, spec, files) {
  if (!spec.startsWith('.')) return null;
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
  for (const c of [base, base + '.js', base + '.mjs', base + '/index.js']) if (files[c]) return c;
  return null;
}

function buildIndex(ix) {
  const { files } = ix;
  const ids = Object.keys(files);
  const deps = {}, rdeps = {};
  for (const id of ids) {
    deps[id] = [];
    for (const spec of files[id].rq || []) {
      const to = resolveSpec(id, spec, files);
      if (to && to !== id) { deps[id].push(to); (rdeps[to] ||= []).push(id); }
    }
  }
  const byBase = {};
  for (const id of ids) if (!isTest(id)) (byBase[path.posix.basename(id)] ||= []).push(id);
  // test → kaynak: require + string içindeki dosya adları (aynı ad birden çok yerdeyse hepsi).
  // testsByName JS dışı dosyalar (css, html, json, md, yml) için ad bazlı eşlemedir.
  const testsOf = {}, testsByName = {};
  for (const id of ids) {
    if (!isTest(id)) continue;
    const refs = new Set(deps[id]);
    for (const b of files[id].sr || []) {
      (testsByName[b] ||= []).push(id);
      for (const t of byBase[b] || []) refs.add(t);
    }
    for (const r of refs) if (!isTest(r)) (testsOf[r] ||= []).push(id);
  }
  const globals = {};
  for (const id of ids) for (const [name, line] of files[id].gd || []) (globals[name] ||= []).push([id, line]);
  const endpoints = [];
  for (const id of ids) {
    const covered = new Set();
    for (const s of files[id].sy || []) if (s[0] === 'endpoint') { endpoints.push({ name: s[1], file: id, start: s[2], end: s[3] }); covered.add(s[1] + '@' + s[2]); }
    for (const [name, line] of files[id].rt || []) if (!covered.has(name + '@' + line)) endpoints.push({ name, file: id, start: line, end: line });
  }
  const feat = ix.special.feat ? ix.special.feat.d : {};
  const eager = new Set(ix.special.eager ? ix.special.eager.d : []);
  return { ...ix, ids, deps, rdeps, testsOf, testsByName, globals, endpoints, feat, eager, isTest,
    read: rel => fs.readFileSync(path.join(ix.appRoot, rel), 'utf8') };
}

module.exports = { load, VERSION, SCAN_DIRS };
