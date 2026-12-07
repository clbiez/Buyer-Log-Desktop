# Akış D · durum — TAMAMLANDI (2026-12-06)

Dal `claude/perf-e2e-d-lfl-price`: 74a2c13 (kod+test+betik), 27306f4 (kanıt). Risk P1 · L2 · **PASS**. Ayrıntı: [README.md](README.md), ham: [ab-raw-30k.json](ab-raw-30k.json).

- Ölçülen (4 çift M C C M M C C M, 30k, medyan): first:lfl settled 2331→1979 ms (−15%), blok 829→622 (−25%); first:priceanalysis 716→557 (−22%);
  first:manufacturers 238→138 (−42%), blok 200→100; /api/lfl sıcak tekrar ~1,4 s→~0,5 s (−60%); sunucu tepe RSS 2165→1982 MB (tek örnek). Gerileme yok.
- Eşdeğerlik: 19 hash × 8 koşu, 0 fark (LFL Excel+metin TR/EN, yöntem, filtreler; PSA modeli+metin; Üreticiler; /api/lfl gövdesi).
- Kabul edilen: /api/lfl boş PLM deposu önbellek kimliği; LFL pruneFilters/baseline tekrar/ölü özetler/senaryo kapsam anahtarı/filterRows değişmezleri/etiket dizini;
  countryKey + nameKey sınırlı önbellek; canonical valueReader; periodValues önbelleği; manufacturer pick Date hızlı yolu; görsel kimliği tek geçişli katlama.
- Atılan: LFL bloğunu bölme (ürün kararı), /api/lfl yük küçültme (API sözleşmesi), etiket dizininde rowMeta ısıtma (denge: fiyat-analizi-önce yavaşlar).
- Başka akışa öneri (F): model-image-identity-resolver ordersFromRuntime/textKey 7× split/join (~490 ms/soğuk istek).
- Testler: filtreli 59 dosya PASS; tam npm test koşulmadı (kural). PR yok, TEST/STABLE yok.
- Kalan iş: yok. Doğrulanmamış: sahadaki PLM dosyası oranı, Windows/Electron.
- Sürüm notu önerisi (improvement): TR "LFL, Fiyat & Üretici Analizi ve Üreticiler sayfaları ilk açılışta daha hızlı; hesaplar ve Excel çıktısı değişmedi." /
  EN "LFL, Price & Supplier Analysis and Manufacturers open faster the first time; calculations and Excel output are unchanged."
