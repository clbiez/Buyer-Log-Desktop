# Akış H — Genel Bakış harita modeli çift indirme yarışı + registry paralel yaması

Dal `claude/perf-e2e-h-map-race` (taban `claude/perf-e2e-a-boot`). Ortam: Linux bulut konteyneri, 4 vCPU, headless Chromium, 30k sentetik veri (seed 7). Windows/Electron ölçülmedi.

## 1 · Kök neden
- **[Doğrulandı · source + RED testi]** `public/overview-global-flow.js → readModelBacklogPartials`: `state.readModelBase` ancak yanıt geldikten sonra yazılıyordu. İlk istek yoldayken `bl:cp-priority-index-changed` → `scheduleRefresh(250)` → yeni `refresh` çağrısı `base=null` gördüğü için ETag'siz ikinci TAM istek atıyordu (1,9 MB). İlk yanıt `refreshSeq` uyuşmazlığıyla zaten atılıyordu.
- **Düzeltme:** aynı sorgu anahtarının (`JSON.stringify(query)`) yoldaki isteği `state.readModelPending` üzerinden beklenir; yanıt gelince karar olağan yoldan verilir. Öncelik değiştiyse Main'in yarışsız yolundaki gibi **ETag'li koşullu istek** gider (aynı veride 304). Elle yenileme (`force`) ve farklı sorgu paylaşmaz → bayat model riski yok. Yeni cache/timer/worker yok.
- **C2 uyumu [Doğrulandı · source okuma]:** C2 dalındaki `global-flow-routes.js` ETag'i içerik özetine (sha256) çeviriyor, If-None-Match eşleşirse 304. İstemci yalnız `If-None-Match`/304 sözleşmesine dayanır; iki sunucuyla da uyumlu (C2 ile canlı koşulmadı).

