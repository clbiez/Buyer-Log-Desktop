'use strict';
// Bağımlılıksız JS tarayıcı: token akışı + sembol aralıkları (fonksiyon, metot,
// sınıf, Express endpoint, global namespace), require, /api/ çağrıları, global
// tanımlar ve test dosyası referansları. Tam AST değildir; amaç agent'ın büyük
// dosyada doğru satır aralığına tek sorguda inmesidir. `ok:false` dengesiz
// süslü parantez demektir ve `cb stats` bunu raporlar.

const REGEX_KEYWORDS = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'yield', 'await', 'instanceof']);
const CONTROL = new Set(['if', 'for', 'while', 'switch', 'catch', 'with', 'function', 'return', 'else', 'do', 'try', 'finally', 'typeof', 'await', 'new', 'yield']);
const HTTP = new Set(['get', 'post', 'put', 'patch', 'delete', 'all']);
const isIdStart = c => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_' || c === '$' || c > '\x7f';
const isIdChar = c => isIdStart(c) || (c >= '0' && c <= '9');

function tokenize(src) {
  const toks = [];
  const stack = []; // 'b' = blok/obje süslüsü, 't' = şablon ${ }
  let i = 0, line = 1, n = src.length;
  const push = (t, v, l, tc) => toks.push(tc ? { t, v, l, tc: 1 } : { t, v, l });
  const regexAllowed = () => {
    const p = toks[toks.length - 1];
    if (!p) return true;
    if (p.t === 'id') return REGEX_KEYWORDS.has(p.v);
    if (p.t === 'p') return !(p.v === ')' || p.v === ']' || p.v === '}');
    return false;
  };
  function readTemplate(cont) { // i şablon gövdesinin içinde; cont: ${…} sonrası devam parçası
    const startLine = line;
    let text = '';
    while (i < n) {
      const c = src[i];
      if (c === '\\') { text += src.slice(i, i + 2); if (src[i + 1] === '\n') line++; i += 2; continue; }
      if (c === '`') { i++; push('s', text, startLine, cont); return; }
      if (c === '$' && src[i + 1] === '{') { i += 2; push('s', text + '${', startLine, cont); stack.push('t'); return; }
      if (c === '\n') line++;
      text += c; i++;
    }
    push('s', text, startLine, cont);
  }
  while (i < n) {
    const c = src[i];
    if (c === '\n') { line++; i++; continue; }
    if (c === ' ' || c === '\t' || c === '\r' || c === '\f' || c === '\v' || c === '﻿' || c === ' ') { i++; continue; }
    if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end < 0 ? n : end + 2;
      for (let k = i; k < stop; k++) if (src[k] === '\n') line++;
      i = stop; continue;
    }
    if (c === '#' && i === 0 && src[1] === '!') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '"' || c === "'") {
      const startLine = line;
      let j = i + 1, text = '';
      while (j < n && src[j] !== c) {
        if (src[j] === '\\') { text += src.slice(j, j + 2); if (src[j + 1] === '\n') line++; j += 2; continue; }
        if (src[j] === '\n') break; // bozuk string: satırda bırak
        text += src[j]; j++;
      }
      i = j + 1; push('s', text, startLine); continue;
    }
    if (c === '`') { i++; readTemplate(); continue; }
    if (isIdStart(c)) {
      let j = i + 1;
      while (j < n && isIdChar(src[j])) j++;
      push('id', src.slice(i, j), line); i = j; continue;
    }
    if (c >= '0' && c <= '9') {
      let j = i + 1;
      while (j < n && /[\w.]/.test(src[j])) j++;
      push('n', src.slice(i, j), line); i = j; continue;
    }
    if (c === '/' && regexAllowed()) {
      let j = i + 1, cls = false;
      while (j < n && src[j] !== '\n') {
        const d = src[j];
        if (d === '\\') { j += 2; continue; }
        if (d === '[') cls = true; else if (d === ']') cls = false;
        else if (d === '/' && !cls) break;
        j++;
      }
      j++;
      while (j < n && isIdChar(src[j])) j++;
      push('re', src.slice(i, j), line); i = j; continue;
    }
    if (c === '{') { stack.push('b'); push('p', '{', line); i++; continue; }
    if (c === '}') {
      const top = stack.pop();
      i++;
      if (top === 't') { readTemplate(true); continue; }
      push('p', '}', line); continue;
    }
    if (c === '=' && src[i + 1] === '>') { push('p', '=>', line); i += 2; continue; }
    if (c === '=' && src[i + 1] === '=') { let j = i; while (src[j] === '=') j++; push('p', src.slice(i, j), line); i = j; continue; }
    if (c === '.' && src[i + 1] === '.' && src[i + 2] === '.') { push('p', '...', line); i += 3; continue; }
    if ((c === '!' || c === '<' || c === '>') && src[i + 1] === '=') { push('p', c + '=', line); i += 2; continue; }
    if ('+-*%&|^<>?'.includes(c) && src[i + 1] === '=' ) { push('p', c + '=', line); i += 2; continue; }
    push('p', c, line); i++;
  }
  return { toks, balanced: stack.length === 0 };
}

