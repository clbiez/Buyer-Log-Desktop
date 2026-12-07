# Akış D · LFL ve Fiyat & Üretici Analizi — sonuç (2026-12-06)

Dal: `claude/perf-e2e-d-lfl-price` · Main referansı: `3ac00bc` (= main 73eec43 + ölçüm aracı) · Risk **P1** · Kademe **L2** · Karar **PASS**

Ortam: Linux bulut konteyneri, 4 vCPU, headless Chromium (Playwright), 30k sentetik satır (`generate-demo-data --seed 7`).
Windows/Electron ölçülmedi.

## Komutlar

```
node scripts/benchmark-e2e-lfl-price.js --app-root <kök>/resources/app --rows 30000 --out run.json   # A/B (hash dahil)
node scripts/benchmark-e2e-lfl-price.js ... --profile                                               # CPU profili (yalnız teşhis)
```
Betik, `benchmark-e2e-baseline.js` ile aynı izole kurulum ve aynı `P.measure` tanımını kullanır
(açılış → 20 sn bekleme → first:lfl → first:priceanalysis → first:manufacturers → repeat:lfl → repeat:priceanalysis).
A/B sırası (aynı betik kopyası iki kökte): **M C C M M C C M** (4 çift). Ham örnekler: [ab-raw-30k.json](ab-raw-30k.json).

## L2 sonuçları (ham örnekler + medyan)

| Senaryo · ölçüt | Main ham | Aday ham | Main medyan | Aday medyan | Δ medyan |
|---|---|---|---|---|---|
| first:lfl · settledMs | [2957, 2321, 2219, 2341] | [1802, 2166, 2156, 1744] | 2331 | 1979 | -352 (-15%) |
| first:lfl · longTaskMaxMs | [962, 835, 765, 823] | [578, 665, 728, 528] | 829 | 622 | -208 (-25%) |
| first:lfl · longTaskTotalMs | [1175, 981, 920, 943] | [741, 886, 919, 687] | 962 | 814 | -148 (-15%) |
| first:lfl · lflFetchMs | [1256, 1237, 1262, 1297] | [1017, 1223, 1189, 1018] | 1259 | 1104 | -156 (-12%) |
| first:priceanalysis · settledMs | [746, 687, 791, 661] | [506, 589, 710, 525] | 716 | 557 | -160 (-22%) |
| first:priceanalysis · longTaskMaxMs | [528, 460, 546, 454] | [342, 411, 532, 355] | 494 | 383 | -111 (-22%) |
| first:priceanalysis · longTaskTotalMs | [528, 460, 546, 454] | [342, 411, 532, 355] | 494 | 383 | -111 (-22%) |
| first:manufacturers · settledMs | [223, 255, 253, 207] | [134, 141, 190, 130] | 238 | 138 | -100 (-42%) |
| first:manufacturers · longTaskMaxMs | [190, 210, 218, 176] | [92, 99, 155, 102] | 200 | 100 | -100 (-50%) |
| repeat:lfl · settledMs | [95, 355, 490, 424] | [96, 153, 515, 94] | 390 | 124 | -265 (-68%) |
| repeat:lfl · longTaskMaxMs | [82, 140, 96, 87] | [83, 137, 90, 81] | 92 | 86 | -5 (-5%) |
| repeat:priceanalysis · settledMs | [73, 78, 121, 93] | [45, 48, 54, 43] | 86 | 46 | -39 (-46%) |
| server · /api/lfl apiLflWarm1Ms | [1728, 1682, 1495, 1337] | [576, 546, 661, 672] | 1588 | 618 | -970 (-61%) |
| server · /api/lfl apiLflWarm2Ms | [1470, 1283, 1486, 1354] | [529, 484, 472, 538] | 1412 | 506 | -906 (-64%) |
| server · /api/lfl apiLflWarm3Ms | [1342, 1383, 1324, 1107] | [533, 461, 622, 525] | 1333 | 529 | -804 (-60%) |
| renderer usedJSHeap MiB (geçişler sonrası) | [326, 326, 326, 326] | [326, 326, 326, 326] | 326 | 326 | +0 |

`/api/lfl` sıcak tekrar: tarayıcının ilk (soğuk) isteğinden sonra sunucuya doğrudan 3 istek. Bellek: renderer
`usedJSHeapSize` headless'ta kuantize, fark yok. Sunucu tepe RSS (VmHWM, açılış + 8 × `/api/lfl`, tek örnek):
Main 2165 MB → aday 1982 MB (daha düşük; artık her istekte zenginleştirme kopyası kurulmuyor).

## Eşdeğerlik (8 koşunun hepsinde, Main = aday)

