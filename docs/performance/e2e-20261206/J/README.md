# Akış J · "Tümü" (sanal pencere) kipinde uzak kaydırma — kanıt

Risk **P2** · performans kademesi **L2** · karar **PASS** (aşağıdaki sınırlarla).
Ortam: Linux bulut konteyneri, 4 vCPU, headless Chromium, `reducedMotion: reduce`, 1440×900, 30k sentetik satır
(`generate-demo-data.js --seed 7`). **Windows/Electron ölçülmedi.** Gerçek iş verisi yok.

- Taban: `e6b16c5` (`ccr-6d5d3840-os35h8`; A, B, C1, C2, D, F + güvenlik birleşik), `../bl-base` worktree.
- Aday: dal `claude/perf-e2e-j-virtual-scroll`; kaynak değişikliği ilk commit'te, sonrakiler ölçüm betiği + kanıt.
- Ölçüm: `resources/app/scripts/benchmark-e2e-table-render.js --mode all` (iki kökte de adayın betiği koşar). Akış J
  ekleri: kaydırma adımlarında gövde boyama sayısı, görünür bekleyen satırların (boş kalma) süresi, pencere isteklerinin
  zamanlaması, Tümü kipinde bellek; tanı bayrakları `--gc-between`, `--return-twice`. Mevcut ölçüt tanımları değişmedi.
- Özet: `node summarize.js <dizin> all|default`; boş kalma ayrıştırması `node diag-blank/summarize-blank.js`.

## 1 · Kök neden [Doğrulandı — trace `probe/*-trace.json` + boyama sayacı]

Uzak kaydırma (50000/200000 px) adımında taban gövdeyi **3–4 kez** boyar (`probe/base-trace.json`):

