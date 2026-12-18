# CP BOM Kontrol yenilemesi — L2 performans kabulü (2026-12-18)

Konu: CP → Araçlar → BOM Kontrol penceresinin kalem matrisi + kalem kuralları
olarak yeniden yazılması (`claude/affectionate-maxwell-877az9`). Kademe **L2**
(modül açılışı, ana iş parçacığında hesap/render, sunucu yanıtı). Karar: **PASS**
(kalan risk aşağıda).

## Ortam ve veri

- Taban Main: `0f0fc3c` · aday: bu daldaki commit (ölçümden sonra yalnız bu
  doküman eklendi; çalışma zamanı kaynağı aynı).
- Ortam: Linux cloud konteyneri, 4 vCPU Intel Xeon 2.10 GHz, 15.7 GB RAM, Node
  v22.23.5, headless Chromium (Playwright). Electron / Windows / SMB ölçülmedi (sınır).
- Sentetik veri (`scripts/benchmark-bom-control-open.js`, sha256/16
  `c46c68812a350967`): 1500 model, 8 klasman; model başına 2 kumaş + 1 baskı +
  24 kalem (her kalem PLM ek adresli görselli), her 17. modelde bir eski kod.
  Gerçek veriden daha kötü durum: kalemlerin hepsi görselli, kumaş/baskı payı düşük.
- Eşdeğer iş: Main penceresi klasman kırılımıyla (`levels: ['Category']`), aday
  klasmana göre gruplamayla açılır.
- Komut (dönüşümlü 3 çift, `/tmp/buyerlog-performance-measurement.lock` altında seri):
  `node scripts/benchmark-bom-control-open.js <main çalışma ağacı>/resources/app main 1500`
  ve `node scripts/benchmark-bom-control-open.js . cand 1500`. Her koşu yeni sunucu ve
  geçici veri kökü; koşu içinde 1 ilk açılış + 3 tekrar açılış.

## Bütçeler

Bütçeler ilk uygulamadan **sonra**, son ölçümden önce yazıldı (dürüst kayıt).

| Etki | Metrik | Bütçe |
|---|---|---|
| Modül açılışı | Aç → ilk sonuç tablosu (ilk ve tekrar ayrı) | Main'e göre tekrarlanabilir gerileme yok |
| Ana iş parçacığı | En uzun ve toplam uzun görev | Main'e göre büyümez (eski >50 ms ihlali rapordan çıkarılmaz) |
| Sunucu | `/api/plm-sync/bom/control` 500 modellik istek, bloklayan süre | < 50 ms; yük baytı ≤ Main + kalem başına bir görsel adresi |
| Büyük kapsam | Matris DOM'u | İlk çizimde ≤ 300 kalem satırı; seçim tabloyu yeniden çizmez |

## Sonuç (son kaynak)

| Metrik | Main | Aday | Karar |
|---|---|---|---|
| İlk açılış → tablo | 1003 / 937 / 901 → **937 ms** | 747 / 886 / 779 → **779 ms** | PASS (−17 %) |
| İlk açılış en uzun görev | 563 / 519 / 506 → **519 ms** | 294 / 372 / 332 → **332 ms** | PASS (−36 %) |
| İlk açılış toplam uzun görev | 640 / 613 / 506 → **613 ms** | 380 / 463 / 419 → **419 ms** | PASS |
| Tekrar açılış → tablo (9 örnek) | 720 / 776 / 762 / 710 / 720 / 621 / 655 / 668 / 778 → **720 ms** | 574 / 494 / 483 / 490 / 474 / 463 / 594 / 510 / 518 → **494 ms** | PASS (−31 %) |
| Tekrar açılış en uzun görev | 560 / 482 / 589 / 561 / 573 / 488 / 511 / 492 / 608 → **560 ms** | 358 / 279 / 278 / 288 / 268 / 260 / 291 / 289 / 310 → **288 ms** | PASS (−49 %) |
| İstek başına süre (tekrar, medyan) | **24 ms** | **36 ms** | PASS — yeni iş (kumaş/baskı süzgeci, görsel adres doğrulama/tekilleştirme); Node'da 500 model: kurma ~16 ms + JSON ~9 ms (< 50 ms) |
| İstek başına bayt (500 model) | 2411 KB | 2438 KB (+1.1 %) | PASS — fark kalem görsel adresleri (kalem başına bir kez) ve tür alanı; kumaş/baskı payı gerçekçi olduğunda yük küçülür (aşağıda) |
| Çizilen tablo hücresi | 112 (seçili düğümün sapma tablosu) | 2034 (200 kalem × 8 klasman matrisi) | bilgi: yeni yetenek; aynı sürede çiziliyor |

Yardımcı ölçüm (Node, aynı makine, saf hesap; ara kaynak — tarayıcı tablosu son
kaynaktır): Main ağaç + düğüm başına `aggregate/evaluate` 729 / 724 / 813 / 725 /
685 → **725 ms**; aday `itemMatrix` + 5 kural 254 / 251 / 387 / 251 / 312 →
**254 ms**. Gerçekçi bileşim (3 kumaş + 3 süsleme + 18 kalem, kalemlerin yarısı
görselli): hesap 757 → 194 ms, 1500 model yükü 6442 → **5449 KB (−15 %)**.

Hızlanmanın kaynağı (CPU profili): `toLocaleLowerCase('tr-TR')` çağrı başına ~3 µs
ve soğuk hesabın yarısıydı → motorun `norm`'u kısa metinler için sınırlı (10.000
kayıt, ≤160 karakter) tabloyla aynı sonucu döndürür; kural anahtarları BOM nesnesi
başına bir kez üretilir (kural formu canlı önizlemesi 120 → ~5 ms).

## Kalan risk

- En uzun görev hâlâ > 50 ms (1500 modelde ~290–330 ms). Main'deki eski ihlal
  küçüldü, büyümedi; bölme/worker bu işte yapılmadı.
- Matris hücre sayısı gruplama alanının değer sayısıyla büyür (ör. ürün ana tanımı
  × yüzlerce kalem). İlk çizim 300 satırla sınırlı, "Daha fazla göster" artırır;
  çok değerli gruplamada hücre başına maliyet ölçülmedi.
- Electron, Windows ve gerçek PLM verisi (kalem görsel oranı) ölçülmedi.
