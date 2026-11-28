# STABLE 8.0.23 (6d5b545) · tamamlayıcı ölçümler B (performans) ve C (soak)

Ebeveyn isteği: STABLE 8.0.23 yayınından sonra, ertelenen ADR-0001 §14.1 tamamlayıcı kanıtı. STABLE kapısı değildir; kod değişikliği yok.

## Ortam

| | |
|---|---|
| 8.0.23 (comb, aa) | `6d5b54552c8e7d630a9591b843a49b512af58e5f` |
| 8.0.18 (base) | `12521fcac6e6eaf233cd56a82d6ea5bd931c990f` |
| Çalışma zamanı | Electron 44.3.0 / Node 24.20.0, `ELECTRON_RUN_AS_NODE=1` |
| NODE_OPTIONS | `--use-openssl-ca --max-old-space-size=3686` |
| Makine | Linux 6.18, 4 vCPU, 15.7 GB |
| Fixture | sentetik 30k, seed 7 (projeksiyon 24.982 satır); her 4. ASAS satırında yükleme onayı boş |
| Kit | `79b2142` (`kit/perf3.js`, `fresh2.js`, `soak.js`, `final-validation.sh`) |

**Host farkı:**
- B, C-8.0.23 soak ve kesilen 8.0.18 soak, Xeon 2.10 GHz host'ta koştu.
- Konteyner 15:24Z'de yeniden başladı. 8.0.18 soak ~28. dakikada kesildi; ham verisi `ham/kesinti-1/` altında.
- Yeniden koşu, yeni host'ta (Xeon 2.30 GHz) 30 dk tamamlandı.
- Bu yüzden 8.0.23 ↔ 8.0.18 soak karşılaştırması çapraz host'tur. Yön, aynı host'taki kesilen koşu ve B ile tutarlıdır (aşağıda).

## B · 8.0.18 ↔ 8.0.23 ↔ A/A

**Tasarım:**
- 3 blok, dönüşümlü sıra: comb·base·aa / base·aa·comb / aa·comb·base.
- Her kol: perf3 (açılış soğuk/ılık; 6 kayıt türü × 3 tekrar) ardından fresh2 (diğer istemci Del. Type, 4 deneme).
- Çekişme: 9/9 koşu **SAKİN** (`ham/perf/runs.tsv`).

**Sonuç tablosu:** medyan [min–max] ms. Kayıt satırları türleri birleştirir, i>0 (n=36 / kol). İlk tur ayrı satırdadır.

| Kullanıcı ölçütü | 8.0.18 | 8.0.23 | A/A (8.0.23) |
|---|---|---|---|
| Kayıt ack (Supp. FOB/not/toplu/Del. Type) | 28–34 | 27–35 | 29–34 |
| Kendi CP güncel (kayıt → cp/computed since) | 4357 [3716–5340] | **177** [122–267] | 179 [107–400] |
| Kendi Siparişler güncel | 5305 [4526–6342] | **2719** [2420–3343] | 2708 [2332–3155] |
| İlk tur (oturumdaki ilk kayıt/tür), CP | 7743–10772 | 148–426; ilk Supp. FOB 2/3 koşuda ~11,4–11,9 sn | 158–251; 1/3 koşuda 11,2 sn |
| İlk tur, Siparişler | 11191–15284 | 6164–16610 | 6277–15416 |
| Ex-factory ack: ilk / sonraki | ~2,3 sn / 91–135 | ~2,2 sn / 92–108 | ~2,0 sn / 86–110 |
| Soğuk açılış: Siparişler ilk satır | 11444 [11207–11904] | 11138 [10435–12296] | 11782 [10137–12910] |
| Ilık açılış: Siparişler ilk satır | 2808 [2747–2876] | 2674 [2538–2729] | 2765 [2725–3117] |
| Sunucu hazır (/api/status) | 667–672 | 570–670 | 669–671 |
| Diğer istemci: CP state | 749 [407–1851] | 742 [417–1006] | 750 [436–1060] |
| Diğer istemci: CP ekranda | 10203 [6946–12830] | 8190 [7006–17263] | 8674 [7382–19124] |
| Diğer istemci: Siparişler ekranda | 844 [733–13179]; 1/12 90 sn'de görünmedi | 762 [703–10366]; 0/12 | 813 [688–12951]; 0/12 |
| Kayıt serisi sunucu CPU-ms (18 kayıt) | 304220 [282540–310300] | 175820 [143200–181380] | 154500 [149750–174920] |
| 503 | 0 | 0 | 0 |
| Son durum özeti (24.982 satır) | `c4730b38` | `e380778c` | `e380778c` (= comb) |

**Satır yaması yolu:**
- 8.0.23'te tüm kayıtlarda rowPatch steps = 1; ilk Supp. FOB'da `missing` (oturum zinciri yok → tam kurulum).
- 8.0.18'de tümü `no-chain` (tam kurulum).