// tokens[k] kapanış ')' ise eşleşen '(' indeksini döndürür.
function matchBack(toks, k, open, close) {
  let depth = 0;
  for (let j = k; j >= 0; j--) {
    const v = toks[j].t === 'p' ? toks[j].v : null;
    if (v === close) depth++;
    else if (v === open) { depth--; if (depth === 0) return j; }
  }
  return -1;
}

const tv = (toks, k) => (toks[k] ? toks[k].v : undefined);
const isP = (toks, k, v) => toks[k] && toks[k].t === 'p' && toks[k].v === v;
const isId = (toks, k) => toks[k] && toks[k].t === 'id';

// `=` solundaki a.b.c zincirini okur.
function chainBefore(toks, k) {
  const parts = [];
  let j = k;
  while (isId(toks, j)) {
    parts.unshift(toks[j].v);
    if (isP(toks, j - 1, '.') && isId(toks, j - 2)) j -= 2; else break;
  }
  return parts.length ? parts.join('.') : null;
}

// Fonksiyon ifadesinin başladığı k'den geriye bakarak ad/endpoint bağlamı bulur.
function nameFromContext(toks, k) {
  if (tv(toks, k) === 'async' && isId(toks, k)) k--;
  if (isP(toks, k, '=')) {
    const name = chainBefore(toks, k - 1);
    let at = k - 1;
    while (isP(toks, at - 1, '.') && isId(toks, at - 2)) at -= 2;
    if (['const', 'let', 'var'].includes(tv(toks, at - 1))) at--;
    return { kind: 'function', name, at };
  }
  if (isP(toks, k, ':')) {
    const key = toks[k - 1];
    if (key && (key.t === 'id' || key.t === 's') && (isP(toks, k - 2, '{') || isP(toks, k - 2, ','))) return { kind: 'method', name: key.v, at: k - 1 };
    return null;
  }
  if (isP(toks, k, ',') || isP(toks, k, '(')) {
    // Çağrı argümanı: app.get('/api/x', ..., handler) → endpoint
    let depth = 0;
    for (let j = k; j >= 0 && j > k - 400; j--) {
      const t = toks[j];
      if (t.t !== 'p') continue;
      if (t.v === ')' || t.v === ']' || t.v === '}') depth++;
      else if (t.v === '(' || t.v === '[' || t.v === '{') {
        if (depth === 0) {
          if (t.v !== '(') return null;
          const method = toks[j - 1], dot = toks[j - 2], obj = toks[j - 3], first = toks[j + 1];
          if (method && method.t === 'id' && HTTP.has(method.v) && dot && dot.v === '.' && obj && /^(app|router|api|server)$/.test(obj.v) && first && first.t === 's' && first.v.startsWith('/')) {
            return { kind: 'endpoint', name: method.v.toUpperCase() + ' ' + first.v, at: j - 3 };
          }
          return null;
        }
        depth--;
      }
    }
  }
  return null;
}

// '{' (indeks b) bir sembol gövdesi mi?
function classify(toks, b) {
  const p = b - 1;
  if (isP(toks, p, '=>')) {
    let s = p - 1;
    if (isP(toks, s, ')')) s = matchBack(toks, s, '(', ')');
    if (s < 0) return null;
    return nameFromContext(toks, s - 1);
  }
  if (isP(toks, p, ')')) {
    const o = matchBack(toks, p, '(', ')');
    if (o < 1) return null;
    const before = toks[o - 1];
    if (isId(toks, o - 1)) {
      let f = o - 2;
      if (isP(toks, f, '*')) f--;
      if (tv(toks, f) === 'function') return { kind: 'function', name: before.v, at: tv(toks, f - 1) === 'async' ? f - 1 : f };
      if (before.v === 'function') return nameFromContext(toks, o - 2);
      if (CONTROL.has(before.v)) return null;
      // Metot kısayolu: { foo(a) { … } } veya class içi
      let q = o - 2;
      while (isId(toks, q) && ['async', 'get', 'set', 'static'].includes(toks[q].v)) q--;
      if (isP(toks, q, '*')) q--;
      if (q < 0 || isP(toks, q, '{') || isP(toks, q, '}') || isP(toks, q, ',') || isP(toks, q, ';')) return { kind: 'method', name: before.v, at: q + 1 };
      return null;
    }
    if (isP(toks, o - 1, '*') && tv(toks, o - 2) === 'function') return nameFromContext(toks, o - 3);
    return null;
  }
  // class X [extends Y.Z] {
  for (let j = p, steps = 0; j >= 0 && steps < 8; j--, steps++) {
    if (tv(toks, j) === 'class' && isId(toks, j)) return isId(toks, j + 1) && toks[j + 1].v !== 'extends' ? { kind: 'class', name: toks[j + 1].v, at: j } : nameFromContext(toks, j - 1);
    if (toks[j].t === 'p' && toks[j].v !== '.') break;
  }
  // global.BLX = { … } namespace nesnesi
  if (isP(toks, p, '=') && isId(toks, p - 1) && isP(toks, p - 2, '.') && /^(global|window|globalThis|module)$/.test(tv(toks, p - 3) || '')) {
    return { kind: 'object', name: tv(toks, p - 3) === 'module' ? 'module.' + toks[p - 1].v : toks[p - 1].v, at: p - 3 };
  }
  return null;
}

