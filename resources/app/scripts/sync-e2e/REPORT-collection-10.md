# Koleksiyon 10 cihaz / 10 kullanıcı / tek ortak hub — HTTP uçtan uca test raporu

Tarih: 2026-12-05 · Kaynak: `7251386` (main, #1332 sonrası) · Sürücü: `scripts/sync-e2e/collection-10-devices.cjs`

## Topoloji ve yöntem

- 10 ayrı `server/server.js` süreci (port 7400–7409), her biri kendi veri kökünde (`device-N/{app,server,local,temp}`) = 10 ayrı kurulum. Cihazlar yalnız ortak `hub/` klasöründe buluşur; her cihaz hub'a kendi sembolik bağlantısıyla bağlanır (`links/dev-N`). Bağlantıyı olmayan bir hedefe çevirmek o cihazı "ağ klasörü erişilemez" yapar (`ENOTDIR` publish hatası, gerçek kod yolu).
- 10 kullanıcı; her kullanıcı kendi koleksiyonunun sahibi ve diğer 9 kullanıcıya `PUT /api/collection-permissions/:id {level:'edit'}` (sahibin kendi çereziyle) verdi → herkes herkesin koleksiyonunu düzenleyebilir. Kullanıcı u yalnız cihaz u'dan yazar.
- Yazımlar istemcinin gönderdiği gövdeyle aynı biçimde `PATCH /api/collection-workspaces/:owner` (`upserts/deletes/expectedExistingIds/expectedNewIds/structure/baseRevision`). Sahte yanıt yok; canlı 5 sn yoklama gerçek (`/api/startup/ready` ile açıldı).
- Yakınsama ölçümü salt dosya okumasıyla (hub envelope ↔ her cihazın yerel kopyası); ölçüm GET/senkron tetiklemez. Yakınsamadan sonra 11 sn (2 yoklama turu) sessizlik denetimi.
- Beklenti modeli: satırlar `plmId` ile izlenir. Epoch içinde her (sahip, satır, alan) ve fiyat haritasında her (sahip, satır, alan, üretici) tek yazarlıdır; bilinçli çekişme grupları ayrıca: aynı alan (2–3 yazar), aynı üretici fiyatı, farklı üretici fiyatları (3 yazar, çakışma olmamalı), aynı satır farklı alanlar (3 yazar), aynı sahibe eşzamanlı yeni satır (3 yazar → aynı yeni id), silme × düzenleme, üretici listesi ekleme × silme.
- Kanıt kökleri (konteynerde): `/tmp/c10-run4` (seed 20261205, tam set), `/tmp/c10-run5` (seed 31, ops=20, normal+fault). Her kökte `operations.jsonl`, `verify-*.json`, `final-*.json`, `epoch-*-groups.json`, `downgrade.json`, `offline-downgrade.json`, `targeted-mfr-remove-vs-add.json`, `result.json`, cihaz başına `server.log` ve replikasyon durum dosyaları.

## Çalıştırılan komutlar

```bash
cd resources/app
npm test -- collection-sync collection-row-loss-guards        # temel durum: PASS, 10 dosya (80.6 s)
node scripts/sync-e2e/collection-10-devices.cjs --root=/tmp/c10-run4 --seed=20261205 --epochs=4 --ops=12
node scripts/sync-e2e/collection-10-devices.cjs --root=/tmp/c10-run5 --seed=31 --epochs=3 --ops=20 --phases=normal,faults
node scripts/sync-e2e/collection-10-devices.cjs --root=/tmp/c10-c1a --seed=20261205 --phases=c1   # C1 (ana oturum bulgusu)
```

run1–run3 sürücü düzeltmeleri sırasında koşuldu (aşağıda "sürücü düzeltmeleri"); sonuçları run4/run5 ile aynı yöndedir.

## Senaryo sonuçları (run4, seed 20261205; run5 aynı sonuç)

| Senaryo | Sonuç | Yakınsama | Not |
|---|---|---|---|
| 1. Normal epoch 1–4 (10 cihaz × 10 koleksiyon eşzamanlı) | **Veri: PASS** / yapı: FAIL (Bulgu 1) | 4.1–5.1 sn, 1–2 yoklama turu, sessizlik OK | 564/565 işlem kabul (run5: 645/648). Kabul edilen her alan/fiyat/ekleme/silme son durumda doğru; id benzersiz; kopya satır yok; silinen satır dirilmedi; çekişmede kaybeden her değer kaybeden cihazda çakışma kaydında; farklı üretici fiyatı ve farklı alan gruplarında yanlış çakışma yok. Aynı yeni id'yi alan 3 eşzamanlı ekleme: 3 satır da korundu, id'ler benzersiz. |
| 2. Epoch sonu yakınsama | PASS | Bkz. üst satır | Tüm epoch'larda 10 cihaz × 10 sahip hub ile özdeş; ek yayım döngüsü yok. |
| 3a. SIGKILL (cihaz 6, yazım sırasında) + yeniden başlatma | PASS | — | run3/run5'te uçuştaki istek (silme/fiyat) yanıtsız kaldı ve **kalıcı olarak uygulanmış** bulundu (kayıp yok, yarım yazım yok). |
| 3b. Çevrimdışı cihaz (3) yerelde biriktirip geri geliyor | PASS | çevrimdışı hariç 2.1 sn; geri gelince 8.2 sn (2 tur) | Çevrimdışıyken 10 sahibin hepsinde yerel ayrışma; geri gelince hepsi birleşti, kayıp yok. |
| 3c. Hub'da yarım `.tmp` ve OneDrive `-PC1` yan dosyası | PASS | — | Yan dosya/tmp benimsenmedi. |
| 3d. Hub baş kopyası yarıda kesilmiş JSON | PASS (mevcut sözleşme) | bozukken yakınsamaz; elle geri yükleme sonrası 7.1 sn | Bkz. Gözlem B. |
| 4a. Yetki düşürme, editör çevrimiçi yazarken | PASS | 4.1 sn | Düşürmeden sonra başlayan 21 yazımın hepsi `403 COLLECTION_EDIT_DENIED`; sızıntı 0. |
| 4b. Yetki düşürme, editör çevrimdışıyken (yerelde kabul edilmiş 3 yazım) | PASS | 3.1 sn | Hub'a ve diğer cihazlara sızıntı 0; editör uzak kopyayı benimsedi; yerel değerler `collection-replication-state.json.readonly-preserved/` içinde korundu; yeniden yetki verildikten sonra da yayımlanmadı. |
| 5. Tüm sunucuları yeniden başlatma, soğuk açılış | PASS (veri) | — | 100 (cihaz×sahip) GET içeriği önceki ile özdeş; hub revizyonu değişmedi. |
| Hedefli: üretici silme × ekleme (2 yazar, iki sıra) | **FAIL** | — | Bulgu 1'in bağımsız yeniden üretimi. |

"FAIL" olarak işaretlenen normal/fault/restart satırlarının tek nedeni Bulgu 1'dir (birikimli denetim).

## Bulgular

### Bulgu 1 — Eşzamanlı yapı değişikliğinde kabul edilmiş üretici/sütun SİLMESİ sessizce geri geliyor · P2 (P1 sınırında)

- **Belirti [Doğrulandı]:** Bir kullanıcı üretici listesinden `M4`'ü siler (HTTP 200, `conflicts: []`), başka bir cihazdaki kullanıcı aynı sahibe eşzamanlı yeni üretici ekler → yakınsamadan sonra `M4` bütün cihazlarda geri gelir; çakışma kaydı yok, kullanıcıya hiçbir bildirim yok. Her epoch'ta yeniden üretildi (run2/3/4: 4/4 epoch; run5: 2 farklı sahipte). Hedefli senaryoda iki sırada da (silen önce / ekleyen önce yayımlar) silme kayboldu.
- **Yeniden üretim:** `node scripts/sync-e2e/collection-10-devices.cjs --root=<yeni> --seed=20261205 --phases=targeted` → `targeted-mfr-remove-vs-add.json` (`removalSurvived:false`, `structureConflictsRecorded` yalnız ilgisiz `_deleted`). Saf fonksiyonla (ürün modülü, değişiklik yok):
  ```js
  const { mergeCollectionWorkspaces } = require('./server/lib/collection-replication');
  // taban M1,M2,M3 | uzak: M3 silindi | yerel: MX eklendi  →  sonuç M1,M2,M3,MX, conflicts 0
  // iki taraf farklı siler (yerel M2'yi, uzak M3'ü) → sonuç M1,M2,M3 (iki silme de kayıp)
  ```
- **Etkilenen kod:** `server/lib/collection-replication.js:401` `mergeKeyedList`; çağrılar `:491` (manufacturers), `:492` (customColumns), `:493` (statusCatalog).
- **Kök neden [Doğrulandı — kod + saf yeniden üretim]:** İki taraf da tabandan farklıysa liste öğe bazında üç yönlü değil, **birleşim** (union) olarak birleşiyor: `out = remote + local'de olup remote'da olmayanlar`. Tabanda olup bir tarafta olmayan öğe (=silinmiş) diğer taraftan geri ekleniyor. Satırlardaki silme mantığının (taban varsa "bir tarafta yok = silindi") listelerde karşılığı yok. `customColumns` için aynı fonksiyonla saf yeniden üretim yapıldı (c2 dirildi) [Doğrulandı]; `statusCatalog` aynı yoldan geçer [Güçlü Çıkarım, ayrıca koşulmadı].
- **Etki:** Veri satırı kaybı yok; silinen üretici/sütun tanımı geri gelir (satırlardaki fiyat haritası etkilenmez). Kullanıcının kabul edilmiş niyeti sessizce kaybolur → çok kullanıcılı senkron doğruluğu. Silme tekrar edilebildiği ve iş verisi kaybı olmadığı için P2; sessiz olması nedeniyle P1 sınırında.
- **Önerilen düzeltme (ürün koduna uygulanmadı; scratch'te 5 durumla sınandı):**
  ```diff
   function mergeKeyedList(base, local, remote) {
     if (sameValue(local, remote) || sameValue(local, base)) return remote;
     if (sameValue(remote, base)) return local;
     const keyOf = item => (item && typeof item === 'object' ? clean(item.k || item.id || item.name) : '') || stableJson(item);
  -  const out = Array.isArray(remote) ? [...remote] : [];
  -  const seen = new Set(out.map(keyOf));
  -  for (const item of Array.isArray(local) ? local : []) { const key = keyOf(item); if (!seen.has(key)) { out.push(item); seen.add(key); } }
  +  const list = value => (Array.isArray(value) ? value : []);
  +  const baseKeys = new Set(list(base).map(keyOf)), localKeys = new Set(list(local).map(keyOf)), remoteKeys = new Set(list(remote).map(keyOf));
  +  // Tabanda olup yerelde olmayan = yerelde silindi; tabanda olup uzakta olmayan = uzakta silindi.
  +  const out = list(remote).filter(item => { const key = keyOf(item); return !(baseKeys.has(key) && !localKeys.has(key)); });
  +  const seen = new Set(out.map(keyOf));
  +  for (const item of list(local)) { const key = keyOf(item); if (seen.has(key) || (baseKeys.has(key) && !remoteKeys.has(key))) continue; out.push(item); seen.add(key); }
     return out;
   }
  ```
  Sınama (mevcut → önerilen): uzak siler/yerel ekler `M1,M2,M3,MX → M1,M2,MX`; yerel siler/uzak ekler aynı; iki taraf farklı ekler `M1,M2,M3,B,A` (değişmez); iki taraf farklı siler `M1,M2,M3 → M1`; tabansız birleşim değişmez (taban `null` iken `baseKeys` boş → eski birleşim). Not: `mergeCollectionWorkspaces` ata olmayan tabanı zaten `null`'a çeviriyor; böylece geri dönmüş hub kopyasında silme çıkarımı yapılmaz. Bir tarafta değiştirilip (ör. üretici e-postası) diğer tarafta silinen öğe için silme kazanır; bunun çakışma kaydı olarak yüzeye çıkarılması ürün kararıdır. RED test önerisi: `tests/collection-sync-multi-device-v20261125.test.js` desenine "üretici silme × ekleme" senaryosu.

### Bulgu 2 (ana oturum C1) — Birleşimde yeniden anahtarlanan yeni satır, istemcinin eski (id, _rev) ile yazımında BAŞKA BİR MODELİN üzerine yazılıyor · P1

- **Yeniden üretim [Doğrulandı, deterministik 2/2]:** `node scripts/sync-e2e/collection-10-devices.cjs --root=<yeni> --seed=20261205 --phases=c1` (`c1-*.json`). 10 kullanıcı 10 cihazdan aynı anda aynı sahibe 2'şer yeni satır (istemci tahsisi → hepsi 13/14) + her biri farklı tohum satırının `not` alanı.
  - `fresh` (istemci her yazımdan önce GET): PASS — 20/20 model, 10/10 tohum düzenlemesi, kopya/id çakışması 0, çakışma 0. İlk eşzamanlı ekleme birleşimde doğru işleniyor.
  - `stale` (tarayıcı gibi: kendi yeni satırını PATCH yanıtındaki id/_rev ile tutar, 3 sn sonra o satırı düzenler; GET yok): FAIL (owner1 ve owner2'de aynı) — 10 takip düzenlemesinin **10'u da kabul** (`13:changed:r3`), 9'u başka cihazın modelinin üzerine yazdı; 1 model kayıp (accepted:true olduğu halde), 1 model çift (`ids [13,31]`), 9 cihazda `plmId/modelKod/not` alan çakışması (ana oturumun gördüğü desen).
- **Kök neden zinciri [Doğrulandı — E2E + A/B]:**
  1. `server/lib/collection-replication.js:476` birleşimde yerel yeni satırı yeni kimliğe taşır (`{ ...l, id: nextId++ }`), uzak satırı `:466` aynı kimlikte **kendi _rev'iyle** tutar. O cihazdaki tarayıcıya yeniden anahtarlama bildirilmez; istemci satırını hâlâ eski id'de tutar.
  2. Yeni satır revizyonu sayfa revizyonu + 1'dir (`server/lib/collection-workspaces.js:751`); aynı revizyondan başlayan bütün cihazların yeni satırları aynı `_rev`'i alır. İstemcinin eski (id, _rev) çifti artık başka modeli taşıyan satırla eşleşir → satır CAS'ı (`collection-workspaces.js:772`) geçer → başka model yerelde sessizce ezilir ve yayımlanır. CAS yalnız (id, _rev) denetler, kayıt kimliğini değil.
  3. Ezilmeden sonra birleşim tabanı (son uzak kopya) o id'de diğer modeli içerdiği için `idCollision` `:448` `identityRows.get(key)` koşulunda false döner → satırlar alan alan birleşir (plmId/modelKod/not çakışmaları, uzak kazanır) → bir model kaybolur, diğeri çiftlenir. Ana oturumun "identityRows o kimliği içeriyor" hipotezi kaçış koşulu olarak doğru; tetikleyen 1+2'dir. Taban yokluğu bu üretimde rol oynamadı.
- **A/B (ürün koduna uygulanmadı; scratch kopyada):** `:466`'da kalan uzak satırın `_rev`'ini ayrıştırmak — `rows.push({ ...r, _rev: Math.max(mergeRowRevision(r), mergeRowRevision(l)) + 1 })` — sonuç: kayıp 0, çift 0, açık çakışma 0, iki tekrarda PASS (`/tmp/c10-c1b`). Ödünleşim: 10 takip düzenlemesinin 10'u `row-revision` çakışması aldı (modeli o id'de gerçekten duran kullanıcınınki dahil). Kaynağa göre [Güçlü Çıkarım, tarayıcıda koşulmadı]: paylaşılan sayfada istemci rebase yapmaz → kalıcı "kaydedilemedi" taslağı (ana oturumun 2. gözlemi; sessiz kayıp değil); kendi sayfasında `public/app-main.js:27930` `kolMergeLocalRowDelta` yerel farkı **o id'deki başka modelin** üstüne taşır → yanlış satıra yazım. Bu yüzden `_rev` ayrıştırma yalnız asgari koruma; tek başına yeterli değil.
- **Önerilen düzeltme:** yeni satıra istemcide değişmez `recordId` (UUID) verilmesi; `applyRowChanges` upsert'te `stored.recordId` ile gelen `recordId` farklıysa `row-exists` (veya yeni `row-identity`) + güncel satırla reddetmesi → istemcinin mevcut `row-exists` yolu (`app-main.js:27915`: yerel satırı yeni kimliğe taşı, uzak satırı ekle) devreye girer; birleşim zaten `recordId`'yi tercih ediyor (`collection-replication.js:443` `sameRecord`). Ek olarak `:466` `_rev` ayrıştırması eski istemciler için savunma katmanı olarak kalabilir. Paylaşılan sayfada `row-revision` sonrası takılı taslak için ayrı UX kararı gerekir.
- **Önem:** P1 — çok kullanıcılı eşzamanlı eklemede kabul edilmiş (HTTP 200) model sessizce kaybolabiliyor/çiftleniyor; tetik yaygın (aynı sahibe eşzamanlı ekleme + kendi yeni satırını hemen düzenleme).

### Gözlem A — Sonradan silinen satıra ait açık çakışmalar "bayat" kalıyor · P3

- [Doğrulandı] run4 sonunda 30 açık çakışmanın 5'i, daha sonra meşru biçimde silinmiş satırlara ait (`verify-restart.json` → `staleConflicts`). Bu kayıtlar kapanmıyor.
- [Güçlü Çıkarım — kod okuması, koşulmadı] Böyle bir çakışmada "benim değerim" seçilirse `server/server.js:3869` `applyCollectionConflictChoice` satırı bulamaz, `:3880` `if (!change) return;` ile hiçbir şey yazmadan döner ve çakışma `resolution:'incoming'` olarak kapanır: kullanıcı değerinin uygulandığını sanır. Öneri: satır yoksa `COLLECTION_ROW_DELETED` (409) dönmek veya kaydı "satır silindi" olarak otomatik kapatmak.

### Gözlem B — Bozuk hub baş kopyası kendiliğinden onarılmıyor · P2 (bilinen sözleşme)

- [Doğrulandı] Baş kopya yarıda kesilince o sahip için 10 cihazın hepsinde replikasyon `COLLECTION_REPLICA_FAILED` ile durdu; yerel yazımlar kabul edildi ve hata yanıtta görünür (`replication.ok:false`, sessiz değil). Bozuk dosya 20 sn içinde onarılmadı; elle geri yükleme sonrası 7.1 sn'de kayıpsız yakınsadı.
- Bu davranış `tests/collection-sync-multi-device-v20261125.test.js:338` ile bilinçli olarak sabitlenmiş (bozuk kopya benimsenmez; geri yüklenince yakınsar). Kusur değil, kullanılabilirlik sınırı: onarım için Moderatör aksiyonu/araç yok. Öneri (ürün kararı): kira altında bozuk başı `.<ts>.corrupt` olarak karantinaya alıp, tabanı son geçerli başla eşleşen cihazın yerel kopyasını yeniden yayımlamak ya da son geçerli başı `.bak` olarak tutmak.

### Bulgu olmayan ama doğrulanan noktalar

- Yanıtı kaybolan eklemenin istemci tarafından yeniden denenmesi kopya üretmez: istemci aynı içerikli `row-exists` yanıtını kendi kaydı sayıp benimsiyor (`public/app-main.js:27915`) [Doğrulandı — kaynak; tarayıcıda koşulmadı].
- Aynı alan çekişmesinde kaybeden değer yalnız kaybeden cihazın çakışma listesinde görünür (tasarım gereği; birleştiren cihaz kaydeder).

## Sürücü düzeltmeleri (ürün hatası olarak raporlanmadı)

1. Çekişme grubunda SIGKILL ile düşen üye bariyeri çağırmadan dönüyordu → dalga 2 kilitlendi (run1). Bariyer 15 sn zaman aşımlı yapıldı.
2. Sonraki epoch'ta meşru biçimde silinen çekişmeli satırlar "eksik satır/yanlış çakışma" sayılıyordu (run1) → silinen satırın beklentisi düşürülüyor, satırı olmayan açık çakışma "bayat" olarak ayrı raporlanıyor (Gözlem A).
3. Çekişme kümeleri epoch'lar arası birleşiyordu; önceki epoch'un kazananı "sessiz kaybeden" sayıldı (run2) → küme epoch'a özgü.
4. Yetki senaryosunun kendi yazımları izlenen anahtarların üzerine yazıyordu (run2) → beklenti güncelleniyor.
5. SIGKILL anında yanıtsız kalan silme kalıcı olarak uygulanmıştı; sürücü bunu "düzenlenen satır eksik" sayıyordu (run3) → belirsiz işlemler kalıcı veriye karşı çözülüyor.
6. Bozuk baş senaryosunda `refreshLive` bozmadan sonra çağrılıyordu (run3) → sıralama düzeltildi.

## Doğrulanamayanlar / sınırlar

- Gerçek SMB/OneDrive: tüm cihazlar tek makinede, tek dosya sisteminde. Kira bayatlığı `dead-pid` ile aynı makinede hızlı algılanıyor; farklı makinelerde SIGKILL sonrası kira zaman aşımı ve `SHARED_WRITE_BUSY` (3 sn) davranışı modellenmedi. Ayrı OneDrive aynalarında yerinden edilen yayım kaybı (belgelenmiş RED/TODO) bu kurulumda üretilemez.
- Tarayıcı/UI (ana oturumun kapsamı), 30k satırlık büyük veri, saat kayması, aynı cihazda birden çok kullanıcı test edilmedi.
- `statusCatalog` için Bulgu 1 ayrıca koşulmadı [Güçlü Çıkarım]; Gözlem A'daki "benim değerim" çözüm yolu koşulmadı (buyer rolünün `source` alanı yok; `/api/sync-conflicts` yerine durum dosyası okundu).
- Performans: kademe N/A (yalnız test sürücüsü eklendi, ürün runtime'ı değişmedi).
