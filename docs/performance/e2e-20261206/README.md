# Uçtan uca hızlandırma çalışması — 2026-12-06 (ortak oturum kuralları)

BAĞLAM
Buyer Log Desktop "uçtan uca hızlandırma" çalışmasının (2026-12-06) paralel oturumlarından birisin. Ürün sahibinin hedefi: sayfa geçişleri, tablo açılışları, yenileme, görseller ve filtreleme hızlansın; hedef KAYIPSIZ kazanç; bir şeyden kazanırken başka şeyden kaybediliyorsa denge sayıyla gösterilsin. Koordinatör oturum main 73eec43 üzerinde 30k sentetik veriyle temel ölçümü ve CPU profilini aldı ve işi dosya sahipliğine göre 7 akışa böldü: A açılış · B tablo çizimi · C1 CP/Siparişler sorgu sunucusu · C2 modül açılış modelleri · D LFL/Fiyat analizi · E veri yenileme · F görseller. Senin akışın en altta.

BAŞLANGIÇ
- Bu dal = main 73eec43 + ölçüm aracı (commit 3ac00bc). Önce kök CLAUDE.md'yi oku; o sözleşme bağlayıcıdır (özellikle §3, §3.2, §4.0, §4.1).
- Kurulum: `cd resources/app && npm ci`. Playwright + Chromium hazır (`require('playwright')`; yeniden kurma).
- Ölçüm aracı: `node scripts/benchmark-e2e-baseline.js --app-root <kök>/resources/app --rows 30000 --out <json>` (açılış, modül geçişleri, arama, kaydırma, yenileme; ~6 dk) ve `node scripts/benchmark-e2e-profile.js ...` (senaryo bazlı CPU profili). Taban sonuçlar: docs/performance/e2e-20261206/{baseline,profile}-main-73eec43-30k.json. Kendi senaryon için yeni betik ekleyebilirsin; mevcut iki betiğin ölçüt tanımını değiştirme.
- Main referansı: `git worktree add ../bl-main 3ac00bc && (cd ../bl-main/resources/app && npm ci)`.
- Ortam Linux bulut konteyneri (4 vCPU, headless Chromium). Windows/Electron ölçülmüyor; bu sınırı raporda belirt. Aşağıdaki taban sayıları TEK koşudur; kendi L2 serini kendin al.

BAĞLAYICI KURALLAR
1. Kayıpsız kazanç: görünen çıktı, hesap sonucu, sıralama, yetki/IAM, senkron ve veri bütünlüğü birebir aynı kalır; bunu hash/eşdeğerlik testiyle kanıtla. Bir metrik iyileşirken başka bir metrik kötüleşiyorsa (ilk açılış↔tekrar açılış, süre↔bellek, tepki↔toplam süre, istek sayısı) o değişikliği UYGULAMA; ölçülmüş denge tablosuyla "ürün sahibi kararı gerekir" diye raporla.
2. Önce ölç, sonra değiştir. Aşağıdaki hipotezler kanıt değildir; kaynak ve ölçümle doğrula. Kabul L2: aynı makinede en az 3 dönüşümlü Main/aday çifti, medyan + tüm ham örnekler. Kazanç gürültüyü aşmıyorsa adayı geri al ve SKIPPED raporla. Önceki performans programında adayların çoğu bu kapıda elendi (docs/performance/2026-11-08-program-final-report.md); orada elenmiş adayı yeni kanıt olmadan yeniden deneme.
3. Bellek: sahada kaynak ~569 MiB, makine 16 GB; 8.0.29–8.0.35 arasında sunucu OOM çökme döngüsü yaşandı. Bayt sınırı olmayan cache, yeni worker/havuz/timer/polling/spekülatif prefetch ekleme. Sunucu veya büyük istemci veri yapısı değişiyorsa tepe heap/RSS'i de ölç.
4. Dosya sahipliği: yalnız sana atanan dosya/bölgelere dokun. Başka akışın alanında değişiklik gerekiyorsa yapma, raporla. app-main.js birkaç akış tarafından farklı bölgelerde düzenleniyor: yalnız kendi fonksiyonlarını değiştir; yeniden biçimlendirme, taşıma, görev dışı temizlik yok.
5. Test: mümkünse önce başarısız test (RED) → GREEN; yalnız filtreli `npm test -- <filtre>`. Tam `npm test` KOŞMA (entegrasyonda koordinatör bir kez koşacak). Test/eşik gevşetme yok. Görünen metin eklersen TR+EN.
6. Dokunma: public/release-notes/next.json, sürüm dosyaları, index.html `rev=` damgaları. Kullanıcıya görünen fark varsa TR+EN sürüm notu metnini raporda ver.
7. GitHub: yalnız kendi dalına commit + push. PR açma, merge etme, TEST/STABLE veya tam regresyon workflow'u tetikleme.
8. Kanıt: docs/performance/e2e-20261206/<akış-kodu>/ altında kısa sonuç dosyası (komutlar, ham örnekler, medyanlar, eşdeğerlik hash'leri). Gerçek iş verisi/credential yok.
9. Bitiş: CLAUDE.md §5 biçiminde kısa rapor + "Dengeler" (kazanç/kayıp tablosu) + "Atlanan adaylar ve nedeni" + "Doğrulanmamış". Aynı raporu `send_message` aracın varsa koordinatör oturuma gönder: session_01HKcjmkngofmaB2edHzUyNb. Soru sormak için durma; kapsam içi kararları kanıtla ver, ürün kararı gerektirenleri rapora yaz.

