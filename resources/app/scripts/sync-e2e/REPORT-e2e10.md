# 10 cihaz / 10 kullanıcı — Koleksiyon + Fiyat Masası ortak klasör E2E raporu

Tarih: 2026-12-05 · Kaynak: main `7251386` · Ürün kodu **değişmedi** (yalnız test sürücüleri ve bu rapor).

## Kurulum

- 10 gerçek backend süreci, her biri ayrı veri kökü (ayrı "bilgisayar"), tek ortak hub klasörü
  (`BUYER_LOG_SYNC/...`), 10 kullanıcı; her sahip diğer 9 kullanıcıya Koleksiyon `edit` izni verdi
  (90 eşzamanlı izin → 10 cihazda yakınsadı).
- Üç paralel hat:
  1. **Gerçek tarayıcı (bu dal):** `scripts/sync-e2e/e2e10-ui.cjs` — her kullanıcı kendi cihazında
     Playwright ile gerçek Buyer Log arayüzünü kullanır (klavye ile hücre düzenleme, Fiyat Masası
     fiyat girişi/onay). Son koşu `run10b`: **233 PASS / 22 FAIL**, 5xx yok, pageerror yok.
  2. **Koleksiyon HTTP yükü:** dal `claude/e2e10-collection-sync` (`collection-10-devices.cjs`,
     `REPORT-collection-10.md`).
  3. **Fiyat Masası HTTP yükü:** dal `claude/e2e10-pricing-sync` (`pricing-10-devices.cjs`,
     `pricing-replica-stamp-race.cjs`).

Ortam sınırı: tek makine, yerel dosya sistemi. Gerçek SMB/OneDrive, saat kayması, farklı makinede
kira zaman aşımı **test edilmedi** [Bilinmiyor].

## Sonuç özeti

| Alan | Sonuç |
|---|---|
| Koleksiyon: aynı koleksiyona 10 kullanıcının eşzamanlı **yeni satır** eklemesi | **FAIL — P0 veri kaybı/karışması** (K1) |
| Koleksiyon: mevcut satır düzenlemesi 409 sonrası | **FAIL — P1 sessiz düzenleme kaybı** (K2, K3) |
| Koleksiyon: üretici/sütun silmesi eşzamanlı yapı değişikliğinde | FAIL — P2 (silme geri geliyor) (K4) |
| Koleksiyon: her kullanıcı farklı koleksiyona yazar (C2), aynı alan çekişmesi (C3), silme×düzenleme (C4), çökme (F1), soğuk açılış (Z) | PASS (K1 kaynaklı birikimli denetimler hariç) |
| Fiyat Masası: 10 talep 10 cihaza yayılır, liste/ekran güncellenir, UI'dan eşzamanlı fiyat+onay, Koleksiyon'a yansıma, soğuk açılış | **PASS** (UI hattı) |
| Fiyat Masası: aynı satıra ~5–7 sn içinde iki cihazdan yazım | **FAIL — P0 fiyat geri gidiyor** (F-B1) |
| Fiyat Masası: model başına tek onay, damga yarışı, bozuk hub dosyası, ekip yayılımı | FAIL — P1 (F-B2…F-B5) |
| Yetki: gizli talep görünmez/yazılamaz; yetkisi düşürülenin çevrimiçi yazımı 403 | PASS |

## Düzeltme durumu — Koleksiyon (dal `claude/ecstatic-bohr-v01tjf`, 2026-12-06)

Aynı E2E sürücüsü düzeltilmiş kodla yeniden koşuldu (`--phases C1,C2,C3,C4,Z`, 10 cihaz):
son koşu **144 PASS / 0 FAIL** (önceki: C1'de 9 kayıp + 4 çift model, 5–7 kayıp tohum notu;
ara koşuda 143/1 — aşağıdaki K5 notu).

