# Güvenlik · özel küçük resim önbelleği hesap ayrımı — kanıt (2026-12-06)

Dal: `claude/fix-private-thumbnail-cache-isolation` (taban main `73eec43`). Ortam: Linux bulut konteyneri,
4 vCPU, headless Chromium (kalıcı profil). Windows/Electron ölçülmedi. Bu klasör canlı kanıt değil,
ölçüm kaydıdır; ölçüm betiği akış F'nin `scripts/benchmark-e2e-images.js` dosyasıdır (bu dalda yok).

| Commit | Ne yapar |
|---|---|
| `faf0b62` | Küçük resim disk önbelleği hesaba göre ayrılır; kimlik yoksa disk yok; bellek hesap değişince bırakılır; eski ortak önbellek silinir. |
| `3cf25e2` | Sunucunun `no-store` dediği (özel) görselin küçük resmi diske hiç yazılmaz; hesap değişimiyle bırakılan indirme 30 sn negatif önbelleğe girmez. Ayrı commit: ürün kararıyla geri alınabilir. |
| `61a77ed` | Disk yazımı kapalı-varsayılan: yalnız yanıt açıkça kalıcıysa (`immutable` / `max-age`) yazılır; başlık yoksa, tanınmıyorsa ya da `no-store`/`no-cache` ise yazılmaz. `data:` kaynakları (anahtar = içerik) eskisi gibi yazılır. |

## 1 · Gerçek tarayıcı, iki hesap (`e2e-isolation-result.json`, betik `e2e-isolation.js.txt`)

Aynı sunucu verisi + aynı Chromium profili; A = moderator, B = yeni buyer; 12 özel (`collection-shared:moderator:*`,
`no-store`) + 6 paylaşılan görsel. 16/16 kontrol geçti (son koşu `61a77ed` ile; `3cf25e2` sütunu aynı sonuçları verdi).

| Senaryo | main `73eec43` | `faf0b62` | `3cf25e2` / `61a77ed` |
|---|---|---|---|
| B oturumu, A'nın özel küçük resmi (sunucu 12×403) | **12/12 önbellekten geldi** | 0/12 | 0/12 |
| Oturumsuz sayfa (sunucu 12×401) | **12/12 önbellekten geldi** | 0/12 | 0/12 |
| Eski ortak önbellek (`…-v2`, 18 kayıt) ilk açılışta | — | silindi | silindi |
| Sayfa yenilenmeden hesap değişimi: peek / bellek | — | 0 / 0 | 0 / 0 |
| Bayat sekme (kimlik B, çerez A) sonrası gerçek B | — | **12/12 diskten geldi** | 0/12 (12×403), B'nin diski 0 kayıt |
| A yeniden yükleme (12 özel + 6 paylaşılan) | 0 istek | 0 istek | 12 istek (özel), paylaşılan diskten |
| A'nın diskindeki kayıt | 18 (ortak) | 18 | 6 (yalnız paylaşılan) |

## 2 · Performans

Fixture: 30k satır, 800 model görseli, 600 Koleksiyon satırı (1/3 özel). Süreler ms; `[…]` ham örnekler.

### 2a · `faf0b62` ↔ main — L1 → L2, karar PASS

