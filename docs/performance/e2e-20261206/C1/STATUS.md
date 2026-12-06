# C1 durum (2026-12-06) — TAMAMLANDI

- Dal: claude/perf-e2e-c1-readmodel-query, commit 69 eşdeğerlik + L2 kanıtıyla push edildi; çalışma ağacında push edilmemiş iş yok, WIP yok.
- Ölçülen: 30k, gerçek sunucu + Chromium sondası (scripts/benchmark-e2e-c1-readmodel.js); soğuk/sıcak arama, sunucu timing dökümü, Resource Timing, VmHWM; süreç içi mikro ölçüm + CPU profili.
- Kök neden: tabandaki 2,5 sn tek karakter araması yeniden üretilemedi (sekme turu dahil; CP 'a' soğuk query işçi 102–174 ms). Tekrarlayan maliyet facets: CP 210–340 ms, Siparişler 170–280 ms işçi; %50'si getModelOptionStats.
- Kabul edilen: model-option-index.js (veri kümesi başına Int32 kimlik dizini). L2 PASS: facets −26…−46%, yerleşme −15…−19%; 69/69 hash eşit ×6 koşu; tutulan heap 5,6→0,5 MiB; tepe RSS artmadı.
- Atılan: satır başı nesne önbelleği (+9,75 MiB/veri kümesi, ilk istek +30–90 ms → denge); query+facets ortak geçiş (≤30 ms); alan kırpma (~30 ms, tüketici doğrulaması gerekir); istemci iptali (CP'de etkisiz, Siparişler'de işçiyi emekli eder → zararlı).
- Kalan iş: yok. Opsiyonel: facets'te Ex-factory/arama/alt toplam (~%40 kalan, public/ modüllerinde, sahiplik dışı); Windows/Electron ve kısıtlı IAM kullanıcısı koşusu doğrulanmadı.
- Ayrıntı: README.md, l2-table.md, raw/.
