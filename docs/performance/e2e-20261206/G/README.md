# Akış G — açılışta erken CP tıklaması · sonuç ve kanıt

Dal: `claude/perf-e2e-g-early-cp` · taban: `claude/perf-e2e-a-boot` (feb1b05) · Main referansı: 3ac00bc · 30k sentetik veri (seed 7).
Ortam: Linux bulut konteyneri, 4 vCPU, headless Chromium. **Windows/Electron ölçülmedi.**
Performans kademesi: **L2** (sıcak yol: açılış + CP ilk çizim). Karar: §6.

## 1 · Kök neden

| # | Bulgu | Düzey |
|---|---|---|
| 1 | Erken tıklamada ilk çizim eski tam satır yoluna düşer (`computed-warming`); bu yol projeksiyon (≈1,1 sn) + registry + `cp-shared-edit` yanıtını bekler, ardından ≈0,7 sn ana iş parçacığı işi yapar. | Doğrulandı (zaman çizelgesi) |
| 2 | Registry ve `cp-shared-edit` sunucu hesap havuzunda **aynı sahibin harita işinin** (`backlog-export`, 3,98 sn) arkasında sıradadır (`compute-service.js`: `serializationKey = sahip`). Registry 2,50 sn bekleyip 1,28 sn çalışır; `cp-shared-edit` 35 ms'lik iş için 3,77 sn bekler. | Doğrulandı (geçici havuz izi, commit edilmedi) |
| 3 | Harita isteği perdeden ≈100 ms ÖNCE başlar; tıklama anında havuzda **bekleyen** iş yoktur, harita işi çalışmaktadır. Sıra/öncelik değişimi bu yüzden kazanç vermez. | Doğrulandı |
| 4 | Sunucu, oturum açılışında CP hesaplanmış sütunlarını zaten ısıtır (`prewarm-scheduler`, soğuk 3,4 sn; aynı sunucu sürecinde sonraki açılışlarda anlık). İstemci kapısı (`cpComputed.readyOnce`) ise yalnız tam satırlar yüklenip `/cp/computed` uygulandıktan sonra açılır; yani sunucu sıcakken bile istemci 5–7 sn eski yolu bekler. | Doğrulandı |
| 5 | Genel Bakış modeli (istemcide ≈2,3–3,5 sn) işin kendisi değil (işçide 11 ms), arka plan öncelikli CP ön ısıtmasının arkasında bekleyiştir (tasarım gereği: istek ön ısıtmaya katılır). | Doğrulandı — bu akışta değiştirilmedi |

Hipotezler: **H1 (öncelik/sıra) çürütüldü** (3. satır). **H3 doğrulandı, değişiklik gerekmedi:** registry ve `cp-shared-edit` istemcide zaten paralel (`Promise.allSettled`). **H2 uygulandı** (aşağıda); "computed-warming → eski yol" gerekçesi (ilk çizim soğuk hesabı beklemesin) hâlâ geçerli ve **korundu**.

## 2 · Ne değişti ("erken pencere")

Açılış ekranı hazır olduktan sonra CP'ye **tam satırlar yüklenmeden** girilirse (eski yolun da çizecek satırı yokken):

1. Eski yükleme aynen sürer (projeksiyon → registry + alan yetkisi → tam satırlar). Buna **paralel** tek bir pencereli sorgu atılır.
2. Yanıt tam satırlardan önce gelirse sunucu barındırıcısı sıcaktır: ilk 200 satır pencereden çizilir, öncelikler gerçek değerleriyle gelir ("Hesaplanıyor…" yok).
   Tam satırlar önce gelirse (soğuk/yavaş hesap) **bugünkü davranış aynen** olur; geç yanıt yok sayılır. İlk çizim hiçbir durumda soğuk hesabı beklemez.
3. **Görsel kaydı çizimden önce uygulanır:** sunucu, pencere yanıtına yalnız o pencerenin satırlarıyla sınırlı güncel görsel kaydını ekler
   (`/api/model-images/registry/cp` ile aynı kaynak, aynı alan yetkisi, aynı kapsam kuralı); kayıt okunamazsa istek başarısız olur, kayıtsız yanıtla çizilmez.
   "Önce çiz sonra yamala" **uygulanmadı**.
4. Tam satırlar geldiği an ekrandaki pencere, yeni sorgu beklenmeden tam satır nesnelerine bağlanıp yeniden çizilir (düzenlenebilirlik eski yolla aynı an)
   ve eski yolun o andaki PLM Artwork/Fabric eşitlemesi aynen çalışır.
