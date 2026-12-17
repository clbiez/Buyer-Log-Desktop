'use strict';

/* Lisans çözümü — saf. Kaynak: GetStyleGeneralInformation (A)
 * licenseBrandId/Name + licenseCharacterId/Name.
 *
 *   - Lisans markası id 199 (code "999", ad " No License") = lisanssız.
 *   - suggestedLicenseBrand* yalnız PLM'in AI önerisidir; asıl değer DEĞİLDİR
 *     ve burada hiç okunmaz.
 *   - Karakter adı "Marka- Karakter" biçiminde gelebilir; görünen ad markasız
 *     karakter kısmıdır.
 *
 * Durumlar:
 *   resolved        marka + karakter PLM'de dolu → soru yok
 *   unlicensed      lisanssız (199) → lisans boş, soru yok
 *   needs-character marka lisanslı, karakter boş → kullanıcıya PLM karakter
 *                   listesinden sorulur (GetLicenseCharacterListByLicenseBrand)
 *   missing         PLM'de lisans markası girilmemiş → mevcut soru akışı
 *   unavailable     PLM'e ulaşılamadı → mevcut soru akışı */

const n = require('./plm-normalize');

const NO_LICENSE_BRAND_ID = 199;
const NO_LICENSE_BRAND_CODE = '999';
const STATUS = Object.freeze({
  RESOLVED: 'resolved', UNLICENSED: 'unlicensed', NEEDS_CHARACTER: 'needs-character', MISSING: 'missing', UNAVAILABLE: 'unavailable',
});

function isNoLicenseBrand(brandId, brandName, brandCode) {
  if (n.id(brandId) === NO_LICENSE_BRAND_ID) return true;
  if (n.text(brandCode, 20) === NO_LICENSE_BRAND_CODE) return true;
  return /^no\s*licen[cs]e$/i.test(n.text(brandName, 120));
}

/* "Marka- Karakter" → "Karakter". Marka adı biliniyorsa önek olarak düşülür;
   bilinmiyorsa yalnız "boşluksuz tire + boşluk" ayracı bölünür, böylece
   "Spider-Man" gibi tireli adlar bölünmez. */
function characterDisplayName(characterName, brandName) {
  const name = n.text(characterName, 300);
  if (!name) return '';
  const brand = n.text(brandName, 200);
  if (brand) {
    const lowerName = name.toLocaleLowerCase('tr-TR'), lowerBrand = brand.toLocaleLowerCase('tr-TR');
    if (lowerName.startsWith(lowerBrand)) {
      const rest = name.slice(brand.length).replace(/^\s*-\s*/, '');
      if (rest && rest !== name.slice(brand.length)) return rest.trim();
    }
  }
  const match = /^([^\s-][^-]*?\S)-\s+(\S.*)$/.exec(name);
  return match ? match[2].trim() : name;
}

function resolveLicense(general) {
  if (!general || typeof general !== 'object') return { status: STATUS.UNAVAILABLE, brand: null, character: null, token: null };
  const brandId = n.id(general.licenseBrandId);
  const brandName = n.text(general.licenseBrandName, 200);
  const characterId = n.id(general.licenseCharacterId);
  const characterName = n.text(general.licenseCharacterName, 300);
  const brand = brandId != null || brandName ? { id: brandId, name: brandName } : null;
  if (brandId == null && !brandName) return { status: STATUS.MISSING, brand: null, character: null, token: null };
  if (isNoLicenseBrand(brandId, brandName, general.licenseBrandCode)) return { status: STATUS.UNLICENSED, brand, character: null, token: '' };
  if (characterId == null) return { status: STATUS.NEEDS_CHARACTER, brand, character: null, token: null };
  const displayName = characterDisplayName(characterName, brandName);
  return { status: STATUS.RESOLVED, brand, character: { id: characterId, name: characterName, displayName }, token: displayName || null };
}

function characterOptions(items, brandName) {
  return (Array.isArray(items) ? items : [])
    .map(item => ({ id: n.id(item && item.id), name: n.text(item && item.name, 300) }))
    .filter(item => item.id != null && item.name)
    .map(item => ({ ...item, displayName: characterDisplayName(item.name, brandName) }))
    .sort((a, b) => a.displayName.localeCompare(b.displayName, 'tr'));
}

module.exports = {
  NO_LICENSE_BRAND_ID,
  NO_LICENSE_BRAND_CODE,
  STATUS,
  isNoLicenseBrand,
  characterDisplayName,
  resolveLicense,
  characterOptions,
};