L1 tek çiftte süreler gürültüden ayrılamadı → L2, 6 dönüşümlü çift: set 1 (`l2-main-vs-partition-set1.json`,
sıra M,A,A,M,M,A; aday depo dizininden) ve set 2 (`…-set2.json`, sıra A,M,M,A,A,M; iki taraf da worktree'den).

| Ölçüt (6 örnek medyanı) | main | `faf0b62` |
|---|---|---|
| Görsel isteği: CP / Koleksiyon / Siparişler yeniden yükleme | 0 / 0 / 0 (hepsi) | 0 / 0 / 0 (hepsi) |
| Görsel isteği: Koleksiyon ilk açılış / hızlı kaydırma | 14 / 27 | 14 / 27 |
| CP yeniden yükleme, satır→tüm görünür | 970 [881,908,1597,847,2625,1032] | 935 [851,926,839,944,1022,1063] |
| Koleksiyon yeniden yükleme, satır→tüm görünür | 725 [726,663,724,740,1183,667] | 749,5 [701,749,750,718,938,876] |
| CP ilk açılış, satır→tüm görünür | 2047 [2053,2539,2041,2014,1957,2525] | 2183 [2100,2177,2970,2165,2346,2189] |
| Koleksiyon ilk açılış, satır→tüm görünür | 505 [439,508,504,506,531,495] | 460 [460,448,501,444,460,529] |
| Koleksiyon ilk açılış, satır süresi | 1149 [1104,1109,1085,1193,1591,1189] | 1292,5 [1264,1234,1360,1227,1321,1654] |
| Yeniden yükleme açılışı (boot) | 3249,5 [3100,3011,3520,3111,3388,3744] | 3505 [3634,4187,3376,3281,3987,3213] |

Kötüleşen satırlar ve değerlendirme:
- **Koleksiyon ilk açılış satır süresi +%12,5** (set 1'de aralıklar ayrık, set 2'de çakışık). Değişikliğe
  atfedilemedi: bu ölçüt 12 koşunun hepsinde `/api/model-classes` yanıtının bitişine eşit (sunucu; değişiklik
  yalnız istemci); adayın CPU profilinde (`profile-partition-top-self.json`) o senaryoda `model-image-cache.js`
  toplam öz süresi 6,4 ms; değişen işlevler CP yeniden yüklemede toplam ~2 ms; `peekThumbnail` +4–9 ns/çağrı;
  profilli aday koşusunda aynı ölçüt 1188.
- **Boot +%7,9**, aralıklar çakışık. Açılıştaki eski-önbellek silme çağrıları ayrıca ölçüldü: 1,9–3,2 ms.
- CP ilk açılış satır→tüm görünür +%6,6, aralıklar çakışık.

### 2b · Tek seferlik geçiş maliyeti (`migration-main-profile-to-partition.json`, tek koşu)

main ile doldurulmuş profil (`…-v2`: 240 kayıt) `faf0b62` ile açıldı: CP 157 görsel isteği ≈33,7 MB, tüm görünür
8260 ms; Koleksiyon 42 istek ≈9,0 MB, 2035 ms. Güncelleme sonrası ilk açılış, hesabın o cihazdaki ilk açılışı
gibi davranır (main ilk açılış medyanı ≈8000 ms); sonraki açılışlarda 0 istek.

### 2c · `3cf25e2` ↔ `faf0b62` — L2, 3 dönüşümlü çift (`l2-partition-vs-nostore.json`, sıra F,Y,Y,F,F,Y)

| Ölçüt (medyan) | `faf0b62` | `3cf25e2` |
|---|---|---|
| **Koleksiyon yeniden yükleme: görsel isteği** | 0 [0,0,0] | **13 [13,13,13]** (hepsi `no-store`) |
| **Koleksiyon yeniden yükleme: bayt** | 0 | **2 773 433** [üç koşuda aynı] |
| Koleksiyon yeniden yükleme: tüm görünür | 1709 [1709,1727,1371] | 1524 [1374,1844,1524] |
| Koleksiyon yeniden yükleme: satır→tüm görünür | 821 [841,821,527] | 669 [654,779,669] |
| CP yeniden yükleme: görsel isteği / tüm görünür | 0 / 4648 [4722,4648,4294] | 0 / 4424 [4424,4555,4402] |
| CP yeniden yükleme: satır→tüm görünür | 788 [871,783,788] | 831 [831,849,817] |
| Koleksiyon ilk açılış: istek / tüm görünür | 14 / 1533 [1797,1380,1533] | 14 / 1532 [1350,1532,1697] |
| Koleksiyon başa dönüş (0 istek): satır süresi | 156 [149,156,197] | 233 [240,233,172] |
| Boot | 3037 [3389,2968,3037] | 3176 [3176,3441,2820] |
| Disk kaydı (koşu sonu) | 240 | 227 |

Kötüleşen satırlar:
- **Koleksiyon yeniden yüklemede +13 istek / ≈2,8 MB — tekrarlanabilir ve bilinçli bedel** (özel görseller her
  oturumda bir kez yeniden iner). Tüm görünür görsellerin süresi kötüleşmedi (aralıklar çakışık, medyan düşük).
  Sunucu yereldeyken ölçüldü; uzak sunucuda bayt maliyeti ağ hızına bağlıdır.
- Koleksiyon başa dönüş +77 ms (medyan), aralıklar çakışık (149–197 ↔ 172–240); senaryoda görsel isteği yok ve
  değişiklik bu yolda daha az iş yapıyor (disk yazımı atlanır) — mekanizma bulunamadı.
- CP yeniden yükleme satır→tüm görünür +43 ms, boot +139 ms: aralıklar çakışık.

### 2d · `61a77ed` ↔ `3cf25e2` — tek çift (`l1-nostore-vs-failclosed.json`)

Amaç: kapalı-varsayılan kuralın paylaşılan görsellerin disk isabetini bozmadığını göstermek.

| Ölçüt | `3cf25e2` | `61a77ed` |
|---|---|---|
| CP yeniden yükleme: görsel isteği | 0 | 0 |
| Koleksiyon yeniden yükleme: görsel isteği / bayt | 13 / 2 773 433 | 13 / 2 773 433 |
| Siparişler yeniden yükleme: görsel isteği | 0 | 0 |
| Koleksiyon ilk açılış / hızlı kaydırma: istek | 14 / 27 | 14 / 27 |
| Disk kaydı (koşu sonu) | 227 | 227 |
| CP yeniden yükleme: tüm görünür | 4440 | 4946 |
| Koleksiyon yeniden yükleme: tüm görünür | 2032 | 1495 |
| Boot | 4131 | 2786 |

İstek, bayt ve disk kaydı sayıları birebir aynı. Süreler tek koşu ve iki yönde oynuyor; CP yeniden yüklemedeki
+506 ms değişikliğe atfedilemez: fark yalnız ağdan indirilen yanıtın diske yazılıp yazılmayacağı kararındadır ve
bu senaryoda görsel isteği 0 olduğu için değişen kod hiç çalışmaz.

Sunucuda görsel sunan tek uç `/api/collection-images/:id`'dir (`server.js`): paylaşılan görsel
`private, max-age=31536000, immutable`, özel görsel `private, no-store` ile gider. `/api` katmanının varsayılanı
`no-store, no-cache, …` olduğu için başlığı ayrıca gevşetmeyen her yeni görsel ucu kendiliğinden diske yazılmaz.

## 3 · Kalan risk

- Aynı tarayıcı profilinde geliştirici araçlarıyla başka hesabın önbelleği (`caches.keys()`) listelenebilir.
  `3cf25e2` ile içinde yalnız paylaşılan (`immutable`) görsellerin küçük resimleri bulunur.
- `faf0b62` tek başına kalırsa: bayat sekme sızıntısı (§1), çıkıştan sonra diskte kalan özel küçük resim ve aynı
  hesabın geri alınan erişimi açık kalır.
- Fiyat Masası'nın `buyerlog-pricing-derived` IndexedDB önbelleği kullanıcıya bölünmemiştir (anahtar dosya
  içeriğinin özeti; uygulama yoluyla okumak için asıl dosya gerekir). Bu işte değiştirilmedi.
