# Akış G — açılışta erken CP tıklaması · DURUM

Dal: `claude/perf-e2e-g-early-cp` (taban: `claude/perf-e2e-a-boot` feb1b05). Güncelleme: 2026-12-06, adım 4 (aday b4f0a2c).

**Kök neden [Doğrulandı — sunucu havuz izi]:** erken tıklamada ilk çizim eski yoldan; registry havuzda harita işinin
(`backlog-export`, 3,98 sn) arkasında 2,5 sn bekleyip 1,28 sn çalışıyor, `cp-shared-edit` (35 ms) 3,77 sn bekliyor.
- H1 (öncelik/sıra) çürütüldü: tıklama anında kuyrukta iş yok; harita işi tıklamadan ~80 ms önce başlamış. Uygulanmadı.
- H3 doğrulandı: registry + cp-shared-edit istemcide zaten paralel. Değişiklik yok.
- H2 uygulandı: "erken pencere" (tam satırlar yokken pencereli sorgu eski yüklemeyle paralel; eski yol değişmedi).

**L2 seri 1 (aday 15cf313; 3 çift; main 3ac00bc ↔ taban A ↔ aday):** early-cp ilk satır 6097 → 966 ms (2254/966/963),
mid-cp 3918 → 2636 ms (2636/2839/878); eşdeğerlik hash'leri üç değişkende aynı; settled istek/bayt/heap aynı;
sunucu tepe RSS main 2875 / taban 2802 / aday 2841 MiB.
Kötüleşen (seri 1): early'de harita bitişi +79…+1211 ms, hazırlık bitişi +0,4 sn, ana iş parçacığı +1,1 sn, +1,2–2,4 MB.
Neden: aday yoldayken 3–5 yinelenen pencere sorgusu (her biri ~0,6 MB) + erken pencere için ayrı sayaç işi.

**Düzeltme (b4f0a2c):** yoldaki sorgu yinelenmez; erken pencere sayaç istemez. Tek koşu: sorgu 5 → 2, +0,6 MB.

**Kapsam korumaları (testli):** hesaplanmış sütunlar kapalıysa ve açılış ekranı CP ise erken pencere yok; görsel kaydı
çizimden önce (kayıt yoksa çizilmez); tam satırlar gelince pencere anında tam satırlara bağlanır (düzenlenebilirlik
eski yolla aynı an) ve PLM ayrıntı eşitlemesi korunur.

**Testler:** `npm test -- read-model-cp cp-startup cp-computed image-registry cp-plm startup` → 51 dosya PASS; i18n bekçisi PASS.

**Kalan:** L2 seri 2 (son aday) koşuyor → README + ham JSON + final rapor.
