# Akış A · Açılış — DURUM (2026-12-06)

**Durum: TAMAMLANDI · L2 PASS · dal `claude/perf-e2e-a-boot` push edildi.** Ayrıntı ve ham örnekler: `README.md` (aynı klasör).

- **Kabul edilen (kayıpsız, yalnız `public/app-main.js`):** `coerceDateLoose` `YYYY-MM-DD` hızlı yolu (mevcut sınırlı bellek),
  tek geçişli `turknorm`, `applyCpSharedEditAccess` için `lineCodeOfRow`, `priorityIndexFromRows` tek normalleştirme,
  `ensureOrdersLoaded` satır kopyasının kaldırılması. Yeni cache/worker/timer/istek yok.
- **L2 (5 dönüşümlü çift, 30k, main 3ac00bc ↔ aday):** uzun görev toplamı 4639 → 3925 ms (−15%, 5/5 çift), en uzun görev
  687 → 546 ms (5/5), aşama CPU'su 1569 → 1217 ms (5/5), CDP görev süresi 6656 → 5893 ms (5/5), arka plan hazırlığı bitişi −1,0 sn.
- **Koruma ölçütleri:** istek 310 = 310, bayt aynı, GC sonrası heap 242 = 242 MiB, tam yüklü 269 = 269 MiB; hazırlık sonrası ilk
  CP/Siparişler/Koleksiyon niyeti 845/806/222 → 832/670/176 ms; erken CP niyeti 6195 ≈ 6203 ms, 3 sn sonra 4258 → 3858 ms.
- **Eşdeğerlik:** 10/10 örnekte CP + Siparişler satır hash'leri, overrides, öncelik dizini ve görünür tablo metni aynı; birim
  eşdeğerlik testi `tests/startup-row-pass-equivalence-v20261206.test.js`.
- **Testler:** filtreli 383 dosya + değişen fonksiyonlara dokunan 97 dosya, 0 başarısız. Tam `npm test` KOŞMADI (koordinatörde).
- **Uygulanmadı — karar gerekir:** (1) tam CP/Siparişler projeksiyonunu ertelemek: ~120/~80 eşzamanlı tüketici, kayıpsız değil.
  (2) registry isteğini paralel başlatmak (`registry-parallel.patch`): CP yüklemesi −0,6 sn ama harita modelinin çift inme
  olasılığı artıyor (+1,9 MB; Main 2/19 → 4/7 örnek) — önce C2'nin `readModelBacklogPartials` yarışını kapatması gerekir.
  (3) ilk CP çizimini registry'den önce yapmak: geçişte eski görsel görünür, ürün kararı.
- **Diğer akışlara bulgular:** perde kalkar kalkmaz CP tıklaması iki tarafta ~6,2 sn (computed-warming → eski yol; registry +
  `cp-shared-edit` açılışta sunucu hesap havuzunda 3,7–3,9 sn bekliyor) → C1/C2/E. Harita modeli çift indirme yarışı → C2.
  `JSON.parse` 64 + 76 MB ≈ 380 ms + GC ≈ 0,5 sn → projeksiyon biçimi (sunucu).
- **Sınırlar:** Linux/headless Chromium; Windows/Electron ölçülmedi. Fixture'da görsel registry ve Koleksiyon boş.
- **Kalan iş:** yok. Sürüm notu metni README §9'da (bu dalda `next.json`'a dokunulmadı). PR açılmadı, TEST/STABLE tetiklenmedi.
