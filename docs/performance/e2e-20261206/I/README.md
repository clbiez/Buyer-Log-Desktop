# I · Backlog ilk açılış — sonuç

Risk P1 (geniş kapsamlı performans; iş kuralı çıktısı değişmez) · Kademe L2 · Ortam: Linux bulut konteyneri, 4 vCPU, Node 22,
headless Chromium, 30k sentetik veri (`generate-demo-data --rows 30000 --seed 7`). **Windows/Electron ve gerçek saha kaynağı ölçülmedi.**
Dal `claude/perf-e2e-i-backlog-open` (taban `claude/perf-e2e-c2-module-models` 9dc6cb1). Aday = b79e298.

## Kök neden [Doğrulandı: CPU profili + işçi faz izi]

Backlog şablon satırları (`parse.js backlogTemplateRowsFromSegments`) ay/hafta kovasını (`BLDateDimension.bucketKey`) satır başına
5 kez hesaplıyordu: 37 708 satır × 5 = ~190 bin `describe()` çağrısı (her biri Date ayrıştırma, ISO hafta, pazartesi/pazar, merch dönemi +
~10 geçici nesne). Değerler yalnız birkaç yüz farklı takvim günüdür. Profilde kapsayıcı ~670 ms + ürettiği çöpün GC'si; gerçek işçide
şablon satırlarının yarısı (1,73–1,80 sn → 0,92 sn). Aynı satır üreticisi açılıştaki Genel Bakış haritası (`backlog-export`) için de koşar.

İkincil: satır belleği isabetli görevler (Teslimat Riski kayıtları, drill-down, export) sonucu kullanılmayan sipariş kapsamını
(tarih yaması + ufuk + yetki süzmesi, 160–230 ms) yine de kuruyordu.

Protokol gidiş-gelişleri maliyet değil [Doğrulandı: zamanlama başlıkları]: v3'ün 2. çağrısı (needKeys, ~360–430 ms) kritik yolda değil
(Teslimat zinciriyle paralel); Teslimat'ın 2 çağrısında süre ağ değil hesap (1. çağrı kayıt kurulumu ~0,8 sn, 2. çağrı analiz ~1,2 sn).
Birleştirmek kazanç getirmez; dokunulmadı.

## Kabul edilen değişiklikler

| # | Değişiklik | Dosya | Commit |
|---|---|---|---|
| A | Takvim kovası çağrıya özel bellekle gün başına bir kez (`backlogDateBucketReader`); bellek tek çağrı kadar yaşar, takvim değişimi bayat sonuç üretmez | `server/lib/parse.js` | ad2caea |
| B | Satır belleği isabeti sipariş kapsamından önce denetlenir | `server/lib/compute-tasks.js` | 28a8614 |
| C | V3 kayıt klonunda iç içe düz nesneler (`_partial`, `_backlogExcel`) şema başına derlenmiş literal ile klonlanır (iç biçim ≤ 64, anahtar ≤ 96; ötesi genel yol) | `server/lib/read-model/backlog-v3-items.js` | b79e298 |

Yeni önbellek, işçi, zamanlayıcı, ön ısıtma yok. `public/backlog-overview.js`, protokol ve sayfa projeksiyonu üreticileri değişmedi.

## L2 — final seri (4 dönüşümlü tur: main-i → taban-i → aday-i)

Main = 3ac00bc, taban = 9dc6cb1 (C2 ucu; I'nın etkisini C2'den ayırır), aday = b79e298. Ölçüm: `scripts/benchmark-e2e-c2.js`
(değiştirilmedi). Sütunlar: ham örnekler | **medyan**. Ham JSON: `raw/l2-final/`.

### Hesap işçisi faz süreleri (ms) — üç tarafa da aynı geçici iz yaması (`raw/worker-trace-patch.py`, commit edilmedi)

