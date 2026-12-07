# Son kaynak ölçümü — Main 4846cdd0 ↔ aday 0a099183

Ortam: Linux konteyner, headless Chromium + gerçek sunucu, 30k sentetik veri (`--seed 7`).
Windows/Electron ve gerçek saha kaynağı **ölçülmedi**.

## 1 · Uçtan uca, 3 dönüşümlü çift
`main-N.json` / `cand-N.json`, özet `summary.md` (`node summarize.js`).

| senaryo (yerleşme, ms) | Main medyan | Aday medyan |
|---|---|---|
| repeat:cp | 618 | 310 |
| repeat:orders | 512 | 353 (aralık örtüşüyor; ilk kare 512 → 330 ayrık) |
| first:lfl | 3202 | 2318 |
| first:backlog | 6799 | 6176 |
| first:overview | 6251 | 5686 |
| after-reload:cp | 1071 | 816 |

Açılış, sunucu RSS (2946 ↔ 3009 MiB) ve renderer heap örtüşüyor; istek sayısı 310 = 310; hata/zaman aşımı yok.

## 2 · Odaklı tekrarlar (`focus/`)
Üç küçük satır ilk koşuda ayrık göründüğü için yeniden ölçüldü.

- **first:cp ilk kare** (5 çift): Main 23/22/22/31/32 ↔ aday 33/28/25/26/24 → gürültü.
- **first:licensecards ilk kare** (5 çift): Main 36/40/50/38/45 ↔ aday 39/48/37/93/38 → gürültü.
- **LFL'ye dönüş** (shipping → lfl, taraf başına 36 örnek): uzun görev toplamı medyan 108 ↔ 118 ms
  (Mann-Whitney z=2,55). Bu satır ayrıca incelendi (§3).

## 3 · LFL'ye dönüş incelemesi (`lfl-return/`)

Uçtan uca uzun görev ölçütü üç ayrı seride tutarsız sonuç verdi:

| seri | Main | aday | not |
|---|---|---|---|
| 5 çift, e6b16c5c (`../`) | 108 | 104 | fark yok |
| `focus/lfl-*` (3+3 koşu, n=36) | 108 | 118 | z=2,55 |
| `lfl-return/three-way` (4+4+4 koşu, n=48) | 123 | 126 | z=1,59; "aday + Main'in `lfl.js`/`lfl-calculation-engine.js`" 122,5 |

Main'in kendi medyanı seriler arasında 105 → 130 ms oynuyor; üçlü seride LFL dosyalarını Main'e
çevirmek adaydan ayrışmıyor (aday > iso z=0,82). Yani fark LFL dosyalarına bağlanamıyor.

Doğrudan ölçüm — CPU profili (`lfl-return/cpu-profile`, `bench-profile.js --profile-tab lfl`,
koşu başına 3 ısınma + 40 dönüş, 100 µs örnekleme; dönüş başına ortalama self süre, ms):

| kalem | main-1 | main-2 | cand-1 | cand-2 |
|---|---|---|---|---|
| JS + GC toplamı | 189.6 | 164.8 | 174.9 | 173.4 |
| (program) | 657.0 | 637.8 | 657.6 | 655.9 |
| lfl.js | 64.4 | 52.1 | 62.1 | 55.7 |
| table-column-resize.js | 51.5 | 48.2 | 51.3 | 46.9 |
| querySelectorAll (yerel) | 31.4 | 27.3 | 29.4 | 29.3 |

Adayın her kalemi Main'in iki koşusunun aralığında; dönüş yolunda fazladan iş yok. DOM düğümü
(20754 ↔ 20754) ve mutasyon sayısı (144 = 144) eşit.

**Karar:** tekrarlanabilir ve bir değişikliğe bağlanabilir gerileme yok. Uzun görev ölçütü yalnız
50 ms'yi aşan görevleri saydığı için küçük zamanlama kaymalarına duyarlı; kalan belirsizlik
±10 ms mertebesinde ve PR'da açıkça belirtildi.

Yan bulgu (iki tarafta da var, bu PR'ın kapsamı dışında): her LFL dönüşünde
`reconcileComparisonScenario` (~50 ms) ve `computeWidths` (~50 ms) yeniden çalışıyor.
