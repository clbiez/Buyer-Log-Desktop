# Akış E · Veri yenileme (sunucu refresh hattı) — kanıt

Tarih 2026-12-06 · dal `claude/perf-e2e-e-refresh` · Main referansı `3ac00bc` (= main `73eec43` + ölçüm aracı) ·
risk P1 · performans kademesi L2 · karar: süre/eşdeğerlik **PASS**, bellek dengesi için **ürün sahibi kararı gerekir** (§5).

Ortam: Linux bulut konteyneri, 4 vCPU, 16 GB, Node v22.23.5. **Windows/Electron ölçülmedi.** Yalnız sentetik veri
(`generate-demo-data` seed 7); gerçek iş verisi ve kimlik bilgisi yok.

## 1 · Bulgu (kök neden)

**[Doğrulandı]** Data Model (veritabanı) yolunda kaynak değişmeden yapılan yenileme soğuk yenilemeyle aynı sürüyordu
(60k: sıcak 54–56 sn / soğuk 57 sn). Neden kaynak okuma değil, **sayfa önbelleğinin hiç yeniden kullanılamamasıydı**:

1. Her yenileme `recordModelConnectionRun` ile bağlantı kaydına `lastRun` yazar (zaman, süre, satır sayısı).
2. `pageProjectionContext` bağlantı kayıtlarını (`effectiveConnections`) olduğu gibi özetliyordu; `lastRun` da özetin
   içindeydi. Bağlam özeti her yenilemede değişiyor, modül girdi anahtarları (bağlam özetini içerir) eşleşmiyordu.
3. Sonuç: CP / Genel Bakış / Siparişler / sipariş özeti / koleksiyon kataloğu projeksiyonları her yenilemede baştan
   üretiliyordu. Main'de art arda üç yenilemenin modül dosyaları **bayt bayt aynıydı** (aynı sha256), yalnız yeni bir
   nesil klasörüne yeniden yazılıyordu: 60k'da ~27 sn, 30 MB+ gzip yazımı, tepe RSS +~1 GB.

xlsx yolunda bağlantı çalışmadığı için `lastRun` değişmez; orada yeniden kullanım Main'de zaten çalışıyordu
(sayfa önbelleği fazı soğuk ~10 sn → sıcak ~0,9 sn). Yani hata yalnız **sahanın kullandığı yolda** vardı.

`lastRun`'ın yapılandırma olmadığı kuralı kod tabanında zaten yazılıydı (`data-domain/legacy-adapter.js`
`configRevision`: "lastRun BİLEREK DIŞARIDA"; `shared-sync-policy.js` `RUNTIME_KEY`). Sayfa önbelleği bağlamı bu kurala
uymuyordu.

İkinci kol (sentetik fikstürde ortaya çıktı): "onarıldı" işaretli ama kalıcı kaydı değiştirmeyen eşleme onarımı
(şemada "Ürün Ana Tanım" yokken eski "Ürün Tanım" eşlemesi her yenilemede yeniden denenir) `replaceModelConnections`
ile bağlantı revizyonunu her yenilemede artırıyor, bağlam özeti yine değişiyordu.

## 2 · Değişiklik

| Dosya | Değişiklik |
| --- | --- |
| `server/lib/page-projection-cache.js` | `contextConnections`: bağlam özetine giren bağlantı kaydında `lastRun` null yapılır (diğer her alan aynen kalır). `adoptContextHash` / `adoptLegacyContextHash`: önceki sürümün özetiyle damgalı manifest (yedeği dahil) kullanıcı başına bir kez yeni özete taşınır. |
| `server/server.js` | `pageProjectionContext` özeti `contextConnections` ile hesaplar ve gerçek profil bağlamında taşımayı dener. `loadFromModels`: onarım kalıcı kaydı değiştirmiyorsa bağlantı ayarı yeniden yazılmaz. |
| `server/lib/model-refresh.js` | `runMappingRepairsChangeStore`: onarımların kalıcı kaydı gerçekten değiştirip değiştirmediğini kopya üzerinde dener. |
| `tests/` | `page-cache-context-run-telemetry-e2e20261206.test.js` (8 test), `refresh-unchanged-model-page-cache-e2e20261206.test.js` (gerçek sunucu), `compute-page-context.test.js` (yalnız vekil nesneye iki üye). |
| `scripts/` | `benchmark-refresh-phases.js` (yeni ölçüm aracı), `benchmark-post-refresh-window.js` (yalnız dışa aktarım; ölçüt tanımı aynı). |

Yeni cache, worker, havuz, timer, polling veya prefetch **eklenmedi**. Kaldırılan iş: değişmeyen girdide projeksiyon
üretimi + gzip + disk yazımı ve boş ayar yazımı.

### "Değişmeyen kaynak" kararının girdi anahtarı

Yeni bir atlama anahtarı tanımlanmadı; Main'de xlsx yolunda zaten çalışan mekanizma (`derived-input-keys` +
`readReusableProjections` / `reuseGeneration`) Data Model yolunda da devreye girdi. Bir modül ancak **ikisi birden**
aynıysa yeniden kullanılır:

**A · Bağlam özeti** (`pageProjectionContext`): önbellek şema sürümü, kullanıcı kimliği, çözülmüş yetki özeti
(`accessHash`), profil (rol, durum, kapsamlar, izinler, alanlar, MAG/MMYG/buying group), bağlantı deposu revizyonu,
**bağlantı yapılandırması** (eşleme, ufuk, kapsamlar, CP sütunları, kişisel/rol ufku uygulanmış hâli — `lastRun`
hariç), override alt revizyonları (orders, suppFob, pricingRules, transitRules, transitAnalysis, nonDtrManufacturers,
landedMultipliers, freightRates, antrepoMatchRule, importanceSettings, cpRemote), kaynak modları, kaynak klasörü,
kaynak filtresi durumu.

**B · Modül girdi anahtarı** (`derived-input-keys.keysAsync`, modül hedefi başına): motor sürümü, uygulama sürümü,
**yerel gün**, bağlam özeti (A), **effective override'ların tam içerik özeti** (notlar, tarihler, kurallar, kur vb.
override içindeki her şey), `cpupdateOverrides`, hedefin **kaynak satırlarının içerik özeti** (JSON baytları
üzerinden sha256), hedefin **antrepo eşlemesinin içerik özeti**, hedefe uygulanan ufuk.

Zaman damgaları (`loadedAt`, `lastRefreshResult`, `lastRun`) kimlik değildir: içerik aynıysa anahtar aynıdır
(§4.0-03 "aynı girdi → aynı sonuç"). Kaynak **her yenilemede yine okunur ve ayrıştırılır**; atlanan yalnız çıktısı
aynı olacağı kanıtlanmış projeksiyon üretimidir. Dosya kimliğine (boyut/mtime) dayalı okuma atlaması **yapılmadı**
(bkz. §6).

### Bayat veri riski ve geçersiz kılma testleri

