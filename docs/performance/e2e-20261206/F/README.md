# Akış F · Model görselleri — ölçüm, kök neden, sonuç (2026-12-06)

Dal: `claude/perf-e2e-f-images` (taban `ccf7201` = main 73eec43 + ölçüm aracı). Ortam: Linux bulut
konteyneri, 4 vCPU, headless Chromium (kalıcı profil: HTTP disk önbelleği + CacheStorage gerçek).
Windows/Electron ölçülmedi.

**Ürün kodu değişikliği: yalnız C2** (`server/lib/model-image-identity-resolver.js` `textKey` tek geçiş,
çıktı birebir; §3b). C1 L2'de gürültüyü aşmadı ve CP ilk açılışta denge üretti → geri alındı (SKIPPED).
Eklenen ölçüm betikleri: `scripts/benchmark-e2e-images.js`, `scripts/benchmark-model-image-identity-textkey.js`.

## 1 · Ölçüm düzeni

```
node scripts/benchmark-e2e-images.js --app-root <kök>/resources/app --rows 30000 --models 800 --kol-rows 600 \
  --out x.json [--profile cp:first-open,cp:after-reload-open]
```

Fixture (yalnız sentetik): demo kaynak 30k satır; CP'nin görünen satırlarından başlayarak 800 PLM+renk
kimliğine tarayıcıda üretilmiş JPEG (1000×1250, ~195–230 KB) `/api/cp-images` + `/api/plm-image-links`
ile bağlanır; 600 satırlık Koleksiyon çalışma alanı, 1/3'ü `collection-shared:` özel sahipli (`no-store`).
Ölçüm temiz profille başlar. Senaryolar: CP/Siparişler/Koleksiyon ilk açılış, hover (yeni/ikinci/tekrar),
CP arama, Koleksiyon hızlı kaydırma (~300 satır), tekrar açılış, sayfa yeniden yükleme sonrası açılış.
Ölçütler: satır çizimi (`rowsMs`), ilk görünür görsel, tüm görünür görseller, işlenmiş tüm satır
görselleri; görsel istekleri (adet/bayt/durum + bellek/disk önbelleği, CDP), uzun görevler, JS heap,
görünür hücre kümesinin sha256'sı.

## 2 · Taban bulguları (Main, 3 koşu medyanı, `l2-c1-trimdisk-summary.txt`)

| Senaryo | Satır | İlk görünür | Tüm görünür | Görsel isteği | Not |
|---|---:|---:|---:|---:|---|
| CP ilk açılış | 4328 | 5010 | 5951 | 126 (≈26 MB, hepsi 200) | 16 görünür + 34 tampon + ısıtma |
| CP yeniden yükleme sonrası | ~3290 | 3166 | 3783 | 0 (CacheStorage) | |
| Koleksiyon ilk açılış | 936 | 1089 | 1365 | 14 (5 `no-store`) | |
| Koleksiyon hızlı kaydırma | — | 871 | 977 | 27 | |
| CP tekrar açılış / arama | — | 418–501 / 19 | aynı | 0 | `adoptLoaded` çalışıyor |
| Hover (yeni görsel) | — | — | 163 ms | 1 tam boy | 140 ms gecikme + yükleme |

Kanıtlanan kök nedenler:

1. **[Doğrulandı] CP'de görsel gecikmesinin büyük kısmı görsel hattı değil.** CP ilk açılışta satırlar
   ~3,6–4,3 sn'de çiziliyor; görsel istekleri satırdan ~80 ms sonra başlıyor ve görünürler kuyrukta
   **ilk sırada** (`visibleFetchRanks` 0–15). Satırdan tüm görünür görsele kalan 1,4–1,9 sn, ana iş
   parçacığının CP'nin kendi işleriyle (read-model computed/facets, tarih/filtre; CPU profili
   `profile-top-self.json`: `renderFullTable`, `coerceDateLoose`, `keyText`, `turknorm` …) dolu olmasından.
   İzole mikro ölçümde görsel başına hat ~20 ms: fetch 3,1 · decode 6,4 · webp encode 6,1 ·
   CacheStorage put 0,6 / keys 2,3 · küçük resim decode 1,9 ms.
