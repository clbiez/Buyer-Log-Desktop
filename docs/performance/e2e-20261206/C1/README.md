# C1 · CP / Siparişler sorgu ve facet sunucusu — sonuç (2026-12-06)

Kademe **L2**, risk P1 (işçi/compute). Karar: **PASS** (facets işçi süresi her çiftte düştü; eşdeğerlik 69/69 hash eşit; tepe RSS ve tutulan heap artmadı).
Ortam: Linux bulut konteyneri, 4 vCPU, Node 22, headless Chromium, 30k sentetik satır (seed 7). Windows/Electron ölçülmedi.

## Kök neden (ölçüm)

| Hipotez | Sonuç |
|---|---|
| Tek karakter aramada 2,5 sn | **Yeniden üretilemedi.** Tabanla aynı fikstür, sekme turu dahil (`--tour`): CP `'a'` soğuk query işçi 102–174 ms, ağ 150–540 ms. Tabandaki 2528 ms tek koşuluktur; aynı koşuda `import-plm` ve işçi durumu belirsiz [Bilinmiyor]. Soğuk/sıcak fark = arama haystack'inin ilk kurulumu (zaten veri kümesi başına önbellekli): soğuk ~105 ms, sıcak ~38 ms. |
| Facets her etkileşimde tüm satırları tarıyor | **Doğrulandı, asıl tekrarlayan maliyet.** CP facets işçi 210–340 ms, Siparişler 170–280 ms — arama boşken bile. CPU profili (Main, Siparişler): **%50 `getModelOptionStats`** (model/opsiyon anahtarı + keyText), %11 Ex-factory dönemleri, %7 arama, %6 alt toplam. |
| Query ile facets filtre geçişini paylaşsın | **Reddedildi.** Filtre + arama geçişi query'de 6–11 ms (arama yokken); paylaşmak en fazla ~10–30 ms kazandırır, karmaşıklığa değmez. |
| 200 satırlık pencerede gereksiz alan (~600 kB) | Ölçüldü: ağ − işçi farkı ~30 ms (serileştirme + aktarım + ayrıştırma). Alan kırpma tüm tüketicilerin (kopyala/export/detay/satır kaydı) doğrulanmasını ister, kazanç küçük → **atlandı**. |
| İstemcide mükerrer / iptal edilmeyen istek | Mükerrer yok: her etkileşim 1 query + 1 facets (150 ms gecikme, facets durum anahtarıyla önbellekli). İptal eklemek **zararlı**: CP iptali işçiye hiç iletilmiyor; Siparişler'de çalışan iş iptal edilirse havuz işçiyi emekli eder (veri kümesi önbelleği kaybı, 30k'da ~1,1 sn yeniden yükleme). Değişiklik yok. |

## Değişiklik

`server/lib/read-model/model-option-index.js` (yeni): veri kümesi satır dizisi başına bir kez her satıra yoğun tamsayı
model/opsiyon/sipariş kimliği (3 × `Int32Array`; metin haritaları kurulumdan sonra atılır). `cp-query.js runCpFacets` ve
`orders-facets.js runOrdersFacets` eşleşen satırların sıra numaralarını toplar, sayım satırını dizinden alır.
Anahtar üretimi `public/model-option-stats.js` fonksiyonlarıdır (tek kaynak). Sıra numarasına bağlı anahtarlı veri
kümesi (kimliksiz + modelsiz satır) gerçek fonksiyonlara düşer. Satır yaması yeni dizi üretir → dizin yeniden kurulur.

Denenen ve geri alınan aday: satır başı nesne önbelleği (durum/sevk/sezon/Ex-factory + anahtarlar, WeakMap<row>).
Sıcak −%45–53 ama **tutulan heap +9,75 MiB / 30k veri kümesi ve ilk istek +30–90 ms** → denge, uygulanmadı. Ölçüm,
durum/sevk/Ex-factory kısmının hiç kazandırmadığını (185 vs Main 175 ms) ve belleğin çoğunu tuttuğunu gösterdi;
kazanç yalnız model/opsiyon anahtarlarındaydı → kimlik dizini tasarımı.

## L2 · uçtan uca (3 dönüşümlü Main/aday çifti)

Komut (her çift için, sıra main→cand ×3):
`node scripts/benchmark-e2e-c1-readmodel.js --app-root <kök>/resources/app --rows 30000 --out raw/<side>-<n>.json`
Özet: `python3 summarize-l2.py raw` → [l2-table.md](l2-table.md) (tüm ham örnekler). Seçilmiş medyanlar:

| Senaryo | Ölçüt | Main ham | Aday ham | Main | Aday | Δ |
|---|---|---|---|---|---|---|
| CP arama temizle | facets işçi ms | 212, 210, 243 | 130, 136, 131 | 212 | 131 | −39% |
| CP arama temizle | yerleşme (ağ) ms | 531, 500, 548 | 430, 463, 451 | 531 | 451 | −15% |
| CP `a` (sıcak) | facets işçi ms | 338, 322, 309 | 239, 304, 172 | 322 | 239 | −26% |
| CP `a` (sıcak) | yerleşme (ağ) ms | 701, 693, 703 | 578, 707, 590 | 701 | 590 | −16% |
| CP `a` (soğuk) | facets işçi ms | 253, 465, 252 | 181, 226, 212 | 253 | 212 | −16% |
| CP `a` (soğuk) | yerleşme (ağ) ms | 653, 939, 634 | 577, 719, 662 | 653 | 662 | +1% (gürültü) |
| Siparişler `a` (soğuk) | facets işçi ms | 280, 224, 258 | 138, 221, 157 | 258 | 157 | −39% |
| Siparişler `a` (soğuk) | yerleşme (ağ) ms | 693, 684, 723 | 546, 766, 560 | 693 | 560 | −19% |
| Siparişler `tri` | yerleşme (ağ) ms | 442, 464, 473 | 385, 369, 439 | 464 | 385 | −17% |
| Siparişler temizle | facets işçi ms | 170, 226, 174 | 91, 94, 146 | 174 | 94 | −46% |

Notlar: Siparişler "sıcak `a`" ve "temizle-2" yanıtları sunucu sonuç önbelleğinden gelir (iki tarafta da ~20 ms);
oradaki yerleşme farkı (256→301, 251→262 ms) istemci çizim gürültüsüdür, değişen kod çalışmaz. CP `a` sıcak query işçi
38→64 ms: query yolu değişmedi (runCpQuery dizini kullanmaz), Main örneklerinde de 57 ms var → gürültü [Güçlü çıkarım].

## Süreç içi mikro ölçüm (Siparişler yüzeyi, 30k, 3 dönüşümlü çift)

`node --expose-gc orders-facets-microbench.js <kök>/resources/app 30000` (ilk çağrı = soğuk, sonraki 6 = sıcak):

| | Main | Aday |
|---|---|---|
| boş arama soğuk ms | 247.6, 233.9, 246.2 | 167.8, 280.5, 194.6 |
| boş arama sıcak medyan ms | 170.9, 163.4, 173.5 | 60.1, 70.7, 67.4 |
| `a` soğuk ms | 334.1, 305.4, 246.7 | 140.0, 162.6, 154.6 |
| `a` sıcak medyan ms | 200.7, 199.1, 190.2 | 83.3, 91.6, 95.1 |
| tutulan heap (ilk çağrı sonrası) MiB | 5.62, 5.64, 5.63 | 0.51, 0.51, 0.50 |
| sonuç hash | 5ee176cc… / e8ce7817… | aynı |

Tutulan heap azaldı: birleşik anahtarlar artık her istekte `keyText` önbelleğine yazılmıyor; dizin 30k satırda ~0,35 MiB.

## Bellek (uçtan uca, sunucu süreci)

| | Main (3 koşu) | Aday (3 koşu) |
|---|---|---|
| VmHWM koşu sonu MiB | 2875, 2922, 3079 | 2951, 2849, 2860 |
| RSS etkileşim sonrası MiB | 2801, 2821, 2909 | 2843, 2778, 2791 |

Tepe RSS artmadı (medyan 2922 → 2860; koşular arası gürültü ±100 MiB). İşçi OOM geri dönüşü (`withLocalFallback`) ve
heap sınırları değişmedi; yerel yol aynı modülü çalıştırır.

## Eşdeğerlik

`benchmark-e2e-c1-readmodel.js` canlı istemci spec'inden 69 durum üretir (CP: 12 varyant × query@0/@200 + kimlik
isteği + facets — arama tek/çok/olumsuz, sıralama Season/qty/Priority, ülke tabanı, durum/Ex-factory grupları; Siparişler:
7 varyant × query@0/@200 + facets) ve sonuç gövdelerinin sha256'sını alır. 6 koşunun hepsi Main-1 ile **69/69 aynı**.
IAM: koşular moderator (tüm kapsam) ile; kapsam süzmesi projeksiyonda değişmeden kalır, değişiklik satırların
seçimine dokunmaz [Güçlü çıkarım; kısıtlı kullanıcıyla ayrıca koşulmadı]. Birim/parite: `read-model-model-option-index`
(Türkçe/özel karakter, alt küme, sıra, kimliksiz satır geri dönüşü, satır yaması), mevcut `read-model-orders-parity`,
`read-model-cp-window-parity`.