| Girdi değişti | Beklenen | Test |
| --- | --- | --- |
| Kaynak satırı (Data Model) | yeni nesil, yeni CP baytları, değer görünür | gerçek sunucu testi, adım 2 |
| Override (not) | bağlam + girdi anahtarı değişir, eski nesil kullanılmaz, not görünür | gerçek sunucu testi, adım 3 |
| Hiçbir şey | aynı nesil, aynı baytlar, `X-Page-Cache: hit`; manifest yeni yenileme zamanını taşır | gerçek sunucu testi, adım 1 ve 4 |
| Bağlantı yapılandırması (ufuk, kapsam, eşleme, CP sütunu, etkinlik, sürüm, katalog) | bağlam özeti değişir | `contextConnections` birim testi |
| Kaynak, antrepo, not, kural, **kur**, cpupdate, **yerel gün**, sürüm, bağlam, uygulanan ufuk | modül girdi anahtarı değişir | "modül girdi anahtarı" birim testi |
| Yalnız `lastRun` / `loadedAt` | anahtar ve özet **değişmez** | aynı birim testleri |
| Gerçek eşleme onarımı (eşleme, tarama sürümü, kilometre taşı başlıkları) | ayar yazılır (eskisi gibi) | `runMappingRepairsChangeStore` testi |

