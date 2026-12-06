# Akış E · Veri yenileme (sunucu refresh hattı) — kanıt

Tarih 2026-12-06 · dal `claude/perf-e2e-e-refresh` · Main referansı `3ac00bc` (= main `73eec43` + ölçüm aracı) ·
risk P1 · performans kademesi L2 · karar: aşağıda **Sonuç**.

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
| `tests/` | `page-cache-context-run-telemetry-e2e20261206.test.js` (9 test), `refresh-unchanged-model-page-cache-e2e20261206.test.js` (gerçek sunucu), `compute-page-context.test.js` (yalnız vekil nesneye iki üye). |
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
> **ARA DURUM (07:15 UTC):** Data Model ve xlsx serileri ölçüm betiğindeki bir soket hatası nedeniyle yeniden
> koşuluyor ("girdi değişti" adımı ve blok/bellek ölçüleri ilk seride eksik kaldı). Aşağıdaki süreler ilk serinin
> geçerli kısmıdır (3 dönüşümlü çift, yalnız süre); tam tablolar seri bitince bu bölümün yerini alacak.

| Senaryo | Ölçü | Main medyan (ham) | Aday medyan (ham) |
| --- | --- | --- | --- |
| Data Model 60k · soğuk | yenileme (ms) | 68.538 (64.917 / 70.690 / 68.538) | 68.437 (65.336 / 68.437 / 71.485) |
| Data Model 60k · kaynak değişmeden | yenileme (ms) | 64.586 (60.465 / 71.461 / 64.586) | **35.605** (35.605 / 34.611 / 36.457) |
| Data Model 60k · kaynak değişmeden | sayfa önbelleği fazı (ms) | 32.758 (31.207 / 37.114 / 32.758) | **4.813** (4.813 / 4.411 / 4.859) |
| xlsx 30k · soğuk | yenileme (ms) | 24.692 (23.920 / 25.864 / 24.692) | 24.577 (26.000 / 24.577 / 23.892) |
| xlsx 30k · kaynak değişmeden | yenileme (ms) | 12.512 (12.512 / 13.226 / 12.172) | 12.304 (11.997 / 12.495 / 12.304) |

Yenileme sonrası pencere (`benchmark-post-refresh-window.js`, 60k Data Model, 6000 not → tam yeniden üretim yolu,
3 dönüşümlü çift — `l2-post-refresh-window-60k.json`): yenileme 66.847 → 65.782 ms · pencere 99.151 → 97.855 ms ·
tepe RSS 5.961 → 5.971 MiB · tepe heap 2.277 → 2.276 MiB · yenileme sonrası en uzun blok 217 → 352 ms
(ham: Main 129 / 293 / 217, aday 138 / 472 / 352; bu senaryoda iki kol aynı kod yolunu koşar, fark için ek 3 çift
koşuluyor).
<!-- L2-TABLES-END -->

## 5 · Sonuç

<!-- VERDICT-BEGIN -->
L2 serileri tamamlanınca yazılacak.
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