// '/api/x/' + id + '/privacy' ve `/api/x/${id}/privacy` → '/api/x/*/privacy'.
// tail=1: devamı çözülemedi (yalnız ön ek biliniyor).
function apiPattern(toks, k) {
  let path = toks[k].v, tail = false, j = k + 1;
  if (path.endsWith('${')) {
    path = path.slice(0, -2);
    let found = true;
    while (found) {
      found = false;
      for (let q = j; q < toks.length && q < j + 60; q++) {
        if (toks[q].t === 's' && toks[q].tc) {
          let v = toks[q].v;
          const more = v.endsWith('${');
          if (more) v = v.slice(0, -2);
          path += '*' + v; j = q + 1;
          found = more;
          break;
        }
        if (q === j + 59) tail = true;
      }
      if (!found && !path.endsWith('*') && j === k + 1) { tail = true; }
    }
  } else {
    while (isP(toks, j, '+')) {
      const nx = toks[j + 1];
      if (nx && nx.t === 's' && !nx.tc && !nx.v.endsWith('${')) { path += nx.v; j += 2; continue; }
      path += '*'; j++;
      let depth = 0;
      for (; toks[j]; j++) {
        const v = toks[j].t === 'p' ? toks[j].v : null;
        if (v === '(' || v === '[' || v === '{') depth++;
        else if (v === ')' || v === ']' || v === '}') { if (depth === 0) break; depth--; }
        else if (depth === 0 && (v === ',' || v === ';' || v === '+' || v === '?' || v === ':')) break;
      }
    }
  }
  path = path.split(/[?#]/)[0].replace(/\*+/g, '*');
  return [path, tail];
}

function scanJs(src, opts = {}) {
  const { toks, balanced } = tokenize(src);
  const symbols = []; // [kind, name, start, end, parentIdx]
  const frames = [];
  const symStack = [];
  const requires = [];
  const api = [];
  const globals = [];
  const routes = [];
  const strRefs = new Set();
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k];
    if (t.t === 'p' && t.v === '{') {
      const sym = classify(toks, k);
      if (sym && sym.name) {
        const idx = symbols.length;
        // Başlangıç: bildirimin ilk token'ı (çok satırlı imza dahil), yoksa '{' satırı.
        const start = sym.at >= 0 && toks[sym.at] ? Math.min(toks[sym.at].l, t.l) : t.l;
        symbols.push([sym.kind, sym.name, start, t.l, symStack.length ? symStack[symStack.length - 1] : -1]);
        frames.push(idx); symStack.push(idx);
      } else frames.push(-1);
      continue;
    }
    if (t.t === 'p' && t.v === '}') {
      const f = frames.pop();
      if (f !== undefined && f >= 0) { symbols[f][3] = t.l; symStack.pop(); }
      continue;
    }
    if (t.t === 'id' && (t.v === 'require' || t.v === 'import') && isP(toks, k + 1, '(') && toks[k + 2] && toks[k + 2].t === 's' && isP(toks, k + 3, ')')) {
      requires.push(toks[k + 2].v);
    } else if (t.t === 'id' && t.v === 'from' && toks[k + 1] && toks[k + 1].t === 's') {
      requires.push(toks[k + 1].v);
    }
    if (t.t === 's') {
      const m = /^\/api\/[^\s'"`?#]*/.exec(t.v);
      if (m && !t.tc) {
        const [pattern, tail] = apiPattern(toks, k);
        api.push([pattern, t.l, tail ? 1 : 0]);
      }
      if (opts.collectStrings && /\.(m?js|css|html|json|md|ya?ml)\b/.test(t.v)) for (const r of t.v.match(/[\w.@-]+\.(?:m?js|css|html|json|md|ya?ml)\b/g) || []) strRefs.add(r);
    }
    if (t.t === 'id' && /^(app|router)$/.test(t.v) && isP(toks, k + 1, '.') && isId(toks, k + 2) && HTTP.has(toks[k + 2].v) && isP(toks, k + 3, '(') && toks[k + 4] && toks[k + 4].t === 's' && toks[k + 4].v.startsWith('/')) {
      routes.push([toks[k + 2].v.toUpperCase() + ' ' + toks[k + 4].v, t.l]);
    }
    if (t.t === 'id' && /^(global|window|globalThis)$/.test(t.v) && isP(toks, k + 1, '.') && isId(toks, k + 2) && isP(toks, k + 3, '=')) {
      globals.push([toks[k + 2].v, t.l]);
    }
  }
  // Kapanmamış semboller dosya sonuna kadar sürer.
  const last = toks.length ? toks[toks.length - 1].l : 1;
  for (const idx of symStack) symbols[idx][3] = last;
  return { ok: balanced, symbols, requires: [...new Set(requires)], api, globals, routes, strRefs: [...strRefs] };
}

module.exports = { tokenize, scanJs };