## 2 · Komutlar
```
node scripts/benchmark-e2e-boot.js --variants main=../../../bl-main/resources/app,cand=. --rows 30000 --pairs 5 --scenarios settled --min-gap 65000 --out h-settled.json
node scripts/benchmark-e2e-boot.js --variants main=...,cand=. --rows 30000 --pairs 3 --scenarios settled,early-cp,mid-cp --min-gap 65000 --out h-intents.json
```
Main = `3ac00bc` (worktree). Aday = bu dal (A CPU değişiklikleri + harita düzeltmesi + registry yaması). Kanıt: `ab-settled.json`, `ab-intents.json` (ham örnekler + hash'ler).

## 3 · Sonuç — settled 5 çift (`ab-settled.json`)
| Ölçüt | Main | Aday | Ham (main ‖ aday) |
|---|---:|---:|---|
| Harita modeli çift indirme | 0/5 | **0/5** | gövde sayısı hep 1 |
| Aktarılan bayt (KB) | 23300 | 23301 | 23278/23299/23300/23300/23301 ‖ 23279/23300/23301/23301/23302 |
| İstek sayısı | 310 | 310 | hepsi 310 |
| CP arka plan yüklemesi (ms) | 2563 | **1936** | 2357/2300/2563/3058/3542 ‖ 1679/1486/1936/2325/2176 (5/5 düşük) |
| Siparişler yüklemesi (ms) | 1269 | 1084 | 1120/1289/1144/1269/1321 ‖ 1025/993/1134/1084/1428 |
| Arka plan hazırlığı bitişi (ms) | 14168 | 13254 | 14168/13650/13696/14900/15041 ‖ 13237/12474/13254/13858/14555 |
| Uzun görev toplamı (ms) | 3590 | 3604 | 3590/3267/3552/4213/4504 ‖ 3505/3247/3604/4000/4790 |
| En uzun görev (ms) | 563 | 561 | 491/601/502/563/617 ‖ 571/475/561/542/630 |
| Uzun görev adedi | 19 | 19 | 19/15/17/20/20 ‖ 19/19/17/19/21 |
| Tepe heap (MiB) | 334 | 317 | 355/295/334/313/347 ‖ 317/287/295/320/322 |
| GC sonrası / tam yüklü heap | 242 / 269 | 242 / 269 | eşit |
| Perde kalkışı (ms) | 1268 | 1222 | 1752/1268/1122/1208/1339 ‖ 1474/1159/1222/1211/1339 |

## 4 · Sonuç — 3 çift settled + early-cp + mid-cp (`ab-intents.json`)
| Ölçüt | Main | Aday | Ham (main ‖ aday) |
|---|---:|---:|---|
| Çift indirme (9 örnek/değişken) | 0/9 | **0/9** | gövde sayısı hep 1 |
| settled bayt (KB) | 23300 | 23301 | 23278/23300/23302 ‖ 23279/23301/23303 |
| settled CP yüklemesi (ms) | 2893 | 2242 | 2893/2697/2929 ‖ 2242/2068/2768 |
| early-cp niyet → satır (ms) | 6270 | 6118 | 6008/6270/6485 ‖ 5572/6613/6118 |
| early-cp bayt / istek | 23949 / 324 | 23949 / 323 | |
| **mid-cp niyet → satır (ms)** | 4215 | **3406** (−809) | 3245/4215/4600 ‖ 3039/3569/3406 |
| mid-cp en uzun görev (ms) | 1519 | 1000 | 1012/1519/1573 ‖ 1000/1104/997 |
| mid-cp bayt / istek | 23948 / 321 | 23951 / 322 | |

Toplam: aday 0/14, Main 0/14 çift indirme (A ölçümünde yama + yarış: 4/7). Eşdeğerlik hash'leri (cpRows, ordersRows, anahtar sırası, imagemap, overrides, priorityLookup, filtre HTML, CP/Siparişler görünümü) tüm örneklerde Main ile aynı; hata 0.

## 5 · Kötüleşen satırlar (medyan)
| Ölçüt | Main → Aday | Değerlendirme |
|---|---|---|
| settled perde kalkışı (2. seri) | 1411 → 1544 | 1. seride tersi (1268 → 1222); örnekler örtüşüyor → gürültü |
| settled Koleksiyon niyeti (2. seri) | 150 → 186 | 1. seri 143 → 152; ≤36 ms, örnekler örtüşüyor; değişiklik Koleksiyon yoluna dokunmuyor |
| early-cp CP yüklemesi | 2730 → 2791 | örnekler 2144–3274 ‖ 2572–3120 örtüşük → gürültü |
| settled jsonParseMs (1. seri) | 1234 → 1350 | A tabanından gelir (bu dalın diff'i JSON ayrıştırmaya dokunmuyor); [Muhtemel] gürültü/A |
| settled öncelik dizini (1. seri) | 136 → 160 | A raporunda da ≈0; gürültü |
| uzun görev toplamı (1. seri) | 3590 → 3604 | +14 ms, gürültü |
| mid-cp istek / bayt | 321 → 322 / +3 KB | Main örneklerinde de 321/322 oynuyor; tek küçük istek |
Tekrarlanabilir gerileme görülmedi.

## 6 · Doğrulanmamış
- Bu koşularda yarış **Main'de de tetiklenmedi** (0/14; A'nın serisinde 2/19). Bu yüzden düzeltmenin yarış anındaki 304 yolu çalışma zamanında gözlenmedi; davranış birim testle kanıtlı ([Doğrulandı · test], [Muhtemel · runtime]). "Yama + düzeltme" adayında 0/14, A'nın "yama, düzeltmesiz" adayında 4/7 (Fisher p≈0,006; farklı günlerin serileri olduğundan [Muhtemel]).
- C2 sunucusu (içerik ETag'i) ile birlikte canlı koşulmadı; uyum source okumasına dayanır.
- Windows/Electron ölçülmedi.

## 7 · Testler (filtreli)
`npm test -- read-model-global-flow overview-global-flow global-flow` → 87 test, 86 geçti, 1 atlandı (mevcut). `npm test -- cp-startup-image-registry persistent-page-navigation startup-row-pass-equivalence read-model-global-flow` → 41 test, 40 geçti, 1 atlandı. Yeni RED testi düzeltmeden önce `2 !== 1` ile başarısızdı. Tam `npm test` koşulmadı (kural).

## 8 · Sürüm notu metni (koordinatör next.json'a ekler)
- type `improvement`, modül Genel Bakış / CP:
  - TR: "Açılış hızlandı: CP görselleri verilerle eş zamanlı hazırlanıyor ve Genel Bakış haritası verisi açılışta iki kez indirilmiyor."
  - EN: "Faster startup: CP images are prepared alongside the data, and the Overview map data is no longer downloaded twice at startup."
