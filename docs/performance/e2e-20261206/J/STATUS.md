# Akış J · "Tümü" (sanal pencere) uzak kaydırma — durum (2026-12-06, ~14:30 UTC)

- **Durum: TAMAMLANDI.** Karar PASS (L2). Ayrıntı ve ham örnekler: `README.md`.
- **Dal:** `claude/perf-e2e-j-virtual-scroll` · taban `e6b16c5`; kaynak değişikliği ilk commit, sonrası ölçüm + kanıt.
- **Kök neden [Doğrulandı]:** gelen her okuma modeli penceresi (istenen + ±2 ön-getirilen komşu) sanal gövdeyi koşulsuz
  yeniden kuruyordu; uzak kaydırma adımında 1–2 boyama aynı satırları baştan çiziyordu (~150–280 ms/ad.).
- **Değişiklik:** `setupVirtualizedBody` çizili satır nesnelerini tutar; `repaintIfRowsChanged()` yalnız aralıkta satır
  değiştiyse yeniden kurar. `cpRMScheduleRepaint` / `ordersRMScheduleRepaint` bunu çağırır.
- **L2 (5 çift):** uzak kaydırma uzun görev toplamı 1967 → 1097 ms (−44%), boyama 14 → 8; ikinci seri 2522 → 1033.
  Boş kalma: istemci payı 55 → 47 ms, toplam medyan farkı sunucu gecikmesi oynaması (§4). Bellek/DOM eşit.
- **Eşdeğerlik:** durum 150/150; yapısal/ham 148/150 (tabanın `first:orders` A/A oynaması).
- **Koruma (50 satır, 3 çift):** değişen kod bu kipte çalışmaz; eşdeğerlik 132/132.
- **Yapılmayan:** tam `npm test`, PR, merge, TEST/STABLE.
