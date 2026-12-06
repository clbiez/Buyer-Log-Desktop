# I · Backlog ilk açılış — durum (canlı)

Dal: `claude/perf-e2e-i-backlog-open` (taban `claude/perf-e2e-c2-module-models`). Ortam: Linux konteyner, 4 vCPU, Node 22.

## Ölçülen (süreç içi, gerçek işçi girdisi yakalanarak; `scripts/benchmark-backlog-open-inprocess.js`)

Main (3ac00bc) `backlog-v3-items`, yeni süreç, 3 koşu: build 3768 / 4034 / 3905 ms
(prepareQuery 537–717 · şablon satırları 1850–1959 · v3 kayıt kurulumu 1016–1396 · kapsam 121–184).
CPU profili: şablon satırlarında `BLDateDimension.bucketKey` (ay/hafta kovası) satır başına 5 çağrı = ~190 bin çağrı,
kapsayıcı ~670 ms + ürettiği çöp (GC toplam ~600 ms).

## Kabul adayları

- **A · takvim kovası gün başına bir kez** (`parse.js backlogDateBucketReader`): şablon satırları 1850–1959 → 747–1048 ms;
  build 2376 / 2988 / 2659 ms. Sabit saatle (`--fixed-now`) v3-items ve delivery-items çıktı SHA-256'sı Main ile aynı.
  RED→GREEN: `tests/backlog-open-work-v20261206.test.js` (Main'de 300 çağrı, adayda 5).

## Kalan

- Sıradaki profil: v3 kayıt kurulumu, buildDelivery, operasyon satırları.
- L2 uçtan uca A/B (3 dönüşümlü çift, `benchmark-e2e-c2.js`), RSS, eşdeğerlik hash'leri.
- README.md (kanıt) + koordinatöre final rapor.
