# Akış K · koordinatör kararı (2026-12-06)

K'nın kök nedeni doğru: `collectionPreview` / `collectionSummary` (ve `pulse`, `deadline`) 8.0.30'dan beri düzen kaydında yok,
hiçbir kullanıcıya görünmüyor; premium katman yine de düzen `ovHomeOff` basmadan önce vitrini çizip 6 tam boy görsel indiriyordu.

K'nın kodu (`claude/perf-e2e-k-overview-showcase`, ddb0e234: görünmeyen parçacığı küçük resim hattına bağlamak) **birleştirilmedi**.
Yerine boşa işi tümden kaldıran daha küçük değişiklik uygulandı: kayıtta olmayan parçacık hiç çizilmez
(`overview-premium.js` → `widgetPlaceable`, `visible()` kapısı). Görsel kalite ödünleşimi ve "görsel yüklenemedi" ikonu kaybı yok.
Vitrin ileride kayda geri alınırsa K'nın küçük resim yaklaşımı (yüksek DPR'de ~%7 yumuşama → ürün kararı) K dalında duruyor.

Bu klasörde K'nın yalnız kök neden kanıtı tutuldu (`default-*.json`, `bench-showcase.js`); zorla-görünür kip çıktıları K dalındadır.
## Tarayıcı doğrulaması [Doğrulandı] (L1, `bench-showcase.js`, varsayılan düzen, DPR 1, Linux headless Chromium)
| | taban e6b16c5 (`default-base-e6b16c5-rerun-dpr1.json`) | kapı aef5e306 (`default-gate-aef5e306-dpr1.json`) |
|---|---|---|
| yeniden yükleme: görsel isteği / bayt | 6 / 2 307 069 | **0 / 0** |
| DOM'daki vitrin görseli | 6 | 0 (parçacık çizilmiyor) |
| sayfa hatası | 0 | 0 |
İlk (temiz profil) yüklemede iki tarafta da 0 istek; fark yeniden yüklemede. Süre iddiası yok (tek koşu). Windows/Electron ölçülmedi.