| Faz | Main ham | Main | Taban ham | Taban | Aday ham | Aday |
|---|---|---|---|---|---|---|
| v3-items build | 4503, 3601, 3549, 3685 | **3643** | 4059, 3735, 3449, 3552 | **3644** | 2717, 2903, 2582, 2416 | **2650** |
| v3-items · kapsam | 192, 182, 143, 188 | **185** | 153, 170, 142, 174 | **162** | 180, 181, 140, 145 | **163** |
| v3-items · sorgu hazırlığı | 582, 469, 467, 492 | **481** | 560, 594, 572, 519 | **566** | 588, 529, 574, 436 | **552** |
| v3-items · şablon satırları | 2352, 1761, 1788, 1808 | **1798** | 2067, 1717, 1740, 1665 | **1729** | 877, 1068, 825, 966 | **922** |
| v3-items · V3 kayıt kurulumu | 1327, 1152, 1115, 1161 | **1157** | 1236, 1201, 958, 1112 | **1157** | 1020, 1076, 1009, 833 | **1015** |
| v3-items · serileştirme+gzip | 234, 182, 243, 177 | **208** | 182, 165, 211, 160 | **174** | 206, 196, 184, 170 | **190** |
| v3-items sonrası işçi heap MiB | 1180, 526, 265, 1172 | **849** | 546, 530, 548, 544 | **545** | 1117, 496, 496, 490 | **496** |
| delivery-items build | 1095, 814, 732, 907 | **861** | 836, 947, 743, 759 | **798** | 740, 809, 644, 610 | **692** |
| delivery-items · kapsam | 152, 208, 168, 185 | **177** | 260, 260, 204, 159 | **232** | 0, 0, 0, 0 | **0** |
| delivery-items · kayıt kurulumu | 942, 604, 553, 721 | **663** | 573, 685, 537, 598 | **586** | 740, 808, 644, 609 | **692** |
| delivery-items · serileştirme+gzip | 161, 115, 119, 149 | **134** | 139, 115, 111, 120 | **118** | 134, 115, 113, 106 | **114** |
| delivery-items sonrası işçi heap MiB | 1286, 654, 378, 1280 | **967** | 653, 644, 658, 654 | **654** | 1172, 575, 576, 571 | **576** |
| export (Global Flow, açılış) build | 4610, 3407, 3045, 3123 | **3265** | 4185, 3007, 3236, 3253 | **3245** | 2728, 2907, 2435, 2330 | **2582** |
| export · şablon satırları | 2774, 2090, 1757, 1799 | **1945** | 2433, 1790, 1991, 2055 | **2023** | 1281, 1292, 1041, 983 | **1161** |
| grouped (açılış) build | 2330, 1688, 1969, 1793 | **1881** | 1862, 1608, 1838, 1928 | **1850** | 2107, 1955, 1754, 1641 | **1855** |

`v3-items build`: aday en kötü örneği (2903) taban en iyi örneğinden (3449) düşük — aralıklar örtüşmüyor. V3 kayıt kurulumu (C) medyan −142 ms,
aralıklar kısmen örtüşüyor. `delivery-items · kayıt kurulumu` değişmedi (kod aynı; fark gürültü), kazanç kapsamın kalkmasından.

### Uçtan uca (ms)

