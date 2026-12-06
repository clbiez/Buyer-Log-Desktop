# Akış H — durum
- [x] Yarış doğrulandı (source): `readModelBacklogPartials` yoldaki isteği paylaşmıyordu.
- [x] RED → GREEN: `tests/read-model-global-flow-client.test.js` (2 yeni test). Düzeltme: `public/overview-global-flow.js`.
- [ ] registry-parallel.patch uygula
- [ ] L2 ölçüm (5 settled + 3 early/mid-cp)
- [~] Yama çalışma ağacında uygulandı (henüz commit EDİLMEDİ; ölçüm geçerse alınacak). Filtreli testler GREEN (41/41 + global-flow 87).
- [~] L2 settled 5 çift koşuyor (main=3ac00bc worktree ../bl-main, cand=çalışma ağacı).
