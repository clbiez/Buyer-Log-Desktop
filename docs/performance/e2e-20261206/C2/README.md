# C2 · Modül açılış modelleri (Backlog, Genel Bakış / Global Flow, Koleksiyon LFL) — sonuç

Risk P1 · Kademe L2 · Ortam: Linux bulut konteyneri, 4 vCPU, Node 22, headless Chromium, 30k sentetik veri
(`generate-demo-data --seed 7`). Windows/Electron ölçülmedi.

## Komutlar

```
# Ölçüm (her koşu yeni izole kök; Main = 3ac00bc worktree, aday = dal worktree'si)
node resources/app/scripts/benchmark-e2e-c2.js --app-root <kök>/resources/app --rows 30000 --out <json>
# Seri: main-1, cand-1, main-2, cand-2, main-3, cand-3 (dönüşümlü)
# Filtreli testler
cd resources/app && npm test -- read-model-global-flow compute-global-flow read-model-backlog-delivery-client backlog-empty-recovery
```

Senaryo (`benchmark-e2e-c2.js`): baseline ile aynı kurulum ve ölçüt tanımı (installPageProbe birebir); soğuk açılış
`?module=overview` → baseline sekme turu **Lisans Kartları hariç** (ilk açılışı ortak override'a yazar, aşağıdaki bulgu)
→ son Global Flow yanıtından ≥70 sn sonra `first:overview` (compute okuma önbelleği TTL'i 60 sn) → `repeat` backlog/overview/koleksiyon.
Ek kayıt: `X-Read-Model-Timing`, ETag, sürüme bağlı alanları çıkarılmış gövde hash'i, sunucu RSS tepe (250 ms).

## Kök nedenler (ölçülmüş)

| Akış | Ölçüm (Main) | Kök neden | Kanıt |
|---|---|---|---|
| Genel Bakış dönüşü 4,3–5,3 sn, 1,94 MB | itemsMs (export map projeksiyonu) ~1,8–2,2 sn + serileştirme/gzip ~0,8 sn + kayıt işçisi ~1,5 sn (parse ~0,7 + normalize ~0,7) | Sonuç yalnız compute okuma önbelleğinin Buffer'ına (WeakMap) bağlıydı; o önbellek 60 sn TTL ile düşünce aynı girdi baştan hesaplanıyordu. ETag rastgele UUID olduğundan istemcinin `If-None-Match`'i 304 alamıyordu. İstemci, CP öncelik dizini değişince (ilk CP açılışı) yeniden istiyor. | [Doğrulandı] geçici iz + sunucu zamanlama başlıkları |
| Baseline'daki `first:overview` | — | Ayrıca: Lisans Kartları ilk GET'i (`discover`) override yazar (`_revisions.licenseCards` 0→1, global `_revision` 0→2). `computeReadContext` global `_revision`'ı anahtara kattığı için Backlog'u etkilemeyen bu yazma da tüm compute okuma kimliklerini değiştirir → kimlik önbelleği bu durumda doğru biçimde ıskalar. | [Doğrulandı] geçici bağlam bileşeni logu |
| Backlog ilk açılış 5,2–7,9 sn | v3 itemsMs 2,6–3,2 sn = scope 30 + prepareQuery ~550 + şablon satırları 1,1–1,6 sn + v3 kayıt kurulumu ~850 + gzip ~130 ms; read-model decode ~300 + panel ~320 | v3'ün 2. çağrısı: CP öncelik dizini yalnız tarayıcıda (needKeys protokolü). Delivery 2 çağrı: tarih sırası tarayıcının `dateOrdinal`'ı (needDates protokolü); 1. çağrı itemsMs ~0,75 sn (satır belleği isabeti + buildDelivery ~0,55 sn), 2. çağrı analiz ~0,85–1,1 sn. Ortak girdi hazırlığı tekrarlanmıyor (satır belleği isabet ediyor). | [Doğrulandı] iz + mikro ölçüm |
| Koleksiyon LFL referansı 2,1–3,0 sn (23 kB) | — | Kimlik başına kalıcı disk özeti; yalnız **ilk** kez hesaplanır (benchmark her koşuda yeni kök kurduğu için hep ilk). İlk çizimi bekletmez (firstFrame ~120–330 ms, referans sonradan boyanır). İkinci sunucu oturumunda aynı kök: **38 ms**, sonra 11–12 ms. | [Doğrulandı] `lfl-second-session` ölçümü |

## Kabul edilen değişiklik — A · Global Flow modeli girdi kimliğiyle yeniden kullanılır

`server/lib/read-model/global-flow-routes.js` (+ `server.js`'de rotaya `getComputeReadGuard` deps, 1 satır):
- Anahtar: compute okuma koruyucusunun damgası (kullanıcı, yetki hash'i, kaynak nesli, ortak override/takvim revizyonları + gün)
  + projeksiyon parametreleri + gün. Bu, compute okuma servisinin kendi anahtarının üst kümesidir; damga compute servisinin
  damgasıyla aynı tikte alınır. Yeni geçersiz kılma kuralı yok: yenileme, override, kur/fiyat, takvim, yetki, gün değişimi
  damgayı değiştirir.
- Kapsam (kullanıcı + parametreler) başına yalnız en yeni kimlik; toplam 4 kayıt / 16 MB (30k: ~1,9 MB gzip). Eski WeakMap kaldırıldı.
- İsabet de yanıt öncesi damgayı yeniden doğrular (409 → yeniden deneme, 3 denemede hata).
- ETag = yanıt baytlarının SHA-256 özeti: aynı içerik yeniden hesaplansa da 304.
- Testler (RED→GREEN): TTL sonrası yeniden hesap yok; kimlik değişince yeniden hesap; eski kimliğe dönüşte bayat sonuç yok
  (kayıt değiştirildi, baytlar ilk hesapla birebir aynı); farklı sorgu ayrı anahtar; yanıt anında nesil değişimi; bayt/kayıt
  sınırı; koruyucu yoksa önbellek kapalı; server.js bağlantısı.

### L2 A/B — A-yalnız seri (ab-A2; Main 3ac00bc ↔ aday 097adea, ürün kodu dalın son hâliyle aynı)

| Metrik | Main ham | Main medyan | Aday ham | Aday medyan | Δ |
|---|---|---|---|---|---|
| first:overview settled ms | 5519, 6125, 6470 | 6125 | 2219, 846, 1167 | **1167** | **−4958** |
| first:overview global-flow isteği ms | 4565, 5155, 5285 | 5155 | 85, 105, 115 | **105** | −5050 |
| first:overview indirilen kB | 1939 ×3 | 1939 | 0 ×3 (304) | 0 | −1939 |
| first:overview long task toplam ms | 731, 892, 1063 | 892 | 624, 790, 792 | 790 | −102 |
| first:koleksiyon settled ms | 2999, 2934, 2676 | 2934 | 2350, 2904, 2989 | 2904 | −30 (gürültü) |
| first:backlog settled ms | 7875, 7296, 7232 | 7296 | 5925, 7620, 6108 | 6108 | gürültü; A Backlog'a dokunmaz |
| RSS tepe MiB | 3716, 3202, 3349 | 3349 | 3328, 3717, 3250 | 3328 | −21 |
| RSS first:overview MiB | 2609, 2617, 2595 | 2609 | 2049, 2061, 2124 | 2061 | −548 |
| RSS son MiB | 2487, 2495, 2495 | 2495 | 1910, 2061, 2124 | 2061 | −434 |

İkinci bağımsız seri (ab-AB, A+B birleşik aday; A metriği B'den bağımsız): first:overview 5898 → 688 ms, istek 4687 → 87 ms.

`repeat:backlog` (A2: Main 59/65/90, aday 72/593/170 ms): Backlog istek atmıyor, mutasyon sayısı her koşuda 12; aykırı
örnekler pencereye düşen periyodik `heartbeat`/`shared-revisions` yoklaması (Main-3'te de long task var). A'ya atfedilemez.

### Eşdeğerlik

- Hesap yolu değişmedi; isabette aynı Buffer döner. Aday `first:overview` ETag'i açılıştaki ETag ile aynı (içerik özeti) → aynı bayt.
- Birim testi: eski kimliğe dönüşte yeniden hesaplanan gövde ilk gövdeyle bayt-eşit.
- E2E gövde hash'leri (sürüme bağlı alanlar çıkarılmış) Main = aday, 3/3 çift: Koleksiyon LFL `08dd90253571d817`,
  Backlog v3 `26bbaa7a6b5097e3` / `96e6c4f3b0276af9`, delivery-1 `bc661f0037b92c31`. (delivery-2 hash'i Main koşuları arasında da değişiyor; zaman bağımlı alan.)

## Reddedilen aday — B · Teslimat Riski isteği V3 isteği gönderilince

`public/backlog-overview.js` kapısı V3 yanıtı yerine istek gönderilince açıldı (havuz sahip başına sıralı → çift hesap yok).
ab-AB: Backlog settled 6095 → 5703 ms medyan (ham 6095/6013/6458 ↔ 5540/5703/6316, örtüşüyor) ama **V3 isteği 4089 → 5283 ms**
(V3 paneli ~1,2 sn geç). Tepki↔toplam dengesi → uygulanmadı, geri alındı (commit 57d24d8 + revert a761e38).

## Dengeler

| Değişiklik | Kazanç | Kayıp |
|---|---|---|
| A | Genel Bakış dönüşü −4,96 sn, −1,94 MB, sunucu CPU ~4 sn, RSS −0,4/−0,5 GiB (yeniden hesap yok) | Kapsam başına ≤ ~1,9 MB (30k) kalıcı gzip, üst sınır 16 MB; ölçülen tepe RSS artmadı |
| B (reddedildi) | Teslimat Riski paneli ~0,4–0,9 sn erken | V3 paneli ~1,2 sn geç |

## Atlanan adaylar ve nedeni

- **backlog-v3-items kurulum mikro optimizasyonu** (encodeColumns tek geçiş, delivery jsonValue): profil ~0,85 + ~0,55 sn içinde
  olası kazanç ~0,1–0,3 sn; Backlog settled gürültüsü (±0,6 sn) bunu ayırt edemez. Denenmedi.
- **Şablon satırları / prepareBacklogQuery** (~1,7–2,2 sn, asıl maliyet): `parse.js` / `compute-tasks.js` sahiplik dışı.
- **Delivery needDates / v3 needKeys gidiş-dönüşü**: tarayıcıya özgü girdi (dateOrdinal, CP öncelik dizini); sunucuya taşımak
  çok kullanıcılı/saat dilimi davranışını değiştirir.
- **Map projeksiyonundan kayıtları tek adımda üretmek** (export serileştirme + işçide parse ~1,5 sn): compute-tasks/işçi
  değişikliği, sahiplik dışı; ilk açılış maliyeti A ile tekrar açılışta zaten kalktı.
- **Koleksiyon LFL**: değişiklik gerekmez (ilk hesap tek seferlik, ilk çizimi bekletmiyor).
- **Ön ısıtma**: ürün sahibi kararı gereği eklenmedi; prewarm-scheduler.js değişmedi.

## Sahiplik dışı bulgu (ürün/altyapı kararı)

`server.js computeReadContext` global `shared._revision`'ı anahtara katıyor: Lisans Kartları ilk açılışı gibi Backlog'u
etkilemeyen her override yazması Backlog, Global Flow ve compute okuma önbelleklerinin tümünü geçersiz kılar. Yalnız ilgili
`_revisions` alt anahtarlarına daraltmak ek isabet sağlar ama eksik bir alt revizyon bayat veri üretir (P1) — ayrı, sahibi
olan akışta değerlendirilmeli.

## Doğrulanmamış

- Windows/Electron, gerçek 569 MiB saha kaynağı ve çok kullanıcılı sunucu ölçülmedi.
- Tam `npm test` koşulmadı (koordinatör entegrasyonda koşacak); filtreli testler PASS.
- Gerçek kullanımda Genel Bakış'a dönüşten önce bir override yazması olursa A isabet etmez (doğru davranış; kazanç olmaz).