| Metrik | Main ham | Main | Taban ham | Taban | Aday ham | Aday |
|---|---|---|---|---|---|---|
| first:backlog settled | 8635, 7371, 7200, 7756 | **7564** | 8664, 7795, 6952, 7053 | **7424** | 6270, 7642, 6227, 5678 | **6249** |
| first:backlog firstFrame | 152, 109, 109, 156 | **131** | 183, 145, 104, 111 | **128** | 115, 155, 146, 127 | **137** |
| first:backlog LT total | 447, 332, 239, 429 | **381** | 457, 429, 355, 401 | **415** | 270, 486, 257, 281 | **276** |
| first:backlog LT max | 166, 147, 116, 203 | **157** | 181, 180, 166, 174 | **177** | 136, 197, 172, 153 | **163** |
| first:backlog fetch count | 8, 7, 7, 7 | **7** | 8, 8, 7, 7 | **8** | 7, 8, 7, 7 | **7** |
| v3 #1 request ms | 5639, 4691, 4536, 4879 | **4785** | 5215, 4759, 4418, 4444 | **4602** | 3757, 3974, 3722, 3380 | **3740** |
| v3 #2 request ms | 477, 375, 368, 409 | **392** | 403, 359, 333, 356 | **358** | 459, 511, 398, 331 | **429** |
| delivery request ms (slow) | 1742, 1352, 1296, 1572 | **1462** | 1609, 1571, 1305, 1368 | **1470** | 1278, 1567, 1228, 1140 | **1253** |
| delivery request ms (fast) | 1181, 1249, 1294, 1201 | **1225** | 1300, 1199, 1155, 1171 | **1185** | 1162, 1509, 1193, 1084 | **1178** |
| v3 #1 itemsMs | 4758, 3806, 3812, 3881 | **3847** | 4266, 3921, 3680, 3734 | **3828** | 2956, 3117, 2784, 2606 | **2870** |
| v3 #1 decodeMs | 301, 301, 278, 409 | **301** | 365, 387, 367, 311 | **366** | 381, 376, 371, 304 | **374** |
| v3 #1 computeMs | 440, 484, 362, 471 | **456** | 477, 352, 288, 318 | **335** | 322, 376, 434, 360 | **368** |
| v3 #2 computeMs | 433, 333, 335, 367 | **351** | 374, 335, 308, 326 | **331** | 404, 476, 374, 304 | **389** |
| delivery #1 itemsMs | 1272, 958, 867, 1089 | **1024** | 1034, 1099, 888, 920 | **977** | 891, 959, 771, 746 | **831** |
| delivery #1 decode+compute | 302, 256, 254, 261 | **259** | 353, 258, 233, 256 | **257** | 238, 362, 257, 227 | **248** |
| delivery #2 computeMs | 1155, 1227, 1271, 1183 | **1205** | 1276, 1175, 1132, 1154 | **1165** | 1143, 1482, 1168, 1061 | **1156** |
| repeat:backlog settled | 126, 81, 86, 82 | **84** | 85, 80, 481, 91 | **88** | 96, 78, 87, 77 | **83** |
| first:overview settled | 8963, 7284, 7183, 8043 | **7664** | 943, 2231, 738, 2074 | **1509** | 1373, 1294, 1917, 2370 | **1645** |
| repeat:overview settled | 853, 345, 655, 1028 | **754** | 641, 58, 46, 59 | **59** | 618, 39, 41, 44 | **43** |
| first:cp settled | 4139, 1142, 1170, 1264 | **1217** | 2424, 1232, 1211, 1043 | **1222** | 1529, 3712, 1121, 1233 | **1381** |
| first:orders settled | 1361, 1125, 1085, 1147 | **1136** | 1313, 3683, 3662, 3710 | **3673** | 1355, 1131, 3695, 2247 | **1801** |
| first:koleksiyon settled | 3760, 3048, 3210, 3578 | **3394** | 3594, 3193, 3243, 3031 | **3218** | 4609, 3306, 3253, 3061 | **3280** |
| repeat:koleksiyon settled | 65, 394, 55, 57 | **61** | 58, 55, 190, 61 | **60** | 86, 60, 55, 58 | **59** |
| boot open | 2448, 1796, 1630, 2013 | **1905** | 2063, 1994, 1678, 1745 | **1870** | 1954, 1915, 1700, 1925 | **1920** |
| RSS peak MiB | 3667, 3426, 3292, 3677 | **3547** | 3426, 2984, 3172, 3397 | **3285** | 3507, 3291, 3274, 2962 | **3283** |
| RSS first:backlog MiB | 3564, 3307, 3282, 3595 | **3436** | 3426, 2955, 3051, 2995 | **3023** | 3428, 3219, 3190, 2843 | **3205** |
| RSS first:lfl MiB | 3667, 3426, 3292, 3677 | **3547** | 3408, 2967, 3098, 3081 | **3090** | 3507, 3291, 3274, 2894 | **3283** |
| RSS first:overview MiB | 2404, 2630, 2507, 2483 | **2495** | 2157, 2093, 1990, 2123 | **2108** | 1956, 2097, 2141, 1986 | **2042** |
| RSS repeat:backlog MiB | 2393, 2496, 2393, 2481 | **2437** | 2157, 2093, 1990, 2123 | **2108** | 1956, 2097, 2141, 1986 | **2042** |
| RSS end MiB | 2393, 2496, 2393, 2481 | **2437** | 2035, 1955, 1990, 2001 | **1996** | 1833, 2097, 2019, 1863 | **1941** |
| errors | 0, 0, 0, 0 | **0** | 0, 0, 0, 0 | **0** | 0, 0, 0, 0 | **0** |

