# C1 durum (2026-12-06) — TAMAMLANDI

- Dal: claude/perf-e2e-c1-readmodel-query, commit 69 eşdeğerlik + L2 kanıtıyla push edildi; çalışma ağacında push edilmemiş iş yok, WIP yok.
- Ölçülen: 30k, gerçek sunucu + Chromium sondası (scripts/benchmark-e2e-c1-readmodel.js); soğuk/sıcak arama, sunucu timing dökümü, Resource Timing, VmHWM; süreç içi mikro ölçüm + CPU profili.
- Kök neden: tabandaki 2,5 sn tek karakter araması yeniden üretilemedi (sekme turu dahil; CP 'a' soğuk query işçi 102–174 ms). Tekrarlayan maliyet facets: CP 210–340 ms, Siparişler 170–280 ms işçi; %50'si getModelOptionStats.
- Kabul edilen: model-option-index.js (veri kümesi başına Int32 kimlik dizini). L2 PASS: facets −26…−46%, yerleşme −15…−19%; 69/69 hash eşit ×6 koşu; tutulan heap 5,6→0,5 MiB; tepe RSS artmadı.
- Atılan: satır başı nesne önbelleği (+9,75 MiB/veri kümesi, ilk istek +30–90 ms → denge); query+facets ortak geçiş (≤30 ms); alan kırpma (~30 ms, tüketici doğrulaması gerekir); istemci iptali (CP'de etkisiz, Siparişler'de işçiyi emekli eder → zararlı).
- Kalan iş: yok. Opsiyonel: facets'te Ex-factory/arama/alt toplam (~%40 kalan, public/ modüllerinde, sahiplik dışı); Windows/Electron ve kısıtlı IAM kullanıcısı koşusu doğrulanmadı.
- Ayrıntı: README.md, l2-table.md, raw/.

## C1b — kötüleşmiş görünen üç satırın hedefli yeniden ölçümü (2026-12-06) — TAMAMLANDI, kod değişikliği yok

- Yöntem: L2, 5 dönüşümlü çift (tek çift Main→aday, çift çift aday→Main), Main = 3ac00bc (sunucu kodu = main 73eec43), aday = f8261b5; iki taraf aynı sonda betiğiyle, 30k / seed 7. Komut: `bash recheck/run-l2.sh <aday-kök> <main-kök> raw 5`; özet `python3 recheck/summarize.py recheck/raw` → [recheck/l2-table.md](recheck/l2-table.md), ham JSON + log `recheck/raw/`.
- (a) Siparişler `a` sıcak yerleşme: Main 256, 294, 261, 267, 257 (medyan 261) · aday 255, 261, 256, 258, 268 (258) → −1%, aralıklar örtüşüyor. **Gürültü [Doğrulandı].** İki tarafta 5/5 koşuda query ve facets yanıtı sunucu sonuç önbelleğinden (`cached: true`, facets ağ ~18 ms); değişen kod bu yolda çalışmıyor. Yerleşme = istemcinin facets'i başlatma anı (Main 239–274, aday 239–242 ms) + ~18 ms; ilk raporda 256→301 farkı bu istemci zamanlamasıydı.
- (b) CP `tri` yerleşme: Main 406, 436, 467, 433, 529 (436) · aday 383, 402, 446, 420, 442 (420) → −4%, örtüşüyor. **Gürültü [Doğrulandı]**; facets işçi 81→69 ms, query işçi 28→30 (27–51 / 27–33, örtüşüyor).
- (c) CP `a` sıcak query işçi: Main 31, 48, 38, 40, 49 (40) · aday 33, 32, 43, 33, 32 (33) → −19%, örtüşüyor. **Gürültü [Doğrulandı]**; `runCpQuery` dizini kullanmaz (diff yalnız runCpFacets'e dokunur). Aynı satırın yerleşmesi 745→540 ms (−28%, örtüşmüyor).
- Koruma: facets işçi kazancı korunuyor — CP soğuk/temizle/sıcak/temizle-2 −38/−41/−48/−42%, Siparişler soğuk/tri/temizle −45/−21/−52% (tri dışı aralıklar örtüşmüyor). Eşdeğerlik 10/10 koşu 69/69 hash Main-1 ile aynı. Tepe HWM medyan Main 2965 → aday 2889 MiB (artış yok). `npm test -- read-model`: PASS (42 dosya).
- Sonuç: tekrarlanabilir gerileme yok; kod değiştirilmedi. Doğrulanmamış: Windows/Electron, kısıtlı IAM kullanıcısı.
