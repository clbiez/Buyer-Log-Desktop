'use strict';

/* Moderatör kural yayımı (Master release) için kullanıcıya gösterilen özet.
   Arşivlenmiş/imzalı yayım metadatası (publishedBy = kullanıcı ID'si,
   changedEntities = teknik alan anahtarları) DEĞİŞTİRİLMEZ; bu modül yalnız
   okuma anında görünen adı ve TR/EN alan etiketlerini ekler. Bildirim, Sync
   durumu ve Moderatör sürüm geçmişi aynı eşlemeyi buradan alır (tek yer). */
const ENTITY_LABELS = Object.freeze({
  pricingRules: { tr: 'Fiyat kuralları', en: 'Pricing rules' },
  licenseCards: { tr: 'Lisans kartları', en: 'License cards' },
  transitRules: { tr: 'Yol süresi kuralları', en: 'Transit time rules' },
  transitAnalysis: { tr: 'Transit analizi', en: 'Transit analysis' },
  nonDtrManufacturers: { tr: 'DTR dışı üreticiler', en: 'Non-DTR manufacturers' },
  landedMultipliers: { tr: 'Maliyet çarpanları', en: 'Landed cost multipliers' },
  freightRates: { tr: 'Navlun fiyatları', en: 'Freight rates' },
  antrepoSourceMode: { tr: 'Antrepo kaynak modu', en: 'Antrepo source mode' },
  antrepoMatchRule: { tr: 'Antrepo eşleştirme kuralı', en: 'Antrepo match rule' },
  asasSourceMode: { tr: 'ASAS kaynak modu', en: 'ASAS source mode' },
  asasFabricMode: { tr: 'ASAS kumaş modu', en: 'ASAS fabric mode' },
  lflSourceMode: { tr: 'LFL kaynak modu', en: 'LFL source mode' },
  noteColumnDefs: { tr: 'Not sütunları', en: 'Note columns' },
  importanceSettings: { tr: 'Önem etiketleri', en: 'Importance tags' },
  productionCalendar: { tr: 'Üretim takvimi', en: 'Production calendar' },
  cpRoadTemplate: { tr: 'CP T&A şablonu', en: 'CP T&A template' },
  cpManagedRules: { tr: 'CP Moderatör kuralları', en: 'CP Moderator rules' },
  tableReportLayouts: { tr: 'Rapor düzenleri', en: 'Report layouts' },
  fx: { tr: 'Döviz kurları', en: 'FX rates' },
  emailGroups: { tr: 'E-posta grupları', en: 'Email groups' },
  systemSettings: { tr: 'Sistem ayarları', en: 'System settings' },
  modelConnections: { tr: 'Model bağlantıları', en: 'Model connections' },
  endeksmatik: { tr: 'Endeksmatik', en: 'Endeksmatik' },
  merchCalendar: { tr: 'Merch takvimi', en: 'Merch calendar' },
});

function entityLabel(id) {
  const key = String(id || '');
  const known = Object.hasOwn(ENTITY_LABELS, key) ? ENTITY_LABELS[key] : null;
  // Bilinmeyen (yeni sürümden gelen) alan kaybolmaz: teknik adıyla gösterilir.
  return { id: key, tr: known ? known.tr : key, en: known ? known.en : key };
}

/* release: master-releases summary() biçimi. resolveName(id) → görünen ad | null.
   Ad çözülemezse (kullanıcı silinmiş/eski yayım) publishedByName boş kalır ve
   istemci ham değeri gösterir; uydurma ad üretilmez. */
function describeRelease(release, resolveName) {
  if (!release || typeof release !== 'object') return release || null;
  let name = '';
  try { name = typeof resolveName === 'function' ? String(resolveName(release.publishedBy) || '') : ''; } catch (_) { name = ''; }
  const changed = Array.isArray(release.changedEntities) ? release.changedEntities.filter(item => typeof item === 'string' && item) : [];
  return { ...release, publishedByName: name.slice(0, 160), changedLabels: changed.map(entityLabel) };
}

module.exports = { ENTITY_LABELS, entityLabel, describeRelease };
