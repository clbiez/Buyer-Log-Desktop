# I · Backlog ilk açılış — durum

**Bitti (2026-12-06).** Ayrıntı ve ham örnekler: [README.md](README.md), `raw/`.

- Kabul: A (takvim kovası gün başına bir kez, ad2caea) · B (bellek isabeti kapsamdan önce, 28a8614) · C (iç içe derlenmiş klon, b79e298).
- L2 final seri (4 tur, Main / taban C2 / aday): Backlog yerleşme 7564 / 7424 / **6249** ms; v3 isteği 4785 / 4602 / **3740**; v3 itemsMs 3847 / 3828 / **2870**;
  işçide v3-items build 3643 / 3644 / **2650**. Koşu tepe RSS 3547 / 3285 / 3283 MiB. Performans kapısı: **L2 PASS**.
- Eşdeğerlik: sabit saatle v3-items, delivery-items, export, grouped ve Teslimat analiz gövdesi SHA-256 Main = aday; uçtan uca gövde hash'leri 12/12 eşit.
- Reddedilen: Teslimat kayıt klonu varyantları, analiz ölçülerinde tamsayı anahtar (gürültüden ayrışmadı, geri alındı).
- Yapılmayan: PR, merge, TEST/STABLE, tam `npm test`, `next.json`.
- Kalan: yok (koordinatör entegrasyonu).