5. Yan kazanç: aynı görünümün pencere sorgusu yoldayken yinelenen çizim çağrıları artık yeni istek açmaz (önceden her biri ≈0,6 MB gövde + işçi işi).

Kapsam dışı bırakılan durumlar (bugünkü davranış aynen, testle sabit): tam satırlar yüklüyse · sunucu hesaplanmış sütunları kapalıysa (tercih/geri dönüş anahtarı) ·
açılış ekranı CP ise (açılış kapısı kendi ilk çizimini bekler) · görünüm sunucuda değerlendirilemiyorsa (kirli düzenleme, kısmi görünüm vb.).

Dosyalar: `public/app-main.js` (`cpRMEarlyWindow` yeni; `renderCPFromReadModel`, `cpRMPost`, `cpRMDecorate`, 3 `cpRMDecorate` çağrısı),
`server/lib/read-model/cp-computed-routes.js` (`imageRegistry` bayrağı), `server/server.js` (yalnız `loadCpImagemap` bağımlılığı — rota kaydı),
`tests/read-model-cp-early-window.test.js` (yeni, 9 test), `tests/read-model-cp-window-client.test.js` ve `tests/read-model-cp-row-save-client.test.js` (yeni biçime uyarlandı; korunan sözleşme aynı),
`scripts/benchmark-e2e-boot.js` (yalnız ek alanlar; mevcut ölçüt tanımları değişmedi).
Yeni işçi / havuz / önbellek / zamanlayıcı / yoklama **yok**. Eşzamanlılık artışı yok (sorgu, Main'de de ≈5 sn sonra giden aynı sorgudur; yalnız erkene alındı).

## 3 · Ölçüm

```
cd resources/app
node scripts/benchmark-e2e-boot.js --variants main=<bl-main>/resources/app,base=<bl-a>/resources/app,cand=. \
  --rows 30000 --pairs 3 --scenarios early-cp,mid-cp,settled --window 22000 --post-equivalence --out l2.json
node scripts/benchmark-e2e-boot.js --summarize l2.json
```

`main` = 3ac00bc · `base` = akış A ucu feb1b05 (bu dalın tabanı) · `cand` = bu dal. Üç kök aynı süreçte dönüşümlü; her örnek taze tarayıcı; aynı kökün örnekleri arası ≥65 sn.
Ham dosyalar: `l2-series2.json` (son aday, **kabul serisi**), `l2-mid-extra.json` (son aday, yalnız mid-cp, 4 ek çift) — ikisinde aday kökü be7af91 görünür; uygulama kodu b4f0a2c ile aynıdır (aradaki tek commit durum dosyasıdır) —,
`l2-series1.json` (ara aday 15cf313 — yinelenen sorgular ve erken sayaç işi kaldırılmadan önce; karşılaştırma için).

Bu akışın eklediği ölçütler: **düzenlenebilir** = ilk veri satırındaki salt-okunur hücre sayısının son değerine indiği an; **öncelik görünür** = tabloda "Hesaplanıyor…" hücresi kalmadığı ilk an (50 ms yoklama);
**hazırlık bitişi** = `bl:background-warmup-done`; **harita bitişi** = `/api/read-model/global-flow/model` yanıtının bittiği an; **sunucu tepe RSS** = sunucu sürecinin `VmHWM` değeri (işçi iş parçacıkları dahil; süreç ömrü boyunca tek değer).

### 3.1 · Hedef ölçütler — seri 2 (3 dönüşümlü çift, medyan; ham örnekler main ‖ base ‖ cand)

| Senaryo · ölçüt (ms) | Main | Taban A | Aday | Ham örnekler | Karar |
|---|---:|---:|---:|---|---|
| early-cp · niyet → ilk satır | 6779 | 6499 | **1326** | 8579/6779/5873 ‖ 9019/6499/6217 ‖ 2957/1222/1326 | −5,5 sn; 3/3 |
| early-cp · öncelik görünür | 8048 | 7557 | **1331** | 10538/8048/7019 ‖ 10299/7557/7330 ‖ 2964/1235/1331 | −6,7 sn; 3/3 |
| early-cp · düzenlenebilir | 6784 | 6505 | 6009 | 8583/6784/5877 ‖ 9024/6505/6223 ‖ 7289/5955/6009 | gerileme yok (Main'e göre 2/3 düşük, tabana göre 3/3 düşük) |
| mid-cp · niyet → ilk satır | 3920 | 3627 | **743** | 4247/3486/3920 ‖ 3930/3627/3516 ‖ 1866/743/675 | −3,2 sn; 3/3 |
| mid-cp · öncelik görünür | 5085 | 4849 | **748** | 5706/4694/5085 ‖ 5125/4775/4849 ‖ 1875/748/682 | −4,3 sn; 3/3 |
| mid-cp · düzenlenebilir | 3924 | 3630 | 3905 | 4252/3490/3924 ‖ 3934/3630/3519 ‖ 3905/4368/3770 | Main'e göre fark yok; tabana göre bkz. §4 |
| settled · CP niyet → satır | 994 | 1009 | 887 | 1189/994/910 ‖ 1009/1074/948 ‖ 1011/887/869 | değişmedi (kod yolu aynı) |
| early-cp · niyet içi en uzun görev | 1236 | 1227 | 683 | 1328/1044/1236 ‖ 1357/1227/984 ‖ 757/683/536 | −553; 3/3 |

İlk satır süresi iki modludur ve ikisi de gerçektir: sunucu sürecinin **ilk** açılışında CP hesabı soğuktur (aday 2957 ms; seri 1'de 2254 ms), aynı süreçte sonraki açılışlarda sıcaktır (aday 1222–1326 ms; seri 1'de 963–966 ms). Main iki durumda da registry'yi bekler.

### 3.2 · Koruma ölçütleri — seri 2

| Ölçüt | Main | Taban A | Aday | Ham örnekler (main ‖ base ‖ cand) | Karar |
|---|---:|---:|---:|---|---|
| settled · uzun görev toplamı (ms) | 4664 | 4402 | 4133 | 4962/4469/4664 ‖ 5448/4048/4402 ‖ 4696/3732/4133 | gerileme yok |
| settled · en uzun görev (ms) | 654 | 574 | 557 | 589/695/654 ‖ 848/484/574 ‖ 467/600/557 | gerileme yok |
| settled · istek sayısı | 310 | 310 | 310 | hepsi 310 | aynı |
| settled · aktarım (KB) | 23303 | 23302 | 23305 | 25239/23301/23303 ‖ 23300/23302/23303 ‖ 25242/23304/23305 | aynı (¹) |
| settled · GC sonrası heap (MiB) | 242 | 242 | 242 | hepsi 242 | aynı |
| settled · tam yüklü heap (MiB) | 269 | 269 | 269 | 268–269 | aynı |
| settled · tepe heap (MiB, 250 ms örnekleme) | 307 | 304 | 331 | 378/302/307 ‖ 307/304/285 ‖ 345/312/331 | gürültü (²) |
| settled · Genel Bakış modeli hazır (ms) | 849 | 925 | 794 | 867/849/806 ‖ 936/784/925 ‖ 794/716/873 | gerileme yok |
| settled · harita modeli süresi (ms) | 5903 | 6039 | 5808 | 6340/5903/5839 ‖ 6242/6039/6003 ‖ 6789/5808/5367 | gerileme yok |
| settled · Siparişler / Koleksiyon niyeti (ms) | 862 / 142 | 774 / 187 | 878 / 202 | 2160/862/696 · 207/142/142 ‖ 2008/774/740 · 202/164/187 ‖ 2052/878/554 · 149/202/209 | gürültü (³) |
| early-cp · Genel Bakış modeli hazır (ms) | 857 | 897 | 799 | 4445/857/750 ‖ 5273/897/739 ‖ 4749/799/758 | gerileme yok |
| early-cp · harita bitişi (ms) | 8123 | 8059 | 7445 | 10537/8123/7285 ‖ 11616/8059/7516 ‖ 9370/7445/7419 | gerileme yok (⁴) |
| early-cp · hazırlık bitişi (ms) | 15643 | 16524 | 14646 | 20914/15643/15086 ‖ 20009/16524/14932 ‖ 18201/14382/14646 | gerileme yok (⁴) |
| early-cp · tam CP satırları hazır (ms) | 7794 | 7655 | 7025 | 10015/7794/6933 ‖ 11023/7655/7154 ‖ 8732/6961/7025 | gerileme yok |
| **Sunucu tepe RSS (MiB, VmHWM)** | 2994 | 2878 | 2966 | seri 1: 2875 ‖ 2802 ‖ 2841 | Main'e göre artış yok; bkz. §4 |

(¹) Çift 1'de hem Main hem aday harita modelini iki kez indirdi (+1,9 MB): akış A'nın belgelediği, bu akıştan bağımsız yarış.
(²) GC sonrası ve tam yüklü heap birebir aynı; seri 1'de aynı ölçüt ters yöndeydi (Main 342, aday 322).
(³) settled senaryosunda aday kod yolu Main ile aynıdır (tam satırlar yüklü → erken pencere hiç çalışmaz). Koleksiyon iki seride 6 çiftin 4'ünde 30–67 ms yüksek, 2'sinde 32–58 ms düşük; 150 ms'lik ölçütün yayılımı içinde.
(⁴) Seri 1'de (ara aday) bu iki satır kötüydü (harita +79…+1211 ms, hazırlık Main'e göre 2/3 çiftte +0,4–0,8 sn); neden yinelenen sorgular ve erken sayaç işiydi, kaldırıldı.

## 4 · Dengeler — kötüleşen ya da kötüleşmiş olabilecek her satır

| Satır | Ölçülen | Değerlendirme |
|---|---|---|
| **Aktarım, yalnız early/mid senaryosu** | +596…+645 KB (23947 → 24543 early; 23948 → 24563 mid; mid'de 3/3 çift) ve +0–2 istek | **Gerçek ve deterministik:** bir ek pencere yanıtı (200 satır, ≈616 KB, sıkıştırmasız). Settled açılışta fark yok. Pencere gövdesinin sıkıştırılması C1 alanı. |
| **mid-cp · ana iş parçacığı toplamı** (`TaskDuration`) | seri 2: 7729 → 8207 (+478; 3/3 yüksek) · seri 1: 6900 → 6716 (1/3 yüksek) | [Muhtemel] küçük gerçek bedel: bir fazladan tablo çizimi (erken pencere). early-cp'de fark yok (8174 → 8073). |
| **mid-cp · hazırlık bitişi** | bkz. §4.1 | ek 4 çiftle ayrıştırıldı |
| **mid-cp · düzenlenebilir** | bkz. §4.1 | ek 4 çiftle ayrıştırıldı |
| **Sunucu tepe RSS — taban A'ya göre** | seri 1: +39 MiB · seri 2: +88 MiB (Main'e göre −34 / −28 MiB) | [Bilinmiyor] İki seride de işaret aynı, ama aynı değişkenin seriler arası oynaması daha büyük (Main 2875 ↔ 2994 = 119 MiB). Aday sunucuda kalıcı yapı tutmuyor; tepe değer veri yenilemesinde oluşuyor olabilir. **Main'e göre artış yok**; tabana göre fark gürültüden ayrılamadı. |
| **Geçiş görünümü (ölçüt değil, görünür fark)** | early: ≈4,7 sn, mid: ≈3,2 sn boyunca satırlar **salt-okunur** (düzenlenebilir hücrelerde 🔒) | Main bu sürede yükleniyor ekranı gösterir; aday satırları ve gerçek öncelikleri gösterir ama düzenleme tam satırlar gelene kadar kapalıdır (Main'de de o ana kadar düzenleme yoktur). Boş hücrenin kilit ipucu bu sürede "Bu sipariş için yalnız görüntüleme yetkiniz var" diyordu (yanıltıcı); koordinatörün açtığı ek işle **düzeltildi**: yalnız erken pencere satırlarında "Veriler yükleniyor; düzenleme birazdan açılacak." / "Data is still loading; editing will be available shortly." Kilit ikonu ve salt-okunur davranış aynı; gerçekten yetkisiz satırın metni değişmedi (birim testli; tarayıcıda gözle doğrulanmadı, L2 yeniden koşulmadı — yalnız metin seçimi). |

### 4.1 · mid-cp ek seri (son aday, 4 dönüşümlü çift, `l2-mid-extra.json`)

| mid-cp · ölçüt (ms) | Main | Taban A | Aday | Ham örnekler (main ‖ base ‖ cand) |
|---|---:|---:|---:|---|
| niyet → ilk satır | 3942 | 4118 | **1829** | 5160/3915/3761/3968 ‖ 4426/4348/3887/3668 ‖ 2037/1620/926/2592 |
| öncelik görünür | 5025 | 5482 | **1834** | 6600/5148/4902/4491 ‖ 5868/6054/5096/4964 ‖ 2044/1624/930/2596 |
| düzenlenebilir | 3946 | 4121 | 3886 | 5164/3921/3765/3971 ‖ 4430/4352/3890/3673 ‖ 3922/3114/4389/3849 |
| hazırlık bitişi | 15784 | 16471 | 15996 | 18059/15965/15603/15181 ‖ 17394/16996/15945/15546 ‖ 17236/15549/16442/15537 |
| harita bitişi | 7154 | 7098 | 7292 | 9857/7485/6822/6147 ‖ 9490/7239/6956/6659 ‖ 9208/7580/7003/6187 |
| tam CP satırları hazır | 8038 | 8074 | 7945 | 9369/8296/7687/7779 ‖ 9104/8332/7816/7446 ‖ 8648/7134/8406/7483 |
| ana iş parçacığı toplamı (`TaskDuration`) | 7506 | 7917 | **8466** | 8407/7634/7377/6840 ‖ 8540/8202/7632/7267 ‖ 9416/8255/8676/7331 |
| uzun görev toplamı | 5430 | 5884 | **6443** | 6333/5588/5272/5062 ‖ 6459/6134/5633/5242 ‖ 7206/6205/6680/5321 |
| aktarım (KB) | 23948 | 23948 | 24562 | 24534/23946/23947/23948 ‖ 23926/23947/23949/23948 ‖ 24540/24561/24562/24562 |
| sunucu tepe RSS (MiB; taze süreç, yalnız mid-cp) | 2270 | 2280 | 2277 | her değişkende 4 örnek aynı |

Son adayın mid-cp çiftleri birleştirildiğinde (seri 2 + ek seri = 7 çift, aday − Main):

- **Ana iş parçacığı toplamı: +831/+118/+525/+1009/+621/+1299/+491 ms → 7/7 çiftte yüksek, medyan +621 ms. Uzun görev toplamı: 7/7 yüksek, medyan +617 ms.**
  **Tekrarlanabilir gerçek bedel** [Doğrulandı — ölçüm; mekanizma Muhtemel: erken pencere, Main'in iki tablo çizimine bir üçüncüsünü ekler]. En uzun tek görev ise düşer (seri 2: 1171 → 858 ms): ek iş tek blok değil, dağınık.
  early-cp'de aynı ölçütte fark yok (seri 2: 8174 → 8073 ms).
- Hazırlık bitişi: +176/−171/+529/−823/−416/+839/+356 → 4/7 yüksek, medyan +176 ms (tabana göre 4/7, medyan +497 ms); tek değişkenin kendi yayılımı ≈±1,4 sn. **Tekrarlanabilir gerileme gösterilemedi; küçük bir gecikme dışlanamadı.**
- Düzenlenebilir: 10 mid-cp çiftinde (seri 1 dahil) Main'e göre 4 yüksek / 6 düşük (medyan −138 ms), tabana göre 5 / 5 (medyan +74 ms). **Gerileme yok.**
- Harita bitişi: ek seride −649/+95/+181/+40 (Main'e göre), seri 2'de −385/−1606/−860. **Gerileme yok.**
- Sunucu tepe RSS: taze süreçlerle 2270 / 2280 / 2277 MiB — fark yok.

Not: `--summarize` bu dosyada "eşdeğerlik false" yazar, çünkü özetleyici yalnız settled örneklerinin hash'ine bakar ve bu seride settled yoktur; 12 örneğin hazırlık sonrası hash kümesi tektir (hata 0).

## 5 · Eşdeğerlik (kayıpsızlık kanıtı)

- **Son durum, üç değişkende aynı** (seri 2, 27 örnek; hata 0): settled örneklerinde tek hash kümesi; early/mid örneklerinde hazırlık bittikten sonra tek hash kümesi:
  `cpRowsHash a7acf269e9672862fc15` · `cpKeyOrderHash a0485b5ce7675ece0b3a` · `ordersRowsHash bd0ae9dd16f42bba2e29` · `imagemapHash 44136fa355b3678a1146` ·
  `overridesHash eeea7ecb4ba66709b58e` · `priorityLookupHash 2f8130ba67f2a616a017` · `cpFilterHtmlHash 4bf5122f344554c53bde` ·
  görünür CP tablo metni `bdc6edbcf55a4d1854c0` · görsel kimlikleri `7827c2fe730d94a95737` · satır sırası `b47c4f3c11a491ec4e4f`.
- **İlk boyama:** adayın erken penceresi Main'in son durumuyla aynı satırları, aynı sırada, aynı görsel kimlikleriyle gösterir; "Hesaplanıyor…" hücresi 0 (Main/taban ilk boyamasında 50).
  Metin farkı yalnız düzenleme görünümüdür: 50 satır × 7 düzenlenebilir sütunda 🔒 (hücre değerleri aynı; hücre hücre karşılaştırıldı).
- **Yakalanan ve giderilen iki sapma** (ara adaylarda hash farkıyla bulundu): (a) eski yolun yükleme sonu çizimi PLM Artwork/Fabric eşitlemesini tetikliyordu, erken pencere bunu atlıyordu → aynı an, aynı çağrı eklendi;
  (b) pencerenin tam satırlara bağlanması veri sayacı (epoch) yüzünden hiç çalışmıyordu → görünüm karşılaştırması düzeltildi. İkisi de testle sabit.
- **Bağımsız bulgu (Main'de de var, bu akışta değiştirilmedi):** Main'in kendi iki akışı farklı son duruma varıyor — CP hazırlık bittikten SONRA açılırsa (`settled`) satırlarda
  `Artwork Detail` / `Fabric (PLM)` anahtarları hiç oluşmuyor (`cpRowsHash 4df91c1d97692c4ea6f9`), erken açılırsa oluşuyor (`a7acf269…`). Neden: `cpPlmDetailsSync()` yalnız eski çizim yolundan çağrılıyor,
  pencereli yol çağırmıyor [Doğrulandı — kaynak + hash]. Sahadaki görünür etkisi [Bilinmiyor] (fixture'da PLM verisi yok). Sahiplik: akış B / C1.

## 6 · Karar

**Kendi yetkimle PASS veremiyorum; ürün sahibi / koordinatör kararı gerekir.** Aday dalda duruyor, kabul edilmiş sayılmamalı.

- Hedef ölçütler: kazanç her çiftte (early-cp 3/3, mid-cp 7/7 son aday çifti). Çıktı eşdeğerliği tam. Settled koruma ölçütleri ve sunucu tepe RSS'i Main'e göre gerilemedi.
- Ama iki koruma satırı **tekrarlanabilir biçimde kötü** (§3.2 kuralı: tekrarlanabilir gerileme kendiliğinden kabul edilmez; ortak kural 1: tepki ↔ toplam iş dengesi ürün kararıdır):
  1. mid-cp'de pencere içi ana iş parçacığı toplamı **+0,6 sn** (7/7);
  2. early/mid senaryosunda aktarım **+0,6 MB** (bir ek pencere yanıtı).
- Karşılığı: ilk satır early-cp'de **−5,5 sn** (6,8 → 1,3 sn), mid-cp'de **−2,1…−3,2 sn**; öncelikler −4,3…−6,7 sn erken.
- Ek görünür fark: geçişte ≈3–5 sn salt-okunur (🔒) satırlar (§4).

Önerim: kabul. Kullanıcının beklediği süre 2–5 sn kısalıyor; bedel arka planda dağınık +0,6 sn iş ve yalnız bu iki senaryoda +0,6 MB; en uzun tek görev kısalıyor.
Aktarım bedeli pencere yanıtı sıkıştırılırsa (C1) büyük ölçüde kalkar. Reddedilirse dal birleştirilmez; içindeki "yoldaki sorgu yinelenmez" kısmı tek başına ayrı değerlendirilebilir (ölçülmedi).

## 7 · Uygulanmayan seçenekler ve bedelleri

| Seçenek | Beklenen etki | Neden uygulanmadı |
|---|---|---|
| Havuzda sıra/öncelik (H1) | 0 | Tıklama anında kuyrukta bekleyen iş yok; çalışan iş kesilemez (kesme = işçi emekliliği + kaynağın yeniden çözülmesi). |
| Kaynaktan bağımsız görevleri (registry, `cp-shared-edit`) sahip sırasının dışında, ikinci işçide koşturmak | [Hipotez] registry beklemesi −2,5 sn → tam satırlar/düzenlenebilirlik ≈2 sn erken | Aynı sahip için eşzamanlılık artışı ve ikinci işçide 30k projeksiyon ayrıştırması = RSS artışı riski; bu akışın bellek sınırı yasaklıyor. **Ölçülmedi.** |
| Registry'yi projeksiyonla paralel başlatmak | akış A: −0,6 sn | Akış H alanı. Erken pencereden sonra ilk satırı değil yalnız düzenlenebilirlik anını etkiler. |
| Önce çiz, görseli sonra yamala | registry beklemesi kalkar | Ürün kararı (2026-10-12); uygulanmadı. Erken pencere aynı amaca kaydı çizimden ÖNCE uygulayarak ulaşıyor; bedeli ölçmeye gerek kalmadı. |
| Erken pencereyi açılış ekranı CP olan oturuma da açmak | [Hipotez] CP ile açılan oturumda da erken satır | Açılış kapısı (`waitForStartupPrimaryScreen`) eski yolun "Hesaplanıyor…" çizimine göre erken döner; pencereli yolda öncelik hesabını bekleyip hazır sinyalini geciktirebilir. Ölçülmedi, kapsam dışı. |
| Registry işçi görevini hızlandırmak (30k projeksiyonu ayrıştırmadan anahtar çıkarma) | [Hipotez] −≈1 sn (yalnız düzenlenebilirlik anı) | Ayrıştırmasız tarama kırılgan; kalıcı anahtar listesi = yeni önbellek (yasak) ya da akış E alanı. |
| Pencere yanıtını sıkıştırmak | early/mid'de −≈0,5 MB | C1 alanı; ayrı ölçüm ister. |

## 8 · Doğrulanmamış / sınırlar

- Windows ve Electron ölçülmedi; sayılar 4 vCPU Linux konteyneri + headless Chromium'dur.
- Sentetik fixture: görsel kaydı boş, PLM verisi yok, tek kullanıcı (moderatör). Görsel kaydının pencereye uygulanması birim/rota testiyle doğrulandı; gerçek eski/silinmiş görsel referansıyla uçtan uca görülmedi.
- Soğuk hesabın eski yoldan yavaş olduğu durum (saha: gerçek kurallarla 30k hesabı; kaynak yorumu ≈15 sn der, bu fixture'da 3,4 sn) uçtan uca ölçülmedi; bu durumda eski yol önce çizer (birim testiyle sabit).
- Kısıtlı kapsamlı kullanıcı, çok kullanıcılı sunucu yükü ve ön ısıtmanın kapalı olduğu (`BL_READ_MODEL_PREWARM=0`) kurulum ölçülmedi. Ön ısıtma kapalıysa erken sorgu soğuk hesabı kendisi başlatır (Main'de aynı hesap ≈5 sn sonra başlar); ilk çizim yine eski yoldan gelir.
- Tam `npm test` koşulmadı (akış kuralı). Sunucu havuz izi geçici bir yamayla alındı; ham izi bu dizinde yok, sayılar §1'dedir.

## 9 · Testler

`npm test -- read-model-cp cp-startup cp-computed image-registry cp-plm startup` → 51 dosya, 358 geçti / 0 başarısız / 3 atlandı (atlananlar önceden de atlanıyordu). `npm test -- i18n-coverage` → 5/5.
Yeni davranış önce başarısız testle sabitlendi (`tests/read-model-cp-early-window.test.js`, 9 test): rota kapsamı ve kapalı başarısızlık, eski yolun engellenmemesi, tek sorgu,
kaydın çizimden önce uygulanması, yarışı kaybetme, kayıtsız/bayat/hatalı yanıt, hesaplanmış sütunlar kapalı, açılış ekranı CP, tam satırlara bağlanma + PLM eşitlemesi, yoldaki sorgunun yinelenmemesi.

## 10 · Sürüm notu metni (koordinatör `next.json`'a ekler; bu dalda dokunulmadı)

- tip: `improvement` · modül: CP · `visual: { "kind": "none" }`
- **TR** — Başlık: "CP açılışta daha hızlı geliyor" · Açıklama: "Uygulama açılır açılmaz CP'ye geçtiğinizde ilk satırlar artık altı-yedi saniye yerine bir-iki saniyede, öncelikleri hesaplanmış olarak görünür. Satırlar, tam veri yüklenene kadar kısa bir süre salt-okunur kalır; ardından düzenleme kendiliğinden açılır."
- **EN** — Title: "CP opens faster at startup" · Description: "When you switch to CP right after the app opens, the first rows now appear within a couple of seconds instead of six or seven, with their priorities already calculated. Rows stay read-only for a few seconds until the full data has loaded; editing then becomes available automatically."
