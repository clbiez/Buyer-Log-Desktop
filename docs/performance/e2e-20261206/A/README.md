# Akış A · Açılış (istemci başlangıç işi) — sonuç ve kanıt

**Tarih:** 2026-12-06 · **Dal:** `claude/perf-e2e-a-boot` · **Taban:** main `73eec43` + ölçüm aracı (`3ac00bc`)
**Risk:** P1 (geniş kapsamlı performans; fiyat/öncelik hesabının girdisi olan saf yardımcılar) · **Kademe:** L2 → **PASS**
**Ortam sınırı:** Linux bulut konteyneri, 4 vCPU, headless Chromium, 30k sentetik satır (seed 7).
Windows/Electron ölçülmedi. Sayılar bu ortamın medyanlarıdır; sahadaki mutlak değerler farklı olur.

## 1 · Ne değişti

Yalnız `public/app-main.js` içinde, çıktısı birebir aynı kalan dört satır-başı hızlandırma:

| # | Fonksiyon | Kök neden (ölçüm) | Değişiklik |
|---|---|---|---|
| 1 | `coerceDateLoose` | Hazır sayfa projeksiyonu tarihleri `YYYY-MM-DD` gönderir (açılışta ~600.000 alan). Mevcut hızlı yol yalnız ISO tarih-saati tanıyordu; bu biçim iki boşa `.match()` + üçüncü regex + `makeDateOnly` doğrulamasına düşüyordu. | Aynı sınırlı belleği (`_isoDayCache`, 20.000 kayıt, yalnız zaman damgası) kullanan `YYYY-MM-DD` hızlı yolu. Her çağrı yine YENİ `Date` döndürür. |
| 2 | `turknorm` | Her çağrıda yedi `split/join` + dizi kurulumu; açılışta satır anahtarı, görsel kimliği ve lisansör için satır başına birkaç kez çağrılıyor. | Tek geçişli `replace` (İŞÇÖÜĞ → ISCOUG). Fonksiyon kendi içinde kapalı kaldı (vm testleri tek başına yükleyebiliyor). |
| 3 | `applyCpSharedEditAccess` | Yalnız sipariş kodu gerekirken satır başına iki kez tam satır anahtarı (4 `turknorm`) kuruluyordu. | Yeni `lineCodeOfRow` (anahtarın ilk parçası). `lineKeyOfRow` DEĞİŞMEDİ; kayma bekçisi testte. |
| 4 | `priorityIndexFromRows` | Kimlik parçaları satır başına sekiz kez normalleştiriliyordu (`cpPriorityIdentity` × 3 + 2). | Parçalar bir kez normalleştirilir; anahtarlar aynı (`\u001f` birleşimi). |
| 5 | `ensureOrdersLoaded` | 30.000 Siparişler satırı `rows.map(row=>({...row,_canEdit:false}))` ile ikinci kez kopyalanıyordu. | Taze JSON satırları yerinde işaretlenir (aynı içerik ve anahtar sırası). |

Yeni cache, worker, timer, polling, istek veya ön yükleme YOK. Yükleme sırası, istek sayısı ve çağrı sırası aynı.

## 2 · Ölçüm

Araç: `resources/app/scripts/benchmark-e2e-boot.js` (bu akış için eklendi; mevcut iki betiğin ölçüt tanımına dokunulmadı).
İki kök AYNI süreçte, dönüşümlü sırayla, her örnek taze tarayıcıyla (soğuk HTTP önbelleği) koşar.

```
cd resources/app
node scripts/benchmark-e2e-boot.js --variants main=<bl-main>/resources/app,cand=. --rows 30000 --pairs 5 --scenarios settled --out final-settled.json
node scripts/benchmark-e2e-boot.js --variants main=<bl-main>/resources/app,cand=. --rows 30000 --pairs 3 --scenarios early-cp,early-orders,early-koleksiyon,mid-cp --window 14000 --out final-intents.json
node scripts/benchmark-e2e-boot.js --summarize final-settled.json     # medyan + ham örnek tablosu
```

