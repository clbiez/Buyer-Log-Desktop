# Akış K · koordinatör kararı (2026-12-06)

K'nın kök nedeni doğru: `collectionPreview` / `collectionSummary` (ve `pulse`, `deadline`) 8.0.30'dan beri düzen kaydında yok,
hiçbir kullanıcıya görünmüyor; premium katman yine de düzen `ovHomeOff` basmadan önce vitrini çizip 6 tam boy görsel indiriyordu.

K'nın kodu (`claude/perf-e2e-k-overview-showcase`, ddb0e234: görünmeyen parçacığı küçük resim hattına bağlamak) **birleştirilmedi**.
Yerine boşa işi tümden kaldıran daha küçük değişiklik uygulandı: kayıtta olmayan parçacık hiç çizilmez
(`overview-premium.js` → `widgetPlaceable`, `visible()` kapısı). Görsel kalite ödünleşimi ve "görsel yüklenemedi" ikonu kaybı yok.
Vitrin ileride kayda geri alınırsa K'nın küçük resim yaklaşımı (yüksek DPR'de ~%7 yumuşama → ürün kararı) K dalında duruyor.

Bu klasörde K'nın yalnız kök neden kanıtı tutuldu (`default-*.json`, `bench-showcase.js`); zorla-görünür kip çıktıları K dalındadır.
Tarayıcı doğrulaması (varsayılan düzende görsel isteği sayısı) ayrıca eklenecek.
