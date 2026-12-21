#!/usr/bin/env node
'use strict';
// cb komutlarını MCP (stdio, satır başına bir JSON-RPC mesajı) aracı olarak sunar.
// Bağımlılık yok; tek araç → her oturumda küçük şema maliyeti. Çıktı CLI ile aynıdır.
const readline = require('node:readline');
const { run, COMMANDS } = require('./cb');

const TOOL = {
  name: 'codebase',
  description: 'Buyer Log local code index (self-refreshing). find: files/symbols/endpoints; show: one symbol\'s source; outline: file symbol tree; file: loading/deps/tests; callers: refs grouped by enclosing function; api: endpoint + UI callers; tests: related tests + npm command; changes: changed symbols vs main + tests; stats. Paths are relative to resources/app. Output does not replace reading the file when in doubt.',
  inputSchema: {
    type: 'object',
    properties: {
      command: { type: 'string', enum: COMMANDS },
      args: { type: 'array', items: { type: 'string' }, description: 'Positional args and flags, e.g. ["renderX", "--max", "80"]' }
    },
    required: ['command'],
    additionalProperties: false
  }
};

function reply(id, result, error) {
  process.stdout.write(JSON.stringify(error ? { jsonrpc: '2.0', id, error } : { jsonrpc: '2.0', id, result }) + '\n');
}

function handle(msg) {
  const { id, method, params } = msg;
  if (id === undefined || id === null) return; // bildirim (notifications/initialized vb.)
  if (method === 'initialize') {
    return reply(id, {
      protocolVersion: (params && params.protocolVersion) || '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'buyerlog-codebase', version: '1.0.0' }
    });
  }
  if (method === 'ping') return reply(id, {});
  if (method === 'tools/list') return reply(id, { tools: [TOOL] });
  if (method === 'tools/call') {
    const a = (params && params.arguments) || {};
    if (!params || params.name !== TOOL.name) return reply(id, null, { code: -32602, message: 'unknown tool' });
    try {
      const text = run([String(a.command || ''), ...(Array.isArray(a.args) ? a.args.map(String) : [])]);
      return reply(id, { content: [{ type: 'text', text }] });
    } catch (e) {
      return reply(id, { content: [{ type: 'text', text: String(e && e.message || e) }], isError: true });
    }
  }
  return reply(id, null, { code: -32601, message: 'method not found: ' + method });
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', line => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return reply(null, null, { code: -32700, message: 'parse error' }); }
  try { handle(msg); } catch (e) { reply(msg.id ?? null, null, { code: -32603, message: String(e && e.message || e) }); }
});
