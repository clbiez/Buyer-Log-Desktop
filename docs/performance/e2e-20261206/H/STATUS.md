# Akış H — durum
- [x] Yarış doğrulandı (source): `readModelBacklogPartials` yoldaki isteği paylaşmıyordu.
- [x] RED → GREEN: `tests/read-model-global-flow-client.test.js` (2 yeni test). Düzeltme: `public/overview-global-flow.js`.
- [x] registry-parallel.patch uygulandı ve commit edildi (settled 5 çift: çift indirme 0/5, bayt = Main, CP yükleme −627 ms, hash eşit). Kanıt: ab-settled.json
- [~] 3 çift settled + early-cp + mid-cp koşuyor → ab-intents.json
- [ ] README.md sonuç raporu + koordinatöre gönderim
