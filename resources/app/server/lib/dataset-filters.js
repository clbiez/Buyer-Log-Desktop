'use strict';

// Pure comparison helpers shared by the native automation engine.
function clean(value) { return String(value == null ? '' : value).trim(); }
function calendarDayISO(value) {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) return '';
  const p = n => String(n).padStart(2, '0');
  return `${value.getFullYear()}-${p(value.getMonth() + 1)}-${p(value.getDate())}`;
}
function comparable(value) {
  if (value instanceof Date) return calendarDayISO(value);
  return value == null ? '' : value;
}
function text(value) { return clean(comparable(value)).toLocaleLowerCase('tr-TR'); }
function getField(row, field) {
  const key = clean(field); if (!key) return undefined;
  if (row && Object.prototype.hasOwnProperty.call(row, key)) return row[key];
  const wanted = key.toLocaleLowerCase('tr-TR');
  const found = Object.keys(row || {}).find(name => name.toLocaleLowerCase('tr-TR') === wanted);
  return found ? row[found] : undefined;
}
/* Tarih karşılaştırması TAKVİM GÜNÜ düzeyindedir (Date hücresi de calendarDayISO
   ile güne iner). Date.parse "20.09.2026"yı tanımaz (NaN), "01/02/2026"yı ABD
   sırasıyla 2 Ocak okur ve "2026-12-16 10:00"ı saatiyle tutar; o zaman "@today"
   ile kurulan "bugün" koşulu bugünün saatli kaydını dışarıda bırakıyordu.
   Kural eski otomasyon dilinin dateOnly'si ile aynıdır: gün-önce ve yıl-önce
   biçim yazıldığı günü verir; saat dilimli an ("…T21:00:00.000Z") yerel güne iner. */
const DAY_FIRST_DATE = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})(?:$|[\sT])/;
const YEAR_FIRST_DATE = /^(\d{4})[./-](\d{1,2})[./-](\d{1,2})(?:$|[\sT])/;
const ZONED = /T.*(?:Z|[+-]\d{2}:?\d{2})$/i;
function utcDay(year, month, day) {
  const at = Date.UTC(year, month - 1, day), check = new Date(at);
  return check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day ? at : NaN;
}
function localDay(ms) {
  if (!Number.isFinite(ms)) return NaN;
  const at = new Date(ms);
  return Date.UTC(at.getFullYear(), at.getMonth(), at.getDate());
}
function dateValue(value) {
  const raw = String(value).trim();
  let match = DAY_FIRST_DATE.exec(raw);
  if (match) return utcDay(Number(match[3]), Number(match[2]), Number(match[1]));
  match = YEAR_FIRST_DATE.exec(raw);
  if (match && !ZONED.test(raw)) return utcDay(Number(match[1]), Number(match[2]), Number(match[3]));
  return localDay(Date.parse(raw));
}
function listValues(raw) {
  if (Array.isArray(raw)) return raw.map(text).filter(Boolean);
  return String(raw == null ? '' : raw).split(/[\n,;|]+/).map(text).filter(Boolean);
}
const SUPPORTED_OPERATORS = Object.freeze(['eq', 'neq', 'contains', 'not_contains', 'starts_with', 'in', 'not_in', 'empty', 'not_empty', 'gt', 'gte', 'lt', 'lte']);
/* String#localeCompare(locale, options) her çağrıda yeni bir collator kurar; tek
   collator aynı sonucu verir. Sıra (sayı → tarih → metin) yalnız < > <= >=
   için hesaplanır: eşittir/içerir gibi koşullar her satırda tarih ayrıştırıp
   metin sıralaması yapmaya gerek duymaz (30k satırda ölçülen maliyetin çoğu). */
const TEXT_ORDER = new Intl.Collator('tr-TR', { numeric: true, sensitivity: 'base' });
function order(left, right, l, r) {
  const ln = Number(left), rn = Number(right);
  if (left !== '' && right !== '' && Number.isFinite(ln) && Number.isFinite(rn)) return ln === rn ? 0 : ln > rn ? 1 : -1;
  const ld = dateValue(left), rd = Number.isFinite(ld) ? dateValue(right) : NaN;
  if (Number.isFinite(ld) && Number.isFinite(rd)) return ld === rd ? 0 : ld > rd ? 1 : -1;
  return TEXT_ORDER.compare(l, r);
}
function compare(leftRaw, operator, rightRaw) {
  const left = comparable(leftRaw), right = comparable(rightRaw), l = text(left), r = text(right);
  switch (operator) {
    case 'eq': case 'equals': case '=': case '==': case '===': return l === r;
    case 'neq': case 'not_equals': case '!=': case '<>': case '!==': return l !== r;
    case 'contains': return l.includes(r);
    /* "içermesin" — doğal dille kurulan otomasyonda sık istenen olumsuz arama
       ("açıklamasında İPTAL geçmeyenler"). Eksikliği modeli yanlış operatöre itiyordu. */
    case 'not_contains': return !l.includes(r);
    case 'starts_with': return l.startsWith(r);
    case 'in': return listValues(rightRaw).includes(l);
    /* 'in' vardı ama olumsuzu yoktu; model "not in" yazıp hata alıyordu.
       Gerçek bir yetenek eksiğiydi, kılıf değil. */
    case 'not_in': case 'not in': case 'nin': return !listValues(rightRaw).includes(l);
    case 'empty': return !clean(left);
    case 'not_empty': return Boolean(clean(left));
    case 'gt': case '>': return order(left, right, l, r) > 0;
    case 'gte': case '>=': return order(left, right, l, r) >= 0;
    case 'lt': case '<': return order(left, right, l, r) < 0;
    case 'lte': case '<=': return order(left, right, l, r) <= 0;
    default:
      /* Sessizce eşittire düşmek YASAK: bilinmeyen bir operatör, sorulanın
         tersini döndürüp fark edilmeden geçebilir. */
      throw Object.assign(new Error(`Desteklenmeyen filtre operatörü: "${operator}". Geçerli olanlar: ${SUPPORTED_OPERATORS.join(', ')}.`),
        { code: 'FILTER_OPERATOR_INVALID', details: { operator, supported: SUPPORTED_OPERATORS } });
  }
}
function filterRows(rows, filters) {
  const list = Array.isArray(filters) ? filters.slice(0, 20) : [];
  if (!list.length) return rows.slice();
  return rows.filter(row => list.every(rule => compare(getField(row, rule && rule.field), clean(rule && rule.operator) || 'eq', rule && rule.value)));
}
module.exports={filterRows,compare,getField};