Ölçüt tanımları (betiğin başında da yazılı):
- **Gözlem penceresi:** perde kalkışından itibaren sabit 22 sn (niyet senaryolarında 14 sn).
- **Uzun görev:** `PerformanceObserver('longtask')`, pencere içindeki toplam / en uzun / adet.
- **Aşama CPU'su:** `reviveServerDates`, `applyPricingRulesToLoadedRows`, `applyCpStartupImageRegistry`, `buildCpPriorityIndex`, `buildCPFilters`, `buildOrdersFilters` çağrılarının duvar saati toplamı (üst düzey fonksiyonlar ölçüm betiğinde sarılır; ürün kodu değişmez).
- **Görev süresi:** CDP `TaskDuration` (uzun görev eşiğinden bağımsız birikimli ana iş parçacığı süresi).
- **Niyet → görünür satır:** `switchTab` → ilk `tbody tr[data-id]` + çift rAF. Koleksiyon fixture'da boş olduğu için "tablo başlığı / boş durum görünür" ölçülür.
- **Örnek aralığı:** aynı değişkenin iki örneği arasında ≥65 sn (sunucu hesap-okuma önbelleği 60 sn TTL'lidir; aksi halde görsel registry yanıtı rastgele önbellekten döner ve CP yükleme süresi iki modlu olur).

### 2.1 · Yerleşmiş açılış — 5 dönüşümlü çift (`ab-final-settled.json`, main `3ac00bc` ↔ aday `5046684`)

| Ölçüt | Main medyan | Aday medyan | Fark | Ham örnekler (main ‖ aday) |
|---|---:|---:|---:|---|
| Uzun görev toplamı (ms) | 4639 | 3925 | **−714 (−15%)** | 5655/4639/4945/4502/4601 ‖ 4869/4344/3869/3925/3870 |
| En uzun görev (ms) | 687 | 546 | **−141 (−21%)** | 912/741/687/598/611 ‖ 598/548/504/546/525 |
| Uzun görev adedi | 22 | 21 | −1 | 22/22/26/19/20 ‖ 21/20/22/19/21 |
| Aşama CPU'su (ms) | 1569 | 1217 | **−352 (−22%)** | 1560/1629/1657/1490/1569 ‖ 1255/1261/1180/1217/1187 |
| · tarih dönüşümü (`reviveServerDates`) | 707 | 522 | −185 | 707/737/730/649/683 ‖ 522/590/480/533/490 |
| · fiyat kuralları | 351 | 243 | −108 | 351/396/369/332/326 ‖ 247/249/243/240/225 |
| · görsel registry eşlemesi | 292 | 228 | −64 | 263/278/333/301/292 ‖ 201/225/243/228/244 |
| · öncelik dizini | 143 | 145 | ≈0 | 150/140/135/143/199 ‖ 211/124/149/145/144 |
| Görev süresi, CDP (ms) | 6656 | 5893 | **−763 (−11%)** | 7606/6788/6656/6366/6608 ‖ 6833/6083/5591/5857/5893 |
| CP arka plan yüklemesi (ms) | 2961 | 2577 | −384 | 3533/2847/2961/2797/3343 ‖ 2702/2679/2408/2541/2577 |
| Siparişler arka plan yüklemesi (ms) | 1448 | 1234 | −214 | 1972/1563/1448/1414/1385 ‖ 2177/1384/1185/1168/1234 |
| Arka plan hazırlığı bitişi (ms) | 15341 | 14363 | −978 | 16962/15567/15341/14798/15338 ‖ 16246/14968/14085/14352/14363 |
| Hazır (Devam düğmesi, ms) | 1258 | 1185 | gürültü | 1720/1381/1239/1179/1258 ‖ 1979/1457/1174/1183/1185 |
| Perde kalkışı (ms) | 1431 | 1294 | gürültü | 1820/1479/1431/1287/1356 ‖ 2100/1564/1235/1281/1294 |
| **Koruma:** istek sayısı | 310 | 310 | 0 | hepsi 310 |
| **Koruma:** aktarılan bayt (KB) | 23300 | 23301 | 0 | 23278/23299/23300/23300/23301 ‖ 25218/23300/23300/23301/23301 (¹) |
| **Koruma:** tepe renderer heap (MiB) | 330 | 325 | gürültü | 359/289/339/330/328 ‖ 361/321/315/325/325 |
| **Koruma:** GC sonrası heap (MiB) | 242 | 242 | 0 | hepsi 242 |
| **Koruma:** tam yüklü heap (MiB) | 269 | 269 | 0 | 269/269/269/268/269 ‖ 269/269/269/269/268 |
| **Koruma:** hazırlık sonrası ilk CP niyeti → satır (ms) | 845 | 832 | gürültü | 763/860/822/877/845 ‖ 828/917/832/973/803 |
| **Koruma:** ilk Siparişler niyeti → satır (ms) | 806 | 670 | gürültü/iyi | 808/833/806/659/773 ‖ 728/744/599/666/670 |
| **Koruma:** ilk Koleksiyon niyeti → görünür (ms) | 222 | 176 | gürültü | 271/222/174/245/170 ‖ 172/177/161/176/259 |

Uzun görev toplamı, en uzun görev, aşama CPU'su ve görev süresi **5 çiftin 5'inde** adayda daha düşük.

(¹) 25218 KB'lık tek örnek, Genel Bakış haritası modelinin (1,9 MB) aynı açılışta iki kez tam gövdeyle inmesidir. Bu, Main'de de
görülen bir yarıştır (bkz. §5.1); bu akışın değişikliğinden bağımsız oluşur (tüm koşularda Main 2/19, yalnız-CPU aday 1/10 örnek).

### 2.2 · Açılış sonrası ilk niyet — 3 dönüşümlü çift (`ab-final-intents.json`)

Koruma ölçütü: perde kalkar kalkmaz (early) ve 3 sn sonra (mid) ilk niyet → görünür satır. Pencere 14 sn.

| Senaryo · ölçüt | Main medyan | Aday medyan | Ham örnekler (main ‖ aday) | Karar |
|---|---:|---:|---|---|
| early-cp · niyet → satır (ms) | 6195 | 6203 | 6582/6195/6075 ‖ 5015/6493/6203 | fark yok (+8; çiftler −1567/+298/+128) |
| mid-cp · niyet → satır (ms) | 4258 | 3858 | 4351/3902/4258 ‖ 3999/3673/3858 | −400; 3/3 çiftte düşük |
| early-orders · niyet → satır (ms) | 663 | 764 | 1892/556/663 ‖ 1750/764/657 | gürültü (çiftler −142/+208/−6) (²) |
| early-koleksiyon · niyet → görünür (ms) | 397 | 309 | 429/334/397 ‖ 345/280/309 | −88; 3/3 çiftte düşük |
| early-cp · uzun görev toplamı (ms) | 5787 | 5885 | 5787/5926/5662 ‖ 6383/5668/5885 | gürültü (+98) (²) |
| early-orders · uzun görev toplamı (ms) | 6213 | 5583 | 5608/6213/6778 ‖ 5250/5583/6215 | −630 |
| early-koleksiyon · uzun görev toplamı (ms) | 4327 | 4012 | 4384/3828/4327 ‖ 4350/3809/4012 | −315 |
| mid-cp · uzun görev toplamı (ms) | 6600 | 5529 | 6600/5887/6723 ‖ 5970/5015/5529 | −1071; 3/3 |
| mid-cp · en uzun görev (ms) | 1209 | 967 | 1014/1209/1547 ‖ 995/927/967 | −242; 3/3 |
| early-cp · tepe heap (MiB) | 279 | 294 | 278/279/287 ‖ 296/270/294 | gürültü (250 ms örnekleme) (²) |
| istek sayısı (early-koleksiyon) | 309 | 310 | 309/309/309 ‖ 310/310/310 | pencere kenarı (³) |
| istek sayısı (early-orders) | 325 | 326 | 327/325/325 ‖ 328/326/325 | pencere kenarı (³) |
| harita modeli tam gövde sayısı | 1 | 1 | tüm örnekler 1 | çift indirme yok |

**Medyanı Main'den kötü görünen her satır (²)(³) ile işaretlidir; hiçbiri tekrarlanabilir gerileme değildir:**

(²) `early-orders` satır süresi (+101 ms medyan), `early-cp` uzun görev toplamı (+98 ms) ve `early-cp` tepe heap (+15 MiB):
üç çiftin işareti karışıktır ve fark örnek yayılımının içindedir (ör. early-orders ham aralığı 556–1892 ms). Aynı ölçütler 5 çiftlik
yerleşmiş seride ters yöndedir (Siparişler niyeti 806 → 670, tepe heap 330 → 325; GC sonrası heap iki tarafta 242 MiB).

(³) +1 istek, aynı işin 14 sn'lik sabit pencereye girip girmemesidir, ek istek değildir: aday arka plan hazırlığını ~0,4–1 sn erken
bitirdiği için hazırlık sonundaki `read-model/orders/query` ısınma isteği adayda pencere içinde (örn. 15.259/14.509/15.294 ms), Main'de
iki örnekte pencere dışında kalır. `fetch` listeleri early-koleksiyon'da birebir aynıdır (65 = 65). 22 sn'lik pencereli yerleşmiş seride
iki taraf da 310 istektir.

`early-cp`'nin iki tarafta da ~6,2 sn olması bu akışın değişikliğinden bağımsız bir bulgudur (§5.2).

### 2.3 · Adım mikro ölçümü (`micro-steps-pre-final.json`)

Gerçek projeksiyon satırları (CP 24.982 + Siparişler 30.000) üzerinde, profilleyici olmadan, üç tekrarın en küçüğü (ms):

| Adım | Main | Aday |
|---|---:|---:|
| 11 tarih alanı × 55k satır (`coerceDateLoose`) | 189 | 111 |
| `reviveServerDates` (CP + Siparişler, tamamı) | 460 | 321 |
| `lineKeyOfRow` × 55k | 71 | 30 |
| Paylaşılan alan yetkisi kod kümesi (CP, 2 geçiş) | 87 | 9 |
| `applyCpStartupImageRegistry` | 231 | 180 |
| `recalcSuppFobForRow` × 55k | 135 | 98 |
| `priorityIndexFromRows` (CP) | 81 | 62 |
| Siparişler satır kopyası → yerinde | 11 | 1 |
| *(değişmedi)* `JSON.parse` CP 64 MB / Siparişler 76 MB | 158 / 218 | 167 / 215 |
| *(değişmedi)* `rebuildCpLogisticCaches` × 55k | 139 | 141 |

Not: CPU profili (örnekleme) tarih dönüşümünü ~340 ms gösteriyordu; profilleyicisiz gerçek maliyet ~190 ms'dir.
Profil darboğazı ATFETMEK için kullanıldı, kazanç iddiası yukarıdaki A/B ve mikro ölçümden gelir.

## 3 · Eşdeğerlik (kayıpsızlık kanıtı)

Her `settled` örneğinin sonunda aynı noktaya (CP + Siparişler tam yüklü, öncelikler hazır) gelinip SHA-256 (ilk 20 hex) alınır.
**10 örneğin 10'unda (5 Main + 5 aday) tüm değerler aynıdır** (`summary.equivalent = true`):

| Kapsam | Hash |
|---|---|
| CP satırları (24.982 satır; tüm alanlar, `Date` → zaman damgası) | `4df91c1d97692c4ea6f9` |
| Siparişler satırları (30.000 satır) | `bd0ae9dd16f42bba2e29` |
| CP / Siparişler anahtar sırası (ilk 500 satır) | `cc184050f66b40a9cc3e` / `2a1c007d260cfa54df93` |
| `state.overrides` (tamamı) | `eeea7ecb4ba66709b58e` |
| Ortak öncelik dizini (8.000 sipariş/model/renk sorgusu) | `2f8130ba67f2a616a017` |
| `Date` tipindeki alan kümesi (ilk 2.000 CP satırı) | `b23891b49335e31f2d38` |
| Görünür CP tablosu metni (öncelikler hazırken) | `bdc6edbcf55a4d1854c0` |
| Görünür Siparişler tablosu metni | `3f71c35a91357af61e3b` |

Birim eşdeğerliği — `tests/startup-row-pass-equivalence-v20261206.test.js` (oracle = değişiklik öncesi kodun kopyası):
`turknorm` (4.000+ rastgele + Türkçe/Unicode kenar durumları), `lineKeyOfRow`/`lineCodeOfRow` (2.000+ satır),
`coerceDateLoose` (6.000+ değer; geçersiz gün/ay, artık yıl, <100 yıl, boşluklu, tam genişlikli rakam, ISO tarih-saat, `Date`, sayı),
bellek sınırı ve "her çağrıda yeni `Date`", `priorityIndexFromRows` (3.000 satır), yerinde işaretleme = kopyalama (içerik + anahtar sırası).

## 4 · Tüketici envanteri: tam `state.cp` / `state.orders` açılışta kime lazım?

[Doğrulandı — kaynak] Okuma modeli açıkken CP/Siparişler SEKMESİ tam satırı beklemez, ama `app-main.js` içinde
`state.cp`'yi okuyan **121**, `state.orders`'ı okuyan **79** fonksiyon var. Büyük bölümü yüklemeyi kendisi başlatmayan,
"yüklüyse kullan" biçimindeki eşzamanlı tüketicidir; bugün doğru çalışmalarını açılıştaki arka plan yüklemesi sağlıyor:

| Alan | Örnek tüketiciler (yüklemeyi tetiklemez) | Yüklenmezse görünen etki |
|---|---|---|
| Genel Bakış haritası + Backlog öncelik etiketleri | `buildCpPriorityIndex`, `buildOrdersPriorityIndex`, `lookupCpPriority` (harita yalnız OKUR) | Backlog/harita kayıtları CP ortak önceliğini almaz; etiket ve sayaçlar değişir |
| Koleksiyon | `kolSourceCpRow`, `kolPricingPreflight`, `syncKolPlmFromCp`, `kolPlmKnownColourCodes`, `kolPlmLinkImageEverywhere` | CP bağlamlı fiyat/PLM/renk kodu eşlemesi boş kalır |
| Görseller | `cpRowsForImageIdentity`, `refreshModelImageRegistryFromServer`, `applySyncedPlmImages`, `silentImageRowFor`, `applyModelImageReset` | Görsel değişikliği bellekteki satırlara işlenmez |
| Arama / LCW AI / bağlam | `tableSearchSpace`, `BLAIScreenData`, `BLGetContextRow`, `BLFormulaRows` | Arama uzayı ve AI bağlamı boş |
| Kurallar | `mbExFactoryContext`, `transitRuleMatchCount`, `pricingRuleMatchCount`, `applyPricingRulesToLoadedRows`, `refreshSubmfrList/LicenseList/LicensorList` | Kural eşleşme sayıları ve öneri listeleri eksik |
| Canlı senkron | `remoteRowLists`, `applyRemoteRowPatches`, `liveSyncResyncAfterGap`, `syncOrderLinePeersFromCpRow` | Uzak yamalar işlenecek satır bulamaz |
| Diğer | kumaş kartları, hologram talebi, sevkiyat lisans dizini, PLM numune hedefleri, Üreticiler/Lisans/Fiyat köprüleri | İlgili ekranlar veri bulamaz |

**Karar:** Tam CP/Siparişler projeksiyonunu ertelemek (en büyük kaldıraç: ~3 sn uzun görev, ~10,8 MB aktarım, ~140 MB JSON) bu
tüketiciler tek tek "gerekince yükle" biçimine çevrilmeden **kayıpsız değildir**; UYGULANMADI. Ürün sahibinin 2026-12-01 kararı
Siparişler'in "açılınca" yüklenmesine izin veriyor, ama okuma modeli açıkken Siparişler sekmesi tam satırı hiç istemiyor;
yani erteleme = "hiç yüklenmeme" olur ve yukarıdaki tüketiciler sessizce boş çalışır. Bu, ürün sahibi + mimari kararıdır (§6).

## 5 · Dengeler ve bulgular

### 5.1 · UYGULANMADI — görsel registry isteğini projeksiyonla paralel başlatmak (ürün sahibi / koordinatör kararı gerekir)

`/api/model-images/registry/cp` satırlara bağlı değildir ama bugün projeksiyon indirilip işlendikten SONRA istenir; sunucu
yanıtı 1,1–1,6 sn sürer ve istemci o sırada boşta bekler. İsteği projeksiyonla birlikte başlatan yama hazır:
`registry-parallel.patch` (aday `5046684` üzerine uygulanır; iki sözleşme testi + bir davranış testi dahil).

Ölçüm (5 çift, `ab-registry-parallel-settled.json`; 3 çift, `ab-registry-parallel-intents.json`; aday = CPU değişiklikleri + bu yama):

| Ölçüt | Main | Yamalı aday | Yorum |
|---|---:|---:|---|
| CP arka plan yüklemesi (ms, medyan) | 3398 | 2797 | **−601**; 5/5 çiftte düşük |
| Perde kalkar kalkmaz CP niyeti → satır (ms) | 6685 | 6344 | −341 (4890/6344/6588 ‖ 6685/6156/7039) |
| Perdeden 3 sn sonra CP niyeti → satır (ms) | 4482 | 3685 | −797 |
| **Aktarılan bayt (KB, medyan)** | 23299 | **25218** | **+1,9 MB**: harita modeli çift indi |
| Harita modelinin çift indiği açılış | 1/5 (tüm koşular: 2/19) | **3/5 (tüm koşular: 4/7)** | Fisher p≈0,06 |

Neden: CP ~0,6 sn erken hazır olunca `bl:cp-priority-index-changed`, haritanın ilk model isteği (5,5–7,5 sn) hâlâ yoldayken
tetikleniyor; `overview-global-flow.js → readModelBacklogPartials` yoldaki isteği paylaşmadığı için ETag'siz ikinci bir tam
istek atılıyor. Yarış Main'de de var (2/19); yama yalnız zamanlamayı yarışın içine itiyor. Düzeltme C2 alanında
(yoldaki isteği paylaş / ilk yanıt gelene kadar yeniden etiketlemeyi beklet). **Öneri:** C2 bu yarışı kapattıktan sonra yama
uygulanırsa kazanç kayıpsız olur; o zamana kadar bayt koruma ölçütü nedeniyle uygulanmadı.

### 5.2 · Bulgu — perde kalkar kalkmaz CP'ye tıklamak ~6,5 sn (Main'de de)

[Doğrulandı — ölçüm] Hazırlık bittikten sonra ilk CP satırı ~0,85 sn'de gelirken, perde kalkar kalkmaz tıklanırsa Main'de
6,2–7,0 sn, 3 sn sonra tıklanırsa 3,6–4,8 sn sürüyor. Zaman çizelgesi: hesaplanmış sütunlar henüz ısınmadığı için
(`cpComputed.readyOnce=false` → `legacyReason='computed-warming'`) ilk çizim bilinçli olarak eski tam satır yoluna düşüyor;
bu yol projeksiyon + JSON + tarih dönüşümünden sonra registry (3,7 sn) ve `cp-shared-edit` (3,9 sn) yanıtlarını bekliyor.
Bu iki yanıt açılışta yavaş, çünkü sunucu hesap havuzu aynı anda Genel Bakış modeli (≈2,8 sn) ve harita modeliyle (≈6 sn) meşgul.
Sahiplik: sunucu hesap sırası/önceliği (C1/C2/E) ve `cp-shared-edit`'in satır kodlarını beklemesi. Bu akışın yapabildiği
(satır-başı CPU) uygulandı; kalan bekleme sunucu tarafındadır.

### 5.3 · Değerlendirme — ilk CP çizimi registry yanıtını beklemek zorunda mı? (koordinatör sorusu, akış F bulgusu)

[Doğrulandı — kaynak] `ensureCpLoaded`, registry ve paylaşılan alan yetkisini `Promise.allSettled` ile çizimden ÖNCE bekler; gerekçe
kaynakta yazılıdır: hazır CP projeksiyonunun gzip önbelleği ESKİ `_imageRef` taşıyabilir ve registry "açık mezar taşını kesin uygular"
(silinmiş görsel). Bu sıra `tests/cp-startup-image-registry-v20261012.test.js` ile sabitlenmiştir.
[Muhtemel] Satırları önce çizip eşlemeyi sonradan yamalamak SON durumu birebir aynı bırakır, ama arada eski/silinmiş görselin
kısa süre görünmesine ve görünür hücrelerin ikinci kez boyanmasına yol açar; yani geçiş anında görünen çıktı aynı değildir.
Bu bir ürün kararıdır (bilinçli 2026-10-12 davranışını değiştirir) ve bu akışta UYGULANMADI.
Beklemeyi kısaltmanın çıktıyı değiştirmeyen yolu isteği erken başlatmaktır (§5.1 yaması, −0,6 sn); o da C2 yarışına bağlıdır.
Sunucu ucu (soğuk 1,1–1,6 sn: işçi 30k projeksiyonu gunzip + parse ediyor) değiştirilmedi.

### 5.4 · Bulgu — açılış ana iş parçacığının değiştirilemeyen kısmı

- `JSON.parse`: CP 64 MB + Siparişler 76 MB metin → ~380 ms saf ayrıştırma + çöp toplama (toplam GC ≈ 525–650 ms). Projeksiyon biçimi sunucu alanındadır.
- Harita yeniden etiketlemesi (`hydrateReadModelRecords → applyRecordPriority`): öncelik dizini hazır olunca tek blokta ~500–700 ms (C2).
  Açılıştaki "en uzun görev" çoğunlukla ya bu blok ya da Siparişler JSON + işleme bloğudur.

## 6 · Atlanan adaylar

| Aday | Durum | Neden |
|---|---|---|
| Tam Siparişler/CP projeksiyonunu ertelemek | **Ürün sahibi + mimari kararı** | §4: ~80/~120 eşzamanlı tüketici; kayıpsız değil |
| Registry isteğini paralel başlatmak | **Karar gerekir** | §5.1: süre ↔ bayt dengesi (C2 yarışı) |
| `applyPricingRulesToLoadedRows`'un Siparişler yüklenince CP satırlarını ikinci kez geçmesi (~60 ms) | Atlandı | Hangi satırların yeniden fiyatlandığını daraltmak fiyat/royalty doğruluğu riskidir (P1); kazanç küçük |
| `rebuildCpLogisticCaches` tek geçiş (~140 ms'nin ~80'i) | Atlandı | Düzenleme yolunda da kullanılan ortak fonksiyon; boş segment/istisna davranışını birebir korumak iki yol gerektirir; kazanç <%2 |
| `ensureOrdersLoaded` içinde tarih dönüşümünden sonra ana iş parçacığına bırakma (en uzun bloğu bölme) | Atlandı | Toplam süreyi azaltmaz; en uzun görev zaten C2 bloğu/JSON ile sınırlı; yeni bağımlılık vm testlerini genişletir |
| `i18n-runtime.js` `onMutations` (~150 ms, çok sayıda küçük dilim) | Atlandı | Güvenlik ağı semantiği; dilimler 50 ms altında, tek tek ölçülebilir kazanç yok |
| `applyCpStartupImageRegistry` satır başı bellekleme | Atlandı | Kimlik sipariş/model'e de bağlı (eski anahtar yedeği) → satır başına benzersiz; `model-image-cache.js` F alanında |
| `perf-runtime.js` | Değişiklik yok | Açılış profilinde 80 ms (betik yükleyici); ölçülebilir aday yok |

## 7 · Doğrulanmamış / sınırlar

- Windows/Electron ve gerçek saha verisi ölçülmedi; kazanç oranı CPU'ya ve veri biçimine göre değişir.
- Fixture'da görsel registry boştur (`imagemap = {}`); `applyCpStartupImageRegistry`'nin dolu registry ile satır eşlemesi bu A/B'de
  çalışmadı. Bu fonksiyon değişmedi; altındaki `turknorm` birim eşdeğerliğiyle korunuyor.
- Fixture'da Koleksiyon çalışma alanı boştur; Koleksiyon niyeti satır değil "ekran görünür" olarak ölçüldü.
- İngilizce arayüz ve farklı saat dilimleri A/B'de koşmadı (tarih yolu birim testinde yerel saatle doğrulandı).
- "Niyet → yerleşme" (`intentSettledMs`) ölçütü arka plan hazırlığındaki ≥800 ms'lik ilk sessiz aralığı yakalar; hazırlık
  adımları sıkıştığında aynı iş için daha geç değer verebilir. Koruma ölçütü olarak `rowMs` ve pencere uzun görev toplamı kullanıldı.
- Tam `npm test` koşmadı (kural gereği entegrasyonda koordinatör koşacak); filtreli testler §8'de.

## 8 · Testler

Yalnız filtreli koşular (tam `npm test` koşmadı):

- `npm test -- startup-row-pass-equivalence` → yeni dosya, 7 test PASS. RED kanıtı: değişiklikten önce `lineCodeOfRow` bulunamadı +
  kaynak sözleşmesi (kopyasız Siparişler, kod yardımcısı) başarısızdı; değişiklikten sonra GREEN.
- Değişen fonksiyonlardan herhangi birine dokunan **97 test dosyası** (grep ile seçildi) → 886 test, 0 başarısız.
- Geniş filtre (`startup cp-shared-edit persistent-page i18n-coverage priority orders- date royalty licens supp-fob line-key override
  cp-grid-paste peer collection-sync excel-import plm- mb- read-model cp-row cp-pricing data-loss notification contextual image benchmark`)
  → **383 dosya, 0 başarısız** (i18n kapsam bekçisi dahil; 3 bilinen `todo` bu akışla ilgisiz).

Güncellenen mevcut testler (korudukları regresyon aynı kaldı):
- `tests/cp-shared-edit-page-cache.test.js`: istemcinin sipariş kodu anahtarı artık `lineCodeOfRow(row)` ile sabitlenir; `lineKeyOfRow`
  ile birebir eşdeğerlik yeni testte kanıtlanır.
- `tests/read-model-royalty-apply-parity.test.js`: vm bağlamına üretimdeki `_isoDayCache` / `ISO_DAY_CACHE_MAX` eklendi
  (`coerceDateLoose` artık `YYYY-MM-DD` için de bu belleği kullanır; diğer 7 test dosyası zaten sağlıyordu).

## 9 · Sürüm notu metni (koordinatör `next.json`'a ekler; bu dalda dokunulmadı)

Görünen çıktı değişmediği için `visual: { "kind": "none" }`.

- **tip:** `improvement` · **modül:** Genel / Açılış
- **TR — başlık:** Açılış sonrası arka plan hazırlığı hafifledi
- **TR — açıklama:** CP ve Siparişler verisi arka planda hazırlanırken uygulama daha az takılır. Tarih, satır anahtarı ve öncelik dizini işlemleri aynı sonucu daha az işlemle üretir; ekranlar ve hesaplar değişmedi.
- **EN — title:** Lighter background preparation after startup
- **EN — description:** The app stutters less while CP and Orders data is prepared in the background. Date, row-key and priority-index processing now produce the same results with less work; screens and calculations are unchanged.