Özet (aday − taban, medyan): Backlog yerleşme **−1175 ms** (7424 → 6249; Main'e göre −1315), v3 isteği **−862 ms** (aralıklar örtüşmüyor),
v3 itemsMs **−958 ms** (örtüşmüyor), Teslimat 1. çağrı itemsMs −146 ms, uzun görev toplamı −139 ms. Tur bazında yerleşme farkı
(aday − taban): −2394, −153, −725, −1375 — dördü de negatif.

### Önceki seriler (aynı ölçüm; ham JSON `raw/l2-ab/`, `raw/l2-kesinti/`)

- **A+B serisi** (Main ↔ 28a8614, 3 tur): yerleşme 8544, 6774, 8141 → 5682, 5620, 6319 (medyan 8141 → 5682); v3 itemsMs 4286, 3651, 4043 → 2559, 2584, 3080.
- **Kesintiye uğrayan seri** (Main / taban / b79e298; 3. tur oturum yeniden başlatması yüzünden ~4,5 saat sonra koşuldu, iz yok): yerleşme
  7241, 7274, 7554 / 6388, 6624, 6686 / 6688, 5574, 6612; v3 itemsMs 3426, 3571, 3990 / 3240, 3328, 3589 / 3210, 2614, 3247. Bu seride
  aday−taban farkı küçük göründü (itemsMs −118); faz izi olmadığı için nedeni ayrıştırılamadı [Bilinmiyor]. Bu yüzden final seri işçi
  faz iziyle ve 4 turla yinelendi; karar final seriye dayanır, bu seri gizlenmedi.

## Kötüleşen / ayırt edilemeyen satırlar

| Satır | Taban → aday | Değerlendirme |
|---|---|---|
| first:overview yerleşme | 1509 → 1645 (ham 943, 2231, 738, 2074 ↔ 1373, 1294, 1917, 2370) | İki modlu, aralıklar örtüşüyor; istek 304 (C2 önbelleği), I bu yola dokunmaz. Atfedilemez. |
| first:cp yerleşme | 1222 → 1381 (ham 2424, 1232, 1211, 1043 ↔ 1529, 3712, 1121, 1233) | Her iki tarafta birer aykırı örnek; CP, Backlog kodundan önce açılır. Atfedilemez. |
| first:orders yerleşme | 3673 → 1801; Main 1136 | İki modlu (~1,1 sn / ~3,7 sn): pencereye düşen periyodik `shared-revisions`/`user-preferences` yoklaması (yavaş örneklerde mutasyon 234, hızlıda 184). Üç tarafta da, serilere göre rastgele görülüyor (kesinti serisinde Main 4369). |
| v3 #2 isteği | 358 → 429 (ham 403, 359, 333, 356 ↔ 459, 511, 398, 331) | Kod yolu değişmedi (okuma modeli işçisi); kritik yolda değil. Örtüşüyor. |
| RSS first:backlog / first:lfl fazı | 3023 → 3205 / 3090 → 3283 MiB | Aşağıdaki "Bellek". Koşu tepe RSS'i eşit; faz medyanı artışı örtüşen aralıklarla. |

## Bellek

- **Koşu tepe RSS (MiB)**: Main 3547, taban 3285, aday 3283 (final seri). Kesinti serisiyle birlikte 7 örnek: taban 3262, 3141, 3901, 3426, 2984, 3172, 3397
  (medyan 3262) ↔ aday 3247, 3232, 3250, 3507, 3291, 3274, 2962 (medyan 3250). **Tepe artmadı.**
- **Hesap işçisi JS heap'i** (iz, görev bitiminde): v3-items sonrası taban 546, 530, 548, 544 → aday 1117, 496, 496, 490; delivery-items sonrası
  653, 644, 658, 654 → 1172, 575, 576, 571. Üç örnekte −50…−80 MiB; 1. turdaki ~1,1 GiB örneği GC zamanlamasıdır ve Main'de de 4 turun 2'sinde var (1180, 1172).
- **Faz RSS'i** (Backlog ve hemen sonrası, 7 örnek, faz içi en yüksek): taban medyan 3141 (2967–3901) ↔ aday 3247 (2894–3507): medyan +106 MiB,
  aralıklar geniş biçimde örtüşüyor. Canlı heap düştüğü hâlde RSS'in düşmemesi GC/ayırıcı zamanlamasıyla açıklanabilir [Hipotez]; ayrıştırılmadı.
  Karar: tepe RSS ve işçi heap'i artmadığı için kabul; **saha makinesinde (16 GB, 569 MiB kaynak) RSS doğrulanmadı**.
- Süreç içi (tek süreç, v3-items → delivery-items): tepe RSS 762 → 707 MiB, heap 637 → 583 MiB (9/9 koşuda aynı değerler; C'nin etkisi).

## Eşdeğerlik

- **Sabit saatle süreç içi** (`--fixed-now 2026-12-06T12:00:00`, gerçek işçi girdileri; saat açık girdi): serileştirilmiş çıktı SHA-256 Main = aday:
  - `v3-items` `ccb1f09f315f906d…b8b7812` (37 708 kayıt, 8 782 954 bayt)
  - `delivery-items` `ffe615f0445e0915…9d19d127` (7 010 580 bayt)
  - `export` (bütün şablon satırı alanları) `658ff0493d0471d8…044cd95e` (64 727 884 bayt)
  - `grouped` `c98d97eb10f847a3…e0a542e`
  - Teslimat Riski analiz gövdesi (okuma modeli, varsayılan ayarlar) `d996d8a12e0f648c…a91c8b6c5`
- **Uçtan uca gövde hash'leri** (sürüme bağlı alanlar çıkarılmış), Main = taban = aday, 12/12 koşu: v3#1 `26bbaa7a6b5097e3`, v3#2 `96e6c4f3b0276af9`,
  delivery#1 `bc661f0037b92c31`.
- **delivery#2 hash'i** her koşuda farklı: değişen tek alan `model.context.generatedAt` (zaman damgası; iki ardışık özdeş koşunun gövde farkı
  yalnız bu alan) [Doğrulandı]. Eşdeğerliği sabit saatli süreç içi karşılaştırma kanıtlar; analiz kodu değişmedi.
- Testler (RED→GREEN, `tests/backlog-open-work-v20261206.test.js`): kova çağrı sayısı (Main 300 → 5) + değerler takvim motorundan bağımsız hesapla aynı;
  karışık/boş/metin/geçersiz tarih; takvim değişince bayat kova yok; bellek isabetinde kapsam kurulmaz (5 → 1) ve dört görev türünün çıktısı soğuk
  üretimle aynı; iç içe klon JSON gidiş-dönüşüyle aynı (düşen değer, sarmalayıcı, toJSON, `__proto__`, sınır aşımı), biçim başına tek derleme (1 → 3).
- Filtreli testler: `npm test -- backlog compute-tasks parse global-flow overview-global` → 98 dosya, 610 geçti, 0 başarısız, 1 atlandı. Tam `npm test` koşulmadı.

## Dengeler

| Değişiklik | Kazanç | Kayıp |
|---|---|---|
| A | v3-items şablon satırları −0,8 sn; Backlog yerleşme ~−1,2 sn; açılıştaki Genel Bakış `backlog-export` hesabı −0,66 sn (3245 → 2582) | Çağrı başına birkaç yüz girişlik geçici Map (çağrı bitince bırakılır) |
| B | Teslimat 1. çağrı −0,15 sn; drill-down/export isabetlerinde aynı | Yok |
| C | İşçi heap'i −50 MiB, süreç içi tepe RSS −55 MiB; V3 kayıt kurulumu medyan −142 ms (işçi izi) / −84 ms (süreç içi, n=9) — süre kazancı gürültüden tam ayrışmıyor | +25 satır; iç biçim başına bir `new Function` derlemesi (sınırlı) |

C'nin süre kazancı tek başına L2 eşiğini geçmez; bellek kazancı deterministik olduğu için tutuldu. Ayrı commit'tir (b79e298), istenirse tek başına geri alınabilir.

## Atlanan / reddedilen adaylar

- **Teslimat kayıtlarında derlenmiş klon** ve **yalnız motorun okuduğu meta anahtarlarını klonlama**: süreç içi 547 → 493 ms (n=9, örtüşüyor), 532 → 523 (n=5). Gürültüden ayrışmadı → geri alındı.
- **Teslimat analizi ölçülerinde sipariş anahtarı yerine tamsayı** (`public/backlog-delivery-engine.js addMeasure`, profilde 466 ms self): 1163, 1169, 1474 → 1096, 1147, 899 ms; ayrışmadı, ayrıca dosya atanan alanın dışında → geri alındı.
- **encodeColumns tek geçiş** (C2'nin atladığı aday): profil payı ~100–120 ms (v3) + ~120 ms (delivery); beklenen kazanç ≤ 0,1 sn, denenmedi.
- **Tarih ayrıştırma tekrarı** (`toDateOnly`/`dateOrdinal`, toplam ~390 ms kapsayıcı): ortak yardımcılar sayfa projeksiyonu üreticileriyle paylaşılıyor; Backlog'a özel bellek Date nesnesi paylaşımı riski taşır. Denenmedi.
- **Teslimat isteğini V3 yanıtını beklemeden başlatmak**: C2'de ölçülüp reddedildi (V3 +1,2 sn); yeni kanıt yok.
- **needKeys / needDates birleştirme**: maliyet gidiş-geliş değil hesap; kazanç yok, çok kullanıcı/saat dilimi riski var.
- **Ön ısıtma / kalıcı önbellek**: ürün sahibi kararı gereği yok.

## Sahiplik dışı bulgular (ölçüldü, dokunulmadı)

- `public/backlog-v3-report.js` `normalizeRows` ~260–320 ms: kanonik okuyucu her alan okumasında `Object.keys(row)` + biçim karşılaştırması yapıyor
  (satır başına ~17 kez); `rawTimestampFields` her satırda bütün anahtarları tarıyor. Satır kimliğiyle tek seferlik biçim denetimi olası kazanç [Hipotez, ölçülmedi].
- `public/backlog-delivery-engine.js analyze` ~0,9–1,2 sn (Teslimat 2. çağrı, kritik yolda): `addMeasure` profilde en büyük self süre; tamsayı anahtar denemesi ayrışmadı. Ayrı profil gerekir.
- Açılışta `backlog-grouped` (1,6–2,3 sn) ve `backlog-export` (2,6–3,3 sn) hesap işçisinde koşuyor (Genel Bakış açılışı); I kapsamı dışında.
- `computeReadContext` global override revizyonu: değiştirilmedi (kapsam dışı).

## Doğrulanmamış

- Windows/Electron, gerçek 569 MiB saha kaynağı, 16 GB makinede RSS, çok kullanıcılı sunucu.
- Tam `npm test` (koordinatör entegrasyonda koşacak).
- Merch takvimi tanımlı (LCW haftaları) gerçek veriyle süre: sentetik veride takvim yapılandırılmamış (`legacy` dönem); bellek mantığı takvimden bağımsız ve testle sabit, kazanç büyüklüğü farklı olabilir.
- Faz RSS'indeki +106 MiB medyan farkın nedeni (yukarıda).

## Komutlar

```
# Uçtan uca (her koşu yeni izole kök)
node resources/app/scripts/benchmark-e2e-c2.js --app-root <kök>/resources/app --rows 30000 --out <json>
# Süreç içi: gerçek işçi girdisi yakalanır (raw/capture-hook.patch), sonra her kökte yeni süreçle
node resources/app/scripts/benchmark-backlog-open-inprocess.js --app-root <kök>/resources/app --cap <yakalama> --task v3-items --then delivery-items [--delivery-model] [--fixed-now 2026-12-06T12:00:00] [--prof x.cpuprofile]
# Özet tabloları
node docs/performance/e2e-20261206/I/raw/l2-summary.js <dizin> main base cand ; node .../raw/trace-summary.js <dizin> main base cand
# Testler
cd resources/app && npm test -- backlog compute-tasks parse global-flow overview-global
```