- Paylaşılan bir görsel sonradan özel yapılabilir mi? Kaynakta böyle bir yol yok: sahiplik işareti (`rowId`)
  görsel oluşturulurken bir kez yazılır (`user-data.js` `collectionImagePayload`), mevcut kaydın `rowId`'sini
  değiştiren kod yok; her yazım yeni rastgele ref (`ci_<zaman>_<rastgele>`) üretir, özel kopya ayrı ref'le
  oluşur (`server.js` `collection-shared:` kopyası). Önbellek anahtarı adrese (ref) bağlı olduğundan aynı adresin
  yetki sınıfı değişmez. Uygulama içi `invalidate()` yalnız silme/değiştirme yapan tarayıcıda çalışır.
- Başlığı olmayan dış adresli (cross-origin) görsellerin küçük resmi artık diske yazılmaz; her oturumda yeniden
  üretilir. Ölçülmedi (fixture'da yok).
- `checkIamSession` kimliği sayfa yenilemeden değiştirir; sayfanın geri kalan durumu (satırlar, `adoptLoaded`
  ile taşınan `<img>` öğeleri) önceki hesaba ait kalır. Kapsam dışı.

## 4 · Doğrulanmamış

Windows/Electron; merkezi IAM açık ortam (5 sn'lik oturum denetimi — sayfa içi değişim `/api/current-user`
yanıtı elle yazılarak benzetildi); `…-v1` adlı önbelleğin geçmişte yayınlanıp yayınlanmadığı; geçiş maliyeti tek
koşu; tam `npm test` ve PR kontrolleri koşmadı.