**Merch takvimi** bağlam özetinde ve girdi anahtarında yoktur (Main'de de yoktu). **[Doğrulandı — statik]** takvime
duyarlı tarih boyutunu (`BLDateDimension`) `parse.js` içinde yalnız Backlog işlevleri kullanır; sayfa önbelleği modül
üreticileri (`buildCPRowsFromASAS`, `buildOrdersRowsFromASAS`, `buildSharedOrderProjectionRowsFromASAS`,
`buildOrderSummaryRowsFromASAS`, `buildOverviewSummaryRowsFromASAS`) ve `compute-tasks.js` kullanmaz. Bu varsayım bir
bekçi testiyle sabitlendi: üreticilerden biri takvime bağlanırsa test düşer ve takvim parmak izinin anahtara eklenmesini
ister. Backlog sayfa önbelleği modülü değildir; kendi okuma bağlamı takvim parmak izini zaten taşır.

**Kalan risk [Hipotez]:** A ve B'de olmayan, ama projeksiyonu etkileyen başka bir girdi varsa, Data Model yolunda
"Yenile" artık onu örtülü olarak düzeltmez (xlsx yolunda Main'de de düzeltmiyordu; iki yenileme arasında iki yolda da
düzeltmiyordu). `computeParamsFor('projections')` girdileri tek tek kontrol edildi (yetki, override'lar, antrepo
eşleme kuralı, ufuklar, alan izinleri, CP model sütunları, takvim); takvim dışında anahtarda olmayan girdi bulunmadı.

### Güncelleme geçişi

Özet formülü değiştiği için önceki sürümün yazdığı manifest yeni özetle eşleşmez. Taşıma olmasaydı Data Model
kullanıcılarında güncellemeden sonraki ilk açılış projeksiyonları bir kez yeniden üretirdi. `adoptLegacyContextHash`
manifesti (ve yedeğini) yeni özete taşır; modül dosyaları ve girdi anahtarları aynen kalır. `lastRun`'ı hiç dolmamış
kurulumlarda (xlsx) özet zaten aynıdır. Taşıma başarısız olursa eski davranış geçerlidir (ıskalama → yeniden üretim).
Girdi anahtarları eski bağlam özetini içerdiği için **güncellemeden sonraki ilk yenileme** modülleri Main'deki gibi
yeniden üretir; kazanç ikinci yenilemeden itibaren başlar.

Denetim (`upgrade-check.js`, 30k, Data Model): Main yeniler ve kapanır; aynı veri kökünde aday açılır →
Genel Bakış / CP / Siparişler **`X-Page-Cache: hit`, aynı nesil, aynı sha256**; manifest özeti `74e98c72…` →
`420eca50…`. Sonuç **PASS** (`upgrade-check-30k.json`).

## 3 · Faz dökümü (Main, tek koşu — keşif)

### xlsx yolu, 30k (kaynak 73,8 MB)

| Faz | Soğuk (ms) | Kaynak değişmeden (ms) | Not |
| --- | ---: | ---: | --- |
| ASAS Excel ayrıştırma (`asas-excel-parse`) | 5.355 | 5.149 / 5.309 | Excel işçisi; her yenilemede |
| Antrepo Excel ayrıştırma | 942 | 944 / 950 | Excel işçisi |
| Karşılaştırma (`comparing`) | 691 | 800 / 755 | ana iş parçacığı, tek blok (`sameJson`) |
| Kaydetme (`saving`) | 4.976 | 3.367 / 3.415 | anlık görüntü hazırlama + kaynak kopyası; içerik aynıysa gzip/yazım atlanır |
| Sayfa önbelleği (`page-cache`) | 9.951 | 827 / 935 | sıcakta yeniden kullanım (yalnız girdi anahtarı özeti) |
| Diğer | ~490 | ~150 | kurulum, veritabanı (boş), sonlandırma |
| **Toplam** | **22.401** | **11.236 / 11.503** | |
| Yenileme bitişi → P&G işareti | 18.750 | 17.395 / 17.341 | 15 sn kasıtlı erteleme dahil |
| En uzun olay döngüsü bloğu | 699 | 1.029 / 995 | >200 ms: 4 / 3 / 3 blok |
| Tepe heap / RSS (MiB) | 421 / 1.712 | 537 / 1.703–1.785 | |

Koordinatör tabanındaki 21,6 sn (soğuk) bu dökümle uyumludur. Tabandaki 19,1 sn'lik "sıcak" ölçü tarayıcı açıkken
alınmıştır; tarayıcısız aynı senaryo 11,2–11,5 sn'dir. Aradaki ~8 sn'nin nedeni bu çalışmada **ölçülmedi**
[Bilinmiyor] (aday açıklamalar: yenileme sırasında istemcinin eşzamanlı projeksiyon/okuma modeli istekleri).

### Data Model yolu, 60k (~320 MiB kaynak)

| Faz | Soğuk (ms) | Kaynak değişmeden (ms) | Not |
| --- | ---: | ---: | --- |
| Sorgu + ayrıştırma (`database`) | 7.147 | 8.320 / 9.009 | sentetik: DAX vekili JSON dosyası okur; gerçek sorgu süresi ölçülemez |
| Karşılaştırma | 2.748 | 1.990 / 2.414 | |
| Kaydetme | 18.706 | 15.146 / 16.151 | anlık görüntü hazırlama ~5 sn + kaynak kopyası ~10 sn |
| Sayfa önbelleği | 26.456 | **28.251 / 27.138** | **yeniden kullanım yok** (kök neden) |
| **Toplam** | **56.970** | **54.452 / 55.895** | |
| En uzun blok | 2.697 | 2.993 / 3.169 | kaynak kopyasının işçiye gönderimi |
| Tepe heap / RSS (MiB) | 1.676 / 4.348 | 2.228 / 5.530 · 1.968 / 5.144 | |

### Aday, kaynak değişmeden yenileme — CPU profili (60k, Data Model; örnekleme süreyi şişirir, yalnız oran)

Ana iş parçacığı (29 sn meşgul): çöp toplama 5,9 · girdi anahtarı özeti (`derived-input-keys`) 3,5 · karşılaştırma
(`sameJson`) 2,1 · kaynak kopyasının işçiye gönderimi (`postMessage`) 2,0 · anlık görüntü serileştirme ~2,9 + takma ad
karşılaştırması ~1,0 · ASAS ayrıştırma ~2,7 sn.
İşçi (14,8 sn meşgul): kopya hazırlığında kaynak özeti (`projectionSourceKeys`) 3,7 · V8 kodlama 2,0 · sağlama 0,9 ·
P&G girdi anahtarı 2,0 · kopyayı açma 1,7 sn.

Yani değişmeyen yenilemede **aynı kaynak içeriği beş ayrı yerde** yeniden serileştirilip özetleniyor (karşılaştırma,
anlık görüntü içerik anahtarı, işçide projeksiyon anahtarı, ana iş parçacığında modül girdi anahtarı, P&G anahtarı):
toplam ~14 sn CPU. Bu çalışmada dokunulmadı (bkz. §6).

## 4 · L2 sonuçları

<!-- L2-TABLES-BEGIN -->
Hepsi aynı makinede, dönüşümlü sırayla (M,A / A,M / M,A), her koşu taze süreç ve taze veri kökü. Aday kodu `06b50aa`.
Ham raporlar bu klasörde (`l2-*.json`).

### 4.1 · Data Model yolu, 60k — `l2-model-60k.json`

Kaynak: model · 60000 satır · 3 dönüşümlü çift · Node v22.23.5 · 4 vCPU

**Soğuk (`cold`)**

| Ölçü | Main medyan | Aday medyan | Fark | Main ham | Aday ham |
| --- | ---: | ---: | ---: | --- | --- |
| Yenileme süresi (ms) | 64463 | 62938 | -1525 (-2.4%) | 64463 / 64607 / 64119 | 60113 / 62938 / 65044 |
| Pencere: POST → işaret + 2 sn (ms) | 92726 | 91022 | -1704 (-1.8%) | 92553 / 93598 / 92726 | 87970 / 91022 / 93201 |
| Yenileme bitişi → işaret (ms) | 26595 | 26085 | -510 (-1.9%) | 26088 / 26978 / 26595 | 25856 / 26085 / 26156 |
| Yenileme sonrası CP projeksiyon indirme (ms) | 932 | 1025 | +93 (10.0%) | 1225 / 932 / 908 | 935 / 1025 / 1043 |
| En uzun olay döngüsü bloğu (ms) | 2830 | 2858 | +28 (1.0%) | 2830 / 2947 / 2711 | 2858 / 2898 / 2824 |
| >200 ms blok sayısı | 7 | 7 | +0 (0.0%) | 7 / 7 / 8 | 6 / 7 / 7 |
| >200 ms blok toplamı (ms) | 8345 | 8091 | -254 (-3.0%) | 7729 / 8345 / 8392 | 7296 / 8091 / 8149 |
| Yenileme sonrası en uzun blok (ms) | 367 | 358 | -9 (-2.5%) | 307 / 367 / 561 | 255 / 432 / 358 |
| Yenileme sonrası >200 ms blok sayısı | 2 | 2 | +0 (0.0%) | 2 / 2 / 2 | 1 / 2 / 2 |
| Tepe heap (MiB) | 1688 | 1686 | -2 (-0.1%) | 1688 / 1701 / 1661 | 1700 / 1672 / 1686 |
| Tepe RSS (MiB) | 4412 | 4782 | +370 (8.4%) | 4550 / 4412 / 4352 | 4923 / 4782 / 4239 |

| Faz (ms) | Main medyan | Aday medyan | Main ham | Aday ham |
| --- | ---: | ---: | --- | --- |
| database | 8800 | 8073 | 7383 / 9023 / 8800 | 8073 / 7793 / 8530 |
| source-processing | 129 | 144 | 106 / 129 / 182 | 136 / 144 / 157 |
| comparing | 3035 | 2885 | 2699 / 3217 / 3035 | 2561 / 2888 / 2885 |
| saving | 20695 | 19973 | 21237 / 20427 / 20695 | 19153 / 19973 / 21013 |
| page-cache | 29486 | 29704 | 30778 / 29486 / 29299 | 28353 / 29704 / 30135 |
| finalizing | 354 | 356 | 309 / 369 / 354 | 65 / 430 / 356 |

**Kaynak değişmeden (`warm1`)**

| Ölçü | Main medyan | Aday medyan | Fark | Main ham | Aday ham |
| --- | ---: | ---: | ---: | --- | --- |
| Yenileme süresi (ms) | 59924 | 31943 | -27981 (-46.7%) | 59924 / 60323 / 59633 | 31114 / 31943 / 32214 |
| Pencere: POST → işaret + 2 sn (ms) | 84936 | 56800 | -28136 (-33.1%) | 84936 / 85514 / 84885 | 55634 / 57136 / 56800 |
| Yenileme bitişi → işaret (ms) | 23180 | 22575 | -605 (-2.6%) | 23000 / 23180 / 23242 | 22491 / 23183 / 22575 |
| Yenileme sonrası CP projeksiyon indirme (ms) | 1091 | 1003 | -88 (-8.1%) | 1316 / 1060 / 1091 | 960 / 1051 / 1003 |
| En uzun olay döngüsü bloğu (ms) | 3224 | 2952 | -272 (-8.4%) | 3271 / 3224 / 3115 | 1875 / 2952 / 2972 |
| >200 ms blok sayısı | 5 | 4 | -1 (-20.0%) | 5 / 5 / 4 | 3 / 4 / 4 |
| >200 ms blok toplamı (ms) | 8014 | 7806 | -208 (-2.6%) | 8014 / 8047 / 7553 | 4225 / 7806 / 7810 |
| Yenileme sonrası en uzun blok (ms) | 182 | 82 | -100 (-54.9%) | 166 / 205 / 182 | 82 / 79 / 83 |
| Yenileme sonrası >200 ms blok sayısı | 0 | 0 | 0 | 0 / 1 / 0 | 0 / 0 / 0 |
| Tepe heap (MiB) | 2232 | 2238 | +6 (0.3%) | 2209 / 2236 / 2232 | 2245 / 2229 / 2238 |
| Tepe RSS (MiB) | 5334 | 4507 | -827 (-15.5%) | 5293 / 5345 / 5334 | 4524 / 4507 / 4386 |

| Faz (ms) | Main medyan | Aday medyan | Main ham | Aday ham |
| --- | ---: | ---: | --- | --- |
| database | 8832 | 8514 | 9015 / 8618 / 8832 | 8514 / 8158 / 8631 |
| source-processing | 114 | 100 | 118 / 101 / 114 | 100 / 107 / 92 |
| comparing | 2131 | 2255 | 1903 / 2146 / 2131 | 1870 / 2286 / 2255 |
| saving | 17121 | 16716 | 17432 / 17121 / 16711 | 15742 / 16996 / 16716 |
| page-cache | 31195 | 3899 | 30804 / 31690 / 31195 | 4239 / 3764 / 3899 |

**Girdi değişti (`changed`: bir satıra not)**

| Ölçü | Main medyan | Aday medyan | Fark | Main ham | Aday ham |
| --- | ---: | ---: | ---: | --- | --- |
| Yenileme süresi (ms) | 59951 | 60020 | +69 (0.1%) | 59577 / 64111 / 59951 | 59195 / 60649 / 60020 |
| Pencere: POST → işaret + 2 sn (ms) | 93621 | 92172 | -1449 (-1.5%) | 92474 / 97106 / 93621 | 91292 / 92212 / 92172 |
| Yenileme bitişi → işaret (ms) | 30981 | 30084 | -897 (-2.9%) | 30886 / 30981 / 31652 | 30084 / 29546 / 30141 |
| Yenileme sonrası CP projeksiyon indirme (ms) | 1275 | 1422 | +147 (11.5%) | 1275 / 1358 / 1256 | 1271 / 1525 / 1422 |
| En uzun olay döngüsü bloğu (ms) | 3510 | 3414 | -96 (-2.7%) | 3510 / 4155 / 3236 | 3292 / 3481 / 3414 |
| >200 ms blok sayısı | 5 | 4 | -1 (-20.0%) | 4 / 5 / 5 | 4 / 5 / 4 |
| >200 ms blok toplamı (ms) | 8331 | 8219 | -112 (-1.3%) | 8331 / 9182 / 8179 | 7887 / 8219 / 8279 |
| Yenileme sonrası en uzun blok (ms) | 204 | 197 | -7 (-3.4%) | 169 / 219 / 204 | 161 / 228 / 197 |
| Yenileme sonrası >200 ms blok sayısı | 1 | 0 | -1 (-100.0%) | 0 / 1 / 1 | 0 / 1 / 0 |
| Tepe heap (MiB) | 2034 | 2079 | +45 (2.2%) | 2034 / 2037 / 1964 | 2072 / 2081 / 2079 |
| Tepe RSS (MiB) | 5398 | 5689 | +291 (5.4%) | 5541 / 5340 / 5398 | 5689 / 5860 / 5590 |

| Faz (ms) | Main medyan | Aday medyan | Main ham | Aday ham |
| --- | ---: | ---: | --- | --- |
| database | 9510 | 8922 | 9209 / 11218 / 9510 | 8699 / 8922 / 9183 |
| source-processing | 117 | 123 | 117 / 115 / 151 | 119 / 123 / 147 |
| comparing | 2206 | 2135 | 2206 / 2104 / 2214 | 2135 / 2040 / 2339 |
| saving | 17343 | 16648 | 17343 / 17382 / 16323 | 16547 / 16648 / 17197 |
| page-cache | 30687 | 30588 | 29370 / 31898 / 30687 | 30588 / 31616 / 29999 |

Boşta RSS (son yenilemeden 15 sn sonra, MiB): Main 3000 (3115 / 2822 / 3000) · Aday 3308 (3091 / 3466 / 3308)

| Çift | Yenileme | Projeksiyon | Sayfa önbelleği modülleri | Ham bayt | Anlık görüntü içerik anahtarı | P&G arşivi | Sonuç |
| ---: | --- | --- | --- | --- | --- | --- | --- |
| 1 | cold | eşit | eşit | eşit | eşit | eşit | EŞİT |
| 1 | warm1 | eşit | eşit | eşit | eşit | eşit | EŞİT |
| 1 | changed | eşit | eşit | farklı (not saati) | eşit | eşit | EŞİT |
| 2 | cold | eşit | eşit | eşit | eşit | eşit | EŞİT |
| 2 | warm1 | eşit | eşit | eşit | eşit | eşit | EŞİT |
| 2 | changed | eşit | eşit | farklı (not saati) | eşit | eşit | EŞİT |
| 3 | cold | eşit | eşit | eşit | eşit | eşit | EŞİT |
| 3 | warm1 | eşit | eşit | eşit | eşit | eşit | EŞİT |
| 3 | changed | eşit | eşit | farklı (not saati) | eşit | eşit | EŞİT |

Örnek özetler (çift 1, cold): CP projeksiyon sha256[0:16] `8bc3d34a51fc2afb` · anlık görüntü içerik anahtarı `605fdd442d5dd207` · arşiv (normalize) `d6c21e96224d6792`

### 4.2 · xlsx yolu, 30k — `l2-xlsx-30k.json`

Kaynak: xlsx · 30000 satır · 3 dönüşümlü çift · Node v22.23.5 · 4 vCPU

**Soğuk (`cold`)**

| Ölçü | Main medyan | Aday medyan | Fark | Main ham | Aday ham |
| --- | ---: | ---: | ---: | --- | --- |
| Yenileme süresi (ms) | 24747 | 23829 | -918 (-3.7%) | 24311 / 24747 / 27786 | 23511 / 23829 / 27623 |
| Pencere: POST → işaret + 2 sn (ms) | 46210 | 44731 | -1479 (-3.2%) | 45325 / 46210 / 48555 | 44560 / 44731 / 48876 |
| Yenileme bitişi → işaret (ms) | 19007 | 19040 | +33 (0.2%) | 19007 / 19455 / 18763 | 19040 / 18894 / 19247 |
| Yenileme sonrası CP projeksiyon indirme (ms) | 476 | 457 | -19 (-4.0%) | 501 / 460 / 476 | 429 / 483 / 457 |
| En uzun olay döngüsü bloğu (ms) | 808 | 704 | -104 (-12.9%) | 808 / 714 / 817 | 704 / 616 / 830 |
| >200 ms blok sayısı | 5 | 5 | +0 (0.0%) | 5 / 5 / 5 | 5 / 4 / 5 |
| >200 ms blok toplamı (ms) | 2021 | 1957 | -64 (-3.2%) | 2021 / 2009 / 2165 | 1957 / 1606 / 2241 |
| Yenileme sonrası en uzun blok (ms) | 113 | 98 | -15 (-13.3%) | 113 / 109 / 120 | 90 / 98 / 119 |
| Yenileme sonrası >200 ms blok sayısı | 0 | 0 | 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| Tepe heap (MiB) | 408 | 418 | +10 (2.5%) | 400 / 408 / 431 | 428 / 418 / 413 |
| Tepe RSS (MiB) | 1744 | 1748 | +4 (0.2%) | 1760 / 1744 / 1726 | 1768 / 1748 / 1747 |

| Faz (ms) | Main medyan | Aday medyan | Main ham | Aday ham |
| --- | ---: | ---: | --- | --- |
| asas-excel-parse | 5831 | 5306 | 5644 / 5831 / 7086 | 5306 / 5280 / 6574 |
| antrepo-excel-parse | 1014 | 985 | 1010 / 1014 / 1015 | 985 / 964 / 1215 |
| comparing | 701 | 693 | 700 / 701 / 842 | 666 / 693 / 817 |
| saving | 5517 | 5386 | 5517 / 5317 / 6213 | 5386 / 5139 / 6066 |
| page-cache | 11318 | 11161 | 10885 / 11318 / 12085 | 10717 / 11161 / 12422 |

**Kaynak değişmeden (`warm1`)**

| Ölçü | Main medyan | Aday medyan | Fark | Main ham | Aday ham |
| --- | ---: | ---: | ---: | --- | --- |
| Yenileme süresi (ms) | 12365 | 11809 | -556 (-4.5%) | 12365 / 12619 / 12283 | 11809 / 11765 / 13270 |
| Pencere: POST → işaret + 2 sn (ms) | 32612 | 31781 | -831 (-2.5%) | 32662 / 32612 / 31822 | 31781 / 31713 / 33334 |
| Yenileme bitişi → işaret (ms) | 17985 | 17971 | -14 (-0.1%) | 18296 / 17985 / 17537 | 17971 / 17946 / 18050 |
| Yenileme sonrası CP projeksiyon indirme (ms) | 485 | 481 | -4 (-0.8%) | 509 / 419 / 485 | 455 / 579 / 481 |
| En uzun olay döngüsü bloğu (ms) | 1101 | 1070 | -31 (-2.8%) | 1101 / 1060 / 1176 | 1007 / 1070 / 1091 |
| >200 ms blok sayısı | 3 | 4 | +1 (33.3%) | 4 / 3 / 3 | 4 / 3 / 4 |
| >200 ms blok toplamı (ms) | 2272 | 2327 | +55 (2.4%) | 2483 / 2272 / 2217 | 2327 / 2142 / 2576 |
| Yenileme sonrası en uzun blok (ms) | 82 | 84 | +2 (2.4%) | 87 / 80 / 82 | 80 / 84 / 87 |
| Yenileme sonrası >200 ms blok sayısı | 0 | 0 | 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| Tepe heap (MiB) | 572 | 571 | -1 (-0.2%) | 532 / 572 / 584 | 530 / 588 / 571 |
| Tepe RSS (MiB) | 1731 | 1682 | -49 (-2.8%) | 1731 / 1743 / 1731 | 1708 / 1681 / 1682 |

| Faz (ms) | Main medyan | Aday medyan | Main ham | Aday ham |
| --- | ---: | ---: | --- | --- |
| asas-excel-parse | 5927 | 5595 | 5927 / 5934 / 5831 | 5595 / 5005 / 6340 |
| antrepo-excel-parse | 1032 | 914 | 1024 / 1032 / 1111 | 914 / 909 / 1074 |
| comparing | 836 | 837 | 836 / 812 / 866 | 743 / 837 / 850 |
| saving | 3447 | 3734 | 3447 / 3670 / 3376 | 3481 / 3734 / 3809 |
| page-cache | 986 | 1041 | 986 / 1019 / 970 | 937 / 1186 / 1041 |

**Girdi değişti (`changed`: bir satıra not)**

| Ölçü | Main medyan | Aday medyan | Fark | Main ham | Aday ham |
| --- | ---: | ---: | ---: | --- | --- |
| Yenileme süresi (ms) | 23729 | 22548 | -1181 (-5.0%) | 22373 / 23729 / 26886 | 22548 / 21489 / 24529 |
| Pencere: POST → işaret + 2 sn (ms) | 46528 | 44735 | -1793 (-3.9%) | 45003 / 46528 / 51258 | 44735 / 43757 / 47175 |
| Yenileme bitişi → işaret (ms) | 20797 | 20266 | -531 (-2.6%) | 20618 / 20797 / 22370 | 20185 / 20266 / 20644 |
| Yenileme sonrası CP projeksiyon indirme (ms) | 780 | 712 | -68 (-8.7%) | 818 / 780 / 735 | 555 / 855 / 712 |
| En uzun olay döngüsü bloğu (ms) | 1135 | 1048 | -87 (-7.7%) | 1014 / 1471 / 1135 | 1236 / 847 / 1048 |
| >200 ms blok sayısı | 3 | 4 | +1 (33.3%) | 3 / 3 / 4 | 4 / 4 / 3 |
| >200 ms blok toplamı (ms) | 2711 | 2209 | -502 (-18.5%) | 2232 / 2790 / 2711 | 2532 / 2190 / 2209 |
| Yenileme sonrası en uzun blok (ms) | 86 | 85 | -1 (-1.2%) | 86 / 82 / 87 | 85 / 86 / 80 |
| Yenileme sonrası >200 ms blok sayısı | 0 | 0 | 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| Tepe heap (MiB) | 537 | 531 | -6 (-1.1%) | 539 / 534 / 537 | 522 / 531 / 535 |
| Tepe RSS (MiB) | 2215 | 2263 | +48 (2.2%) | 2249 / 2215 / 2179 | 2263 / 2209 / 2301 |

| Faz (ms) | Main medyan | Aday medyan | Main ham | Aday ham |
| --- | ---: | ---: | --- | --- |
| asas-excel-parse | 6175 | 5407 | 5631 / 6175 / 6412 | 5237 / 5407 / 6243 |
| antrepo-excel-parse | 1018 | 974 | 946 / 1018 / 1038 | 974 / 912 / 1059 |
| comparing | 900 | 841 | 777 / 1228 / 900 | 1018 / 634 / 841 |
| saving | 3889 | 3798 | 3763 / 3889 / 4376 | 3974 / 3798 / 3793 |
| page-cache | 11293 | 11222 | 11149 / 11293 / 14080 | 11222 / 10682 / 12480 |

Boşta RSS (son yenilemeden 15 sn sonra, MiB): Main 1006 (941 / 1006 / 1053) · Aday 932 (928 / 932 / 1008)

| Çift | Yenileme | Projeksiyon | Sayfa önbelleği modülleri | Ham bayt | Anlık görüntü içerik anahtarı | P&G arşivi | Sonuç |
| ---: | --- | --- | --- | --- | --- | --- | --- |
| 1 | cold | eşit | eşit | eşit | eşit | eşit | EŞİT |
| 1 | warm1 | eşit | eşit | eşit | eşit | eşit | EŞİT |
| 1 | changed | eşit | eşit | farklı (not saati) | eşit | eşit | EŞİT |
| 2 | cold | eşit | eşit | eşit | eşit | eşit | EŞİT |
| 2 | warm1 | eşit | eşit | eşit | eşit | eşit | EŞİT |
| 2 | changed | eşit | eşit | farklı (not saati) | eşit | eşit | EŞİT |
| 3 | cold | eşit | eşit | eşit | eşit | eşit | EŞİT |
| 3 | warm1 | eşit | eşit | eşit | eşit | eşit | EŞİT |
| 3 | changed | eşit | eşit | farklı (not saati) | eşit | eşit | EŞİT |

Örnek özetler (çift 1, cold): CP projeksiyon sha256[0:16] `9ef3c517d0066bed` · anlık görüntü içerik anahtarı `27301d3d04ca20bf` · arşiv (normalize) `0c3eaa3df18e3e4c`

### 4.3 · Yenileme sonrası pencere (mevcut araç) — `l2-post-refresh-window-60k.json`, `-b.json`

`benchmark-post-refresh-window.js`, Data Model 60k, ilk yenilemeden sonra 6000 satıra not (override büyür, bütün girdi
anahtarları değişir → tam yeniden üretim yolu), ölçülen ikinci yenileme. Bu senaryoda iki kol **aynı kod yolunu**
koşar (yeniden kullanım olamaz). İlk seride "yenileme sonrası en uzun blok" medyanı adayda yüksek çıktığı için
3 çift daha koşuldu; toplam 6 dönüşümlü çift.

| Ölçü | Main medyan A / B | Aday medyan A / B | Main ham (A · B) | Aday ham (A · B) |
| --- | ---: | ---: | --- | --- |
| Yenileme (ms) | 66.847 / 73.258 | 65.782 / 70.732 | 78.184, 66.847, 66.692 · 81.075, 73.258, 71.625 | 65.701, 69.189, 65.782 · 70.732, 69.734, 70.856 |
| Sayfa önbelleği yazımı (ms) | 34.058 / 35.110 | 32.550 / 33.990 | 38.430, 34.058, 32.292 · 41.895, 35.110, 33.506 | 32.186, 35.134, 32.550 · 33.228, 33.990, 35.737 |
| Pencere (ms) | 99.151 / 107.461 | 97.855 / 103.887 | 111.138, 98.992, 99.151 · 116.748, 107.461, 105.833 | 97.178, 100.522, 97.855 · 103.887, 102.907, 105.479 |
| Yenileme sonrası en uzun blok (ms) | 217 / 149 | 352 / 153 | 129, 293, 217 · 195, 142, 149 | 138, 472, 352 · 153, 113, 305 |
| Yenileme sonrası >200 ms blok sayısı | 1 / 0 | 1 / 0 | 0, 2, 1 · 0, 0, 0 | 0, 1, 1 · 0, 0, 1 |
| En uzun blok, yenileme dahil (ms) | 4.624 / 5.117 | 4.669 / 4.435 | 5.326, 4.624, 4.435 · 3.642, 5.117, 5.215 | 5.031, 4.669, 4.483 · 4.435, 4.582, 3.984 |
| >200 ms blok sayısı | 6 / 6 | 6 / 5 | 7, 6, 5 · 8, 6, 6 | 5, 6, 6 · 8, 5, 5 |
| Tepe heap, ana iş parçacığı (MiB) | 2.277 / 2.265 | 2.276 / 2.262 | 2.283, 2.277, 2.245 · 2.125, 2.276, 2.265 | 2.276, 2.275, 2.280 · 2.281, 2.262, 2.259 |
| Tepe RSS (MiB) | 5.961 / 6.443 | 5.971 / 5.932 | 5.936, 5.961, 6.036 · 6.515, 6.174, 6.443 | 5.913, 6.047, 5.971 · 6.994, 5.879, 5.932 |
| Kafes vekili: ana + işçi heap, committed (MiB) | 4.249 / 4.063 | 4.254 / 4.251 | 4.042, 4.297, 4.249 · 4.063, 4.246, 4.005 | 4.254, 4.166, 4.261 · 4.251, 4.262, 4.215 |

Okuma: süre ve blok ölçülerinde aday Main'den kötü değil. "Yenileme sonrası en uzun blok" 6 çiftte Main 129–293,
aday 113–472 ms; >200 ms blok sayısı toplamı iki kolda da 3. Aynı kod yolunda bu fark **gürültüdür** [Muhtemel]:
adayda bu pencereye iş ekleyen bir değişiklik yok. Kafes vekili Main'de iki kümeli (≈4,0 ve ≈4,25 GB), adayda hep üst
kümede; fark ≤ ~250 MiB ve Main'in kendi dağılımının içinde.

### 4.4 · Güncelleme sonrası ilk açılış — `upgrade-check-30k.json`

Main'in yazdığı önbellek üzerinde aday: Genel Bakış / CP / Siparişler `X-Page-Cache: hit`, aynı nesil, aynı sha256;
süreler Main'in aynı kökü yeniden açmasıyla aynı düzeyde (CP 426 ms / 416 ms, Siparişler 586 / 619 ms). **PASS.**

### 4.5 · Bellek odaklı ek seri (Data Model 60k, 3 çift, `--hash` yok) — `l2-model-60k-memory.json`

4.1'de "girdi değişti" yenilemesinin tepe RSS'i adayda yüksek çıktığı için işçi heap'lerini de örnekleyen 3 çift daha
koşuldu ("kafes vekili" = aynı anda ana + canlı bütün işçilerin JS heap toplamı; `benchmark-post-refresh-window.js`
ile aynı tanım).

| Senaryo | Ölçü (MiB; süre ms) | Main medyan (ham) | Aday medyan (ham) |
| --- | --- | --- | --- |
| Soğuk | yenileme | 52.107 (61.454 / 51.326 / 52.107) | 52.620 (53.374 / 52.620 / 51.399) |
| Soğuk | tepe RSS | 4.471 (4.471 / 4.132 / 4.743) | 4.313 (4.313 / 4.379 / 4.072) |
| Soğuk | kafes tepe, committed | 3.097 (3.123 / 2.964 / 3.097) | 3.194 (3.194 / 3.194 / 3.167) |
| Kaynak değişmeden | yenileme | 52.267 (50.667 / 52.274 / 52.267) | **28.086** (30.956 / 27.296 / 28.086) |
| Kaynak değişmeden | tepe RSS | 5.302 (5.302 / 5.393 / 5.202) | **4.382** (4.340 / 4.382 / 4.468) |
| Kaynak değişmeden | kafes tepe, committed | 4.038 (4.038 / 3.955 / 4.048) | **3.392** (3.392 / 3.483 / 2.918) |
| Kaynak değişmeden | en büyük işçi heap, committed | 2.151 (2.151 / 2.063 / 2.154) | **1.243** (1.243 / 1.244 / 1.012) |
| Kaynak değişmeden | pencere sonu RSS | 2.618 (2.618 / 2.561 / 3.045) | 3.582 (3.598 / 3.582 / 3.553) ▲ |
| Kaynak değişmeden | pencere sonu kafes, committed | 2.131 (2.120 / 2.131 / 2.610) | 2.608 (2.608 / 2.602 / 2.655) ▲ |
| Girdi değişti (değişmeyen yenilemeden sonra) | yenileme | 52.174 (57.382 / 50.554 / 52.174) | 50.368 (53.236 / 46.102 / 50.368) |
| Girdi değişti | tepe RSS | 5.496 (5.477 / 5.496 / 5.637) | 5.824 (5.824 / 5.648 / 5.837) ▲ |
| Girdi değişti | tepe heap, ana iş parçacığı | 2.008 (2.008 / 2.017 / 1.982) | 2.707 (2.741 / 2.643 / 2.707) ▲ |
| Girdi değişti | kafes tepe, committed | 3.864 (3.781 / 3.864 / 4.002) | 3.941 (3.976 / 3.876 / 3.941) |
| Girdi değişti | kafes tepe, used | 3.746 (3.666 / 3.746 / 3.870) | 3.732 (3.769 / 3.689 / 3.732) |
| Son yenilemeden 15 sn sonra | boşta RSS | 3.327 (3.143 / 3.327 / 3.495) | 3.334 (3.517 / 3.334 / 3.258) |

**Neden [Doğrulandı — tek tanı çifti, iş parçacığı başına heap zaman serisi]:** fark işçilerde değil, **ana iş
parçacığında henüz toplanmamış çöptedir**; canlı veri iki kolda aynıdır.

| An (tanı çifti) | Main: ana heap used · işçiler | Aday: ana heap used · işçiler |
| --- | --- | --- |
| Değişmeyen yenileme, pencere sonu | 1.286 MiB · 1 işçi 714 MiB | **1.825 MiB** · 1 işçi 712 MiB |
| Sonraki yenilemenin başı (birkaç sn sonra) | 1.287 MiB | **898 MiB** |
| Sonraki (değişen) yenileme, ana heap tepe (+13–14 sn) | 2.035 MiB | 2.751 MiB |
| Sonraki yenileme, kafes tepe (projeksiyon işi sırasında) | 3.788 MiB | 3.870 MiB |

Okuma: Main'de 25 sn'lik projeksiyon yazımı sırasında büyük GC'ler eski çalışma zamanı kopyasını toplar; adayda
yenileme o iş olmadan bittiği için eski kopya (~0,5 GB) pencere sonunda henüz toplanmamıştır ve birkaç saniye sonra,
başka hiçbir eylem olmadan 1.825 → 898 MiB'a düşer (yani tutulmuyor). İşçilerin tuttuğu kaynak kopyası iki kolda aynıdır
(tek işçi, ~712 MiB). Sonraki değişen yenilemede ana iş parçacığı heap tepesi GC zamanlaması nedeniyle daha yüksek
örneklenir; ana + işçi toplamının tepe değeri (kafes: used 3.746 → 3.732, committed 3.864 → 3.941) aynı düzeydedir.
Süreç RSS'i ise bu sırada **gerçekten ~%5–6 (≈ +300 MiB) daha yüksek** görülür: iki bağımsız seride 6 örneğin 6'sında
aynı yön (Main 5.340–5.637, aday 5.590–5.860).

<!-- L2-TABLES-END -->

## 5 · Sonuç

<!-- VERDICT-BEGIN -->
### Kazanç (kanıtlı)

- **Geçerli olduğu yol:** yalnız **Data Model (veritabanı)** yolu ve yalnız kaynak + override'lar + bağlam
  değişmediğinde. Sahanın kullandığı yol budur.
- Kaynak değişmeden yenileme, 60k: **59,9 → 31,9 sn (−%47)** (4.1) ve **52,3 → 28,1 sn (−%46)** (4.5); ilk serinin
  süre örnekleriyle birlikte 9 dönüşümlü çiftin 9'unda aynı yön, kollar arası örtüşme yok.
- Aynı yenilemede: pencere (POST → P&G işareti) 84,9 → 56,8 sn; tepe RSS 5.334 → 4.507 MiB; ana + işçi heap tepe
  4.038 → 3.392 MiB; yenileme sonrası en uzun blok 182 → 82 ms; yeni nesil yazımı (30 MB+ gzip) yok.
- Aynı mekanizmanın ölçülmeyen ama kaynakta doğrulanan yan etkileri: yalnız LFL / kısmi hedef yenilemesi ve
  "bağlantıyı sına" artık CP/Siparişler önbelleğini geçersiz kılmaz; önbellek nesli sabit kaldığı için Backlog
  varyantları ve okuma modeli veri kümeleri geçerli kalır.

### Değişmeyen satırlar

- **xlsx yolu:** kazanç yok (soğuk 24,7 → 23,8 sn, sıcak 12,4 → 11,8 sn, değişen 23,7 → 22,5 sn; hepsi örtüşen
  aralıklar). Bu yol Main'de zaten yeniden kullanıyordu. Bellek ve bloklar aynı düzeyde.
- **Data Model soğuk ve girdi değişti:** süre aynı (64,5 → 62,9 sn; 60,0 → 60,0 sn).
- **Yenileme sonrası pencere (mevcut araç, 6 çift):** süre, blok sayısı, ana heap aynı düzeyde.
- **Çıktı eşdeğerliği:** iki seride 18/18 satır eşit — HTTP projeksiyonları, etkin nesildeki modül dosyaları (sha256),
  anlık görüntü içerik anahtarı, P&G arşivi. `changed` senaryosunda tek ham bayt farkı ölçüm betiğinin not yazdığı
  anın saatidir (`_notesAt`). Kısmi yenileme, senkron/yayın ve hata yolu kodu değişmedi.

### Kötüleşen satırlar (ölçüldü)

| Satır | Main | Aday | Değerlendirme |
| --- | ---: | ---: | --- |
| Değişmeyen yenilemeden sonra pencere sonu RSS (60k) | 2.618 MiB | 3.582 MiB | Ana iş parçacığında henüz toplanmamış eski kopya (~0,5 GB heap). Birkaç sn içinde düşer; son yenilemeden 15 sn sonraki boşta RSS eşit (3.327 / 3.334). Canlı veri artmıyor. |
| Değişmeyen yenilemeyi izleyen **değişen** yenilemede tepe RSS (60k) | 5.398 · 5.496 MiB | 5.689 · 5.824 MiB | **+%5–6, tekrarlanabilir** (6/6). Ana + işçi JS heap tepesi aynı (used 3.746 → 3.732). GC zamanlaması; kaçak değil. Üç yenilemelik dizinin süreç-ömrü tepe RSS'i ≈ 5,5 → 5,8 GB. |
| Soğuk yenilemede kafes tepe, committed (60k) | 3.097 MiB | 3.194 MiB | +%3 (3/3), neden **[Bilinmiyor]**: iki kol bu senaryoda aynı işi yapar. Aynı serinin tepe RSS'i ters yönde (4.471 → 4.313), 4.1'de ise +%8 (4.412 → 4.782). Gürültü olarak sınıflandıramadım. |
| "Yenileme sonrası en uzun blok" (mevcut araç) | 217 · 149 ms | 352 · 153 ms | 6 çiftte >200 ms blok sayısı iki kolda da 3; aynı kod yolu. Gürültü [Muhtemel]. |
| Güncellemeden sonraki ilk yenileme | — | — | Kazanç yok (girdi anahtarları eski özetle üretilmiş); Main ile aynı maliyet. Kötüleşme değil. |

### Karar

- Süre kazancı ve eşdeğerlik: **PASS** (L2).
- Bellek: değişmeyen yenilemenin kendi tepe değeri **düşüyor**; ancak onu izleyen değişen yenilemede süreç tepe
  RSS'i **≈ +300 MiB (+%5–6)** ölçülüyor. Ortak kural 1 ("bir metrik iyileşirken başka bir metrik kötüleşiyorsa
  ürün sahibi kararı gerekir") gereği bu çalışma **PASS olarak işaretlenmedi: süre ↔ tepe RSS dengesi için ürün
  sahibi kararı gerekir.**
- Önerim: **kabul.** Gerekçe: (1) kazanç sahanın her "değişiklik yok" yenilemesinde ~%47; (2) artan şey canlı veri
  değil, sonraki büyük GC'de toplanan çöp — ana + işçi JS heap tepesi aynı; (3) en kötü tepe değeri belirleyen
  projeksiyon işi sırasındaki işçi heap'i değişmedi; (4) değişmeyen yenilemede tepe RSS ~0,8–0,9 GB düşüyor.
  Karşı gerekçe: 8.0.29–8.0.35 OOM geçmişi ve bu ölçümün Node'da yapılması — Electron'da (4 GB işaretçi kafesi,
  farklı GC baskısı) aynı dizinin tepe değeri **ölçülmedi**.
- Değişiklik dalda duruyor; PR açılmadı, merge edilmedi. Reddedilirse `7236f4b` ve `06b50aa` geri alınır
  (ölçüm aracı ve kanıt bağımsızdır).

### Doğrulanmamış

- Windows / Electron (süre, bellek, GC davranışı). Saha verisi (~569 MiB kaynak) ile ölçüm yok.
- Gerçek Data Model sorgu süresi (sentetik vekil JSON dosyası okur); sahada kazanç yüzdesi sorgu süresi kadar seyrelir.
- Çok kullanıcılı senkron altında davranış: kod yolu değişmedi ama 10 cihaz simülasyonu ve tam `npm test` koşulmadı
  (koordinatör entegrasyonda koşacak). Koşulan: değişen işlevlere dokunan 50 test dosyası + i18n bekçisi, hepsi geçti.
- Sahada "kalıcı kaydı değiştirmeyen eşleme onarımı"nın görülüp görülmediği.
- Koordinatör tabanındaki tarayıcılı 19,1 sn'lik xlsx sıcak yenileme ile tarayıcısız 11–12 sn arasındaki fark.
- Kullanıcıya görünen metin yok; sürüm notu gerekirse öneri — TR: "Veri yenileme: Data Model kaynağında veri
  değişmediyse sayfa önbelleği yeniden üretilmez; yenileme belirgin biçimde kısalır." · EN: "Data refresh: when
  Data Model data is unchanged, the page cache is no longer rebuilt, so the refresh finishes noticeably faster."
<!-- VERDICT-END -->

## 6 · Atlanan adaylar ve öneriler

| Aday | Durum | Neden |
| --- | --- | --- |
| Dosya kimliği (boyut/mtime/özet) aynıysa xlsx okuma/ayrıştırmayı atlama | **Uygulanmadı** | Sahada Excel kaynağı her yenilemeden önce gerçek Excel ile pivot yenilemesinden geçer (dosya her seferinde yeniden yazılır); saha ayrıca Data Model yolunu kullanır. Ölçülebilir kazanç yalnız bu sentetik ortamda olurdu; bayat veri riski gerçek. |
| Model "son işlenme" damgası değişmediyse Data Model sorgusunu atlama | **Uygulanmadı — ürün kararı** | Kullanıcı "Yenile"ye bastığında sorguyu çalıştırmamak, damganın her veri değişimini yansıttığı varsayımına dayanır; doğrulanamadı. |
| Kaynak kopyası (`seedSource`) ve anlık görüntü hazırlığını değişmeyen içerikte atlama | **Uygulanmadı — öneri** | Sıcak yenilemede kalan en büyük kalem (~15–18 sn / 60k). Kopya, içerikle birlikte yenileme metadatasını (loadedAt vb.) taşıyor; içerik/metadata ayrımı kaynak sahipliği tasarımını (Faz 6c, `phase-5-source-ownership.md`) gerektirir. Dar kapsamda güvenle yapılamaz. |
| Tek içerik kimliği (aynı kaynağın beş kez özetlenmesi) | **Uygulanmadı — öneri** | ~14 sn CPU / 60k. `derived-input-keys` bilerek kimlik önbelleği tutmuyor ("aynı nesne yerinde değişirse anahtar da değişir"); güvenli tasarım kopya hazırlığında üretilen içerik özetlerinin tanıtıcıyla taşınmasıdır. C1/C2 akışlarının alanına dokunur. |
| Karşılaştırmayı (`sameJson`) kooperatif yapma | **Uygulanmadı** | Süreyi değil yalnız tek bloğu (0,7–2,4 sn) böler; ayrı ölçüm gerekir. |
| Yenileme sonrası istemcinin tam projeksiyonu yeniden indirmesi | **Kapsam dışı (A/B) — öneri** | Nesil artık değişmeyen yenilemede sabit (`X-Page-Cache-Generation`). İstemci nesil aynıysa ~15 MB indirmeyi ve yeniden ayrıştırmayı atlayabilir. İstemci dosyaları bu akışın alanı değil. |
| Ön ısıtma kapsamı/sırası | **Dokunulmadı** | Görev tanımı gereği. Öneri yok: nesil sabit kaldığında okuma modeli veri kümeleri geçerli kalır; ayrı ölçüm gerekir. |

Fikstür bulgusu (alan sahibine not): modelde "Ürün Ana Tanım" sütunu yokken eski "Ürün Tanım" eşlemesi her yenilemede
"onarım gerekli" sayılıyor ve şema keşfi her yenilemede tekrar çalışıyor. Sahada var mı **[Bilinmiyor]**; varsa her
yenilemeye bir şema sorgusu ekler. Bu çalışma yalnız boş ayar yazımını kaldırdı, onarım kuralına dokunmadı.

## 7 · Yeniden üretim

```bash
cd resources/app && npm ci
git worktree add ../bl-main 3ac00bc && (cd ../bl-main/resources/app && npm ci)
# Data Model yolu, 60k, 3 dönüşümlü çift, eşdeğerlik dahil (~25 dk)
node scripts/benchmark-refresh-phases.js --app-root ../../../bl-main/resources/app --candidate-root . --pairs 3 --rows 60000 --source model --warm 1 --changed --hash --idle-ms 15000 --out l2-model-60k.json
# xlsx yolu, 30k (~12 dk)
node scripts/benchmark-refresh-phases.js --app-root ../../../bl-main/resources/app --candidate-root . --pairs 3 --rows 30000 --source xlsx --warm 1 --changed --hash --idle-ms 15000 --out l2-xlsx-30k.json
# Yenileme sonrası pencere (mevcut araç; 6000 not → tam yeniden üretim yolu) (~20 dk)
node scripts/benchmark-post-refresh-window.js --app-root ../../../bl-main/resources/app --candidate-root . --pairs 3 --rows 60000 --out l2-post-refresh-window-60k.json
# Güncelleme sonrası ilk açılış
node ../../docs/performance/e2e-20261206/E/upgrade-check.js --main-root ../../../bl-main/resources/app --candidate-root . --rows 30000
# Testler
npm test -- page-cache-context-run-telemetry refresh-unchanged-model-page-cache
```

Senaryolar: `cold` ilk yenileme · `warm1` kaynak ve bütün girdiler aynı · `changed` bir satıra not yazıldıktan sonra
(override değişir; bağlam ve girdi anahtarları değişir → tam yeniden üretim). Eşdeğerlik: aynı çiftte adayın HTTP
projeksiyonları, etkin nesildeki modül dosyaları (ad bazında sha256), anlık görüntü içerik anahtarı ve P&G arşivi
(saat alanları normalize) Main ile karşılaştırılır.
