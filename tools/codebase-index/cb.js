#!/usr/bin/env node
'use strict';
// Buyer Log kod indeksi — agent'lar için kısa, satır aralıklı yanıtlar.
// Her çağrı indeksi artımlı tazeler (yalnız değişen dosyalar); elle üretim yok.
const { load } = require('./lib/index-store');
const Q = require('./lib/queries');

const HELP = `usage: node tools/codebase-index/cb.js <command> [args] [--limit N]
paths are relative to resources/app; the index refreshes itself on every call.
  find <term...>          files, globals, endpoints, symbols matching all terms
  show <name|file#name|outer>name|file:a-b>   print one symbol's source
                          [--max 150] [--numbers] [--all]
  outline <file>          symbol tree with line ranges [--depth N] [--grep T] [--min L]
  file <file>             loading, requires, dependents, globals, endpoints, tests
  callers <name>          references grouped by enclosing function [--tests]
  api <path-fragment>     endpoint definitions and the UI lines that call them
  tests <file|name...>    related test files and the npm test command
  changes [--base REF]    changed symbols vs origin/main merge-base, dependents, tests
  stats                   index size, refresh time, parse health`;

function parse(argv) {
  const o = {}, args = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--all' || a === '--numbers' || a === '--tests') o[a.slice(2)] = true;
    else if (['--limit', '--max', '--depth', '--min'].includes(a)) o[a.slice(2)] = +argv[++i];
    else if (a === '--grep' || a === '--base') o[a.slice(2)] = argv[++i];
    else args.push(a);
  }
  return { o, args };
}

const COMMANDS = ['find', 'show', 'outline', 'file', 'callers', 'api', 'tests', 'changes', 'stats'];

// argv: ['find', 'lfl', '--limit', '5'] → metin. CLI ve MCP sunucusu aynı yolu kullanır.
function run(argv) {
  const [cmd, ...rest] = argv;
  const { o, args } = parse(rest);
  if (!cmd || cmd === 'help' || cmd === '--help') return HELP;
  const need = n => { if (args.length < n) throw new Error('missing argument\n' + HELP); };
  const ix = load();
  switch (cmd) {
    case 'find': need(1); return Q.find(ix, args, o).join('\n');
    case 'show': need(1); return Q.show(ix, args[0], o).join('\n');
    case 'outline': need(1); return Q.outline(ix, args[0], o).join('\n');
    case 'file': need(1); return Q.fileInfo(ix, args[0]).join('\n');
    case 'callers': need(1); return Q.callers(ix, args[0], o).join('\n');
    case 'api': need(1); return Q.api(ix, args[0], o).join('\n');
    case 'tests': need(1); return Q.tests(ix, args, o).join('\n');
    case 'changes': return Q.changes(ix, o).join('\n');
    case 'stats': return Q.stats(ix).join('\n');
    default: throw new Error(`unknown command "${cmd}"\n` + HELP);
  }
}

module.exports = { run, COMMANDS, HELP };

if (require.main === module) {
  try { process.stdout.write(run(process.argv.slice(2)) + '\n'); }
  catch (e) { process.stderr.write(String(e && e.message || e) + '\n'); process.exitCode = 1; }
}
