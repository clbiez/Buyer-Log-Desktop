# C2 · Modül açılış modelleri — durum (2026-12-06)

- Ölçüm aracı: `resources/app/scripts/benchmark-e2e-c2.js` (baseline ile aynı kurulum/ölçüt; Lisans Kartları hariç tur, Genel Bakış'a son model yanıtından ≥70 sn sonra dönüş; X-Read-Model-Timing, ETag, RSS tepe).
- KABUL (L2 PASS, 3 dönüşümlü çift): **A · Global Flow modeli girdi kimliğiyle yeniden kullanılır + içerik ETag'i** (`global-flow-routes.js`, `server.js` 1 satır deps). Genel Bakış dönüşü settled medyan 5898 → 688 ms; model isteği 4687 → 87 ms; 1939 kB → 0 (304); RSS first:overview 2606 → 2019 MiB.
- REDDEDİLDİ: **B · Teslimat Riski kapısını V3 isteği gönderilince açmak** — Backlog settled −392 ms (örnekler örtüşüyor) ama V3 isteği +1,2 sn geç → denge; geri alındı (commit + revert geçmişte).
- Kök neden bulgusu (sahiplik dışı, rapor): Lisans Kartları ilk açılışı ortak override'a yazıyor (`_revisions.licenseCards`, global `_revision` +2); `server.js computeReadContext` global `_revision`'ı anahtara kattığı için Backlog/Global Flow kimliği ilgisiz yazmalarla da düşüyor.
- Backlog: v3 itemsMs ~2,7 sn = şablon satırları (parse.js, sahiplik dışı) + v3 kayıt kurulumu ~0,85 sn; delivery 2 çağrı = needDates protokolü (tarayıcı dateOrdinal) — değişiklik yok.
- Koleksiyon LFL 2,3 sn: kimlik başına kalıcı disk özeti; yalnız ilk kez hesaplanır, ilk çizimi bekletmez (ikinci oturum doğrulaması sürüyor).
- Kalan: A-yalnız doğrulama serisi (ab-A2) + LFL ikinci oturum ölçümü + final rapor (README.md bu klasörde).
