# Akış G — açılışta erken CP tıklaması · DURUM

Dal: `claude/perf-e2e-g-early-cp` (taban: `claude/perf-e2e-a-boot` feb1b05). Güncelleme: 2026-12-06, adım 1.

**Ölçülen (teşhis, tek koşu; sunucu havuz izi geçici ve commit edilmedi):**
- Kök neden [Doğrulandı]: erken tıklamada ilk çizim eski yoldan; registry havuzda harita işinin (`backlog-export`, 3,98 sn)
  arkasında 2,5 sn bekleyip 1,28 sn çalışıyor, `cp-shared-edit` (35 ms iş) 3,77 sn bekliyor (sahip başına sıralı kuyruk).
- H1 (öncelik/sıra) [Çürütüldü]: tıklama anında kuyrukta bekleyen iş yok; harita işi tıklamadan ~80 ms önce başlamış ve
  çalışıyor. Sıra değişimi kazanç vermez; kesme = işçi emekliliği (kayıpsız değil). Eşzamanlılık artışı yasak → uygulanmadı.
- H3 [Doğrulandı]: registry ve cp-shared-edit istemcide zaten paralel (`Promise.allSettled`).
- H2 [Doğrulandı, uygulandı]: sunucu oturum açılışında CP hesaplanmış sütunlarını zaten ısıtıyor (ön ısıtma, ~3,4 sn);
  kapı kaldırma deneyi: early-cp 5,7–6,6 → 2,1 sn, mid-cp 3,6–4,8 → 2,8 sn.

**Uygulanan aday (commit edildi, L2 bekliyor):** "erken pencere" — tam satırlar yokken pencereli sorgu eski yüklemeyle
paralel; yanıt önce gelirse pencereden çizilir. Eski yol hiç değişmedi (soğuk hesap beklenmez). Görsel kaydı pencere
satırlarıyla sınırlı olarak yanıtla gelir ve çizimden ÖNCE uygulanır (kayıt yoksa çizilmez).

**Testler:** `npm test -- read-model-cp cp-startup cp-computed image-registry` → 17 dosya PASS (yeni: read-model-cp-early-window).

**Kalan:** L2 (3 dönüşümlü çift: early-cp, mid-cp, settled; main 3ac00bc ↔ taban A ↔ aday), eşdeğerlik hash'leri,
sunucu RSS, Genel Bakış/harita koruma ölçütleri, README + final rapor.