| Boyama | Zaman (t0'dan) | Görev | Durum |
| --- | --- | --- | --- |
| 1 · yer tutucu | ~20–35 ms | 65–110 ms | gerekli (48 bekleyen satır, 18'i görünür) |
| 2 · istenen pencere geldi | ~160–230 ms | 155–220 ms | gerekli (bekleyen satır kalmaz) |
| 3–4 · ön-getirilen komşu pencere geldi | ~370–1100 ms | 150–280 ms/ad. | **gereksiz**: çizili aralık aynı satır nesneleri, aynı DOM |

- Sebep: çizilen boş satır kendi penceresini ve **±2 komşusunu** ister (`cpRMNeedRow`/`ordersRMNeedRow`, 5 istek).
  Her pencere gelince `cpRMScheduleRepaint`/`ordersRMScheduleRepaint` koşulsuz `renderedStart=-1; paint()` yapıyordu;
  çizili 48 satır (pencere 6 içinde) komşu pencerelere (4, 5, 7, 8) hiç değmese de gövde baştan kuruluyordu.
- Boyama başına döküm (trace): yerleşim 110–125 ms, betik 60–66, paint 35, HTML ayrıştırma 10, stil 7. Maliyet
  ağırlıkla **yerleşim** (50 satır × 54 sütun, sticky hücreler); azaltılan şey boyama adedi, boyama başına maliyet değil.
- Komşu pencereler sunucudan toplu gelir (istenenden ~150–200 ms sonra); rAF birleştirmesi bu yüzden 1–2 boyamaya iner.

## 2 · Değişiklik (`public/app-main.js`, yalnız sanal gövde/pencere boyama yolu)

1. `setupVirtualizedBody`: her boyamada çizili aralığın satır nesneleri (`paintedRows`, ≤ ~50 referans) tutulur. Yeni
   `state.repaintIfRowsChanged()`: aralıktaki satırlardan biri depoda farklı nesneyse (pencere yer tutucunun yerine
   yazıldı) eskisi gibi baştan çizer; hiçbiri değişmediyse yalnız `paint()` çağrılır (kaydırma pencereyi değiştirdiyse
   paint kendisi çizer, değişmediyse iş yok).
2. `cpRMScheduleRepaint` / `ordersRMScheduleRepaint`: koşulsuz yeniden kurma yerine `repaintIfRowsChanged()`.

Okuma modeli depoya pencereyi her zaman **yeni satır nesneleri** olarak yazar (`cpRMPlace`/`ordersRMPlace`/
`ordersRMAdoptFullRows`); kimlik eşitliği "bu aralıkta veri gelmedi" demektir. Sayfalı görünüm (50/100/200) bu dala hiç
girmez (`_tableRangeViews…rerender`, değişmedi). Yeni worker/timer/polling/önbellek yok.

## 3 · L2 — 5 dönüşümlü taban/aday çifti, `--mode all --repeats 3` (`l2-all-30k/`)

Sıra T,A / A,T / T,A / A,T / T,A · 12:26–12:45 UTC. Medyan; köşeli parantez koşu değerleri (çift sırasıyla).

| Metrik (uzak kaydırma, 4 adım) | Taban | Aday | Fark |
| --- | --- | --- | --- |
| Uzun görev toplamı | 1967 [1967, 1865, 2011, 2306, 1945] | 1097 [1121, 1017, 1097, 1099, 912] | **−870 ms (−44%)**, örtüşme yok |
| Boyama adedi | 14 [14×5] | 8 [8×5] | −6 (adım başına 2) |
| Uzun görev adedi | 14 | 8 | −6 |
| En uzun görev | 220 [220, 182, 186, 246, 258] | 208 [268, 194, 208, 227, 174] | −12 |
| Yerleşme (adım ort.) | 633 [633, 603, 647, 763, 631] | 388 [409, 382, 420, 388, 351] | −245 ms |
| Boş kalma (görünür, adım ort.) | 177 [180, 171, 177, 216, 176] | 201 [203, 191, 201, 202, 171] | +24 → §4 |
| DOM düğümü (adım sonu) | 15542 | 15542 | 0 |
| Bellek, GC sonrası (çift 2–5) | 271–272 MiB / 29107–29111 düğüm | 271–272 MiB / 29105–29116 düğüm | eşit |

Adım bazında uzun görev toplamı: CP 50000 618 → 265, CP 200000 610 → 260, Sip. 50000 402 → 257, Sip. 200000 379 → 244.
Bağımsız ikinci seri (`diag-blank/`, 5 çift, tekrar=1): 2522 → 1033 ms, boyama 16 → 8. GC-eşitlemeli seri (`diag-gc/`,
3 çift): 3269 → 1361 ms. Ham örneklerin tamamı `*/summary*.txt` ve JSON'larda.

## 4 · Boş kalma süresi (korunacak ölçüt) — ayrıştırma (`diag-blank/`, 5 çift)

Boş kalma = istenen pencerenin **sunucudan gelişi** + istemcide **geliş→boyama**. İkinci seride pencere isteği
zamanlaması kaydedildi:

| | Taban | Aday |
| --- | --- | --- |
| Boş kalma medyanı (n=20 adım) | 187 | 180 |
| İstenen pencerenin gelişi (sunucu, n=18/16) | 150 | 139 |
| Geliş → boyama (istemci payı) | 55 [48,43,63,53,49,68,58,70,39,132,56,60,42,40,67,57,49,51] | **47** [39,35,42,39,52,44,61,57,47,47,40,47,56,51,38,59] |

- L2'deki +24 ms sunucu gecikmesi oynamasıdır: istemcinin kontrol ettiği pay adayda **8 ms kısa** (komşu pencere
  boyaması artık istenen pencerenin boyamasıyla ana iş parçacığında yarışmıyor). L2 + ikinci seri birleşik (n=40):
  179,5 → 185,5 ms; GC-eşitlemeli seri: 249 → 232 ms. **Boş kalma süresinin arttığına dair kanıt yok.**
- Yer tutucu boyaması değişmedi: bekleyen satırlar aynı anda (~20–35 ms) görünür, yanıp sönme davranışı aynı.

## 5 · Kötüleşen her satır

| Satır | Taban → Aday | Değerlendirme |
| --- | --- | --- |
| Uzak kaydırma · boş kalma (L2) | 177 → 201 ms | §4: sunucu gecikmesi; istemci payı 55 → 47; ikinci seri 187 → 180. |
| Uzak kaydırma · boyama görevi başına medyan (≥120 ms) | 166 → 179 (L2) | İkinci seri 194 → 171, GC-eşitlemeli 263 → 242. İşaret seriler arasında değişiyor; boyama işi aynı. |
| Sip. 50000 · en uzun görev | 166 → 176 | Örtüşüyor (taban 130–168, aday 154–227); toplam 402 → 257. |
| Kaydırılmışken dönüş (CP+Sip.) | 660 → 830 (L2), 808 → 903 (2. seri) | Aynı görev sayısı (2). Bu yolda aday daha az ya da eşit iş yapar (boyama aynı + ≤50 öğelik `slice`). Ayırıcı deney (`diag-return/`, 3×3): CP 387 → 381, Sip. 360 → 410 (örtüşüyor); **taban davranışlı melez** (aday kodu, koşulsuz yeniden boyama) 564 / 527 — tabandan da yavaş → bu adımın yapılandırmalar arası gürültüsü ±150–200 ms. Kaydırma öncesi, kodu aynı `all-repeat1:cp` aynı seride 395 / 477 / 468. **Kanıtlanmış gerileme yok; küçük etki dışlanamıyor.** |
| Kaydırma sonrası sıralama / arama / sayfa boyutu (L2, 2. seri) | +46…+239 | GC-eşitlemeli seride sıralama −57, sayfa boyutu −99, dönüş −11, arama +94: fark önceki adımdan taşınan yığın durumundan; yol değişmedi. |
| Varsayılan kip (50 satır) koruma — §6 | seçim +110, dönüş sonrası +327, ilk açılış +112, sıralama +79 | Bu kipte değişen kod **hiç çalışmaz** (sanal gövde yok); gürültü tabanını gösterir. |

## 6 · Koruma — varsayılan kip (50 satır), 3 dönüşümlü çift (`guard-default-30k/`)

`--repeats 3 --no-invalidation` (B'nin L2 senaryoları: dönüş, arama, sıralama, kaydırma, seçim).

| Senaryo (uzun görev toplamı) | Taban | Aday |
| --- | --- | --- |
| Dönüş · CP (3 tekrar) | 600 [600, 652, 565] | 591 [517, 591, 601] |
| Dönüş · Siparişler | 689 [811, 689, 653] | 686 [686, 543, 836] |
| Arama (1+3 karakter + temizle) | 1343 [2219, 1343, 1326] | 1327 [1327, 1257, 2338] |
| Sıralama (3 tık) | 1415 [2195, 1415, 1273] | 1494 [1227, 1494, 1633] |
| Kaydırma 5000 px + yatay | 0 | 0 |

Bellek GC sonrası 336 / 335–336 MiB. Bu kip `setupVirtualizedBody`'ye girmez; davranış ve hız değişmedi.

## 7 · Eşdeğerlik (adım adım tablo DOM özeti)

- `--mode all` L2: **yapısal 148/150, durum 150/150, ham 148/150**. İki fark `first:orders` (kaydırmadan önceki ilk
  açılış; değişen yola girmez): taban 5 koşunun 2'sinde `ba089b`, 3'ünde `06b571` üretir, aday 5/5 `06b571` — tabanın
  kendi A/A oynaması (B §7'de de kayıtlı). İkinci seri 129/130, GC-eşitlemeli 77/78 — aynı adım, aynı açıklama.
- Uzak kaydırma adımlarının tamamı ham özetle eşit: adayın 2 boyamasından sonraki DOM, tabanın 4 boyamasından sonraki
  DOM ile bayt bayt aynı. Kaydırma konumu, işaretli kutular, sayaç satırı (durum özeti) her adımda eşit.
- Varsayılan kip koruma: yapısal/durum/ham 132/132.

## 8 · Testler

- Yeni `tests/virtual-body-repaint-changed-rows.test.js` (5): üretimdeki `setupVirtualizedBody` + iki zamanlayıcı vm'de,
  sahte gövdeyle. Tabanda **5/5 RED** (komşu pencereler 7 boyama, beklenen 3), adayda GREEN.
- `npm test -- cp-orders-image-row-height-v7094 model-image-instant-return read-model-cp-window-client read-model-orders-client table-density table-filter-render-performance table-freeze-engine table-render-keep-unchanged virtual-body-repaint-changed-rows`: 73/73.
- Tam `npm test` koşulmadı (akış kuralı).

## 9 · Atlanan adaylar

- **Yer tutucu boyamasını atlamak** (~65–110 ms): bekleyen satırlar görünmez, eski satırlar/boş ara görünür → görünen
  çıktı değişir. Kayıpsız değil.
- **Boyama başına yerleşimi azaltmak** (110–125 ms; 50 satır × 54 sütun, sticky): CSS/tablo mimarisi; görev dışı.
- **Tampon satırlarını azaltmak** (`VIRTUALIZE_BUFFER_ROWS=15`): hızlı kaydırmada boş satır görme süresini artırır
  (UX ödünleşimi, ürün kararı).
- **Ön-getirmeyi (±2 pencere) azaltmak**: istek sayısı ↔ sonraki kaydırmada boş kalma dengesi; ölçülmedi, ürün kararı.
- **Yalnız değişen satırları yerinde değiştirmek**: istenen pencerede çizili aralığın tamamı değişir; tbody yerleşimi
  yine tam. Kazanç mekanizması yok.
- **Zorunlu eşzamanlı yerleşim okumalarını toplamak**: trace'te boyama görevinde betik içi zorunlu yerleşim 2,5–4 ms;
  hedef yok.

## 10 · Doğrulanmamış / sınırlar

- Windows/Electron, gerçek donanım ve gerçek ağ gecikmesi; sayılar bu konteynerin sayılarıdır.
- Gerçek görselli veri (sentetik veride görsel yok): atlanan boyamada `<img>` öğeleri zaten yerinde kalır
  (`adoptLoaded` gerekmez); ölçülmedi.
- Hücre düzenleme, kopyala/yapıştır aralığı, klavye gezinmesi, "görsel olarak kopyala", Motion+ uçtan uca sınanmadı.
  Değişiklik bunların hiçbirinin yolunu çağırmaz; yalnız aynı DOM'u yeniden kurmayı atlar. [Muhtemel] yan etki: komşu
  pencere gelince odaklı hücre/açık düzenleyici artık yeniden kurulmuyor (taban kuruyordu) — ölçülmedi.
- Aynı bilinen satır nesnesinin yeni pencere yanıtıyla yerinde yeniden süslenmesi (`cpRMDecorate`, tam satırlar
  bellekteyken): pencereler hizalı ve yalnız yüklenmemiş pencereler istenir; aynı nesli aynı değerle süsler. Sadece
  toplu yükleme (`cpRMEnsureRange`) ile yüklenmiş bir aralık sonradan komşu pencere olarak istenirse olur; değerler
  aynı nesilden gelir. Bu senaryo uçtan uca ölçülmedi.
