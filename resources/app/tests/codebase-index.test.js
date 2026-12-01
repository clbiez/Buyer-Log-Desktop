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
const { scanJs } = require(path.join(TOOL, 'js-scan.js'));
const { load } = require(path.join(TOOL, 'index-store.js'));
const Q = require(path.join(TOOL, 'queries.js'));

const names = r => r.symbols.map(s => `${s[0]}:${s[1]}:${s[2]}-${s[3]}`);

test('scanner extracts named functions, arrows, methods, classes and endpoints with ranges', () => {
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
  ].join('\n');
  const r = scanJs(src);
  assert.equal(r.ok, true);
  assert.deepEqual(names(r), [
    'function:alpha:1-4', 'function:inner:2-2', 'function:beta:5-7', 'class:Gamma:8-13',
    'method:delta:9-9', 'method:eps:10-12', 'object:BLThing:14-14', 'method:make:14-14',
    'method:other:14-14', 'endpoint:GET /api/items/:id:15-17'
  ]);
  assert.deepEqual(r.globals, [['BLThing', 14]]);
  assert.deepEqual(r.routes, [['GET /api/items/:id', 15]]);
});

test('scanner keeps brace balance through regex, division, templates and comments', () => {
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

test('scanner records requires, api literals (dynamic marked) and test string refs', () => {
  const r = scanJs([
    "const a = require('./lib/a');",
    "fetch('/api/lfl/refresh?x=1');",
    "fetch(`/api/orders/${id}`);",
    "fetch('/api/model-' + kind);",
    "read('public/lfl.js');",
  ].join('\n'), { collectStrings: true });
  assert.deepEqual(r.requires, ['./lib/a']);
  assert.deepEqual(r.api, [['/api/lfl/refresh', 2, 0], ['/api/orders/', 3, 1], ['/api/model-', 4, 1]]);
  assert.deepEqual(r.strRefs, ['lfl.js']);
});

test('endpoint matching handles params, truncated dynamic paths and ignores bare /api/ prefixes', () => {
  const ep = { name: 'GET /api/orders/:id' };
  assert.equal(Q.endpointMatches(ep, ['/api/orders/12', 1, 0]), true);
  assert.equal(Q.endpointMatches(ep, ['/api/orders/', 1, 1]), true);
  assert.equal(Q.endpointMatches(ep, ['/api/orders', 1, 0]), false);
  assert.equal(Q.endpointMatches(ep, ['/api/', 1, 1]), false);
  assert.equal(Q.endpointMatches({ name: 'POST /api/model-connections' }, ['/api/model-', 1, 1]), true);
});

test('index refreshes incrementally: only changed files are rescanned, deletions drop out', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-index-'));
  const app = path.join(dir, 'app');
  fs.mkdirSync(path.join(app, 'public'), { recursive: true });
  fs.mkdirSync(path.join(app, 'tests'), { recursive: true });
  fs.writeFileSync(path.join(app, 'public', 'a.js'), 'function one() { return 1; }\n');
  fs.writeFileSync(path.join(app, 'public', 'b.js'), 'function two() { return one(); }\n');
  fs.writeFileSync(path.join(app, 'tests', 'a.test.js'), "read('public/a.js'); one();\n");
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
    assert.match(Q.tests(ix, ['public/a.js'], {}).join('\n'), /npm test -- a\.test\.js/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('every indexed repository file parses with balanced braces', () => {
  const ix = load({ noCache: true });
  const bad = ix.ids.filter(id => !ix.files[id].ok);
  assert.deepEqual(bad, [], 'js-scan.js misreads these files; fix the tokenizer, not the source');
  assert.ok(ix.files['public/app-main.js'].sy.length > 1000);
  assert.ok(ix.endpoints.length > 300);
});