**Yorum:**
- **[Doğrulandı]** 8.0.23'te kendi CP güncellemesi ~4,4 sn → ~0,18 sn; Siparişler ~5,3 sn → ~2,7 sn. Kayıt başına sunucu CPU yaklaşık yarıya iner. Fark A/A bandının çok üstünde.
- **[Doğrulandı]** Açılış (soğuk/ılık) ve diğer istemcinin CP/Siparişler state süreleri A/A bandında: fark yok.
- **[Muhtemel]** Diğer istemcinin CP ekranı 8.0.18'de ~2 sn daha geç (10,2 sn ↔ 8,2 sn). Aralıklar örtüşür ve A/A 8,7 sn'dir; anlamlı iyileşme iddia edilmez.
- **[Doğrulandı]** 8.0.18'de 1/12 denemede diğer istemcinin Siparişler ekranı 90 sn içinde güncellenmedi. 8.0.23'te 0/24 (comb + aa). Kök neden incelenmedi.
- **[Doğrulandı]** Oturumdaki ilk kayıtlar her iki sürümde yavaş (Siparişler 6–16 sn), ilk Ex-factory ack'i ~2 sn. Sürümler arasında gerileme yok. İlk tur maliyeti 8.0.23'te de duruyor.
- Son durum özetleri sürümler arasında farklı. Beklenen: 8.0.18 ile 8.0.23 arasında hesap/alan değişiklikleri var (#1251–#1260). İki 8.0.23 kolu birebir aynı.

## C · Soak (aynı iş yükü: Supp. FOB + not döngüsü, 10 dk'da bir artımlı ↔ tam kurulum karşılaştırması)

| | 8.0.23 · 110 dk | 8.0.18 · 30 dk |
|---|---|---|
| Kayıt | 361 / 361 (200) | 95 / 95 (200) |
| 503 / okunamayan | 0 / 0 | 0 / 0 |
| Artımlı = tam kurulum (her 10 dk + son) | 12/12 eşit, 0 fark | 4/4 eşit, 0 fark |
| Kendi CP bekleme, medyan (p90) | 225 (272) | 3282 (3492) |
| Siparişler hazır, medyan (p90, max) | 3244 (3609, 4122) | 3967 (4246, 5030) |
| İlk 30 dk ile aynı dilim: CP / Siparişler | 223 / 3303 | 3282 / 3967 |
| Zaman içinde gecikme (dilim medyanları) | 3303 → 3188 → 3252 → 3309: kayma yok | tek dilim |
| RSS başlangıç → son (tepe) | 1412 → 1419 MB (2662) | 1393 → 1738 MB (2806) |
| RSS medyan eğimi | ilk 30 dk +181 MB/sa, son 30 dk −36 MB/sa | +1019 MB/sa (30 dk) |
| Heap başlangıç → son | 52 → 132 MB | 51 → 92 MB |
| Heap eğimi | son 30 dk +10,8 MB/sa | +98 MB/sa |
| Worker | 1 planlı emeklilik (bütçe/kuşak), yeniden doğdu | — |
| Çekişme | SAKİN (cpuSome 0,06/7) | SAKİN (0,26/3,52) |

**Yorum:**
- **[Doğrulandı]** 8.0.23, 110 dk boyunca doğru, kararlı ve kaymasız. RSS ilk 30 dk'dan sonra yatay seyrediyor.
- **[Muhtemel]** Heap son 30 dk'da hâlâ +10,8 MB/sa artıyor. 110 dk'lık pencere uzun vadeli bir sızıntıyı ne kanıtlar ne dışlar; sınır 3782 MB'a göre önemsiz.
- **[Hipotez]** 8.0.18'in 30 dk RSS eğimi daha yüksek (~1 GB/sa). Kısa pencere ve çapraz host nedeniyle karşılaştırma yalnız bilgidir.
- Aynı host doğrulaması: kesilen 8.0.18 soak'ı (2,10 GHz, ~28 dk, 5 örnek) CP 3884 [3672–5005] / Siparişler 4664 [4428–5964] verdi. Yön, yeniden koşu ve B ile aynı.

## Dosyalar

- `ham/perf/`: `b<blok>-<kol>.perf.json` / `.fresh.json` + log, `perf-ozet.md` (analyze-perf3), `runs.tsv` (koşu başı çekişme).
- `ham/soak/`, `ham/soakbase/`: `soak.json`, `soak.log`, `analiz/` (`ozet.json`, `seri-dakika.csv`, `emeklilik.json`), `soak.hook.gz`.
- `ham/kesinti-1/`: ilk host'taki koşu çıktısı (`run.out`, `ortam.txt`, çekişme, kesilen soakbase log'u).
- `ham/run2.out`, `ham/ozet.md`, `ham/ortam.txt`: yeni host'taki soakbase yeniden koşusu. `ham/contention-2.jsonl.gz` onun çekişme kaydıdır.

```bash
REPO=… OUT=$HOME/final-6d5b545 CAND=6d5b545… BASE=12521fc… EL=<electron 44.3.0>/dist/electron \
SOAK_MIN=110 SOAK_BASE_MIN=30 BLOCKS=3 MAX_REPEAT=1 kit/final-validation.sh perf soak soakbase
```
