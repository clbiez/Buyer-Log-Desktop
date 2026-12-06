# Akış J · "Tümü" (sanal pencere) uzak kaydırma — durum

- **Durum: SÜRÜYOR** — kök neden trace ile doğrulandı, aday yazıldı (RED→GREEN), L2 bekliyor.
- **Dal:** `claude/perf-e2e-j-virtual-scroll` · taban `e6b16c5` (`ccr-6d5d3840-os35h8`), worktree `../bl-base`.
- **Kök neden [Doğrulandı, taban trace `probe/base-trace.json`]:** uzak kaydırma adımında gövde 3–4 kez boyanıyor:
  1 yer tutucu (~80 ms) + 1 gerçek pencere (~190 ms) + 1–2 **aynı satırları** yeniden çizen boyama (~180–200 ms/ad.).
  Sebep: `cpRMScheduleRepaint`/`ordersRMScheduleRepaint` her gelen pencerede (istenen ±2 ön-getirilen komşu) koşulsuz
  `renderedStart=-1; paint()`; çizili aralık komşu pencereye hiç değmese de gövde yeniden kurulur.
  Boyama başına döküm: yerleşim 110–125 ms, betik 60–66, paint 35, parse 10, stil 7.
- **Aday:** `setupVirtualizedBody` çizili satır nesnelerini tutar; `repaintIfRowsChanged()` aralıktaki bir satır
  değiştiyse yeniden kurar, aksi hâlde yalnız `paint()` (pencere değiştiyse çizer). İki zamanlayıcı bunu çağırır.
- **Test:** `tests/virtual-body-repaint-changed-rows.test.js` tabanda 5/5 RED, adayda GREEN; ilgili 10 dosya 73/73.
