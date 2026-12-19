/* Buyer Log — Sipariş checklist'leri (saf motor, 2026-12-16).
 *
 * Kullanıcının kendi kurduğu kontrol listeleri: "koşulu sağlayan siparişte şu
 * adımlar yapılsın". Eski CP Checklist (8.0.37'de verisiyle kaldırıldı) yerine
 * bilinçli olarak küçük tutuldu:
 *  - YERLEŞİK YOK. Kullanıcı kurmazsa hiçbir şey çalışmaz, hiçbir şey çizilmez.
 *  - Koşul dili CP kural motorudur (public/cp-rules-engine.js): aynı formül,
 *    aynı alanlar (tüm CP sütunları, formül sütunları, "Yüklemeye kalan gün" /
 *    "Aşama" gibi türetilmiş alanlar), aynı "bilinmeyen değer eşleşmez" kuralı.
 *    Ayrı bir koşul motoru yoktur.
 *  - Sonuç tek "Checklist" sütununda etiket olarak görünür; checklist'in
 *    uymadığı siparişte hücre boştur.
 *  - Aşamalar sıralıdır: ilerleme sipariş satırı başına "tamamlanan adım sayısı"
 *    olarak tutulur (0 = açık, adım sayısı = tamam). Adımı olmayan checklist tek
 *    adımlıdır ("Yapıldı").
 *  - Tanımlar ve ilerleme KİŞİSELDİR (BLStorage, hesapla eşitlenir); ortak
 *    sipariş verisine, sunucu senkronuna veya dışa aktarılan iş verisine yazılmaz.
 *
 * DOM yok, fetch yok, AI çağrısı yok: tarayıcıda window.BLOrderChecklists,
 * düğüm testlerinde module.exports. */
