'use strict';

/* QUOTATION / FİYAT GEÇMİŞİ GÖRÜNÜRLÜĞÜ (kullanıcı kararı: "yetkisi olmayan
   görmesin").

   Fiyat talepleri üretici tekliflerini ve hedef fiyatları taşır; ticari olarak
   hassastır. Bir kayıt şu kişilere görünür:
     · kaydın sahibi, editörleri ve Moderatör (düzenleme hakkı olanlar),
     · Koleksiyon kaynaklı kayıtta: kayıt sahibinin Koleksiyonuna görüntüleme
       ya da düzenleme yetkisi verilmiş kullanıcılar (rol/hiyerarşi kayıt
       açmaz — Koleksiyon izin kuralıyla aynı),
     · CP kaynaklı kayıtta: kalemlerindeki siparişlerden en az biri kendi veri
       kapsamında olan kullanıcılar (ya da tüm siparişleri yönetme yetkisi).
   Sipariş kapsamı Moderatörün yetkili ASAS görüntüsünden türetilir.
   Gizli kayıt (request.private) yalnız sahip, kayda özel düzenleyiciler ve
   Moderatör içindir; yukarıdaki genişletmeler ona uygulanmaz. */

function orderCodeOf(item) {
  const code = Number(String(item && item.orderCode != null ? item.orderCode : '').replace(/\./g, '').trim());
  return Number.isFinite(code) && code > 0 ? code : null;
}

function createQuotationVisibility({ canEdit, collectionAccessLevel, hasPermission, authoritativeOrderRows, canEditOrder } = {}) {
  function visibleTo(profile, request) {
    if (!profile || !request) return false;
    if (typeof canEdit === 'function' && canEdit(profile, request)) return true;
    // Gizli kayıt: düzenleme hakkı (sahip, kayda özel düzenleyici, Moderatör) dışında kimse görmez.
    if (request.private) return false;
    if (request.source === 'collection') {
      return Boolean(request.ownerId && typeof collectionAccessLevel === 'function' && collectionAccessLevel(profile, request.ownerId));
    }
    if (typeof hasPermission === 'function' && hasPermission(profile, 'manageAllOrders')) return true;
    // Üreticisi henüz eklenmemiş modeller (request.models) de sipariş kapsamına girer.
    return [...(Array.isArray(request.items) ? request.items : []), ...(Array.isArray(request.models) ? request.models : [])].some(item => {
      const code = orderCodeOf(item);
      if (code == null || typeof authoritativeOrderRows !== 'function') return false;
      const rows = authoritativeOrderRows(code) || [];
      return rows.some(order => typeof canEditOrder === 'function' && canEditOrder(profile, order));
    });
  }
  return { visibleTo };
}

/* Shared Hub içe alma kapsamı ekrandaki görünürlükle aynıdır (v2026-12-03, ürün sahibi kararı:
   "Moderatör tüm kullanıcıların verilerini görmeli"). Eskiden Moderatör içe almada buyer'a
   indirgeniyordu; yetkisi olduğu kayıtlar cihazına hiç inmediği için ekranda da görünmüyordu. */

module.exports = { createQuotationVisibility, orderCodeOf };