| # | Durum | Not |
|---|---|---|
| K1 | Düzeltildi | Kalıcı `recordId`; sunucu başka kaydın satırına yazımı `row-identity` ile reddeder, taşınan kimliği bildirir; sunucu rekey'i tekil grup/varyantı düşürür. Çoklu görünüm de aynı kuralla. |
| K2/K3 | Düzeltildi | Paylaşılan sayfada satır çakışması alan bazında birleşir; aynı alanda kaybeden değer Senkron çakışmalarına yazılır. **Ek kök neden** (bu turda bulundu): yeniden temel alma (rebase) yerel tabloyu sunucu isteğinden ÖNCE kopyalıyordu; istek sürerken yazılan model kodu/not eziliyordu (main'de de var). |
| K4 | Düzeltildi | Öğe bazında üç yönlü birleşim; bir tarafta silinip diğerinde düzenlenen öğede düzenleme kalır. |
| K5 | Kısmen (P3, tasarım gereği) | Ertelenen uzak değişiklik, klavyeyle tamamlanan kayıttan ve düzenleyiciyi kaldıran yeniden temel almadan sonra olay tabanlı sürdürülür (mevcut "odaklı düzenleyicide zamanlayıcı yok" sözleşmesi korunur). Kalan tek FAIL: kullanıcının imleci hücre düzenleyicisinde açıkken güncelleme bilinçli olarak bekletiliyor; odaktan çıkınca 2 sn içinde geldi. |
| K6 | Düzeltildi | Çözüm sonucu gerçek durumu kaydeder; "Benimkini koru" hiçbir şey yazmaz. |
| Yeni | Düzeltildi | Açılış yazım kurtarması worker thread'de de çalışıp ana iş parçacığının süren yazımını tamamlıyordu → `/api/user-preferences` 503. Artık yalnız ana iş parçacığında. |

## Düzeltme durumu — Fiyat Masası (dal `claude/e2e10-pricing-sync` → `claude/ecstatic-bohr-v01tjf`, 2026-12-06)

10 cihaz sürücüsü (`pricing-10-devices.cjs`, tohum 20261210, targeted+faults+auth) düzeltilmiş kodla:
S2–S7, F1 (SIGKILL, 0 kayıp), F2, F3/F3b (otomatik onarım 10/10), A1, A2, A4 PASS; A3 bilgi; Z PASS
(`_info.duplicateCells` bilinçli korunan ikiz hücre).

| # | Durum | Not |
|---|---|---|
| F-B1 | Düzeltildi | Cihazlar arası birleşim satır olaylarının ardışık uygulanmasıyla türetiliyor; bayat kopya daha yeni fiyatı ezmiyor. |
| F-B2 | Düzeltildi | Model başına tek onay türetilmiş (`qez-`) olaylarla cihazlar arası korunuyor. |
| F-B3 | Düzeltildi | Damga kira altında alınır; `pricing-replica-stamp-race.cjs` repro'su geçiyor. |
| F-B4 | Düzeltildi | Bozuk sahip dosyası kira altında karantinaya alınıp yerel kopyadan onarılıyor. |
| F-B5 | Düzeltildi | Ekip hub'da (`BUYER_LOG_SYNC/quotations/team.json`, CAS); ilk karşılaşmada üye birleşimi, bozuk dosya karantinası, asenkron damgalı yoklama. |
| F-B6 | Düzeltildi | Birleştirmenin seçimi defterde `merge` olayıyla durur; kaynağa geç gelen olay hedefe iletilir. |
| F-B7 | Ürün kararı (açık) | İkinci model incelemesinde reddetme yaklaşımı veri silme riski taşıdığı için geri alındı; davranış main ile aynı (yayımlanır, kayıp yok). |
| F-B8 | Ürün kararı (açık) | Emme yaklaşımı alternatif fiyatları düşürdüğü için geri alındı; durumlu satır hiç düşmez, ikiz hücre görünür kalır. |
| Yeni (P0) | Düzeltildi | Hub modunda kabul edilmiş (HTTP 200) fiyat, süreç journal yazılmadan ölürse kayboluyordu (main'de de var). İlk okumada legacy dosya deltadan yeniyse legacy kazanır ve deltaya yansıtılır. |

Açık ürün kararı: onaylayanın görmediği daha yeni fiyat onaylı kalır (`tests/quotation-hub-sync-v20261206.test.js`).
[Muhtemel] Aynı “legacy eşzamanlı + delta ateşle-unut” penceresi Koleksiyon'un seyrek eşzamanlı
`saveWorkspace` yollarında (ortak sayfa kurulumu, taşıma, görsel temizliği, kullanıcı geri yüklemesi)
ve diğer delta destekli belgelerde olabilir; Koleksiyon hücre kaydı yolu journal'ı bekler [Doğrulandı].
Ayrı iş olarak önerilir.

## Bulgular — Koleksiyon

### K1 · P0 — Farklı cihazlarda eşzamanlı eklenen yeni satırlar birbirine karışıyor / kayboluyor [Doğrulandı]

- **Belirti (run10b, owner0):** 10 kullanıcı × 2 yeni model eklendi; tümü HTTP 200 aldı.
  Son durumda 10 cihazda aynı (yakınsıyor) ama **9 model yok**
  (`C1-U1-A, C1-U2-A, C1-U2-B, C1-U3-A, C1-U4-A, C1-U5-A, C1-U6-A, C1-U7-A, C1-U9-A`),
  **4 model çift** (`C1-U0-B, C1-U3-B, C1-U7-B, C1-U9-B`), `C1-U0-A` satırı U1'in notunu taşıyor.
  run10a'da 12 kayıp + çift; 3 cihazlı denemelerde de üretildi.
- **Kök neden zinciri:**
  1. Her istemci yeni satıra yerel `nextId`'den id verir → 10 cihazda aynı id (1000, 1001).
  2. Yeni satırın `_rev`'i sayfa revizyonu+1 → farklı cihazlarda aynı `(id,_rev)`
     (`server/lib/collection-workspaces.js:751`); satır CAS (`:772`) bayat kopyayla geçer ve
     başka kullanıcının modelinin üzerine yazar.
  3. Replikasyon birleşiminde id çakışması yeniden anahtarlanırken (`server/lib/collection-replication.js:476`
     `rows.push({ ...l, id: nextId++, ... })`) **`modelGroupId` (`mg_single_<hash(1000)>`) ve
     `variantId` korunuyor** → iki kullanıcının farklı modeli aynı model grubunun ana/varyantı oluyor;
     model adı düzenlemesi gruba yayılıyor → model kaybı/çiftlenme. İstemcideki eşdeğer
     `kolRekeyLocalRow` bu alanları düşürüyor; sunucu düşürmüyor.
  4. Yeniden anahtarlama istemciye bildirilmiyor; istemci eski id ile yazmaya devam ediyor.
- **Saf fonksiyon reprosu:** `mergeCollectionWorkspaces` iki tarafta id 1000 yeni satır →
  `[[1000,"U1","mg_single_h1000","variant_h1000"],[1001,"U0","mg_single_h1000","variant_h1000"]]`, `conflicts: 0`.
- **Neden mevcut testler kaçırdı:** HTTP yük testleri (`collection-10-devices.cjs` dahil) yeni satırda
  `modelGroupId` üretmiyor ve gerçek istemcinin id/`_rev` tahsisini taklit etmiyor; çakışan
  3 ekleme "3 satır korundu" diye PASS. Hata yalnız gerçek istemci verisiyle görünüyor.
- **Önerilen düzeltme:** istemcide değişmez satır kimliği (`recordId` UUID) + sunucuda `recordId`
  uyuşmazlığında `row-identity` çakışması (sessiz üzerine yazma yerine); sunucu rekey'inde
  `mg_single_*`/`variantId` düşürülmeli (istemci `kolRekeyLocalRow` ile aynı kural); yeni satır
  `_rev`'i cihaz-benzersiz olmalı (savunma). RED test: iki cihaz aynı yeni id + `mg_single_` ile ekler
  → iki ayrı model, ayrı grup, çakışma 0, kayıp 0.

### K2 · P1 — Paylaşılan koleksiyonda 409 sonrası mevcut satır düzenlemeleri sessizce düşüyor [Doğrulandı (U3) / Muhtemel (U0)]

- İstek günlüğü: U3'ün `SYNTHETIC-004.not` düzenlemesi bir kez gönderildi, 409 sonrası sonraki
  isteklerde yok, çakışma kaydı yok → değer `initial` kaldı. run10b'de 5 tohum satırı düzenlemesi
  kayıp (`SYNTHETIC-001/004/007/008/009`).
- Kod: `public/app-main.js` `kolReportConflicts` — yalnız kendi çalışma alanında rebase
  (`kolMergeLocalRowDelta`); paylaşılan çalışma alanında `row-exists` dışı çakışmada yerel delta
  korunmuyor.

### K3 · P1 — İstemciler "N satır siz düzenlerken değişti ve kaydedilemedi" durumunda takılı kalıyor [Doğrulandı]

- run10b C1 sonunda 10 istemcinin 6'sı kalıcı kirli taslakla kaldı (`dirty:true`), run10a'da 8/10.
  Uyarı tekrarlıyor; kayıt hiç tamamlanmıyor. (Uyarı sıklığının bir kısmı sürücünün 1,5 sn'lik
  yerleşme döngüsünden kaynaklı.)

### K4 · P2 (P1 sınırında) — Eşzamanlı yapı değişikliğinde üretici/sütun silmesi geri geliyor [Doğrulandı — Koleksiyon hattı]

- `collection-replication.js:401 mergeKeyedList` iki taraf da tabandan farklıysa union yapıyor;
  silinen öğe diğer taraftan geri ekleniyor (manufacturers, customColumns; statusCatalog [Muhtemel]).
  Önerilen üç yönlü diff ve repro: `REPORT-collection-10.md` (dal `claude/e2e10-collection-sync`).

### K5 · P3 — Uzak değişiklik klavye ile kayıttan sonra bir sonraki focusout/pointerup'a kadar bekliyor [Muhtemel]

- `kolRemoteReloadPendingOwner` yalnız focusout/pointerup/blur ile sürdürülüyor; `addBlankKolRow`
  odaklanan editör canlı yenilemeyi erteliyor. C2'de (veri kaybı olmayan senaryo) canlı güncelleme
  sorunsuz geldi; C1'deki "ekran güncel değil" FAIL'i K1 kaybının sonucu (ekran sunucuyla aynı, `extra:0`).

### K6 · P3 / P2 — Gözlemler (Koleksiyon hattı)

- Sonradan silinen satırın açık çakışmaları bayat kalıyor; "Benim değerim" seçilirse yazmadan
  kapanabilir [Muhtemel] (`server/server.js:3869-3880`).
- Bozuk hub başı kendiliğinden onarılmıyor; hata görünür, elle geri yüklemede kayıpsız yakınsıyor
  (bilinçli sözleşme, `tests/collection-sync-multi-device-v20261125.test.js:338`).

## Bulgular — Fiyat Masası (ayrıntı ve önerilen kod: dal `claude/e2e10-pricing-sync`)

| # | Sınıf | Bulgu | Kod | Kanıt |
|---|---|---|---|---|
| F-B1 | **P0** | Bayat kopyadaki onay/onay kaldırma/model silme, başka cihazda daha sonra kabul edilmiş fiyatı sessizce eziyor (fiyat eskiye/boşa dönüyor; defter doğru, güncel durum yanlış) | `server/lib/quotation-ledger.js:290-318` `mergeRequestContent` — ikiz satırda kazanan yalnız `updatedAt` ile seçilip `price/approved/dropped/removed` hepsi kopyalanıyor | [Doğrulandı] 3 tohum, `LEDGER_PRICE_MISMATCH` 10/10 cihaz |
| F-B2 | P1 | Model başına tek onay cihazlar arası korunmuyor (iki onaylı üretici; Koleksiyon tek üretici gösteriyor) | `quotations-store.js:635-648` yalnız yerel; birleşim satır bağımsız | [Doğrulandı] |
| F-B3 | P1 | Replikasyon damga yarışı: başka cihazın yayımı "görüldü" sayılıp hiç içe alınmıyor; 30 dk'ya kadar yakınsamama | `quotation-replication.js:150-172` kira bırakıldıktan sonra `stat` | [Doğrulandı] deterministik repro `pricing-replica-stamp-race.cjs` |
| F-B4 | P1 | Hub'da bozuk sahip dosyası o sahibin replikasyonunu süresiz durduruyor | `quotation-replication.js:63-69, :155` | [Doğrulandı] |
| F-B5 | P1 | Moderatörün Fiyat Masası ekibi diğer kurulumlara hiç ulaşmıyor (`LOCAL_ONLY`) | `quotations-store.js:25`, `shared-sync-policy.js:99` | [Doğrulandı] |
| F-B6 | P2 | Birleştirme ile eşzamanlı kaynak-talep fiyatı hedefe taşınmıyor; hedef satır kaynakla aynı id'yi taşıyor | `quotations-store.js:787` | [Doğrulandı] |
| F-B7 | P2 (ürün kararı) | Editörlükten çıkarılanın çevrimdışı yazımı dönünce yayımlanıyor | `quotations-store.js:271, :309` | [Doğrulandı] |
| F-B8 | P2 (ürün kararı) | Aynı model×üretici hücresinde eşzamanlı eklemede iki durumlu satır kalıcı | `quotation-ledger.js:191` | [Doğrulandı] |

Gerçek tarayıcı hattında (P1/P2 fazları) fiyat girişleri farklı satırlara yapıldığından F-B1/B2
tetiklenmedi; 10 talep, 30 fiyat, 10 onay 10 cihazda yakınsadı ve Koleksiyon'a yansıdı (PASS).
#1310 (yanıtı kaybolan PUT + retry) sunucu tarafında regresyon yok (PASS).

## Önerilen düzeltme sırası

1. **K1** (Koleksiyon kimlik/rekey) ve **F-B1+F-B2** (aynı fonksiyon) — P0; §3.1 gereği ayrı PR'lar,
   RED test önce, ikinci model incelemesi eşiğinde.
2. **F-B3** — tek satırlık taşıma + repro'nun `tests/`'e alınması.
3. **K2/K3** — paylaşılan çalışma alanında yerel delta rebase'i.
4. **F-B4, F-B5, K4** → **F-B6…F-B8, K5, K6** (bir kısmı ürün kararı).

Performans kademesi: bu çalışma için N/A (yalnız test sürücüsü). Düzeltmeler sync yolunu
değiştireceğinden L2 gerektirir.

## Yeniden üretim

```bash
cd resources/app
node scripts/sync-e2e/e2e10-ui.cjs <yeni-boş-kök> --devices 10 --port 7440   # ≈11 dk, rapor: <kök>/e2e10-report.json
```

Ham kanıt bu oturumun geçici alanındaydı (commit edilmedi); komutla yeniden üretilir.
