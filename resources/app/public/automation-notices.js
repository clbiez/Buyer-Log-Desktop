/* ===================================================================
   OTOMASYON BİLDİRİMLERİ — "Bana haber ver" otomasyonlarının çıktısı.

   Tek kaynak: sunucudaki çalışma kayıtları (/api/automations/notices; ayrı bir
   bildirim deposu yok). Bu küçük istemci:
     · zil (Bildirim Geçmişi) kanalı seçili yeni bildirimleri geçmişe ekler,
       son birkaç dakikada geleni kısa bir uyarıyla gösterir;
     · İstisna Kutusu'nun okuyacağı listeyi tutar (BLAutomationNotices.list).
   Yeni bildirim sinyali sunucunun canlı olay kanalından gelir (yalnız
   otomasyonun sahibine, 'automation-notices'); ayrıca açılıştan kısa süre
   sonra bir kez okunur. Yoklama (polling) yapılmaz. Otomasyon yetkisi
   olmayan kullanıcıda hiçbir istek atılmaz.
   =================================================================== */
(function () {
  'use strict';
  const SEEN_KEY = 'bl.automation.notices.seen.v1';
  const RECENT_MS = 15 * 60 * 1000;
  const tr = (a, b) => (String(window.appLang || document.documentElement.lang || 'tr').toLowerCase().startsWith('en') ? b : a);
  const storage = () => window.BLStorage || window.localStorage;
  let notices = [], inflight = null, attempts = 0, loaded = false;

  function allowed() { return typeof window.BLCanAccessArea === 'function' && window.BLCanAccessArea('automations') === true; }
  function readSeen() { try { const list = JSON.parse(storage().getItem(SEEN_KEY) || '[]'); return Array.isArray(list) ? list.map(String) : []; } catch (_) { return []; } }
  function writeSeen(list) { try { storage().setItem(SEEN_KEY, JSON.stringify(list.slice(0, 200))); } catch (_) { /* depolama yoksa yalnız bu oturumda tekrar gösterilebilir */ } }

  function text(notice) {
    const name = notice.recipeName || tr('Otomasyon', 'Automation');
    const count = Number(notice.matched) || 0;
    return notice.message
      ? `${name}: ${notice.message} (${tr(`${count} kayıt`, `${count} record(s)`)})`
      : tr(`${name}: ${count} kayıt koşula uydu`, `${name}: ${count} record(s) matched`);
  }

  function deliver() {
    const seen = readSeen(), known = new Set(seen);
    const fresh = notices.filter(notice => notice.runId && !known.has(notice.runId));
    if (!fresh.length) return;
    const bell = fresh.filter(notice => (notice.channels || []).includes('bell'));
    if (typeof window.notificationHistoryAdd === 'function') {
      for (const notice of bell.slice().reverse()) window.notificationHistoryAdd(text(notice), 'toast', { module: 'automations' }, { type: 'automation', runId: notice.runId });
    }
    // Elle "Şimdi çalıştır" zaten kendi sonucunu gösterir; kısa uyarı yalnız planlı çalışmalar içindir.
    const now = Date.now(), recent = bell.filter(notice => notice.trigger !== 'manual' && now - Date.parse(notice.at) < RECENT_MS);
    if (recent.length && typeof window.showToast === 'function') {
      window.showToast(recent.length === 1 ? text(recent[0]) : tr(`${recent.length} yeni otomasyon bildirimi`, `${recent.length} new automation notices`), { kind: 'info', history: false });
    }
    writeSeen(fresh.map(notice => notice.runId).concat(seen));
  }

  function refresh() {
    if (!allowed()) return Promise.resolve(notices);
    if (inflight) return inflight;
    inflight = fetch('/api/automations/notices', { credentials: 'same-origin', cache: 'no-store' })
      .then(response => (response.ok ? response.json() : null))
      .then(data => {
        if (data && Array.isArray(data.notices)) {
          loaded = true;
          notices = data.notices;
          deliver();
          window.dispatchEvent(new CustomEvent('buyerlog:automation-notices-updated'));
        }
        return notices;
      })
      .catch(() => notices)
      .finally(() => { inflight = null; });
    return inflight;
  }

  /* Açılışta TEK okuma: yetki bilgisi geç gelebilir; zamanlayıcı ya da yetki olayı
     hangisi önce gelirse o okur, diğeri tekrar istemez. Sonraki okumalar yalnız
     canlı sinyalle olur. */
  function firstRead() {
    if (loaded || inflight) return;
    if (allowed()) { void refresh(); return; }
    if (++attempts < 5) setTimeout(firstRead, 4000);
  }

  window.addEventListener('buyerlog:automation-notices-changed', () => { void refresh(); });
  window.addEventListener('bl:user-access-applied', firstRead);
  window.BLAutomationNotices = { list: () => notices.slice(), refresh, text };
  setTimeout(firstRead, 3000);
})();
