# Akış G — açılışta erken CP tıklaması · DURUM

Dal: `claude/perf-e2e-g-early-cp` (taban: `claude/perf-e2e-a-boot` feb1b05). Güncelleme: 2026-12-06, **tamamlandı** (aday kodu b4f0a2c).
Ayrıntı ve ham veriler: `README.md`, `l2-series2.json` (kabul serisi), `l2-mid-extra.json`, `l2-series1.json` (ara aday).

**Ölçülen:** kök neden sunucu havuz iziyle doğrulandı (registry, harita işinin arkasında 2,5 sn bekleyip 1,3 sn çalışıyor).
H1 (öncelik/sıra) çürütüldü, H3 zaten paralel, H2 "erken pencere" olarak uygulandı.

**Sonuç (son aday, Main ↔ aday medyan):** early-cp ilk satır 6779 → 1326 ms (3/3) · mid-cp 3920 → 743 ms (3/3) ve ek seride
3942 → 1829 ms (4/4) · öncelikler 4,3–6,7 sn erken · settled koruma ölçütleri aynı · sunucu tepe RSS Main'e göre artmadı ·
eşdeğerlik hash'leri üç değişkende, tüm örneklerde aynı.

**Kötüleşen (tekrarlanabilir):** mid-cp pencere içi ana iş parçacığı toplamı +0,6 sn (7/7 çift) · early/mid'de aktarım +0,6 MB.
**Görünür fark:** geçişte ≈3–5 sn salt-okunur (🔒) satırlar.

**Ek iş (koordinatör):** erken pencere satırlarında kilit ipucu artık yükleme metni (TR/EN); yetkisiz satır metni aynı. Filtreli testler PASS; L2 yeniden koşulmadı (yalnız metin).

**Karar:** kendi yetkimle PASS yok → ürün sahibi / koordinatör kararı (README §6; önerim kabul).

**Kalan:** yok. PR açılmadı, merge/TEST/STABLE yok, `next.json`/sürüm/rev damgasına dokunulmadı, tam `npm test` koşulmadı.