19 hash anahtarı, 8/8 koşu, **0 fark**. Kapsam:
- LFL Excel çalışma kitabının tüm sayfaları (özet/KPI, kırılım tablosu, senaryolar, güncel/kıyas detay satırları) + görünen metin:
  TR Fisher, TR Ağırlıklı, ülke filtresi (2), ülke+klasman (2+3), EN aynı filtre, EN Ağırlıklı, EN sıfırlama, TR sıfırlama.
- Fiyat & Üretici Analizi modeli (JSON, `row/raw` hariç) + görünen metin: TR tüm sekmeler, para birimi USD/TRY, EN.
- Üreticiler görünen metni. `/api/lfl` yanıt gövdesi (`loadedAt` ve ondan türeyen `asas.version` hariç; satırlar + meta birebir).

Hash değerleri (ör. run1-M): `lfl:tr-fisher` workbook d2a29304852ff946 / text b295b29f4da14722; `psa:tr` model 0f322066baa291a7;
`manufacturers:tr` b4c04551347174e6; `apiLfl` 36e883ba3ec85c26 — tümü ab-raw-30k.json içinde.

Birim eşdeğerlik testleri: `tests/lfl-price-supplier-perf-equivalence-v20261206.test.js` (eski tanım kopyası/kaynaktan
derlenmiş eski sürümle karşılaştırma), `tests/lfl-response-cache-empty-plm-store.test.js` (RED → GREEN).

## Kök nedenler (profil kanıtı, Main)

| Bulgu | Kanıt |
|---|---|
| `/api/lfl` önbelleği PLM BOM dosyası yokken hiç tutmuyor: `plmBomStore.load()` her çağrıda yeni boş nesne, önbellek nesne kimliğiyle karşılaştırıyor → her istekte görsel kimliği + PLM zenginleştirmesi baştan (eşzamanlı ~0,9 sn) | sunucu CPU profili: 4 istekte `lflResponse` 3450 ms, `modelImageIdentityOrders` 1950 ms |
| LFL `pruneFilters` boş filtrede de 30k × boyut tarıyor | first-lfl 106 ms |
| `compute`: trial yokken baseline aynı girdilerle ikinci kez süzülüp özetleniyor; `comparableCurrent/Previous` (compute + her senaryo) hesaplanıp hiç kullanılmıyor | kaynak + profil (summary 248 ms) |
| Varsayılan iki senaryo aynı kapsamda ama ayrı hesaplanıyor (önbellek anahtarı kimlik/adı içeriyor) | scenarioComparisonResult 2 × ~53 ms |
| `canonicalObservation`: satırda olmayan her bağlama anahtarı için tüm sütunlar yeniden token'lanıyor (~13 tarama/satır) | value/rowLookup/token 199 ms |
| Üretici kartı `pick` her Date değerini metne çeviriyor; `nameKey` satır başına regex+NFKD | clean 112 ms, nameKey 56 ms |
| LFL motoru `countryKey` her satırda normalleştiriyor | 50–54 ms (LFL ve fiyat analizi) |
| Fiyat analizi `periodValues` her çizimde 6 tam tarama | ~60 ms |

## Atlanan adaylar

- **LFL uzun görevini bölmek (ilk geri bildirim ≤200 ms):** veri gelene kadar yükleme kartı zaten ilk karede görünüyor (firstFrame ~35 ms);
  kalan blok veri geldikten sonraki hesap+çizim. Bölmek ara durum (eski senaryo kartları) üretir ve toplamı azaltmaz → ürün kararı.
- **/api/lfl yük küçültme (26 MB ham / 1,85 MB gzip, ~860 B/satır):** API sözleşmesi değişir (sütunsal biçim), tüketiciler etkilenir; kapsam dışı.
- **rebuildDimensionLabelIndex'in rowMeta'yı ısıtması:** LFL-önce yolunu ~80 ms hızlandırır ama fiyat-analizi-önce yolunu yavaşlatır (denge) → uygulanmadı.
- **`model-image-identity-resolver.ordersFromRuntime`/`textKey` (7× split/join, soğuk kurulumda ~490 ms/istek):** paylaşılan görsel kimliği
  yardımcısı (akış F alanı); aynı tek geçişli katlama `server/lib/lfl.js` içinde uygulandı, resolver'a önerilir.

## Doğrulanmamış

- Sahada PLM BOM dosyası varsa önbellek zaten tutuyordu; `/api/lfl` sıcak kazancı yalnız PLM dosyası olmayan kurulumlarda geçerli [Hipotez: oranı bilinmiyor].
- Windows/Electron, gerçek veri ve 62k+ satır ölçülmedi. Sunucu RSS tek örnek.