(function (root, factory) {
  'use strict';
  const isNode = typeof module === 'object' && module.exports && typeof require === 'function';
  const api = factory(isNode ? require('./cp-rules-engine') : null, root);
  if (isNode) module.exports = api;
  if (root) root.BLOrderChecklists = api;
})(typeof window !== 'undefined' ? window : null, function (nodeRules, root) {
  'use strict';

  /* Eski CP Checklist önekleri ('lcw.cp.checklist.', 'lcw.cp.rules.checklist.')
     açılışta kalıcı olarak silinir; yeni depo bilerek ayrı bir önektedir. */
  const PREFIX = 'bl.orderChecklists.v1.';
  const DEFS_KEY = PREFIX + 'defs';
  const PROGRESS_KEY = PREFIX + 'progress';
  const LIMITS = Object.freeze({ checklists: 30, steps: 8, name: 60, note: 300, step: 40, formula: 4000, progress: 10000, key: 500 });
  const ID_RE = /^chk_[a-z0-9]{1,24}$/;

  const rulesEngine = explicit => explicit || nodeRules || (root && root.BLCpRulesEngine) || null;
  const text = value => String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  // Ad karşılaştırması TR/EN yazımına duyarsızdır: "BOOKING" (tr-TR → "bookıng") = "booking".
  const lowerTr = value => text(value).toLocaleLowerCase('tr-TR').replace(/ı/g, 'i');
  const blank = value => value == null || text(value) === '';
  const msg = (code, tr, en) => ({ code, tr, en });

  function newId() {
    let out = '';
    while (out.length < 10) out += Math.random().toString(36).slice(2);
    return 'chk_' + out.slice(0, 10);
  }

  function cleanSteps(raw) {
    const seen = new Set(), steps = [];
    for (const item of Array.isArray(raw) ? raw : []) {
      const step = text(item).slice(0, LIMITS.step);
      const key = lowerTr(step);
      if (!step || seen.has(key)) continue;
      seen.add(key); steps.push(step);
      if (steps.length >= LIMITS.steps) break;
    }
    return steps;
  }

  /* Yol görünümü T&A kuralı (isteğe bağlı, kişisel): { anchor, offset }. Çapa listesi, ofset
     sınırı ve hedef hesabı cp-road-engine.js'tedir (checklistRule); burada yalnız biçim korunur. */
  function cleanTa(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const anchor = text(raw.anchor).slice(0, 20), offset = Number(raw.offset);
    return anchor && Number.isSafeInteger(offset) ? { anchor, offset } : null;
  }

  function normalizeChecklist(raw) {
    const item = raw && typeof raw === 'object' ? raw : {};
    const id = ID_RE.test(text(item.id)) ? text(item.id) : newId();
    return {
      id,
      name: text(item.name).slice(0, LIMITS.name),
      // Düz cümleyle "hangi siparişler" (listede formül yerine bu görünür); koşul formüldedir.
      note: text(item.note).slice(0, LIMITS.note),
      formula: String(item.formula == null ? '' : item.formula).trim().slice(0, LIMITS.formula),
      steps: cleanSteps(item.steps),
      enabled: item.enabled !== false,
      ta: cleanTa(item.ta),
      createdAt: text(item.createdAt).slice(0, 40),
      updatedAt: text(item.updatedAt).slice(0, 40),
    };
  }

  /* Kayıt okunurken: kimliği ya da adı tekrar eden, adsız ya da koşulsuz kayıt
     düşer (filtre değerleri ada dayanır; aynı ad iki checklist'i karıştırırdı). */
  function normalizeItems(list) {
    const items = [], ids = new Set(), names = new Set();
    for (const raw of Array.isArray(list) ? list : []) {
      const item = normalizeChecklist(raw);
      const nameKey = lowerTr(item.name);
      if (!item.name || !item.formula || ids.has(item.id) || names.has(nameKey)) continue;
      ids.add(item.id); names.add(nameKey); items.push(item);
      if (items.length >= LIMITS.checklists) break;
    }
    return items;
  }

  function parseDefs(raw) {
    let data = null;
    try { data = raw ? JSON.parse(raw) : null; } catch (_) { data = null; }
    return { items: normalizeItems(data && data.items) };
  }
  function serializeDefs(state) {
    return JSON.stringify({ v: 1, items: normalizeItems(state && state.items) });
  }

  /* ---------------------------------------------------------- ilerleme
     { p: { <satır anahtarı>: { <checklist id>: { d: tamamlanan adım, t: zaman } } } } */
  function cleanEntry(entry) {
    const d = Math.floor(Number(entry && entry.d));
    if (!Number.isFinite(d) || d < 1) return null;
    const t = Number(entry && entry.t);
    return { d: Math.min(d, LIMITS.steps), t: Number.isFinite(t) ? t : 0 };
  }
  function parseProgress(raw) {
    let data = null;
    try { data = raw ? JSON.parse(raw) : null; } catch (_) { data = null; }
    const p = {};
    const source = data && data.p && typeof data.p === 'object' ? data.p : {};
    for (const [key, row] of Object.entries(source)) {
      if (!key || key.length > LIMITS.key || !row || typeof row !== 'object') continue;
      const out = {};
      for (const [id, entry] of Object.entries(row)) {
        if (!ID_RE.test(id)) continue;
        const clean = cleanEntry(entry);
        if (clean) out[id] = clean;
      }
      if (Object.keys(out).length) p[key] = out;
    }
    return { p };
  }
  function serializeProgress(state) {
    return JSON.stringify({ v: 1, p: (state && state.p) || {} });
  }
  /* Yeni durum döner (girdi değişmez). done<=0 kaydı siler; max verilirse sınırlanır. */
  function setProgress(state, rowKey, id, done, now, max) {
    const key = String(rowKey == null ? '' : rowKey);
    const p = { ...((state && state.p) || {}) };
    if (!key || key.length > LIMITS.key || !ID_RE.test(String(id))) return { p };
    const row = { ...(p[key] || {}) };
    let value = Math.floor(Number(done) || 0);
    const cap = Number.isFinite(Number(max)) && Number(max) > 0 ? Math.min(Number(max), LIMITS.steps) : LIMITS.steps;
    value = Math.min(value, cap);
    if (value <= 0) delete row[id];
    else row[id] = { d: value, t: Number(now) || Date.now() };
    if (Object.keys(row).length) p[key] = row; else delete p[key];
    return { p };
  }
  /* Silinen checklist'in ilerlemesi düşer, adımı azalan checklist'inki sınırlanır;
     toplam kayıt sınırı aşılırsa en eskiler gider. */
  function pruneProgress(state, defs) {
    const byId = new Map(((defs && defs.items) || []).map(item => [item.id, item]));
    const entries = [];
    for (const [key, row] of Object.entries((state && state.p) || {})) {
      for (const [id, entry] of Object.entries(row || {})) {
        const def = byId.get(id);
        if (!def) continue;
        entries.push({ key, id, d: Math.min(entry.d, stepCount(def)), t: entry.t || 0 });
      }
    }
    if (entries.length > LIMITS.progress) {
      entries.sort((a, b) => b.t - a.t);
      entries.length = LIMITS.progress;
    }
    const p = {};
    for (const entry of entries) {
      if (entry.d < 1) continue;
      (p[entry.key] || (p[entry.key] = {}))[entry.id] = { d: entry.d, t: entry.t };
    }
    return { p };
  }

  function stepCount(def) { return Math.max(1, (def && def.steps && def.steps.length) || 0); }

  /* ------------------------------------------------------------ koşul
     Her checklist kural motorunun formül kuralına çevrilir ve bir kez derlenir;
     eşleşme kural motorunun matchesRule'u ile yapılır (tek koşul semantiği). */
  function compile(items, Rules) {
    const R = rulesEngine(Rules);
    const list = [];
    let needsDerived = false;
    for (const def of normalizeItems(items)) {
      if (!def.enabled) continue;
      if (!R) { list.push({ def, rule: null, error: 'rules-engine-missing' }); continue; }
      const rule = R.normalizeRule({ id: def.id, name: def.name, mode: 'formula', formula: def.formula, enabled: true });
      const check = R.validateExpression(def.formula);
      const fields = check.valid ? check.fields : [];
      const usesDerived = fields.some(field => String(field).charAt(0) === '@');
      if (usesDerived) needsDerived = true;
      list.push({ def, rule, error: check.valid ? '' : check.errors.join(' · '), usesDerived });
    }
    return { list, needsDerived, R };
  }

  function entryMatches(entry, facts, R) {
    if (!entry || !entry.rule || entry.error) return false;
    try { return R.matchesRule(entry.rule, facts || { row: {}, derived: {} }) === true; } catch (_) { return false; }
  }
  function matchIds(compiled, facts) {
    const out = [];
    for (const entry of (compiled && compiled.list) || []) if (entryMatches(entry, facts, compiled.R)) out.push(entry.def.id);
    return out;
  }

  /* --------------------------------------------------------- etiketler */
  function tagsFor(ids, defs, progressRow) {
    const byId = new Map(((defs && defs.items) || []).map(item => [item.id, item]));
    const tags = [];
    for (const id of ids || []) {
      const def = byId.get(id);
      if (!def) continue;
      const total = stepCount(def);
      const raw = progressRow && progressRow[id] ? Number(progressRow[id].d) || 0 : 0;
      const done = Math.max(0, Math.min(total, raw));
      tags.push({
        id, name: def.name, total, done, steps: def.steps.slice(),
        state: done <= 0 ? 'open' : done >= total ? 'done' : 'progress',
        lastStep: done > 0 && def.steps.length ? def.steps[done - 1] : '',
        nextStep: done < total && def.steps.length ? def.steps[done] : '',
      });
    }
    return tags;
  }
  /* Panoya/Excel'e giden metin dil bağımsızdır: ad, ✓ ve kullanıcının adım adı. */
  function plainText(tags) {
    return (tags || []).map(tag => tag.state === 'done' ? `✓ ${tag.name}`
      : tag.state === 'progress' ? `${tag.name} (${tag.done}/${tag.total}${tag.lastStep ? ' ' + tag.lastStep : ''})`
        : tag.name).join(' · ');
  }
  /* Sütun filtresi değerleri: açık/sürüyor → ad, tamam → "✓ ad". */
  function filterTokens(tags) {
    return (tags || []).map(tag => tag.state === 'done' ? `✓ ${tag.name}` : tag.name);
  }
  /* Sıralama: açık işi olan satırlar önce, sonra sürenler, sonra tamamlananlar; boş en sonda. */
  function sortValue(tags) {
    if (!tags || !tags.length) return '';
    const rank = { open: 0, progress: 1, done: 2 };
    return tags.map(tag => `${rank[tag.state]}${lowerTr(tag.name)}`).sort().join('|');
  }

  /* ------------------------------------------------------- doğrulama */
  function validateDraft(draft, options) {
    const opts = options || {};
    const R = rulesEngine(opts.Rules);
    const item = normalizeChecklist(draft);
    if (draft && ID_RE.test(text(draft.id))) item.id = text(draft.id);
    const errors = [];
    if (!item.name) errors.push(msg('NAME_REQUIRED', 'Checklist’e bir ad verin.', 'Give the checklist a name.'));
    else if ((opts.existing || []).some(other => other && other.id !== item.id && lowerTr(other.name) === lowerTr(item.name))) {
      errors.push(msg('NAME_DUPLICATE', 'Bu adda bir checklist zaten var.', 'A checklist with this name already exists.'));
    }
    if (!item.formula) errors.push(msg('FORMULA_REQUIRED', 'Hangi siparişlerde çıkacağını yazın.', 'Describe which orders it applies to.'));
    else if (!R) errors.push(msg('FORMULA_INVALID', 'Koşul motoru yüklenemedi.', 'The condition engine could not be loaded.'));
    else {
      const fieldIds = Array.isArray(opts.fieldIds) ? opts.fieldIds : null;
      const check = R.validateExpression(item.formula, fieldIds ? { fields: fieldIds } : undefined);
      const ruleRef = check.valid && check.fields.some(field => String(field).indexOf(R.RULE_PREFIX || '@rule:') === 0);
      if (!check.valid || ruleRef) {
        const detail = check.valid ? '' : ` (${check.errors.join(' · ')})`;
        errors.push(msg('FORMULA_INVALID', `Koşul geçersiz${detail}.`, `The condition is invalid${detail}.`));
      }
    }
    return { ok: errors.length === 0, errors, checklist: item };
  }

  /* LCW AI cevabı (sözleşme: server/lib/lcwai/lcwai-prompt.js 'checklists').
     Formül görünen alan adlarıyla gelir; burada alan kimliğine çevrilir. Cevap
     hiçbir zaman doğrudan kaydedilmez: arayüz önizletir, kullanıcı kaydeder. */
  function readAiResult(result, options) {
    const opts = options || {};
    const R = rulesEngine(opts.Rules);
    const data = result && result.data && typeof result.data === 'object' ? result.data : null;
    if (!data) return { mode: 'error' };
    const list = (value, max, items) => (Array.isArray(value) ? value : []).map(item => text(item).slice(0, max)).filter(Boolean).slice(0, items);
    const mode = lowerTr(data.mode);
    const base = {
      explanation: text(data.explanation).slice(0, 800),
      assumptions: list(data.assumptions, 300, 8),
      warnings: list(data.warnings, 300, 8),
    };
    if (mode === 'clarify') {
      const question = text(data.question).slice(0, 400);
      return question ? { ...base, mode: 'clarify', question, options: list(data.options, 120, 6) } : { mode: 'error' };
    }
    if (mode === 'unsupported') return { ...base, mode: 'unsupported' };
    const name = text(data.name).slice(0, LIMITS.name);
    const rawFormula = R && typeof R.extractFormula === 'function' ? R.extractFormula(data.formula) : text(data.formula);
    if (!name || !rawFormula || !R) return { mode: 'error' };
    const formula = R.formulaFromDisplay(rawFormula.charAt(0) === '=' ? rawFormula : '=' + rawFormula, opts.catalog || {});
    return { ...base, mode: 'build', name, formula, steps: cleanSteps(data.steps) };
  }

  /* Önizleme: kaç sipariş eşleşiyor, hangileri (ilk 4). */
  function preview(entry, factsList, rows, R) {
    const engine = rulesEngine(R);
    let count = 0, qty = 0;
    const sample = [];
    const list = Array.isArray(factsList) ? factsList : [];
    for (let i = 0; i < list.length; i += 1) {
      if (!entryMatches(entry, list[i], engine)) continue;
      count += 1;
      const row = (rows && rows[i]) || list[i].row || {};
      qty += Number(row['Order Quantity']) || 0;
      if (sample.length < 4) sample.push(text(`${row['Order Code'] || ''} ${row['Model Name'] || ''}`));
    }
    return { count, total: list.length, qty, sample };
  }

  return {
    PREFIX, DEFS_KEY, PROGRESS_KEY, LIMITS, ID_RE,
    newId, normalizeChecklist, parseDefs, serializeDefs,
    parseProgress, serializeProgress, setProgress, pruneProgress, stepCount,
    compile, matchIds, tagsFor, plainText, filterTokens, sortValue,
    validateDraft, readAiResult, preview, blank,
  };
});
