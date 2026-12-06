# Akış B · tablo çizimi — durum (2026-12-06, ~07:20 UTC)

- **Durum: TAMAMLANDI.** Karar PASS (L2). Ayrıntı ve ham örnekler: `README.md`.
- **Dal:** `claude/perf-e2e-b-table-render` · kaynak commit `1893262`; sonraki commit'ler ölçüm betiği + kanıt.
- **Kabul edilen (tek aday, 4 parça):** dönüşte değişmeyen tabloyu yeniden kurmama; grup satırı için eşzamanlı ölçümün
  kaldırılması; `table-header-tracking.js` tek okuma/tek yazma; `column-schema.js` ara dizisiz tür çıkarımı.
- **L2 (3 çift, 30k):** dönüş CP 451 → 173 ms, Siparişler 407 → 167 ms; gizliyken değişmiş dönüş 392 → 230; arama CP
  313 → 235, Siparişler 350 → 184; sıralama CP 275 → 187, Siparişler düz. Bellek eşit (337 MiB).
- **İlk açılış (5 çift):** şema çözümleme CP 243 → 138 ms, Siparişler 271 → 103 ms.
- **"Tümü" kipi (5 çift):** koruma devrede değil; kanıtlanmış gerileme yok, uzak kaydırmada +2% gürültü içinde.
- **Eşdeğerlik:** durum 84/84, yapısal 84/84; ham 79/84 (4 görünmeyen etiket stili, 1 Main'in çift çizim ölçümü).
- **Atlanan / kapsam dışı:** bölümün yeniden görünme yerleşimi (~150–200 ms, CSS); yeni gövde yerleşimi (~110–127 ms);
  arama çiziminde başlığı koruma; satır bazında DOM farkı; rAF işleyicileri (düşük pay); sanal kipte dönüş.
- **Yapılmayan:** tam `npm test`, PR, merge, TEST/STABLE.
