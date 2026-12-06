# C2 · durum (2026-12-06) — TAMAMLANDI

- Ayrıntı ve ham örnekler: `README.md`, `raw-samples.json` (bu klasör).
- KABUL (L2 PASS, 2 bağımsız seri × 3 dönüşümlü çift): A · Global Flow modeli girdi kimliğiyle yeniden kullanılır + içerik ETag'i.
  Genel Bakış dönüşü 6125 → 1167 ms (medyan), model isteği 5155 → 105 ms, 1,94 MB → 304; RSS tepe artmadı (3349 → 3328 MiB).
- REDDEDİLDİ: B · Teslimat Riski kapısı erken açılır (V3 yanıtı +1,2 sn) → geri alındı.
- Değişiklik yok: Backlog (maliyet parse.js şablon satırları, sahiplik dışı; 2 çağrılar tarayıcı girdisi protokolü),
  Koleksiyon LFL (kalıcı özet; ikinci oturum 38 ms).
- Sahiplik dışı bulgu: computeReadContext global `_revision` → ilgisiz override yazmaları tüm compute okuma kimliklerini düşürür.
- Kullanıcıya görünen metin yok; sürüm notu önerisi README'de değil, aşağıda:
  TR: "Genel Bakış'a dönüşte Küresel Akış Haritası verisi yeniden hesaplanmadan anında açılır."
  EN: "Returning to Overview opens the Global Flow Map instantly without recomputing its data."
