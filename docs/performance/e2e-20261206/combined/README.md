# Birleşik uçtan uca ölçüm (2026-12-06)

Main `3ac00bc` ↔ birleşik dal `e6b16c5c` (güvenlik + lisans testi + C1 + C2 + D + F + A + B; **H, E ve sonrası dahil değil**).
5 dönüşümlü çift (sıra: M A A M M A · A M M A), Linux konteyner, headless Chromium, sentetik 30k (`--seed 7`).
Betik: `resources/app/scripts/benchmark-e2e-baseline.js`. Özet: `summary.md` (`node summarize.js .`). Ham: `main-N.json`, `cand-N.json`.
Windows/Electron ölçülmedi.

## Karar
- Ayrık (örtüşmeyen) kazançlar: CP/Siparişler'e dönüş, LFL / Fiyat analizi / Üreticiler ilk açılış, CP ve Siparişler arama uzun görevleri (`summary.md`, "AYRIK" satırları).
- Değişmeyen: açılış, sunucu RSS (3025 ↔ 3040 MiB), renderer heap (337 ↔ 333 MiB), yenileme; 0 hata, 0 zaman aşımı.
- **Ölçüm yan etkisi [Doğrulandı, koşu bazında istek listesi]:** `repeat2:overview` ve `cp:search-3char` oturma süresi. Kötü görünen
  aday koşuların hepsinde 600 ms sessizlik penceresine ilgisiz periyodik istek (`/api/shared-revisions`) düşüyor (aday hızlı olduğu için
  betiğin zaman çizelgesi kayıyor); ilk kare, uzun görev, DOM ve uygulama istekleri Main ile aynı. Periyodik istek düşmeyen aday koşu
  (`cand-1` cp:search-3char 512 ms) Main'den hızlı.
- **Açık:** `repeat:opencosting` senkron iş Main 51–64 ms, aday 52–84 ms (5 koşunun 3'ü Main üstünde). Hedefli ölçümle ayrıca incelenir.
