# Akış B · tablo çizimi (CP ve Siparişler ortak yolu) — kanıt

Risk **P2** · performans kademesi **L2** · karar **PASS** (aşağıdaki sınırlarla).
Ortam: Linux bulut konteyneri, 4 vCPU, headless Chromium, `reducedMotion: reduce`, 1440×900.
**Windows/Electron ölçülmedi.** Sentetik veri (`generate-demo-data.js --seed 7`), gerçek iş verisi yok.

- Main referansı: `3ac00bc` (= main `73eec43` + ölçüm aracı), `../bl-main` worktree.
- Aday: dal `claude/perf-e2e-b-table-render`, kaynak commit `1893262` (sonraki commit'ler yalnız ölçüm betiği/doküman).
- Ölçüm betiği: `resources/app/scripts/benchmark-e2e-table-render.js` (iki kökte de adayın betiği koşar; ölçüt tanımı
  `benchmark-e2e-baseline.js` ile aynı: ilk kare, 600 ms sakinlik, uzun görevler).

## 1 · Kök neden (trace ile doğrulandı)

Main, 30k, CP'ye dönüş (`Tracing` + çağrı yığını):

| Olay | Süre | Kaynak |
| --- | --- | --- |
| Zorunlu yerleşim, yeni başlık + **eski** gövde | 110–203 ms | `renderFullTable` → `groupRowEl.offsetHeight` |
| Yerleşim, yeni gövde (karede) | 109–126 ms | `tbody.replaceChildren` sonrası |
| Başlık takibi, 4–7 küçük zorunlu yerleşim | 30–45 ms | `table-header-tracking.js` oku-yaz-oku |
| Betik (çizim + diğer rAF işleyicileri) | 70–85 ms | — |

- Taban ölçümdeki "ikinci ~200 ms'lik uzun görev" = kare: yeni gövdenin yerleşimi + paint + rAF işleyicileri.
  CPU profilindeki `renderFullTable self 136 ms` büyük ölçüde bu fonksiyonun içinde zorlanan yerleşimdir.
- Çizim tamamen atlansa bile dönüş ~150–200 ms sürer: gizli bölümün (`display:none`) yeniden görünmesi tam yerleşim
  ister. Bu taban CSS/bölüm gizleme mimarisidir; akış B'nin dosya sahipliği dışında.
- İlk açılış: `resolveTableColumnSchemas` 25k satır × 55 sütunda her sütun için iki dizi (map + filter) kuruyordu.

Aday trace'i: dönüşte tek yerleşim (138 ms, yeniden görünme); arama çiziminde tek büyük yerleşim (127 ms) + başlık
takibinde tek yerleşim (6,7 ms).

## 2 · Değişiklik

1. **Değişmeyen tabloyu yeniden kurma** (`renderFullTable`, `switchTab`): CP/Siparişler pencereli çizimi bir çizim planı
   özeti tutar (colgroup + başlık + satır HTML'i + ortam). `switchTab`'ın dönüş çiziminde üretilecek çıktı son çizimle
   birebir aynıysa colgroup/başlık/gövde DOM'una dokunulmaz. Alt bilgi, dondurma, görsel ölçüsü, pano ve "tümünü seç"
   durumu eskisi gibi her seferinde çalışır. Özet farklıysa (veri, seçim, sütun, sıralama, dil, filtre işareti, ortam)
   tam çizim sürer. Koruma körlemesine bayrak değil; çıktı eşitliği yapıdan gelir.
2. **Grup satırı yüksekliği** eski gövde üzerinde eşzamanlı ölçülmez; tablonun son ölçümü yazılır, kare ölçümü her
   çizimde doğrular (ilk çizimde eskisi gibi ölçülür).
3. **`table-header-tracking.js`**: grup başına oku-yaz-oku yerine tek okuma + tek yazma geçişi.
4. **`column-schema.js`**: tür çıkarımı satırlarda ara dizi kurmadan gezer; metin sütununda karar ilk değerlerde verilir.

Bellek: satır HTML'i saklanmaz; tablo başına ≤300 satır için 53 bit özet (birkaç KB). Yeni worker/timer/polling yok.

## 3 · L2 — 3 dönüşümlü Main/aday çifti, 30k, tekrar=5 (`l2-30k/`)

Sıra: M,A / A,M / M,A · 06:11–06:33 UTC · `node docs/performance/e2e-20261206/B/summarize.js docs/performance/e2e-20261206/B/l2-30k`
Değerler koşu medyanlarının medyanı; köşeli parantez koşu medyanları. Ham örneklerin tamamı `l2-30k/summary.txt`.

| Senaryo | Metrik | Main | Aday | Fark |
| --- | --- | --- | --- | --- |
| CP'ye dönüş, değişiklik yok | uzun görev toplamı | 451 [487, 415, 451] | 173 [173, 195, 172] | −278 ms (−62%) |
| | en uzun görev | 241 | 173 | −68 ms |
| | ilk kare | 464 | 211 | −253 ms |
| Siparişler'e dönüş, değişiklik yok | uzun görev toplamı | 407 [415, 373, 407] | 167 [167, 224, 165] | −240 ms (−59%) |
| | en uzun görev | 212 | 167 | −45 ms |
| | ilk kare | 418 | 207 | −211 ms |
| Dönüş, arama/sıralama/kaydırma sonrası | uzun görev toplamı | 405 | 195 | −210 ms (−52%) |
| Dönüş, seçim varken (ilk dönüş tam çizer) | uzun görev toplamı | 452 | 332 | −120 ms (−27%) |
| Dönüş, gizliyken durum değişti (tam çizim) | uzun görev toplamı | 392 [410, 392, 368] | 230 [230, 251, 224] | −162 ms (−41%) |
| Dönüş, gizliyken dil değişti | uzun görev toplamı | 460 | 375 | −85 ms (−18%) |
| Dönüş, gizliyken dondurma değişti | uzun görev toplamı | 514 | 329 | −185 ms (−36%) |
| Arama · CP | uzun görev toplamı | 313 [313, 382, 297] | 235 [302, 235, 230] | −78 ms (−25%) |
| Arama · Siparişler | uzun görev toplamı | 350 [350, 267, 350] | 184 [149, 318, 184] | −166 ms (−47%) |
| Sıralama · CP | uzun görev toplamı | 275 [291, 275, 242] | 187 [187, 214, 172] | −88 ms (−32%) |
| Sıralama · Siparişler | uzun görev toplamı | 247 [247, 253, 239] | 245 [275, 245, 154] | −2 ms (düz) |
| Satır seçimi · CP | uzun görev toplamı | 253 [253, 192, 254] | 242 [242, 287, 205] | −11 ms (düz) |
| Satır seçimi · Siparişler | uzun görev toplamı | 78 | 64 | −14 ms |
| İlk açılış · CP | uzun görev toplamı | 854 [839, 854, 971] | 725 [1011, 725, 704] | −129 ms; **örnekler örtüşüyor** → §4 |
| İlk açılış · Siparişler | uzun görev toplamı | 694 [694, 718, 667] | 553 [534, 569, 553] | −141 ms (−20%) |
| | en uzun görev | 323 | 170 | −153 ms |

Bellek (çöp toplama zorlandıktan sonra): JS heap 337 / 337 MiB; DOM düğümü 29.248 / 29.169; JS dinleyici 3.179 / 3.084.

### Kötüleşen her satır

| Satır | Main → Aday | Değerlendirme |
| --- | --- | --- |
| Kaydırma (50 satırlık sayfa) · yerleşme | 304 → 460 ms | Uzun görev 0/0, ilk kare 25/28 ms. Fark, adıma denk gelen ilgisiz arka plan istekleri: aday-1 ve aday-3'te `/api/lcwai/status`, `/api/corenectum-api/status`, `/api/oab/auth/status` (317/457 ms); aynı adım istek yokken 24–32 ms. Gürültü. |
| Satır seçimi · CP · yerleşme | 271 → 290 ms | Uzun görev 253 → 242. Yerleşmeyi `/api/shared-revisions` uzatıyor (Main-2 447, aday-3 766). Gürültü. |
| Sıralama · CP · yerleşme | 442 → 454 ms | Uzun görev 275 → 187. Yerleşme sunucu sorgu süresini içerir. Gürültü. |
| Arama · CP · yerleşme | 638 → 643 ms | Aynı. |
| Sıralama · Siparişler · en uzun görev | 172 → 174 ms | A/A aralığı Main 163–173, aday 154–195. Gürültü. |
| İlk kare (arama/sıralama/ilk açılış) | +1…+5 ms | 4–58 ms değerlerde kare nicemlemesi; A/A aralığı içinde. |
| İlk açılış · CP · aday-1 | 1011 ms | Tek örnek tüm Main örneklerinin üstünde → §4'te 5 çiftle yeniden ölçüldü. |

## 4 · İlk açılış — 5 dönüşümlü çift (`first-open-30k/`, `--mode first`)

| Metrik | Main | Aday |
| --- | --- | --- |
| Sütun şeması çözümleme · CP | 243 ms [272, 219, 243, 211, 301] | 138 ms [157, 148, 138, 99, 115] — örtüşme yok |
| Sütun şeması çözümleme · Siparişler | 271 ms [150, 346, 217, 271, 278] | 103 ms [131, 103, 91, 76, 106] — örtüşme yok |
| İlk CP · uzun görev toplamı | 736 [736, 736, 849, 723, 1025] | 672 [667, 663, 680, 672, 890] |
| İlk CP · en uzun görev | 356 [362, 308, 356, 303, 405] | 253 [247, 249, 253, 304, 473] |
| İlk Siparişler · uzun görev toplamı | 751 [625, 853, 684, 751, 784] | 596 [653, 742, 536, 596, 573] |
| İlk Siparişler · en uzun görev | 358 [216, 441, 283, 358, 360] | 194 [194, 227, 171, 230, 180] |

İlk CP uzun görev toplamı L2 + bu seri birlikte 8'er örnek: Main medyan 844, aday 692 ms; aday 8 örnekten 6'sında tüm Main
örneklerinin altında, iki uç değer (890, 1011) Main aralığının içinde. Doğrudan ölçülen şema çözümleme süresi ayrışıyor.

## 5 · "Tümü" (sanal pencere) kipi — 5 dönüşümlü çift (`all-mode-30k/`, `--mode all`)

Koruma bu kipte devrede değil (plan yalnız sayfa boyutu 50/100/200'de tutulur); amaç gerileme kontrolü.
İlk 2 çift tekrar=3, sonraki 3 çift tekrar=1. `node all-mode-30k/summarize-all.js`.

| Senaryo (uzun görev toplamı) | Main | Aday | Fark |
| --- | --- | --- | --- |
| Dönüş · CP | 392 [526, 374, 378, 399, 392] | 419 [369, 419, 649, 369, 443] | +27 ms, örnekler örtüşüyor |
| Dönüş · Siparişler | 374 [417, 350, 354, 374, 382] | 326 [389, 326, 368, 326, 276] | −48 ms |
| Uzak kaydırma toplamı (4 adım) | 2048 [2048, 2078, 1883, 2384, 2034] | 2088 [2424, 2326, 2088, 2083, 1824] | +40 ms (+2%) |
| Tüm kaydırma toplamı (8 adım) | 2923 | 2821 | −102 ms |
| Sıralama | 319 | 306 | −13 ms |
| Arama | 305 | 253 | −52 ms |
| Sayfa boyutu Tümü↔50 | 276 | 230 | −46 ms |

- Uzak kaydırmada boyama görevi başına süre (≥120 ms görevler): Main n=52 medyan 170 / ort. 171; aday n=53 medyan 173 /
  ort. 175. Adım bazında işaret karışık (CP −30/−62, Siparişler +41/+24).
- Uzak kaydırma en uzun görev medyanı 217 → 251 ms (5 örnek, ~14 görevin maksimumu; aday uç değerleri 297, 267).
  Değişikliğin bu yolu yavaşlatacağı bir mekanizma yok (sanal boyama `renderFullTable`'dan geçmez); fark Main'in kendi
  A/A aralığı içinde. **Kanıtlanmış gerileme yok; küçük bir etki 5 örnekle dışlanamıyor.**
- Eşdeğerlik: 26 adımın 26'sı 10 koşunun tümünde yapısal + durum olarak eşit; sanal durum her koşuda 49 satır + 1 boşluk.

## 6 · 300 satır — 2 çift (`rows-300/`, L1 düzeyi bilgi)

Dönüş CP 439 → 186 ms, Siparişler 434 → 171 ms; arama CP 346 → 209, Siparişler 279 → 214; sıralama CP 310 → 218,
Siparişler 266 → 221. Satır seçimi adımında 50 ms eşiği çevresinde oynayan tek görev: Main 8 adımın 2'sinde (77, 61 ms),
aday 4'ünde (65, 87, 52, 63 ms) eşiği aştı; bu yol değişmedi (delege `change` işleyicisi) ve 30k L2'de aynı adım
iyileşti. 2 örnekle karar verilemez; gerileme iddiası da kazanç iddiası da yok.

## 7 · Eşdeğerlik (tablo DOM özeti, adım adım)

`benchmark-e2e-table-render.js` her adımdan sonra tablo `outerHTML`'inin SHA-256'sını ve durum özetini (işaretli kutular,
kaydırma konumu, sayaç satırı, başlık konumu) alır. L2: 84 adım × 9 Main/aday eşleşmesi.

- **Durum özeti:** 84/84 eşit (her eşleşmede).
- **Yapısal özet:** 84/84 eşit; tek istisna `first:orders` yalnız Main-3'te farklı ve Main-1/2 ile de farklı (Main A/A
  oynaması; aday üç koşuda da aynı).
- **Ham özet:** 79/84 eşit. Kalan 5 adım:
  - 4 adım (`return-after-scroll`, `scroll-top`, CP + Siparişler): yatay kaydırma sonrası görünmeyen
    (`visibility:hidden`) grup etiketinde kalan `max-width`/`transform`. Main bunu yalnız yeniden çizimde sıfırlar; aday
    DOM'u, Main'in sekmeden ayrılmadan önceki DOM'uyla bayt bayt aynı. Etiket görünür olunca başlık takibi yeniden yazar.
  - 1 adım (`inval-open:orders`): sütun başlığının sticky üst sınırı Main 31 px, aday 30 px. Main bu dönüşte tabloyu iki
    kez çizer (ertelenmiş çizim + koşulsuz dönüş çizimi); ikinci ölçüm grup etiketi sarıldıktan sonra yapıldığı için 31
    okur. Aday, Main'in diğer 81 adımındaki değeri (30 px) verir.
- **Gizliyken değişen durum** (çizim istenmeden sütun gizleme, genişlik, seçim, başka sayfada seçim, satır değeri, kirli
  satır, dondurma, sıralama, dil): CP'de 9, Siparişler'de 8 senaryo; her biri uygulandı ve geri alındı (34 dönüş).
  Hepsi yapısal ve durum olarak Main ile eşit; ham fark yalnız yukarıdaki `inval-open:orders` adımı.
- Korunan başlık/gövde üzerindeki dinleyiciler aynı serilerde sınandı: korunan dönüşten sonra sıralama tıklaması, satır
  seçimi ve hücre tıklaması Main ile eşit sonuç verir.

## 8 · Testler

- `npm test -- <etkilenen 60 dosya>`: 529/529.
- Yeni: `tests/table-render-keep-unchanged.test.js` (9), `tests/column-schema-inference-streaming.test.js` (4; eski
  algoritmayla 6000 rastgele girdide eşdeğerlik; "tüm satırlar okunmaz" testi Main'de RED doğrulandı).
- Tam `npm test` koşulmadı (akış kuralı: entegrasyonda koordinatör koşar).

## 9 · Doğrulanmamış / sınırlar

- Windows/Electron ve gerçek donanım; sayılar bu konteynerin sayılarıdır.
- Gerçek görselli veri: sentetik veride CP görseli yok. Korunan satırlarda görsel `<img>` öğeleri yerinde kalır; görsel
  yüklenince hücre HTML'i değiştiği için ilk dönüş tam çizer (güvenli yön). Gerçek görselle ölçülmedi.
- Hücre düzenleme, kopyala/yapıştır, export, klavye gezinmesi ve Motion+ uçtan uca sınanmadı (ilgili kaynak-sözleşme
  testleri geçti; ölçüm `reducedMotion` ile yapıldı).
- Koleksiyon tablosu `table-header-tracking.js` değişikliğinden etkilenir; sabit yerleşim kaynakla doğrulandı
  (`.tablewrap>table{table-layout:fixed}`), ölçülmedi.
- Eski (pencerelenmemiş, `state.cp` üzerinden) çizim yolu ölçülmedi; plan seçeneği yalnız pencereli çizimde verilir.
