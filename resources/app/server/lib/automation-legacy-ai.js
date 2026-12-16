'use strict';

/* ESKİ "Automation Code" KAYITLARININ TAŞINMASI.

   Eski LCW AI yolu koşulları normal filtrelere değil, editörde görünmeyen
   recipe.ai.definition.conditions içine yazıyordu; çalıştırma sırasında ayrı bir
   değerlendiriciyle uygulanıyordu. Bu iki sonuç doğuruyordu: kullanıcı neyin
   eşleştiğini göremiyordu ve iki ayrı koşul motoru vardı.

   Bu modül o koşulları normal filtrelere çevirir. Saf fonksiyondur; kayıt deposu
   her okumada (normalizeRecipe) çağırır, bu yüzden aynı girdi her seferinde aynı
   sonucu verir ve ilk kayıtta kalıcılaşır.

   Çeviri yapı olarak birebirdir ama ANLAM olarak değildir: eski motor boş ya da
   sayı olmayan hücrede <, >, BETWEEN için false dönüyor, Türkçe karakterleri
   katlıyor ("İptal" = "Iptal") ve "0,00"ı 0 sayıyordu; filtre motoru bunları
   farklı değerlendirir (ör. boş hücre "< 7" koşulunu geçer). Sessizce açık
   bırakmak, üreticiye fazladan siparişli taslak demektir. Bu yüzden koşulu olan
   her eski kayıt kapatılır ve "gözden geçir" durumuna alınır; kullanıcı
   çevrilen filtreleri özgün kodla karşılaştırıp onaylayınca yeniden açabilir.

   Çevrilemeyen bir koşul varsa (ör. sayı olmayan BETWEEN, toplam 20'yi aşan
   koşul) KISMİ çeviri de yapılmaz: "ve" ile bağlı koşullardan birini düşürmek
   daha fazla satır eşleştirir; legacyUnconverted bu sayıyı taşır. */

const MAX_FILTERS = 20;
const SEPARATORS = /[\n,;|]/;

function clean(value) { return String(value == null ? '' : value).trim(); }
function scalarText(value) { return typeof value === 'number' ? String(value) : clean(value); }
function relativeToken(days) { return days === 0 ? '@today' : `@today${days > 0 ? '+' : '-'}${Math.abs(days)}d`; }

function convertCondition(condition) {
  const item = condition && typeof condition === 'object' ? condition : {};
  const operator = clean(item.operator).toLowerCase();
  if (clean(item.kind) === 'function') {
    if (clean(item.function).toUpperCase() !== 'DAYS_UNTIL' || operator !== 'between') return null;
    const field = clean(Array.isArray(item.args) ? item.args[0] : '');
    const range = Array.isArray(item.value) ? item.value.map(Number) : [];
    if (!field || range.length !== 2 || !range.every(Number.isFinite)) return null;
    // DAYS_UNTIL tam gün sayısı üretir: [a, b] aralığı ⌈a⌉..⌊b⌋ günlerine denktir.
    const from = Math.ceil(range[0]), to = Math.floor(range[1]);
    if (from > to || Math.abs(from) > 3650 || Math.abs(to) > 3650) return null;
    return [{ field, operator: 'gte', value: relativeToken(from) }, { field, operator: 'lte', value: relativeToken(to) }];
  }
  const field = clean(item.field);
  if (!field) return null;
  if (operator === 'empty' || operator === 'not_empty') return [{ field, operator, value: '' }];
  if (operator === 'between') {
    const range = Array.isArray(item.value) ? item.value.map(Number) : [];
    if (range.length !== 2 || !range.every(Number.isFinite) || range[0] > range[1]) return null;
    return [{ field, operator: 'gte', value: String(range[0]) }, { field, operator: 'lte', value: String(range[1]) }];
  }
  if (operator === 'in') {
    const values = (Array.isArray(item.value) ? item.value : [item.value]).map(scalarText).filter(Boolean);
    if (!values.length || values.some(value => SEPARATORS.test(value))) return null;
    return [{ field, operator: 'in', value: values.join(',') }];
  }
  if (['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'not_contains'].includes(operator)) {
    if (Array.isArray(item.value) || (item.value && typeof item.value === 'object')) return null;
    return [{ field, operator, value: typeof item.value === 'boolean' ? String(item.value) : scalarText(item.value) }];
  }
  return null;
}

/* recipe → { filters, ai, disable }
   filters: mevcut filtreler + çevrilen koşullar (ikisi de "ve"; eski motorda da
            önce filtreler, sonra koşullar uygulanıyordu).
   ai:      tanımı boşaltılmış iz kaydı (kaynak kod saklanır), status needs_review.
   disable: koşulu olan her eski kayıtta true — onaysız çalışmaz. */
function migrate(recipe) {
  const item = recipe && typeof recipe === 'object' ? recipe : {};
  const ai = item.ai && typeof item.ai === 'object' ? item.ai : null;
  const filters = Array.isArray(item.filters) ? item.filters.slice() : [];
  const conditions = ai && ai.definition && Array.isArray(ai.definition.conditions) ? ai.definition.conditions : [];
  if (!conditions.length) return { filters, ai, disable: false, converted: 0 };
  const converted = [];
  let failed = 0;
  for (const condition of conditions) {
    const rules = convertCondition(condition);
    if (rules) converted.push(...rules); else failed++;
  }
  const total = filters.length + converted.length;
  const trail = { ...ai, definition: null, status: 'needs_review' };
  if (failed || total > MAX_FILTERS) {
    return { filters, ai: { ...trail, legacyUnconverted: failed || conditions.length }, disable: true, converted: 0 };
  }
  return { filters: filters.concat(converted), ai: { ...trail, legacyUnconverted: 0 }, disable: true, converted: converted.length };
}

module.exports = { migrate, convertCondition };
