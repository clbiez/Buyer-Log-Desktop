# F · Görseller — durum (2026-12-06)

- Ölçüm aracı: resources/app/scripts/benchmark-e2e-images.js (800 CP kimliği, 600 Koleksiyon satırı, 1/3 no-store). Ayrıntı: README.md.
- Ölçüldü (Main, 3 koşu): CP ilk açılış satır 4328 / tüm görünür 5951 ms; Koleksiyon 936 / 1365 ms; yeniden yükleme sonrası 0 görsel isteği (CacheStorage).
- Kök neden: CP görsel gecikmesi görsel hattından değil, CP'nin kendi ana iş parçacığı işinden + registry/cp soğuk çağrısı (1,2–1,6 sn, A zinciri). Görsel başı hat ~20 ms.
- Hipotez (a)–(e): hiçbiri ölçülebilir kök neden değil (README §2).
- C1 (thumbnail disk kırpması keys() kaldırma): SKIPPED — L2'de CP ilk açılış satırdan tüm görünüre 1623→1832 ms (+13%) ve uzun görev 3826→4506 ms (+18%) KÖTÜLEŞTİ; Koleksiyon −16% gürültüden ayrılamadı. Geri alındı.
- Güvenlik bulgusu (Main): no-store küçük resimleri hesap ayrımsız CacheStorage'da; oturumsuz 13/200 okunabildi. Uygulanmadı, ürün/güvenlik kararı.
- C2 KABUL: model-image-identity-resolver textKey tek geçiş — 30k satır ordersFromRuntime+buildIdentityIndex 210→139 ms (−34%, 7 çift, çakışma yok), çıktı sha256 eşit. Kötüleşen ölçüt yok.
- Kalan iş: yok (uçtan uca import-plm/lfl istek süresi ölçülmedi).
