# Tasarım önerileri (demo mock-up)

> **Kanonik değil / Not canonical.** Bu klasör tarihsel tasarım çalışmalarıdır;
> renk, font, tema sayısı ve yön adları (ör. Industry Lite, çelik mavisi, Barlow,
> üç tema) güncel arayüzü tanımlamaz. Arayüzün tek tasarım dili **Manifest**'tir:
> [`DESIGN_SYSTEM.md`](../../DESIGN_SYSTEM.md) ve `resources/app/public/ui-tokens.css`.
> Buradaki bir öneriyi uygularken yalnız fikri al; görünümü Manifest tokenlarıyla kur.
> / These are historical design studies; their colours, fonts, theme count and
> direction names do not describe the current UI. The only UI design language is
> Manifest (`DESIGN_SYSTEM.md`, `ui-tokens.css`).

Tarayıcıda doğrudan açılan, bağımsız HTML demo dosyaları. Tüm sipariş, üretici ve
sevkiyat bilgileri deterministik **demo veridir**; uygulama koduna bağlı değildir.

| Dosya | İçerik |
| --- | --- |
| `collapse-animasyon-secenekleri.html` | Data Management bölümlerinin açılma, kapanma ve aralarında geçişi için dört etkileşimli seçenek: **01 Sade kayma**, **02 Kayma + solma**, **03 Kademeli içerik**, **04 Hafif yay**. Uygulama önizlemesi, eşzamanlı yan yana karşılaştırma, tek açık bölüm, normal/yavaş/kapalı hareket, TR/EN, açık/koyu tema ve klavye desteği. Manifest tokenları, fontlar ve ortak Motion+ gömülüdür; tamamen çevrimdışı açılır. Yalnız tasarım çalışmasıdır. / Four interactive expand, collapse and handover options: simple slide, slide + fade, staggered content and gentle spring. Application preview, synchronized comparison, single-open mode, normal/slow/no motion, TR/EN, light/dark themes and keyboard support. Embedded Manifest tokens, fonts and shared Motion+; fully offline design study. |
| `buyer-log-tasarim-onerisi.html` | Kompakt ray, komut paleti (Ctrl K), canlı KPI'lar, akan sipariş şeridi, LCW AI içgörü kartı, yoğun sipariş tablosu ve detay çekmecesi. Üç yön: **A Industry Lite**, **B Gece Vardiyası**, **C Atölye**; yoğunluk ve animasyon anahtarları, numaralı öneri notları. |
| `backlog-rapor-studyosu.html` | Backlog çıktısı mock-up'ı: animasyonlu HTML rapor (operasyon akışı, dünya haritasında sevkiyat, 30 günlük projeksiyon, ürün aşama mozaiği, risk matrisi, plan & gerçekleşen, haftalık akış, kırılım, aksiyonlar, backlog ağacı, veri kalitesi) + PDF (A4, 5 sayfa) ve Excel (Backlog V3, 7 sayfa) önizlemeleri ve "Çıktı oluştur" akışı. |
| `overview-premium-study.html` | Premium Overview: hareketli rota haritası, KPI'lar, aksiyonlar, termin grafiği, ürün vitrini ve ticari bütçe grafikleri. Üç tema, TR/EN, hareket/durdurma ve detay etkileşimleri. Tamamen çevrimdışı, gömülü font/harita, temsili veri. / Premium Overview with animated routes, KPIs, actions, delivery horizon, product showcase and budget charts; three themes, TR/EN and motion controls, fully offline with illustrative data. |
| `overview-premium-review.md` | Mevcut 10 widget'ın incelemesi, revizyon önerileri, yeni widget'lar, hareket sözleşmesi ve uygulama sırası. / Review of all ten widgets, proposed revisions, new widgets, motion specification and implementation sequence. |
| `yenileme-menu-tasarimlari.html` | Yenileme butonundan aşağı açılan CP / ALL / LFL kareleri için üç etkileşimli tasarım: **A İnce dallanma**, **B Dikey omurga**, **C Kademeli akış**. Beş bölüm, TR/EN, açık/koyu tema, klavye, azaltılmış hareket ve temsili işlem durumları. Manifest tokenları, paketli fontlar ve ortak Motion+ gömülüdür; çevrimdışı açılır. / Three interactive concepts for CP / ALL / LFL squares unfolding below Refresh: fine branches, vertical spine and stepped flow. Five sections, TR/EN, light/dark themes, keyboard, reduced motion and simulated progress; embedded Manifest tokens, fonts and shared Motion+ work offline. |
| `yenileme-menu-sunumu.pdf` | Yenileme tasarımlarının beş sayfalık Türkçe sunumu; PNG ve hareketli GIF önizlemeleri `yenileme-menu-gorselleri/` altında. / Five-page Turkish presentation of the refresh concepts; PNG and animated GIF previews in `yenileme-menu-gorselleri/`. |

Notlar
- İlk iki demoda yazı tipleri Google Fonts'tan yüklenir; çevrimdışıyken sistem yazı tipine düşer. Premium Overview fontları gömülüdür. / The first two demos use Google Fonts with an offline fallback; Premium Overview embeds its fonts.
- İlk iki mock-up yalnız Türkçe; uygulamaya taşınırken her metin `L(tr,en)` çiftiyle yazılmalıdır (§4.1). Premium Overview demosu TR/EN destekler. / The first two mock-ups are Turkish-only; the Premium Overview demo supports TR/EN.
- Harita noktaları Natural Earth (world-atlas 50m, kamu malı) verisinden üretilmiştir.
