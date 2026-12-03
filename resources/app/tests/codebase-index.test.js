'use strict';
// Agent kod indeksi (tools/codebase-index): tarayıcı doğruluğu, artımlı tazeleme
// ve tüm repoda parse sağlığı. İndeks yanlış aralık verirse agent yanlış kodu
// okur; bu test tarayıcının gerçek koddaki dengesini korur.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const TOOL = path.resolve(__dirname, '..', '..', '..', 'tools', 'codebase-index', 'lib');
// Yalnız resources/app kopyalandığında (repo dışı) geliştirici aracı yoktur; bu bir hata değildir.
const HAS_TOOL = fs.existsSync(path.join(TOOL, 'js-scan.js'));
const tool = name => require(path.join(TOOL, name));
const { scanJs } = HAS_TOOL ? tool('js-scan.js') : {};
const { load } = HAS_TOOL ? tool('index-store.js') : {};
const Q = HAS_TOOL ? tool('queries.js') : {};
const opt = { skip: HAS_TOOL ? false : 'tools/codebase-index not present (app-only copy)' };

const names = r => r.symbols.map(s => `${s[0]}:${s[1]}:${s[2]}-${s[3]}`);

test('scanner extracts named functions, arrows, methods, classes and endpoints with ranges', opt, () => {
  const src = [
    'function alpha(a, { b } = {}) {',       // 1
    '  const inner = (x) => { return x / 2; };',
    '  return inner(a);',
    '}',
    'const beta = async ({ c }) => {',        // 5
    '  return c;',
    '};',
    'class Gamma extends Base.Thing {',
    '  delta(x) { return x; }',
    '  static async eps() {',               // 10
    '    return 1;',
    '  }',
    '}',
    "global.BLThing = { make(a) { return a; }, other: function () { return 2; } };",
    "app.get('/api/items/:id', auth, async (req, res) => {", // 15
    '  res.json({ ok: true });',
    '});',
    "if (x) { y(); }",
    "arr.forEach(function (item) { use(item); });",
    'async function multi(', // 20
    '  a,',
    '  b',
    ') {',
    '  return a + b;',
    '}',
    'const wrapped =',      // 26
    '  (x) =>',
    '  {',
    '    return x;',
    '  };',
  ].join('\n');
  const r = scanJs(src);
  assert.equal(r.ok, true);
  assert.deepEqual(names(r), [
    'function:alpha:1-4', 'function:inner:2-2', 'function:beta:5-7', 'class:Gamma:8-13',
    'method:delta:9-9', 'method:eps:10-12', 'object:BLThing:14-14', 'method:make:14-14',
    'method:other:14-14', 'endpoint:GET /api/items/:id:15-17', 'function:multi:20-25', 'function:wrapped:26-30'
  ]);
  assert.deepEqual(r.globals, [['BLThing', 14]]);
  assert.deepEqual(r.routes, [['GET /api/items/:id', 15]]);
});

test('scanner keeps brace balance through regex, division, templates and comments', opt, () => {
  const src = [
    'const re = /[{}]\\/{/g; const half = total / 2 / count;',
    'const t = `a ${ obj.map(o => { return `${o.k}}`; }) } {`;',
    '// } comment brace',
    '/* { block */',
    "const s = '}' + \"{\";",
    'function after() { return typeof x === "string" ? /}/.test(x) : 0; }',
  ].join('\n');
  const r = scanJs(src);
  assert.equal(r.ok, true);
  assert.deepEqual(names(r), ['function:after:6-6']);
});

test('scanner records requires, api literals (dynamic marked) and test string refs', opt, () => {
  const r = scanJs([
    "const a = require('./lib/a');",
    "fetch('/api/lfl/refresh?x=1');",
    "fetch(`/api/orders/${id}`);",
    "fetch('/api/model-' + kind);",
    "read('public/lfl.js');",
    "fetch('/api/quotations/' + encodeURIComponent(req.id) + '/privacy', { method: 'PATCH' });",
    "fetch(`/api/q/${a}/x/${b + 1}`);",
  ].join('\n'), { collectStrings: true });
  assert.deepEqual(r.requires, ['./lib/a']);
  assert.deepEqual(r.api, [
    ['/api/lfl/refresh', 2, 0], ['/api/orders/*', 3, 0], ['/api/model-*', 4, 0],
    ['/api/quotations/*/privacy', 6, 0], ['/api/q/*/x/*', 7, 0]
  ]);
  assert.deepEqual(r.strRefs, ['lfl.js']);
});

test('endpoint matching handles params, truncated dynamic paths and ignores bare /api/ prefixes', opt, () => {
  const ep = { name: 'GET /api/orders/:id' };
  assert.equal(Q.endpointMatches(ep, ['/api/orders/12', 1, 0]), true);
  assert.equal(Q.endpointMatches(ep, ['/api/orders/', 1, 1]), true);
  assert.equal(Q.endpointMatches(ep, ['/api/orders', 1, 0]), false);
  assert.equal(Q.endpointMatches(ep, ['/api/', 1, 1]), false);
  assert.equal(Q.endpointMatches({ name: 'POST /api/model-connections' }, ['/api/model-*', 1, 0]), true);
  assert.equal(Q.endpointMatches(ep, ['/api/orders/*', 1, 0]), true);
  assert.equal(Q.endpointMatches({ name: 'PATCH /api/orders/:id/privacy' }, ['/api/orders/*', 1, 0]), false, 'suffix-resolved calls do not leak to longer routes');
  assert.equal(Q.endpointMatches({ name: 'PATCH /api/orders/:id/privacy' }, ['/api/orders/*/privacy', 1, 0]), true);
  assert.equal(Q.endpointMatches(ep, ['/api/*', 1, 0]), false);
});

