'use strict';

/* PLM yanıt normalizasyonu — saf, ağ bilmez.
 *
 * Kurallar (docs/plm/README.md "Normalize kuralları"):
 *   - Metin: \u0000 atılır, baş/son boşluk kırpılır (PLM ad alanları dolgu
 *     boşluğuyla gelir: season, line, productCategory, " No License"…). Boş
 *     metin "" olur.
 *   - Kimlik: pozitif güvenli tamsayı ya da null. 0/negatif/sayı olmayan =
 *     girilmemiş (null).
 *   - is… alanları üç durumludur: true / false / null. null = PLM'de
 *     girilmemiş; PLM ekranı bunu "No" gösterse de false'a ÇEVRİLMEZ.
 *   - Kişi adı alanları (createdBy, designer, sorumlu…) hiç kopyalanmaz.
 *     Bilinen şemalar beyaz listeyle, şeması belirsiz yanıtlar safeFields ile
 *     okunur; safeFields kişi alanı kalıbına uyan anahtarı düşürür.
 */

function text(value, max = 500) {
  if (value == null) return '';
  if (typeof value === 'object') return '';
  return String(value).replace(/\u0000/g, '').trim().slice(0, max);
}

function id(value) {
  if (value == null || value === '' || typeof value === 'boolean' || typeof value === 'object') return null;
  const raw = String(value).trim();
  if (!/^\d+(\.0+)?$/.test(raw)) return null;
  const number = Number(raw);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function num(value) {
  if (value == null || value === '' || typeof value === 'boolean' || typeof value === 'object') return null;
  const number = Number(String(value).trim().replace(',', '.'));
  return Number.isFinite(number) ? number : null;
}

/* Fiziksel olarak sıfır olamayan ölçüler (gramaj, en): PLM "girilmemiş"i 0
   olarak gönderir; 0 değil bilinmiyor (null) temsil edilir. */
function positiveNum(value) {
  const number = num(value);
  return number != null && number > 0 ? number : null;
}

function bool3(value) {
  if (value === true || value === false) return value;
  if (value == null || value === '') return null;
  if (typeof value === 'number') return value === 1 ? true : value === 0 ? false : null;
  const raw = String(value).trim().toLowerCase();
  if (raw === 'true' || raw === '1') return true;
  if (raw === 'false' || raw === '0') return false;
  return null;
}

function dateText(value) {
  const raw = text(value, 80);
  return raw || null;
}

/* GetStyleMeasurementInformation tarihleri "d.M.yyyy" metni gelir. */
function dmyToIso(value) {
  const match = /^(\d{1,2})\.(\d{1,2})\.(\d{4})/.exec(text(value, 40));
  if (!match) return null;
  const day = Number(match[1]), month = Number(match[2]), year = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function hex(value) {
  const raw = text(value, 20).replace(/^#/, '');
  return /^[0-9a-f]{6}$/i.test(raw) ? `#${raw.toUpperCase()}` : '';
}

function list(value) {
  if (Array.isArray(value)) return value;
  return [];
}

/* "1,2,3" ya da [1,2,3] → [1,2,3]; geçersiz öğe atılır. */
function idList(value) {
  const source = Array.isArray(value) ? value : (typeof value === 'string' ? value.split(',') : []);
  return source.map(id).filter(item => item != null);
}

function textList(value) {
  const source = Array.isArray(value) ? value : (typeof value === 'string' && value ? value.split(',') : []);
  return source.map(item => text(item, 300)).filter(Boolean);
}

/* Kişi adı / kişi kimliği taşıyan anahtar kalıbı. Bilinçli olarak geniş:
   şüpheli anahtar düşer; PLM statü alanı (ör. materialTechnologistControlName)
   ve tarih alanı (createdDate) kalır. */
const PERSON_KEY = /(?:By|ByName|ById|ByUser|ByUserName|User|UserId|UserName|Users|Person|Persons|Personnel|Employee|Employees|Owner|OwnerName|Designer|DesignerName|Designers|Responsible|ResponsibleName|Responsibles|Merchandiser|MerchandiserName|Technologist|TechnologistName|Email|EMail|Mail|Phone|FullName|FirstName|LastName|Surname)$/;
const PERSON_PREFIX = /^(?:designer|responsible|owner|user|employee|person|merchandiser|technologist(?!Control)|contact|creator|modifier|approver|assignee)/i;
function isPersonKey(key) {
  const name = String(key || '');
  if (/^(?:buyer(?:Name|Id)?|e-?mail|phone|mobile|fullName)$/i.test(name)) return true;
  return PERSON_KEY.test(name) || PERSON_PREFIX.test(name);
}

/* Şeması tam yakalanmamış yanıtlar için: yalnız ilkel alanlar, kişi alanları
   hariç; is… alanları bool3, …Id alanları id, metin kırpılır. İç nesne ve
   diziler derinlik sınırıyla aynı kuralla okunur. */
function safeFields(value, depth = 0) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || depth > 3) return {};
  const out = {};
  for (const [key, raw] of Object.entries(value)) {
    if (isPersonKey(key)) continue;
    if (Array.isArray(raw)) {
      out[key] = raw.slice(0, 500).map(item => (item && typeof item === 'object') ? safeFields(item, depth + 1) : scalar(key, item));
      continue;
    }
    if (raw && typeof raw === 'object') { out[key] = safeFields(raw, depth + 1); continue; }
    out[key] = scalar(key, raw);
  }
  return out;
}

function scalar(key, raw) {
  const name = String(key || '');
  if (/^(is|has)[A-Z]/.test(name)) return bool3(raw);
  if (/Id$/.test(name)) return id(raw);
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw === 'boolean') return raw;
  if (raw == null) return null;
  return text(raw, 2000);
}

function pick(source, spec) {
  const out = {};
  const value = source && typeof source === 'object' ? source : {};
  for (const [key, kind] of Object.entries(spec)) out[key] = convert(kind, value[key]);
  return out;
}

function convert(kind, raw) {
  switch (kind) {
    case 'id': return id(raw);
    case 'text': return text(raw, 500);
    case 'longText': return text(raw, 4000);
    case 'num': return num(raw);
    case 'positive': return positiveNum(raw);
    case 'bool': return bool3(raw);
    case 'date': return dateText(raw);
    case 'ids': return idList(raw);
    case 'texts': return textList(raw);
    case 'hex': return hex(raw);
    default: return text(raw, 500);
  }
}

module.exports = {
  text,
  id,
  num,
  positiveNum,
  bool3,
  dateText,
  dmyToIso,
  hex,
  list,
  idList,
  textList,
  isPersonKey,
  safeFields,
  pick,
  convert,
};