2. **[Doğrulandı] CP satır çizimi `/api/model-images/registry/cp` yanıtını bekliyor** (`ensureCpLoaded`
   → `refreshCpStartupImageRegistry`, A akışının açılış zinciri). Uç ilk (soğuk) çağrıda 1,2–1,6 sn
   (worker'da 30k satırlık CP projeksiyonunun gunzip+JSON.parse'ı; görsel sayısından bağımsız), sıcakta
   16–22 ms. A akışına raporlandı; sunucu tarafında önbellek/ön-hesap yeni spekülatif iş olacağı için
   uygulanmadı.
3. **[Doğrulandı] `import-plm` (432–438 ms) BLImageRuntime'dan değil**, ürün sahibi kararıyla eklenen
   "sessiz eksik görsel tamamlama"dan (`model-image-silent-complete.js`: 3 sn sessizlik + boşta, 12'lik
   paket). Sentetik veride görselsiz satır çok olduğu için tetikleniyor. BLImageRuntime yorumu
   ("PLM'e otomatik istek yok") yalnız çizim/hücre yolunu anlatıyor. Değişiklik yok.
4. Hipotezler:
   - (a) `no-store` özel görseller her çizimde yeniden iniyor → **[Doğrulandı] Hayır** (tablo hücreleri
     256 px WebP küçük resmi CacheStorage'tan okur; yeniden yüklemede 0 ağ isteği). Yalnız hover
     (orijinal, 24'lük LRU dışına düşünce) ve Genel Bakış vitrininde yeniden iner.
   - (b) tam boy indirilip tarayıcıda küçültülüyor → **[Doğrulandı] yalnız ilk görüntülemede**; küçük resim
     kalıcı. Sunucu tarafı küçük resim yerel görüntü kütüphanesi gerektirir (bağımlılık yok) → yapılmadı.
   - (c) eşzamanlılık 4 görünürleri geciktiriyor → **Hayır**: görünür istekler kuyrukta ilk sırada.
   - (d) yeniden çizimde `<img>` yeniden yaratılıyor → **Hayır**: tekrar açılış/arama 0 istek.
   - (e) `fs.statSync` + yetki → izole sunucu yanıtı ~3 ms; ölçülebilir etkisi yok.

## 3 · Aday C1 — SKIPPED

`model-image-cache.js`: her yeni küçük resimden sonra `cache.keys()` (600'e kadar Request) yerine
bellekte sınırlı yazım sırası listesi + her çağrıda `caches.open` yerine tek tanıtıcı. Disk sınırı ve
"en eski önce silinir" sırası birebir korunur (RED→GREEN testi `c1-trimdisk-test.js.txt`; diff
`c1-trimdisk-skipped.diff`).

L2 (aynı makine, dönüşümlü sıra main,cand,cand,main,main,cand; ham: `l2-c1-trimdisk-raw.json`):

| Ölçüt | Main medyan [örnekler] | Aday medyan [örnekler] |
|---|---|---|
| CP ilk açılış, satır→tüm görünür (ms) | 1623 [1860,1414,1623] | 1832 [1941,1832,1503] |
| CP ilk açılış uzun görev toplamı | 3826 [4039,3340,3826] | 4506 [4506,4802,3649] |
| CP ilk açılış görsel isteği | 126 [126,130,122] | 150 [134,150,154] |
| Koleksiyon ilk açılış tüm görünür | 1365 [1365,1374,1365] | 1149 [1131,1198,1149] |
| Koleksiyon ilk açılış satır (görselsiz ölçüt) | 936 [936,1002,853] | 783 [852,783,778] |
| Koleksiyon kaydırma tüm görünür | 977 [771,1052,977] | 866 [627,963,866] |

Karar: Koleksiyon iyileşmesi görselle ilgisiz `rowsMs`'te de aynı oranda (−16%) görüldüğü için gürültü/
sıra etkisinden ayrılamıyor; CP ilk açılışta aday ısıtmayı hızlandırıp aynı pencerede daha çok iş yaptığı
için (150'ye karşı 126 istek) görünür gecikme ve uzun görev medyanı kötüleşiyor (aralıklar çakışıyor).
Kayıpsız kazanç kanıtlanamadı → geri alındı.

## 3b · Aday C2 — KABUL (koordinatör önerisi, akış D bulgusu)

`textKey` her çağrıda 7× `split/join` (biri no-op `I→I`) yapıyordu; `ordersFromRuntime` (her
`/api/model-images/import-plm` — sessiz tamamlama dahil — ve `/api/lfl` soğuk kurulumu) ve
`buildIdentityIndex` 30k satırda on binlerce kez çağırır. Tek geçişli eşleme tablosuna çevrildi.
Hedef harfler (I,S,C,O,U,G) kaynak kümede olmadığı için sıra sonucu değiştirmez.

`node scripts/benchmark-model-image-identity-textkey.js HEAD` (30k sentetik satır, 7 dönüşümlü çift,
iki bağımsız koşu): ordersFromRuntime + buildIdentityIndex medyan **210 → 139 ms (−34%)** ve
**219.9 → 131.9 ms (−40%, `c2-textkey-ab.json`)**.
Koşu 1: Main [210, 237, 201.1, 184.1, 214.4, 201.6, 215.1] · aday [139.1, 132.5, 153, 147.6, 133.3, 129.7, 171.7].
Koşu 2: Main [216.2, 243.4, 219.9, 206.3, 236, 230.2, 219.9] · aday [122.4, 115.6, 129.6, 145.1, 131.9, 165.9, 135.3].
Her iki koşuda aralıklar çakışmıyor. Çıktı sha256 eşit (`d17dd6a0ccf3f889`); `textKey`/`orderCodeKey` uç durum
derleminde (İ/ı/i, birleşik İ̇, ß, ﬁ, boşluklar, null) birebir. Test:
`tests/model-image-identity-textkey-v20261206.test.js` (eski zincir referans). Yeni bellek yapısı yok.
Uçtan uca istek süresi (import-plm / lfl) ayrıca ölçülmedi: kademe fonksiyon düzeyi L2.

## 4 · Kapsam dışı / başka akışa raporlanan bulgular

- **[Doğrulandı · güvenlik, mevcut Main davranışı] Özel (`no-store`) görsel küçük resimleri hesap
  ayrımı olmadan CacheStorage'a yazılıyor** (`buyer-log-model-thumbnails-v2`, origin genelinde) ve
  `getThumbnail` diski sunucu yetkisinden ÖNCE okuyor. Kanıt: aynı tarayıcı profilinde oturum çerezi
  silindikten sonra 200 özel görselin hepsine sunucu 401 döndü; daha önce görüntülenmiş 13'ünün küçük
  resmi CacheStorage'tan döndü. Sömürmek için diğer hesabın aynı `ci_…` adresini bilmesi gerekir (rastgele
  kimlik), bu yüzden pratik risk düşük; ama "özel görsel hiçbir önbellek yoluyla başka hesaba sızmaz"
  değişmezini bozuyor. Seçenekler (ürün/güvenlik kararı): (1) `no-store` yanıtların küçük resmini diske
  yazmamak — özel görseller her oturumda yeniden iner (yeniden yüklemede Koleksiyon'un ~1/3'ü ağdan);
  (2) önbellek adını kullanıcıya göre bölmek — hesaplar arası sızıntıyı kapatır, performans maliyeti
  yok, erişimi geri alınan aynı hesabı kapsamaz. Bu akışta uygulanmadı.
- **Genel Bakış Koleksiyon vitrini** (`overview-collection-dashboard.js`, `overview-premium.js`) küçük
  önizlemeler için orijinal URL kullanıyor: açılışta 6 tam boy indirme (~1,3 MB) + tam çözünürlük decode;
  `no-store` olanlar her açılışta yeniden iner. Dosyalar bu akışın değil.
- **[Hipotez · B]** Headless ölçümde CP tablosu (24.982 satır kaynak) yalnız 50 satır çiziyor,
  boşluk satırı yok ve kaydırma 50. satırda duruyor (`diag-cp-first-open.json`). Ölçüm ortamı mı
  sanallaştırma mı ayırt edilmedi.

## 5 · Doğrulanmamış

Windows/Electron; gerçek PLM görsel boyut dağılımı; çoklu pencere; renderer'ın görüntü belleği (JS heap
dışında; yalnız JSHeapUsedSize ölçüldü). Ölçüm sondası (16 ms'de bir `querySelectorAll` +
`getBoundingClientRect`) her iki tarafa eşit ek yük bindirir.
