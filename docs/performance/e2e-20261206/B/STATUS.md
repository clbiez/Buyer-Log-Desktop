# Akış B · tablo çizimi — durum (2026-12-06, ~06:15 UTC)

- **Dal:** `claude/perf-e2e-b-table-render` · aday commit `1893262` (push edildi). Konteyner/iş kaybı yok.
- **Ölçülenler:** `scripts/benchmark-e2e-table-render.js` (yeni; ilk/tekrar/arama/sıralama/seçim, gizliyken değişen durum,
  tablo DOM özeti, `--trace` ile stil/layout/paint dökümü). Main 3ac00bc tek koşu + trace; aday tek koşu (ön sonuç).
- **Kök neden [Doğrulandı — trace]:** dönüşteki ~400 ms'nin çoğu betik değil layout. `renderFullTable` içinde
  `groupRowEl.offsetHeight` yeni başlık + ESKİ gövdeyle tam tablo yerleşimini zorluyor (110–200 ms), ardından yeni gövde
  için ikinci tam yerleşim (~110–125 ms); betik ~70–85 ms; başlık takibi karede 7 küçük zorunlu yerleşim (30–45 ms).
  İkinci ~200 ms'lik uzun görev = kare: yeni gövdenin yerleşimi + paint + rAF işleyicileri.
- **Taban (çizim tamamen atlansa):** ~180 ms — gizli bölümün (`display:none`) yeniden görünmesinin yerleşim bedeli; CSS mimarisi, kapsam dışı.
- **Aday (commit 1893262), 4 parça:** (1) dönüşte çıktı son çizimle aynıysa colgroup/başlık/gövde korunur (çizim planı özeti);
  (2) grup satırı yüksekliği eski gövdede eşzamanlı ölçülmez; (3) `table-header-tracking.js` tek okuma + tek yazma geçişi;
  (4) `column-schema.js` tür çıkarımı ara dizisiz.
- **Ön sonuç (tek koşu, KABUL DEĞİL):** dönüş ~400 → ~190 ms; ilk CP uzun görev toplamı ~840 → ~605 ms.
- **Eşdeğerlik (ön):** 80 adımın 75'i ham özet eşit; 4'ü görünmeyen grup etiketinin artık stili, 1'i Main'in kendi 30/31 px ölçüm yarışı.
- **Testler:** etkilenen 60 dosya 529/529; 2 yeni test dosyası. Tam `npm test` koşulmadı (kural).
- **L2 tamam (06:11–06:33 UTC):** 3 dönüşümlü çift, ham JSON + özet `l2-30k/`. Dönüş (değişiklik yok) uzun görev toplamı CP 451 → 173 ms, Siparişler 407 → 167 ms; yapısal eşdeğerlik 84/84.
- **Kalan:** L2 özeti ve kabul/ret kararı; "Tümü" (sanal pencere) kipinde gerileme kontrolü; 300 satır kontrolü; final rapor.
- **Not (F'nin sorusu) [Doğrulandı — kaynak]:** tbody'de 50 satır ölçüm ortamı sonucu değil; ürünün varsayılan sayfa boyutu
  (`renderTableRangeControls`, 50/100/200/Tümü). Sanal pencere yalnız "Tümü" + >300 satırda devreye girer; taban betikteki
  kaydırma sayıları sanal pencere değişimini ölçmüyor.
- **Ek ölçüm (06:35–06:46 UTC), ilk açılış 5 dönüşümlü çift (`first-open-30k/`):** sütun şeması çözümleme CP 243 → 138 ms,
  Siparişler 271 → 103 ms (örnekler örtüşmüyor); ilk CP uzun görev toplamı 736 → 672 ms, ilk Siparişler 751 → 596 ms.
- **"Tümü" (sanal pencere) kipi:** 2 çiftte dönüş düz (~410 ms; plan bu kipte tutulmuyor), uzak kaydırmada fark gürültüden
  ayrışmadı → 3 çift daha koşuyor (06:55 UTC'den itibaren). Sonuç gelmeden bu kip için karar YOK.