test('index refreshes incrementally: only changed files are rescanned, deletions drop out', opt, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-index-'));
  const app = path.join(dir, 'app');
  fs.mkdirSync(path.join(app, 'public'), { recursive: true });
  fs.mkdirSync(path.join(app, 'tests'), { recursive: true });
  fs.writeFileSync(path.join(app, 'public', 'a.js'), 'function one() { return 1; }\n');
  fs.writeFileSync(path.join(app, 'public', 'b.js'), 'function two() { return one(); }\n');
  fs.writeFileSync(path.join(app, 'tests', 'a.test.js'), "read('public/a.js'); read('public/a.css'); one();\n");
  fs.writeFileSync(path.join(app, 'public', 'index.html'), '<button onclick="three()">x</button>\n');
  const opts = { repoRoot: dir, appRoot: app, cacheFile: path.join(dir, 'cache', 'index.json') };
  try {
    let ix = load(opts);
    assert.equal(ix.parsed, 3);
    assert.deepEqual(ix.testsOf['public/a.js'], ['tests/a.test.js']);
    ix = load(opts);
    assert.equal(ix.parsed, 0, 'warm load must reuse cache');
    fs.writeFileSync(path.join(app, 'public', 'a.js'), 'function one() { return 1; }\nfunction three() {\n  return 3;\n}\n');
    fs.unlinkSync(path.join(app, 'public', 'b.js'));
    ix = load(opts);
    assert.equal(ix.parsed, 1);
    assert.deepEqual(ix.files['public/a.js'].sy.map(s => s[1] + ':' + s[2] + '-' + s[3]), ['one:1-1', 'three:2-4']);
    assert.equal(ix.files['public/b.js'], undefined);
    const shown = Q.show(ix, 'three', {}).join('\n');
    assert.match(shown, /public\/a\.js:2-4/);
    const t = Q.tests(ix, ['public/a.js'], {}).join('\n');
    assert.match(t, /npm test -- a\.test\.js/);
    assert.match(t, /full `npm test` before merge is still required/, 'subset must never be presented as sufficient');
    assert.match(Q.tests(ix, ['public/a.css'], {}).join('\n'), /a\.test\.js/, 'non-JS files map to tests by name');
    assert.match(Q.callers(ix, 'three', {}).join('\n'), /public\/index\.html:1 {2}in \(html\)/, 'inline HTML handlers count as references');
    const none = Q.callers(ix, 'neverCalled', {}).join('\n');
    assert.match(none, /NOT proof of dead code/);
    fs.chmodSync(path.join(dir, 'cache'), 0o500);
    fs.writeFileSync(path.join(app, 'public', 'a.js'), 'function one() { return 2; }\n');
    ix = load(opts);
    if (process.platform !== 'win32' && process.getuid && process.getuid() !== 0) assert.ok(ix.cacheError, 'unwritable cache is reported');
    assert.equal(ix.files['public/a.js'].sy.length, 1, 'query still answers from a fresh scan when the cache cannot be written');
    fs.chmodSync(path.join(dir, 'cache'), 0o700);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('repository files parse with balanced braces (tokenizer regression guard)', opt, () => {
  const ix = load({ noCache: true });
  const bad = ix.ids.filter(id => !ix.files[id].ok);
  // Tek bir sıra dışı dosya ürün işini bloklamaz: cb o dosyada WARN basar.
  // Yaygın dengesizlik tarayıcı gerilemesidir ve burada yakalanır.
  assert.ok(bad.length <= Math.max(3, ix.ids.length * 0.005), 'js-scan.js misreads many files; fix the tokenizer, not the source: ' + bad.slice(0, 10).join(' '));
  assert.ok(ix.files['public/app-main.js'].sy.length > 1000);
  assert.ok(ix.endpoints.length > 300);
});

test('MCP server answers initialize, tools/list and tools/call over stdio', opt, () => {
  const { spawnSync } = require('node:child_process');
  const lines = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'codebase', arguments: { command: 'stats' } } }
  ].map(x => JSON.stringify(x)).join('\n') + '\n';
  const r = spawnSync(process.execPath, [path.join(TOOL, '..', 'mcp.js')], { input: lines, encoding: 'utf8', timeout: 60000 });
  const out = r.stdout.trim().split('\n').map(l => JSON.parse(l));
  assert.deepEqual(out.map(m => m.id), [1, 2, 3], 'notifications get no reply; stdout carries only JSON-RPC');
  assert.equal(out[1].result.tools[0].name, 'codebase');
  assert.match(out[2].result.content[0].text, /parse health/);
});
