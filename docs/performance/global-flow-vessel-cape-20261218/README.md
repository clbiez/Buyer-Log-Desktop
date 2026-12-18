# Global Flow — VesselFinder bağlantısı ve Ümit Burnu koridoru — L2 performans kabulü (2026-12-18)

Main: `51689094` · Aday: `claude/global-flow-vessel-link-cape` (ölçülen kaynak `4778145f`) · Ortam: Windows 11 Pro, Node v24.18.0, yerel makine, tek kullanıcı.
Veri: `generate-demo-data.js` 30k (`build({rows:30000,seed:7,today:'2026-01-15'})`); IAS sayfasına sentetik `Gemi Ad` ve `Gemi Hat Bilgisi` sütunları eklenir (%70 Ümit Burnu, %30 Süveyş; Main ikinci sütunu yok sayar). Fixture hash `a7d42a28fc993384`. Gerçek iş verisi kullanılmadı.
Ağır ölçümler tam test paketiyle aynı anda koşmadı (seri).

Etkilenen sıcak yollar: IAS parse (`parseAntrepoRows`), Backlog export (`_partial.seaRoute`), sunucu okuma modeli yükü (`seaRoute` alanı), istemci hidrasyonu (`hydrateReadModelRecords`) ve `buildFlowModel` (gemi başına çoğunluk geçişi). VesselFinder bağlantısı yalnız kullanıcı tıklamasıyla çalışır; açılışta ek iş, ağ isteği veya polling yok.

Bütçe: mevcut akışlarda Main tabanı (gerilememe). Yeni alanın verisi için: okuma modeli yükü ≤ +%2, tepe RSS ≤ +%1. Bu yeni-veri bütçesi ölçüm sırasında yazıldı; uygulamadan önce yazılmadı.

## 1. İlk ölçüm: gerileme bulundu (`ab-client-before-template.jsonl`)

İstemci hidrasyonu + `buildFlowModel`, aynı wire üzerinde koşu başına 15 örnek (ilk örnek hariç medyan), her aşamadan önce `gc()`:

| Koşu | Hidrasyon (ms) | buildFlowModel (ms) | GC sonrası heap (MB) | Tepe RSS (MB) |
| --- | --- | --- | --- | --- |
| Main 1 / Aday 1 | 191.4 / 241.8 | 67.8 / 77.8 | 584.1 / 641.4 | 958.9 / 1063.1 |
| Main 2 / Aday 2 | 195.2 / 237.3 | 69.6 / 78.5 | 584.1 / 641.4 | 958.7 / 1063.1 |
| Main 3 / Aday 3 | 198.2 / 222.9 | 72.3 / 74.5 | 584.1 / 641.4 | 958.5 / 1061.5 |
| A/A Main | 194.7 | 67.6 | 584.1 | 958.7 |

Neden: hidrasyon kaydı `rec[alan]=değer` döngüsüyle V8 sözlük kipine düşüyordu (Main'de de). 44. özellik sözlük kapasitesini 64'ten 128'e taşıdı (kayıt başına ~1,5 KB). Çözüm: kayıt hızlı bir şablondan kopyalanır (`READ_MODEL_RECORD_TEMPLATE`); anahtarlar, sıra ve değerler aynı (`read-model-global-flow-parity` testi geçer).

## 2. Son kaynak — istemci (`ab-client.jsonl`, `gf-ab-client.js`)

| Koşu | Hidrasyon (ms) | buildFlowModel (ms) | GC sonrası heap (MB) | Tepe RSS (MB) |
| --- | --- | --- | --- | --- |
| Main 1 / Aday 1 | 192.0 / 134.5 | 67.5 / 61.7 | 584.1 / 541.9 | 959.2 / 961.9 |
| Main 2 / Aday 2 | 159.7 / 130.5 | 57.6 / 56.5 | 584.1 / 541.9 | 958.7 / 962.0 |
| Main 3 / Aday 3 | 162.0 / 122.2 | 57.0 / 54.2 | 584.1 / 541.9 | 958.7 / 961.8 |
| A/A Main | 173.3 | 58.4 | 584.1 | 959.1 |

Medyan: hidrasyon 162.0 → 130.5 ms (−%19), buildFlowModel 57.6 → 56.5 ms (−%2; A/A +%1,3), GC sonrası heap −%7,2, tepe RSS +%0,33 (+3 MB, yeni alanın verisi), okuma modeli yükü 16 079 614 → 16 243 653 bayt (+%1,02).

## 3. Son kaynak — sunucu (`ab-server.jsonl`, `gf-ab-server.js`, ABBA sırası, koşu başına 8 örnek)

| Koşu | IAS parse | Backlog export | Okuma modeli yükü | Tepe RSS (MB) |
| --- | --- | --- | --- | --- |
| Aday 1 | 119 | 1849 | 910 | 1231.2 |
| Main 1 | 106 | 1643 | 749 | 1226.5 |
| Main 2 | 115 | 1802 | 845 | 1227.4 |
| Aday 2 | 129 | 1866 | 835 | 1231.0 |
| Aday 3 | 110 | 1777 | 805 | 1231.0 |
| Main 3 | 118 | 1751 | 816 | 1227.2 |
| A/A Main | 111 | 1831 | 854 | 1226.7 |

Sıcak medyan farkı: IAS parse +%3,3, Backlog export +%5,6, okuma modeli yükü +%2,4. A/A sapması aynı aşamalarda −%3,7 / +%4,6 / +%4,7 (soğuk yük için +%14,4). Farklar A/A bandı içinde ama yönü her aşamada pozitif. Backlog export 66 899 914 → 67 586 892 bayt (+%1,03; 12 726 satır `_partial.seaRoute` taşır); küçük artış yeni alanın taşınmasıyla uyumlu. Sunucu tarafı işçi/arka uçtadır, arayüz iş parçacığında değildir.

## 4. Son kaynak — uçtan uca akış (`ab-pipeline.jsonl`, `gf-ab.js`, koşu başına 3 yineleme)

Toplam (IAS+ASAS parse → export → yük → hidrasyon → buildFlowModel), soğuk / sıcak medyan (ms): Main 3439/3640, 3589/4132, 3844/3885 · Aday 3778/3629, 3902/3706, 3935/3743 · A/A 3694/4137, 3804/4103. Sıcak medyan −%5,1, soğuk +%8,7. Soğuk tek örnekte A/A sapması +%3–6 ve önceki turda aynı sunucu koduyla −%1,7 ölçüldü; soğuk fark gürültüyle ayrıştırılamadı.

Çıktı eşdeğerliği: her koşuda 37 708 kayıt, 487 araç; aday 156 rota kenarı (Main 138; 18 kenar Ümit Burnu koridoru), 123 Ümit Burnu aracı.

## Komutlar

```
node --expose-gc --max-old-space-size=8192 gf-ab-client.js <app-dir> <etiket>
node --expose-gc --max-old-space-size=8192 gf-ab-server.js <app-dir> <etiket>
node --expose-gc --max-old-space-size=8192 gf-ab.js <app-dir> <etiket>
node gf-ab-summary.js ab-pipeline.jsonl
```
`<app-dir>`: Main ve aday için ayrı `resources/app` dizini (aynı `node_modules`).

## Sınırlar

Electron arayüzünde gerçek açılış/çizim ölçülmedi (Playwright tabanlı `benchmark-server-openings.js` Linux + F0 seed raporu ister). Ölçüm tek Windows makinesinde, kurumsal SMB/upstream olmadan yapıldı.
