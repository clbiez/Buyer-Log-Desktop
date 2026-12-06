# Akış K · Genel Bakış Koleksiyon vitrini — sonuç (2026-12-06)
Dal `claude/perf-e2e-k-overview-showcase`, taban `e6b16c5` (ayrı worktree). Linux, headless Chromium; Windows/Electron ölçülmedi. Betik: `bench-showcase.js`.

**Değişiklik:** `overview-premium.js` (vitrin 6 öğe) ve `overview-collection-dashboard.js` (aylık şerit) `<img src=orijinal>` yerine yer tutucu + `data-src` basar ve `BLImageRuntime.observe()` çağırır (mevcut hat; yeni önbellek/timer yok). Çalışma zamanı yoksa eski davranış.

**[Doğrulandı] Kök neden:** `collectionPreview` ve `collectionSummary` REGISTRY'de yok → hiçbir düzende yerleştirilemez (`ovHomeOff`, kutu 0×0). Taban yine de yüklemede 6 tam boy görsel (2 307 069 B) indiriyor: kimsenin görmediği widget için.

## L1 (tek koşu; varsayılan düzen = widget gizli)
| | taban | aday |
|---|---|---|
| yeniden yükleme görsel isteği / bayt | 6 / 2 307 069 | **0 / 0** |
| boot ms | 1302 | 1039 (tek koşu, gürültü) |
Ham: default-base-dpr1.json, default-cand-dpr1.json.

## Zorla görünür (yapay: CSS ile widget 760 px genişlikte açıldı; üründe böyle bir yer yok), DPR 2
Taban: 20 istek / 7 662 048 B, vitrin görseli 1000×1250 tam çözünürlük decode. Aday: görseller 205×256 WebP (`forced-*`).
Kutu: vitrin 109×137 CSS px (=219×273 aygıt px) → 256 px küçük resim ~%7 büyütülür (hafif yumuşama, ekran görüntüsünde hissedilir); şerit 22×28 CSS (44×56 aygıt px) fark yok. DPR 1'de yeterli.
İlk gösterimde aday da orijinali bir kez indirir (küçük resmi üretmek için); sonraki açılışlarda 0 bekleniyor. Aday 3 yükleme koşusunda (`forced-cand-dpr2-3loads*.json`) load-2/3 = 0 istek, ama ilk adayda load-2 = 18 istek (6,9 MB) çıktı; iki koşu arasındaki bu fark açıklanamadı **[Bilinmiyor]** (CDP olay kaçırma şüphesi, doğrulanmadı).

## Kalite / karar
Şerit: görsel fark yok. Vitrin: yalnızca widget görünür yapılırsa DPR 2'de hafif yumuşama. Widget şu an hiçbir kullanıcıya görünmediği için değişiklik tutuldu; widget ileride yerleştirilirse yüksek DPR için ürün sahibi kararı (seçenek: vitrin için orijinali `decoding=async` ile bırakmak → bayt maliyeti geri gelir).
Doğrulanmayan: gerçek düzende vitrin kutu boyutu (yerleşemediği için bilinmiyor), L2 (3 çift) koşulmadı: kazanç bayt/istek sayısı (0↔6) gürültüden bağımsız, süre iddiası yok. Yükleme hatasında eski kod img'yi gizleyip askı ikonu gösteriyordu; yeni kodda yer tutucu kalır.
Testler: tests/overview-showcase-thumbnail-pipeline-v20261206.test.js (tabanda 4 FAIL → aday PASS); `npm test -- overview model-image` PASS 60 dosya. Tam `npm test` koşulmadı.
Sürüm notu (koordinatör ekler): TR «Genel Bakış Koleksiyon vitrini görünmediği halde tam boy görsel indirmiyor; önizlemeler ortak küçük resim hattını kullanıyor.» EN "The Overview Collection showcase no longer downloads full-size images while hidden; previews use the shared thumbnail pipeline."
