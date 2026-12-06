# Akış K — durum (2026-12-06)
- [x] Bulgu yeniden doğrulandı: vitrin + şerit `<img src=orijinal>`; collectionPreview/collectionSummary REGISTRY'de yok → hiçbir sayfaya yerleşemez (`ovHomeOff`, kutu 0×0) ama taban 6 tam boy görsel (2,3 MB) indiriyor.
- [x] Kod: iki dosyada yer tutucu + data-src + `BLImageRuntime.observe` (yeni mekanizma yok). RED→GREEN: tests/overview-showcase-thumbnail-pipeline-v20261206.test.js; `npm test -- overview model-image` PASS (60 dosya).
- [ ] Ölçüm A/B (taban e6b16c5 ↔ aday), görsel kalite karşılaştırması, rapor.
