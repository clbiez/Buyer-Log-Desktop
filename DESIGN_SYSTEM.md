# Buyer Log — Manifest

Manifest, Buyer Log’un tüm arayüzünün ortak tasarım sistemidir. Ürün etiketi,
sevkiyat manifestosu ve teknik föyün okunaklı hiyerarşisini kullanır: numara,
tarih ve miktar önce gelir; başlıklar kısa, yüzeyler sakin ve kontroller köşelidir.
LCW AI aynı ürün dilini kullanır. Ayrı bir AI rengi, küresi veya sohbet balonu yoktur.

## 1. Kaynak ve sahiplik

- `resources/app/public/ui-tokens.css`: tek UI paleti, yerel fontlar, ölçek,
  boşluk, hareket, yüzey ve katman tanımları. Giriş ve boot da bu dosyayı okur.
- `ui-components.css`: ortak görünüm ve mevcut JS sınıflarına bağlanan bileşen
  sözleşmeleri. Eski sınıf adları davranış kancasıdır; ayrı tema sistemi değildir.
- `ui-motion.css` ve `motion-plus.js`: Manifest'e bağlı **Motion+** hareket
  katmanı. Yalnız hareket/zamanlama ve giriş koordinasyonu; yeni palet veya
  ayrı bileşen sistemi oluşturmaz.
- `ui-startup.css`, `giris.css`: aynı tokenlarla açılış/giriş bileşenleri.
- `app.css`, `design.css`, `experience.css` ve modül CSS’leri: yerleşim, ölçülen
  veri geometrisi, responsive düzen ve scroll davranışı. Görünüm tanımlamazlar.
- `ui-primitives.js`, `layer-system.js`, `tab-system.js`: klavye, odak ve katman
  yaşam döngüsü. İş kuralı veya kayıt değiştirmezler.

`design-butunluk.css` ve `ui-legacy-bridge.css` kaldırıldı. Eski `--acc`, `--ink`,
`--card`, `--fs-*`, `--sans`, `--r-*` UI takma adları kullanılmaz. Yeni bir modül
ortak bileşene bağlanır; ayrı palet veya görünüm override dosyası oluşturmaz.

## 2. Tema ve yüzey

İki tema vardır: `light`, `dark`. Nötr aile **melanj**dır (soğuk gri, ton 200,
düşük kroma); vurgu **petrol**dür. Bu palet Buyer Log'un kendi tasarım dilidir
(ürün sahibi kararı 2026-12-06, bkz. §10). Tema rengi yalnız `data-theme`
üzerinden değişir. Kurşun (`grey`) teması kaldırıldı; kayıtlı `grey` seçimi
aydınlık tarafta olduğu için `light` olarak açılır (`RETIRED_THEMES`).

| Token | Light | Dark | Kullanım |
| --- | --- | --- | --- |
| `--ui-canvas` | `#e8edee` | `#131717` | çalışma zemini |
| `--ui-surface` | `#fcfefe` | `#1d2122` | veri yüzeyi |
| `--ui-surface-soft` | `#f1f7f7` | `#232728` | ikincil yüzey, gezinme rayı |
| `--ui-text` | `#172425` | `#eaf0f0` | ana metin, dokuma etiket zemini |
| `--ui-text-muted` | `#586768` | `#a0a6a6` | açıklama |
| `--ui-accent` | `#0e6165` | `#74c7c5` | eylem ve odak |
| `--ui-thread` | `#c2912a` | `#e0b85a` | dikiş ipliği (hardal), §10 |

Vurgu petrol olduğu için kategorik `--ui-chart-3` eski mavi vurguya
(`#356a96` / `#8fbfe8`) taşındı; `--ui-chart-1` (vurgu) ile ayrışması korunur.
Durum renkleri (`success`, `warning`, `danger`) değişmedi.

Karanlık değerlerin ve durum renklerinin kanonik kaynağı `ui-tokens.css`’tir.
Renk literal’leri yalnız bu kaynakta tanımlanır; custom property ve var fallback değerleri de guard kapsamındadır. `design-color-baseline.json`
boştur; UI CSS dosyalarında ham renk borcu yoktur.

7.0.294'ün kullanıcı tarafından tercih edilen belirgin yüzey hiyerarşisi korunur:
ortak paneller, kartlar, modüller ve düğmeler `--ui-group-divider` ile ince 1px
sınıra sahiptir. **Ürün sahibi kararı: modüller varsayılan olarak kenarlıklıdır.**
Modülün kapsayıcıları (panel, kenar listesi, çalışma alanı, bölüm), KPI kartları,
durum kutuları ve menü öğeleri aynı 1px `--ui-group-divider` sınırını taşır (boş durum
bu listenin dışındadır: yama, §10.2);
kenarlıksız modül yüzeyi tasarım hedefi değildir. Sınır yalnız `ui-components.css`
içindeki ortak çerçeve listesinden gelir; yeni modül yüzeyi o listeye eklenir. Araç çubuğu ve tablo satırı ayraçları `--ui-row-divider`
kullanır. Gölge yalnız geçici, üstte duran yüzey için
`--ui-shadow-overlay` değeridir. Geçici genişleyen navigasyon `--ui-shadow-rail`
geometrisini kullanır; ikisi aynı `--ui-shadow-color` rengini paylaşır. Bu renk
karanlık temada aydınlık, açık temada koyudur. Her karta gölge yoktur.
Mor/indigo, neon, gradyan yazı, glassmorphism ve süs ışıması kullanılmaz.
Durumlar renk yanında metin, simge veya sayıyla açıklanır.

## 3. Tipografi ve dört boyut

Yerel/paketli OFL değişken fontlar (`public/vendor/fonts/`, latin + latin-ext,
Türkçe karakterler dahil). Ağ fontu veya varsayılan Inter/system-ui görünümü kullanılmaz.

| Token | Aile | Yer |
| --- | --- | --- |
| `--ui-font-body` | **Sofia Sans** | gövde, kontroller, ray |
| `--ui-font-heading` | **Sofia Sans Extra Condensed** (700–800) | ekran/kart başlığı, KPI |
| `--ui-font-table-head` | **Sofia Sans Semi Condensed** | `thead th` (tablo başlığı) |
| `--ui-font-mono` | **Martian Mono** (dar genişlik) | kod, PLM ID, sipariş no, rakam |

Her yığında yeni ailenin arkasında **Plex** yedeği durur (`"BL Plex Sans"` /
`"BL Plex Mono"`): Sofia ve Martian'da olmayan ₺ (U+20BA) ve → (U+2192) gibi
glifler sistem fontuna değil Plex'e düşer; Plex dosyaları bu yüzden silinmez.
Martian Mono'nun dar genişliği (wdth 75) ve optik boyutu (%96) yalnız
`ui-tokens.css` `@font-face` tanımında bağlıdır; bileşenler `font-stretch`
yazmaz. Bu ayarla mono sütun genişliği Plex Mono ile aynı ya da biraz dardır.
Başlık ailesi 700–800 aralığında tanımlıdır; daha ince ağırlık isteği 700'e
kıstırılır. Sofia'da l/I ve 0/O ayrımı zayıftır: kimlik ve kodlar mono tokenında
kalır. `thead th` gövde tokenını tablo başlığı ailesine yönlendirir; tablo
başlığı kuralları `--ui-font-body` yazsa da Semi Condensed çizilir. Giriş ekranı
yalnız gövde ve başlık ailesini oturumsuz indirir ve bu dört dosyayı
`select-user.html` içinde önceden yükler (ilk boyama fonta takılmaz). Barlow yalnız ekran dışı
çıktılarda (sunum, atlas, LCW AI çıktısı) kalır.

`--ui-font-{2xs,xs,sm,base,md,lg,xl,2xl,3xl,4xl}` sırasıyla
11/12/13/14/15/18/24/30/36/44 px tabana `--ui-font-add` ekler. Bileşenler
bu tokenı kullanır; doğrudan `font-size:14px` yazılmaz. Sayısal verilerde
`font-variant-numeric:tabular-nums` kullanılır.

| API indeksi | `data-ui-scale` | `--ui-font-add` | kontrol | üst çubuk |
| --- | --- | --- | --- | --- |
| 0 | standard | 0px | 34px | 52px |
| 1 | large | 1.5px | 38px | 58px |
| 2 | xl | 3px | 42px | 64px |
| 3 | compact | -1px | 30px | 48px |

`applyUiFontStep` **indeks** alır; font ekleme değeri almaz. Giriş ölçeği de
`buyerlog.ui.appearance` üzerinden aynı dört değeri kullanır. Küçük kontrol
`--ui-control-height-small` = ana kontrol −4px. Veri satırının kullanıcı
ölçüsü, görsel sütunu ve otomatik metin yüksekliği ayrı veri geometrisidir.

## 4. Geometri, tablolar ve grafikler

Köşeler `--ui-radius:0`; hiçbir kontrol/kart/çip/sekme 2px’i aşmaz. Daire yalnız
avatar veya durum noktası içindir. Radyo, slider tutamağı, yükleme işareti ve
grafik noktaları köşelidir. İkonun içindeki mercek ya da coğrafi kürenin dünya
izdüşümü bir kontrolün hitbox’ı veya veri işaretçisi değildir.
Kullanıcı tercihiyle Backlog Genel Bakış’ın sol üst yüklenen yüzde göstergesi
dairesel grafik kullanır; merkezindeki yüzde ve metin korunur. Bu dar istisna
diğer grafik işaretçilerine veya kart/kontrol köşelerine uygulanmaz.

İzin verilen çizgiler ortak bileşen sözleşmesiyle sınırlıdır:

1. Klavye odağı: 2px opak `--ui-accent` outline; ≥3:1 gösterge kontrastı.
   Spreadsheet’in aktif hücresi klavye imlecidir ve aynı outline kullanır;
   seçilen aralığın geri kalanı yüzey tonuyla gösterilir. Drag hedefi, hata
   ve kılavuz vurguları çerçeve oluşturmaz.
2. Yoğun tablonun gövdesi: hücre altında tek düşük kontrastlı yatay
   `--ui-row-divider`. Dikey gövde ızgarası yoktur. Satırda yerel
   değişiklik (`rowDirty`) varsa ilk hücrede teyel (§10.2); seçim varsa
   `--ui-accent` gösterge ve `--ui-selected` yüzeyi bulunur. Seçim, düzenleme
   ve klavye davranışı JS'de değiştirilmez.
3. Kullanıcının açık seçimi: CP, Siparişler ve Koleksiyon’da ana sütun grupları
   arasında **1px `--ui-group-divider`**, hem `.groupRow th.groupDivider` hem
   `.colRow th.groupBoundary` üzerinde. Satır gövdesine taşınmaz.
4. CP, Siparişler ve Koleksiyon'da alt sütun başlıkları arasında sütun
   ayracı dikişi (§10.2) bulunur. Grup adı yatay kaydırmada kendi sütunlarının
   **görünür bölümünde ortalanır**; frozen sütunları kapatmaz, veri hücrelerine
   dokunmaz.
5. Grafik eksen/kılavuzları veri okumak içindir; `--ui-chart-grid` kullanır.
6. Panel, modül ve kontrol sınırları: yalnız ortak `ui-components.css`
   üzerinde `--ui-group-divider` ile 1px sınır (modül kapsayıcıları, KPI kartları,
   boş durumlar ve menü öğeleri dahil; §2); giriş alanları `--ui-field-border` (§5). Checkbox'ta durum
   okunabilirliği, kullanıcı avatarında logo ile aynı kare biçim ve ince kenarlık uygulanır.
   Ürün sahibi kararıyla tablo içi istisna — ortak hücre kartları (`blCell*`;
   Artwork Detayı ve Kumaş, Koleksiyon/CP/Siparişler): kart (`.blCellChip`)
   `--ui-stitch-quiet` dikiş sınırı ve sayı/değer bölmesinde 1px `--ui-group-divider`
   iç ayraç; etiket (`.blCellTag[data-tone]`) kendi grafik tonunda (sürdürülebilirlikte
   `--ui-success`) `--ui-stitch-tone` dikiş sınırı. Koleksiyon Durum rozeti
   (`td.kolStatusTd select.kolStatusNoArrow`) hücreyi doldurmaz; durum renginin
   %12 zemininde, etiket kadar geniş askı etiketidir (§10.2).
   Fiyat özetleri (Teklif & Onay, Previous Season/LFL/Sezon Etkisi, Endeksmatik,
   Landed Özeti) aynı bileşenle alt alta `.blCellStack` satırları kullanır; üretici
   kutusu (`.blCellMfr`) `--ui-stitch-quiet`, onaylıda `--ui-success` tonunda
   `--ui-stitch-tone` dikiş taşır; fark etiketleri `good`/`bad` tonudur. Kullanıcının yazdığı
   alanlar (Hedef Fiyat, FOB girişi, TR fiyatı, kur) kart olmaz, düz sayı kalır.
   İstisnalar `tests/ui-manifest-contract.test.js` içinde tam selector/değerle
   sabitlenir; başka hücre bileşenine genişletilmez.
7. Basılı/dışa aktarılan belge kendi sabit çıktı sözleşmesini korur (§8).
Satır seçicileri mevcut sade `--ui-group-divider` konturunu kullanır; boş zemin şeffaftır. Akış dolgusu Motion+ içinde merkezden açılır. Turuncu değişiklik çizgisi mavi seçim dolgusunun üzerinde ayrı kalır. Tüm satırın yumuşak aydınlatma katmanı yalnız fareyle girilen satırda oluşturulur ve çıkış geçişi bitince kaldırılır.

8. Sütun dondurmanın tek sahibi `public/table-freeze.js` (`BLTableFreeze`):
   konum, ofset ve katman sırası (kayan gövde < `--ui-z-frozen-cell` < kayan
   başlık `--ui-z-sticky` < donmuş başlık `--ui-z-sticky-column`) yalnız orada
   üretilir. Donmuş sol bölme ile sağ tablo bağımsız yatay kayar: bölme sınırı
   sürüklenebilir 2px `--ui-field-border` ayırıcıdır (sürüklerken `--ui-accent`),
   donmuş bölmenin kendi kaydırma çubuğu yalnız sol bölmenin altındadır. Modül
   CSS'i `frzL` hücrelerine konum, `z-index` veya zemin yaması eklemez.

Tablo başlıkları `--ui-header-*`, ana grup bandı `--ui-group-header-*` kullanır.
OAB ve INTAKE ilk açılışta grafik yerine pivot/tablo gösterir; grafik
isteğe bağlı seçimle açılabilir.
Seçili satır `--ui-selected` / `--ui-selected-ink`; hover `--ui-row-hover`.
Filtre, sıralama, sticky başlık, kopyala/yapıştır ve canonical alan bağları
CSS tasarımı için yeniden uygulanmaz.

Grafikler `--ui-chart-1…8` kategorilerini, kare işaretleri, doğrusal ilerleme
şeritlerini ve okunaklı eksenleri kullanır. Seriler etiket/legend taşır. Grafik
SVG/canvas metin ölçüsü ekrandaki ortak fonttan okunur. Grafikler ve görünmeyen
modüller `perf-runtime` lazy sözleşmesine uyar.

### 4.x Rapor görünümü

CP, Siparişler ve Koleksiyon görünüm seçicisinin sonunda (Alanlar ve Kısmi görünümden sonra)
**Rapor görünümü** (`[data-table-report]`, `aria-pressed`, TR/EN) bulunur. Tablo kendi kaydırma
alanında rapor düzenine döner; sağ çekmece açılmaz (`public/table-report-inline.js`). Rapor
sütunları tablonun sütun ana başlıklarıdır: başlık satırındaki her ardışık grup tek sütun olur ve
alanları tablodaki sırayla alt alta durur (ilk alan birincil satır); ana başlığı olmayan tablo
paylaşılan rol projeksiyonuna (`BLDetailReportLayout.project`) düşer. Hücre en çok iki satırdır,
tam metin ipucundadır. Satırlar tablonun o anki filtre, sıralama
ve sayfa aralığıdır (`renderTableRangeControls` aynı sayfayı paylaşır); başlıktaki alan filtreleri
tablonun kendi sütun filtrelerini açar. Salt okunurdur: tablo DOM'da gizli kalır, ön ayar, filtre,
seçim, düzenleme ve kayıt değişmez. Tercih tablo ve kullanıcı başına saklanır
(`buyerlog.tableReportMode.`); görünmeyen sekmede çizim yapılmaz. Test: `tests/table-report-view.test.js`.

## 5. Bileşen sözleşmeleri

- Eylem: ortak yükseklik, font ve odak. Açık varyantlar `primary` ve `quiet`.
  Mevcut `.tbtn`, `.navActionBtn`, `.cpaBtn`, `.mfpBtn`, `.lcBtn` gibi davranış
  kancaları korunur, ortak bileşen görünümüne bağlanır. **Vurgu dolgusu
  (`--ui-accent` zemin) yalnız sayfanın birincil eylemindedir** (Yenile, Yeni
  talep…); seçim durumu dolgu kullanmaz.
- Kontrol ve Kurallar Merkezi aynı ortak çerçeveleri kullanır: `.cpaFrame` yüzeyleri ve `.cpaBtn` / `.cpaIconBtn` eylemleri `--ui-group-divider` sınırına bağlanır. Tablo içindeki `.cpaQueueStatusSelect` düzenlenebilir bir seçim alanıdır; ortak `--ui-field-border` sınırını taşır.
- Segment (mod/filtre seçimi): köşeli; seçili öğe `--ui-selected` zemin +
  `--ui-selected-ink` metin, `aria-pressed`. Sayfa içi sekme (görünüm/alt sayfa):
  zeminsiz; seçili öğe `--ui-selected-ink` metin + 2px `--ui-accent` alt çizgi,
  `aria-selected`. Seçim değişince Motion+ çizgiyi eski öğeden yenisine kaydırır.
  Yeni grup kapsayıcısı `ui-components.css` v7.0.319 bölümündeki listeye ve
  `motion-plus.js` `SEGMENTS` listesine eklenir. Ortak Tab/ok tuşu davranışı
  korunur. Filtre etiketi durum metnini taşır.
- Bölüm başlığı: `.cardTitle` kalıbı — Barlow Condensed 600, `--ui-font-xl`,
  büyük harf, `.6px` aralık, `--ui-text-secondary`. Alt başlık Barlow 18px,
  cümle düzeni. Sayfa adı üst çubuktadır; sayfa içinde tekrarlanmaz.
- Alan: 1px `--ui-field-border` sınırıyla tanınır (açık/koyu temada zemine ≥3:1;
  yüzey tonu tek başına yetmez). Kural yalnız `ui-components.css` sonundaki ortak
  alan bloğundadır; modül CSS'i alan kenarlığını `border:0` ile silmez. Disabled/
  readonly alan `--ui-group-divider`; ızgara hücresi editörü (`td`) tablo
  sözleşmesinde kalır. Değer gösteren native olmayan seçici (çoklu seçim,
  dönem/boyut seçici) aynı sınırı ortak listeden alır; yeni seçici o listeye
  eklenir. Gerçek uygulama kabulü: `scripts/form-field-border-ui-acceptance.js`. Görünür label, placeholder, disabled ve hata durumu.
  `aria-invalid` yalnız renk dışında hata açıklamasıyla birlikte kullanılır.
- KPI: küçük açıklama, tabular sayısal değer ve alt bağlam. Her KPI 1px
  `--ui-group-divider` sınırlı karttır; KPI'ya gölge verilmez. KPI şeridinin
  altı çift iğneyle biter (§10.2); tek tek kartlara dikiş eklenmez.
- Boş/hata/bekleme: kısa başlık, neyin eksik olduğunu anlatan metin, uygun
  eylem. Boş durum yamadır (§10.2). Belirsiz bekleme örülen sıradır, belirli
  ilerleme düz çubuktur; emoji ve dekoratif spinner yok.
- Modal/çekmece: adlandırılmış dialog, ilk odak, Tab/Shift+Tab sınırı, Escape
  ve tetikleyiciye odak dönüşü. İç içe pencerede yalnız üst katman kapanır.
- Yenileme kapsam menüsü: kullanıcı tercihiyle üst çubuktan aşağı ince hatlarla dallanan, kısa kodlu ayrı karelerdir. Kareler ve odak ipucu ortak yüzey, sınır ve gölge tokenlarını kullanır; arka planda kapsayıcı panel yoktur. Hat Motion+ `branch`, kareler `overlay` ile açılır.
- Popover/menü: ortak yüzey; ok/Home/End, disabled öğe atlama ve Escape.
  Gölge yalnız menü kabındadır; öğeler 1px `--ui-group-divider` sınırlı satırdır,
  hover `--ui-surface-strong`. Aynı işi yapan eylemler tek çekmecede toplanır (ör.
  CP/Koleksiyon **Excel** çekmecesi: "Excel oluştur" / "İçe aktar ve şablonlar").
- Seçim çubuğu (`selection-action-bar.js`): CP/Siparişler/Koleksiyon'da satır
  işaretlenince altta görünür; sayı + Kopyala/Excel/Araçlar. Kendi iş mantığı
  yoktur, yalnız sayfadaki gerçek düğmeye tıklar ve onların pasif durumunu yansıtır.
- Üst çubuk: bildirim, yerel işlemler, tek **Bağlantılar** düğmesi (LCW AI/PLM/OAB
  durum noktaları) ve kullanıcı. Rol kullanıcı menüsündedir. Sol ray altı tek
  **Görünüm** menüsüdür (dil, tema, arayüz boyutu): düğmenin üstünde alttan
  yukarı açılan çekmece (`BLMotionPlus.play('drawer')`); Tema geçişi bölümü kapalı
  başlar, başlığına basınca yukarı doğru genişler (`play('expand')`).

Hover, focus, active, selected, disabled, loading, empty ve error durumları
aynı tokenları kullanır. Modül CSS’i bu durumlara ayrı renk/çerçeve icat etmez.

## 6. Katmanlar ve hareket

| Token | Seviye | Amaç |
| --- | ---: | --- |
| `--ui-z-below/base/data/raised` | -1 / 0 / 1 / 2 | yerel veri geometrisi |
| `--ui-z-frozen-cell` | 20 | dondurulmuş gövde/alt bilgi hücresi (yalnız `table-freeze.js`) |
| `--ui-z-sticky` | 30 | sabit tablo başlığı |
| `--ui-z-sticky-column` | 31 | dondurulmuş başlık sütunu |
| `--ui-z-chrome` | 40 | uygulama rayı/üst çubuk |
| `--ui-z-popover` | 100 | normal menü |
| `--ui-z-modal` | 200 | pencere/çekmece |
| `--ui-z-modal-menu` | 300 | pencere üzerindeki menü |
| `--ui-z-tooltip` | 400 | ipucu/bildirim |
| `--ui-z-boot` | 500 | açılış/engelleyici perde |

`BLLayerSystem` çocuk dialog için 201–299 aralığında tek adım yükseltebilir;
300 tavanının altında kalır. Modüller sayısal z-index tanımlamaz.

**Motion+ zorunlu hareket sözleşmesidir.** Yeni veya revize edilen her kullanıcı
arayüzü önce `motion-plus.js` içindeki ortak `BLMotionPlus.play('card'|'overlay', element)`
API'sini veya `blMotionEnter` / `blMotionOverlay` sınıfını kullanır; modül başına
ayrı keyframe, tema rengi, animasyon motoru veya sonsuz döngü eklenmez.
**Örülen sıra istisnası:** belirsiz bekleme göstergesi (`.plmOpsBar[aria-valuetext]`,
yükleme bildirimi işareti) tek ortak `blKnitRow` döngüsünü kullanır: yalnız
`transform`, `--ui-motion-knit` süresi, `steps()` ile ilmek ilmek. Yalnız
`prefers-reduced-motion:no-preference` altında ve `data-bl-motion='off'`,
görünmez sekme, yazılım çizimi dışında çalışır; aksi hâlde düz örgü sırası kalır.
Hareket paleti yalnız `ui-tokens.css` üzerinden gelir: 100/140 ms temel kontrol,
240 ms overlay, 340 ms sayfa, 360 ms kart, 390 ms tablo, 440 ms grafik,
560 ms tema (`--ui-motion-theme`).
Easing ortak cubic-bezier ile izlenir. Hareket içerik, geometri ve iş verisi
üzerinde kalıcı değişiklik yapmaz.

**Modüller arası kademeli akış:** Başlık, özetler ve görünür ana içerik en çok
beş ayrı blok halinde sırayla girer. Ortak `--ui-motion-flow:440ms`,
`--ui-motion-stagger:40ms` ve `--ui-motion-distance:14px` tokenları kullanılır.
Tablo başlığı, kaydırma alanı ve tabloyu içeren üst bloklar sabit kalır;
tablo gövdesi aşağıdaki sıralı satır girişiyle açılır. Aynı girişte üst blok,
hücre dalgası veya iç içe kart animasyonu eklenmez. Lazy çizim için sınırlı
tekrarlar yalnız henüz girmemiş blokları ve tabloları alır.
Gezinme, hareketi kapatma ve görünmez sekme önceki akışı iptal eder; içerikle
etkileşim, odak veya kaydırma sırasında akış durur. Seçili/düzenlenen veri
blokları atlanır; aynı modüle tıklama, filtre ve veri yenilemesi akışı tekrarlamaz.

**Tema geçişi:** Kullanıcı temayı değiştirdiğinde `BLMotionPlus.theme(update, origin)`
Görünüm menüsünde seçilen efekti çalıştırır (`motion-plus-theme.js`,
`BLMotionPlusTheme`; ayar kullanıcıya ayrılmış `lcw.themeTransition.v1` (BLStorage)): sırayla
katlanan üçgenler (varsayılan; dalga ekranın sol alt köşesinden yayılır), kenardan katlanan / yerinde dönen üçgenler,
düğmeden üflenen / rüzgârda savrulan toz, taneli çözülme veya daire. Hız 1–5
(varsayılan 5 = en hızlı, 500 ms temel süre), üçgen boyutu 40–100 px (varsayılan
70). Üçgen ve toz efektleri masaüstü köprüsünün tek karelik
`captureView` yakalamasını tek `.blThemeFxLayer` canvas'ında çözer; yeni tema
altta gerçek DOM'dur, kare yalnız bellekte ve geçiş boyunca yaşar. Yakalama
yoksa (tarayıcı kipi) veya başarısızsa daire / anlık yol kullanılır. Taneli
çözülme ve daire View Transitions ile çalışır (eski ve yeni kare kompozitörde
birleşir, tablo hücreleri tek tek boyanmaz). Tema ilk uygulanırken,
sistem teması değişiminde, reduced-motion / `data-bl-motion='off'` / görünmez sekmede,
yazılım çiziminde (`data-bl-render='software'`) veya API yoksa geçiş anlıktır.
Ard arda istekte son seçim kazanır. Başka modül kendi tema animasyonunu,
otomatik parıltıyı veya sürekli efekti eklemez.

Giriş → genel kültür → uygulama geçişleri de `BLMotionPlus.startup` ile aynı
`chain` üçgen motorunu, kayıtlı hız ve boyutu kullanır; tema tercihi değişmez.
Giriş karesi parola temizlendikten sonra yalnız kendi masaüstü penceresinde,
15 saniyelik tek kullanımlık bellekte taşınır. Tarayıcıda/yakalama hatasında
bekletmeden devam edilir; reduced-motion, kapalı hareket ve yazılım çiziminde
üçgenler çalışmaz. Hazır olma kapıları ve kullanıcının Devam kararı korunur.
**Thinking Orbs istisnası:**
7.0.294'ten gelen Breathing (açılış/bekleme) ve Working (harita yüklemesi)
canvas bileşenleri yalnız gerçekten çalışan `thinking`/loading durumu boyunca
semantik işlem göstergesi olarak kullanılabilir. Her orb görünmez sekme, ekran
dışı kalma, işlem sonu ve reduced-motion için duraklama/durdurma ya da tek kare
uygulamalıdır. Sürekli dekoratif canvas hareketi hâlâ yasaktır.
**Global Flow istisnası (7.0.319):** Kritik (priority CRITICAL) sipariş taşıyan
araç, küme ve düğümlerde sabit boyutlu küçük kırmızı köşe noktası anlamsal durum göstergesidir;
yalnız harita canlıyken (`isLive`), hareket izinliyken ve yazılım çiziminde
değilken ~12 fps ile çalışır, aksi hâlde durağan kırmızı nokta ve çerçeve kalır.
Noktanın yalnız opaklığı hafifçe değişir; büyüyen halka çizilmez. Araçlar
veri değişiminde bir kez ölçeklenerek girer; rota akışı yalnız fare hattın
üzerindeyken çizilir. Genel rota akışı (`wantsAnimation`) manifestte kapalı kalır.
Taşıma simgeleri (gemi/uçak/tır) `MODE_GLYPH_PATHS` tek kaynağından gelir;
1 araç tek rozet, birden fazla araç aynı boyutta üç küçük gemi içeren tek filo
rozetidir; gerçek taşıma tipleri ve araç sayısı hover/detay özetinde korunur.

**Sıralı satırlar:** Modül girişinde ilk iki görünür tablonun kaydırma alanında
görünen tüm uygun veri satırları, `--ui-motion-table:390ms` toplam süre ve
`--ui-motion-table-distance:10px` ile sırayla belirir. Satır başına süre
toplamın %52'si, ilk gecikme %18'i ve satırlar arası aralık %6'sıdır;
altıncı ve sonraki satırlar aynı son gecikmeyi paylaşarak toplam süreyi korur.
Yalnız `opacity/transform` değişir; hücre renkleri, metin, başlıklar ve seçim
korunur. Aktif/seçili/düzenlenen hücre içeren satırın tamamı atlanır.
Tablo başına en çok 128 satır ölçülür; derin kayıtlı kaydırma konumunda bu
sınırda görünür satır yoksa hareket atlanır. Ölçümler animasyonlardan önce
toplanır. Kaydırma, filtre, veri yaması ve export yeni giriş başlatmaz;
etkileşim devam eden satır hareketini iptal eder. Yazılım çiziminde tablo
hareket etmez; yeni modül aktivasyonunda uygun satırlar yeniden girebilir.

**Erişilebilirlik/performans:** `prefers-reduced-motion`, görünmeyen sekme ve
`data-bl-motion='off'` tüm hareketi devre dışı bırakır. Hareketler sayfa
geçişinde iptal edilir; tablo girişinde yalnız `opacity/transform` kullanılır. Grafik ve
kartlar görünürlükle sınırlı, en çok 14/16 öğe üzerinden animasyon alır.
Aynı yeni görünür işlevin TR/EN karşılığı, 2 tema × 4 boyut, reduced-motion,
klavye/scroll ve veri doğruluğu regresyonları teslim koşuludur.

**Kademeli açılma/kapanma:** Bölüm gövdeleri ortak `BLMotionPlus.disclosure(body, open, {trigger, initial})` API’sini kullanır. Yükseklik değişimi ortak bölüm hareketinin sınırlı istisnasıdır: `--ui-motion-disclosure` 390 ms, satır aralığı `--ui-motion-disclosure-step` 32 ms; en çok altı görünür içerik grubu hareket eder. Kapanış hedefi `hidden`/ARIA ile hemen kaydedilir; geçici çizim stilleri bitiş, ters tıklama, sekme değişimi ve hareket iptalinde temizlenir. Gövde/alan değerleri korunur; aktif editörler ve seçili tablo hücreleri kademeye katılmaz. Yerel `details/summary`, ortak `::details-content` kuralını ve aynı kademeyi kullanır; yüzen seçiciler bölüm yüksekliğiyle kırpılmaz. / Section bodies use the shared disclosure API; bounded intrinsic height motion, 390 ms duration and 32 ms staggering for at most six visible groups. Hidden/ARIA target state is immediate, temporary styles are cleaned up on completion/reversal/cancellation, editor values are retained and active editors/selected cells are skipped. Native details use the same profile while floating pickers retain their geometry.

## 7. Guard ve erişilebilirlik

- `design-token-guard.test.js`: ortak ölçek/font, tanımsız değişken, sıfır ham
  renk baseline’ı. Bir başarısızlığı gizlemek için baseline büyütülmez.
- `ui-component-contract-v20261015.test.js`: ortak eylem, segment, sekme, KPI
  ve hidden durumları; artık geçici köprüye bağımlı değildir.
- `ui-manifest-contract.test.js`: bütün aktif üst düzey CSS, köşe/çizgi,
  animasyon/katman ve modülün yalnız yerleşime sahip olması.
- `ui-inline-contract.test.js`: UI JS/HTML’de sabit px font, çerçeve, köşe,
  ham z-index, tanımsız UI tokenı ve kaldırılmış dosyalara dönüş.

Veriye bağlı değişkenler yalnız ölçü/yerleşim özelliğinde kullanılabilir.
Kullanıcının yazdığı durum rengi yalnız ilgili durum swatch/hücresine aittir;
bu veri çıktıda da korunur. Belge üretici istisnaları testte isimli, dar
fonksiyon aralıklarıdır; bütün app-main.js muaf değildir.

Metin ≥4.5:1; gerekli kontrol/odak göstergesi ≥3:1. Güçlü açık yüzeylerde açıklama için `--ui-text-secondary` kullanılır. Gerçek PNG, computed
kontrast, klavye ve reduced-motion kontrolleri birlikte değerlendirilir.
Otomatik piksel/DOM örneklemi tek başına WCAG sertifikası sayılmaz.
TR/EN çiftleri aynı değişiklikte yazılır; canonical ID ve tek LCW AI yolu korunur.

## 8. Ekrandan bağımsız çıktılar

UI yeniden tasarımı Excel/clipboard hücre renklerini veya belge fontlarını
 değiştirmez. Çıktı stilinin ekran ölçeğine bağlanması yasaktır.

- CP/Sipariş/Koleksiyon: `EXPORT_LIGHT_*`, `exportSemanticPalette` ve
  `table-export.js` kayıt tabanlı sabit palet/ölçüler.
- Nakliye DOM export: sabit export paleti; UI computed renkleri yerine açık
  belge değerleri. Dört boyut için çıktı satır yüksekliği korunur.
- Backlog: `CHART_FALLBACK` sabit workbook serileri; ekran `--ui-chart-*` okur.
- LCW AI: `export-document-palette.json`; server `output-theme.js` artık UI
  CSS’ini ayrıştırmaz. HTML/PDF/PPTX/XLSX font ve renkleri referansla korunur.
- Tedarikçi atlas HTML: `license-supplier-atlas.js` içindeki yerel belge font
  listesi; UI stylesheet’indeki font-face kurallarına bağımlı değildir.
- Shipping print: yalnız `@media print` içindeki isimli tablo/ürün seçicileri,
  `--ui-print-*` sabit paleti ve pt ölçüleri.
- LCW çıktı editörünün iframe’i ve belge önizlemesi: belge koordinatlarını
  temsil eder, ana arayüzün font/palet alanından ayrıdır. CSP temizleme ve
  ağ engeli korunur; belge betiği ana DOM’a eklenmez.

HTML/TSV byte eşitliği ve XLSX `xl/` parçaları karşılaştırılır; ZIP zaman damgası
stil/veri eşdeğerliğinin parçası değildir. Üretilen belge CSS’i ayrıca dondurulmuş
referansla karşılaştırılır. Paketli Barlow dosyaları çıktı kullanımı sürdüğü için
silinmez.

## 9. Ortak CSS maliyeti

Sıfır kenarlık/köşe/gölge tanımları her bileşende yinelenmez; tek `:where(body,body *)`
sıfırlamasından gelir. Bu teknik bir sıfırlamadır, kenarlıksız tasarım kuralı değildir:
modül yüzeyleri ortak çerçeve listesinden 1px sınırı geri alır (§2). Tabloya özel sıfır çizgi tanımları, yoğun tablo ayırıcılarını
bilinçli olarak bastırdığı yerlerde korunur. Bu, export iframe’inin içine uygulanmaz.

Eşit özgüllüğe sahip basit `:is()` listeleri aynı seçicilerin virgüllü listesine
açılabilir. Karma özgüllük korunur. Kompleks seçicilerde özgün `:is()` koşulu
yerinde kalır; sağ uç sınıf/etiket için sıfır özgüllüklü `:where()` ön filtresi
eklenebilir. Bu dalların birleşimi aynı öğeleri seçmelidir. Kural
sırası, değer, `!important` ve tema koşulu değişmez. Geçişte 21 gerçek ekran/tema
bağlamında görünür öğelerin computed renk, ölçü, font ve odak değerleri eşleşti.

Earth 3D, yerel doku ve aynı UI paletini kullanır; işaretçiler/badge/kümeler
köşelidir. Canvas etiketleri yerel Mono fontu ve `--ui-font-add` ile ölçülür.
Yıldız fonu, atmosfer ışıması ve sürekli shader rota hareketi yoktur. Coğrafi
kürenin şekli, veri geometrisidir. Kamera ve rota hesapları değiştirilmez.

Eski modal çağrıları da ortak `trapDialogTab` davranışını kullanır. Escape
pencerenin kendi kapatma yoluna bağlanır; kaydetme/iptal iş kuralını değiştirmez.
Nonmodal filtreler Tab sırasını hapsetmez.

## 10. Dikiş dili

Buyer Log'un ayırt edici çizgisi triko atölyesinden gelir: **düz çerçeve yapıyı,
dikiş anlamı taşır.** Dikiş keyfi süs değildir; her dikiş türünün tek bir anlamı
vardır ve yalnız ortak tokenlarla çizilir. BL işareti (`icons/icon-mark.png`) ve
kullanıcı avatarı bu dilin dışındadır; dikiş, doku veya renk uygulanmaz.

### 10.1 Tokenlar ve guard

| Token | Değer | Ne zaman |
| --- | --- | --- |
| `--ui-thread` | hardal | süs dikişi: yanında düz çerçeve veya dolu zemin vardır |
| `--ui-thread-strong` | koyu hardal (açık temada yüzeyde ≥3:1) | dikiş bir kontrolün **tek** sınırıysa |
| `--ui-thread-on-ink` | ters iplik | zemini `--ui-text` olan dokuma etiket üstünde |
| `--ui-stitch`, `-strong`, `-on-ink` | `1px dashed` + iplik | `border*` / `outline` değeri |
| `--ui-stitch-baste` | `2px dashed` | teyel: kaydedilmemiş değişiklik |
| `--ui-stitch-run-x`, `-run-y` | koşu dikişi deseni | `background-image`; kenarlık kullanılamayan şekiller |
| `--ui-stitch-bias`, `-bias-on-ink` | verev iplik deseni | overlok kenarı |
| `--ui-stitch-bias-quiet` | ton-üstü-ton verev (yüzey rengi iplik) | kaydırma çubuğu |
| `--ui-stitch-tone`, `--ui-stitch-run-tone` | `currentColor` tonunda dikiş / koşu deseni | tablo içi ton etiketi, durum askı etiketi |
| `--ui-stitch-quiet` | `1px dashed` + grup çizgisi | tonsuz tablo içi kart (`.blCellChip`, `.blCellMfr`) |
| `--ui-stitch-run-y-on-ink`, `--ui-stitch-baste-y`, `-baste-y-on-ink` | dikey koşu / teyel deseni | seçim şeridi dolgusu, satır teyeli |
| `--ui-tag-hole` | `currentColor` delik | askı etiketi deliği (Koleksiyon durumu) |
| `--ui-knit-mask` | ilmek maskesi | örülen sıra (yükleme / ilerleme) |
| `--ui-motion-knit` | süre | örülen sıranın tek döngüsü |
| `--ui-tag-eyelet`, `--ui-tag-shadow` | halkalı delik deseni, etiket gölgesi | bildirim askı etiketi (gölge `--ui-shadow-color` ile, etiket biçimini izler) |
| `--ui-jacquard-baklava`, `-yildiz`, `-zikzak` (+ `-thread`) | birim hücreli SVG maske | jakar bordürü (zemin = vurgu, `-thread` = iplik; renk bileşende `background`) |

`border*` ve `outline` yalnız `var(--ui-stitch…)` tam değeriyle dikiş çizer
(`ui-manifest-contract` → `sharedStitch`). Ham `dashed`, tokensız iplik rengi,
modül CSS'inde dikiş ve bileşen CSS'inde `gradient(` yasaktır; desen gerekiyorsa
`ui-tokens.css` custom property'si olarak tanımlanır. Bileşik tokenlar `:root`'ta
çözülür: bir bileşende iplik rengini değiştirmek için `--ui-thread`'i değil,
bileşik tokenı o bileşende yeniden tanımla. Tek sınırı dikiş olan kontrol
`-strong` iplik kullanır (WCAG 1.4.11); odak halkası her zaman
`2px solid var(--ui-accent)` kalır, dikiş odak göstergesi değildir.

### 10.2 Dikiş sözlüğü

| Dikiş | Çizim | Anlam / yer |
| --- | --- | --- |
| Düz dikiş | `--ui-stitch*` çerçeve | dikili etiket: birincil buton, durum etiketi, küçük etiketler, sütun filtresi, seçim kutusu, tablo içi etiketler |
| İç dikiş | düz çerçeve + içeride `outline` dikiş | giriş alanları (tarih alanında kabı), ikincil buton |
| Teyel | uzun kesik çizgi | kaydedilmemiş değişiklik (geçici dikiş) |
| Çift iğne | iki paralel dikiş | kenar bitişi: KPI şeridi ve kart altı |
| Yama | dikişli iç çerçeve, yumuşak zemin | boş durum |
| Overlok / verev | çapraz iplik deseni | panel kenarı, kaydırma çubuğu tutamağı |
| Dokuma etiket | `--ui-text` zemin, açık yazı, `-on-ink` dikiş | onay/bildirim başlığı, ipucu balonu, sekme sayacı (beden etiketi) |
| Askı etiketi | sivri uçlu etiket + delik + iplik (tablo satırında kare delik) | durum gösterimi, bildirim pencereleri |
| Toplu iğne | iplik renkli iğne başı | sabitlenmiş satır/sütun |
| Örülen sıra | ilmek maskesi | yükleme ve ilerleme |
| Jakar bordürü | baklava deseni | gezinme rayı bordürü |

Kontrol ayrıntıları (her biri `ui-components.css`'te tek ortak kural; dikiş odakta
`:focus-visible` / `:focus` / `:focus-within` ile odak halkasına yer bırakır):

- **Butonlar:** birincil dolu zeminde `-on-ink` iç dikiş taşır. İkincil iç dikiş
  tek ortak kuraldadır: ortak çerçeveli düğmeler (`.navActionBtn`, `.tbtn`, `.upl-btn`,
  `.lflButton`, `.cpaBtn`), tablo araç çubuğu, hızlı filtreler (`.kpiGroupLabel`, `.workspaceQuickRow .kpi`,
  `.gfKpi`, `.mfpStat`), görünüm ön ayarı, modül düğmeleri, Not Defteri'nin "Yeni not" düğmesi,
  Koleksiyon sütun filtresinin sıralama düğmeleri, formül/hızlı filtre diyalog düğmeleri (`.fcBtn`,
  ortak düz çerçeveyle) ve Genel Bakış saat paneli düğmeleri. Simge düğmeleri (üst çubuk, tablo araç
  çubuğu, sayfalama, not silme, CP kural stüdyosu `.cpaIconBtn`) aynı dikişi -3px payla taşır.
  Bölümlü seçicide seçili parça tek görünümdür: `--ui-selected` zemin + `--ui-selected-ink` metin +
  iç dikiş (dolu vurgu yalnız birincil eylemdir). Kanonik segment listesi ile dikiş listesi aynı
  grupları kapsar; `ui-manifest-contract.test.js` farkı yakalar.
  Hızlı filtrede başlığın yanında kalan seçili değer (`.kpiGroup>.kpi.active`) ikincil süs dikişi
  değil, birincil gibi dikişli etikettir: vurgu zemini + `-on-ink` iç dikiş, başlıkla aynı 28px
  yükseklik ve başlıkla aynı okunur metin (büyük harf yok); CP, Siparişler ve Koleksiyon tek kuraldır.
  Hariç: menü öğeleri (Daha fazla, Görünüm ve Bağlantılar menüleri tek düz çerçeveli ailedir),
  bağlantı görünümlü düğmeler, liste satırları (seçili satır `--ui-selected` zeminidir), katlanır
  bölüm başlıkları (`.blvModuleToggle`), bilgi kartları (`.bpaTile`, `.mfpTile`), tablo satırı içindeki
  düğmeler, pasif düğmeler ve kullanıcı avatarı. (Ürün sahibi kararı 2026-12-07: ekranda dikişsiz
  düğme kalmaz.)
- **Tipografi ölçeği:** yazı boyutu yalnız `--ui-font-*` ölçeğindendir; akışkan boyut (`clamp`) iki
  ölçek tokenı arasında kalır (LFL KPI, Genel Bakış saati, nakliye yüzdesi). Tarayıcı varsayılanına
  kalan `small`/`h3`/`kbd` boyutu ve yazı tipi bileşen kuralında açıkça verilir.
- **Bölme başlığı ve boş çalışma alanı:** kenar listesi başlıkları (Fiyat Masası, Ön Maliyet,
  Otomasyonlar) gövde fontu, `--ui-font-2xs`, 700, büyük harf ve .06em aralıktır. Seçim bekleyen ana
  çalışma alanı `BLUI.stateView` yamasıdır; kenar listesinin boş satırı düz metindir.
- **Açılır liste oku:** her açılır liste aynı oku taşır: simge setindeki `i-chevron-down` çizgisi,
  tek görsel token `--ui-chevron-image` (çizgi rengi temanın `--ui-text-muted` değeri), `--ui-chevron-size`
  (14px). Yerel tek satırlı `select` platform okunu bırakır (`appearance:none` + `--ui-chevron-image`,
  sağ boşluk ok + `--ui-space-3`);
  kural `@layer bl-control-glyph` içinde `!important`'tır, böylece modüllerin `background` kısayolu oku
  silemez. Durum rozeti (`.kolStatusNoArrow`) oksuz, çoklu/liste kutusu select'ler ve Windows yüksek
  kontrast (`forced-colors`) yerel çizimdedir. Özel tetikleyicide ok glif metni değildir: boş
  `<span class="uiChevron" aria-hidden="true">` ya da tetikleyicinin `::after`'ı aynı görseli zemin olarak
  çizer (maske katmanı yok); simge setinden gelen oklar da aynı boyutu (`--ui-chevron-size`), 1.75
  çizgi kalınlığını ve `--ui-chevron-color` rengini alır; modül CSS'i ok boyutu yazmaz. Sütun filtresi
  üçgeni, Backlog boyut filtresi ve ▸/▾ aç-kapa okları açılır liste değildir, kendi kurallarında kalır.
- **Saat şeridi:** Genel Bakış saat şeridi tek satırdır; sığmayan çip yarım görünmez, alt satıra
  kayıp gizlenir ve yerini saat panelini açan `+N` çipi alır (ölçüm yalnız şerit boyutu değişince).
- **Alanlar:** ızgara hücresi editörleri (`td`), pasif ve salt okunur alanlar dikişsizdir.
- **Seçim kutusu:** boş kutu `--ui-surface` + `-strong` dikiş (tek sınır), işaretli/kısmi kutu
  `--ui-text` zemin + `-on-ink` dikiş. Tablo içindeki 14px kutular dahil tek bloktur; satır
  seçim şeridi bu bloğun dışındadır.
- **İpucu:** düz metin ipuçları dokuma etikettir. Seri/durum rengi taşıyan grafik ipuçları
  okunurluk için yüzey zeminde, tek ortak çerçeve kuralıyla kalır.
- **Kaydırma çubuğu:** 10px olukta ince (4px), temaya göre yumuşak tutamak (`--ui-scrollbar-thumb`).
  Fare çubuğun kenarına `--ui-scrollbar-reach-distance` (28px) kadar yaklaşınca Motion+ en içteki
  kapsayıcıya `data-bl-scroll-reach` eksenini yazar; tutamak yalnız o eksende içeri (fareye) doğru
  şişip oluğu doldurur, `--ui-scrollbar-thumb-reach` tonuna geçer ve ton-üstü-ton verev dikişini
  (`--ui-scrollbar-stitch` → `--ui-stitch-bias-quiet`; hardal iplik burada kullanılmaz) gösterir; sürüklenirken vurgu rengindedir. Kalınlık kapsayıcıdaki
  kayıtlı ve **miras alınmayan** `--ui-scrollbar-size-x/-y` özelliğinde canlanır, tutamak onu
  `inherit` ile okur (miras alınsaydı her karede bütün alt ağaç yeniden stillenirdi). Hareket
  kapalıyken şişme anlıktır. Global `scrollbar-color` / `scrollbar-width` kullanılmaz; Chromium'da
  bunlar `::-webkit-scrollbar` çizimini kapatır.
- **Teyel:** kaydedilmemiş tablo satırı (`tr.rowDirty`) ve lisans kartı satırı (`.lcRow.isDirty`)
  sol kenarda tek ortak kuralla dikey teyel (`--ui-stitch-baste-y`) taşır; seçim şeridi olan
  tablolarda teyel şeridin ortasına düşer, seçili satırda dolgunun üstünde ters iplik
  (`:checked::after`, `-baste-y-on-ink`) olur. Fiyat Masası hücresi (`td.pdCell.isUnsaved`)
  alan teyelidir: giriş kutusunda `outline:var(--ui-stitch-baste)`, odakta odak halkası.
  Teyel uyarı değildir; uyarı/aykırı değer (`isOutlier`) zemin tonuyla ayrı kalır.

Tablo ayrıntıları (her biri tek ortak kural; şerit genişliği, tutamak ve isabet alanları aynen):

- **Çizgi başlık:** başlık bantları yüzey zeminindedir (`--ui-header-bg`, `--ui-group-header-bg`
  her iki temada `--ui-surface`'e bağlı); sütun başlığı satırının altında `inset 0 -2px 0 --ui-text`,
  grup satırının altında 1px `--ui-group-divider`, grup yazısı `--ui-text-muted`. Çizgi inset
  gölgedir: yapışkan ofseti ve başlık yüksekliği değişmez.
- **Sütun ayracı:** CP, Siparişler ve Koleksiyon'da alt başlıklar arasındaki çizgi, yeniden
  boyutlandırma tutamağının (`.colResizer::after`) dikey koşu dikişidir; grup sınırında
  (`th.groupBoundary`) grup çizgisi kalır. Diğer tablolarda düz ayraç sürer.
- **Sütun filtresi:** `.thFilterBtn` çerçevesizdir; ▾ doğrudan `--ui-thread-strong` iplik
  rengindedir. Etkin filtrede ok metin yüksekliğine büyür: içi beyaz, kenarı dikişli üçgen
  (`--ui-filter-mark-active`, açık/koyu tema için iplik rengiyle iki SVG token).
- **Seçim şeridi:** boşta ortada dikey koşu dikişi; seçili satırda `--ui-accent` dolgu üstünde
  ters iplik, kısmi seçimde (başlık) dolgunun yüzeyle karışımı.
- **Tablo içi etiketler:** ton etiketleri ve kartlar ton kutusunu korur, sınırı dikiştir;
  koyu parça etiketi (`.blCellPart`) dokuma etikettir.
- **Durum askı etiketi:** `.badge` (tüm `b-*` tonları) sivri sol uçlu, delikli, üst/alt ton koşu
  dikişli etikettir; ton kuralları yalnız renk verir. Sivri uç `clip-path` **değildir**: etiketin
  zemin rengini miras alan, 45° döndürülmüş karedir (`.badge::after`). Kırpma her etikette ayrı bir
  maske çizdirir; döndürülmüş kare tek dolgudur. Bu yüzden ton zeminleri **opak** olmalıdır
  (koyu temada `--ui-success-bg` / `-danger-bg` / `-warning-bg` yüzeyle karışımdır); yarı saydam
  zemin uçla gövdenin üst üste bindiği üçgende çift karışım izi bırakır.
  **Tablo satırında (`table tbody .badge`) delik kare kalır** (yuvarlak delik etiket başına bir
  kırpma maskesidir); koşu dikişi ve sivri uç Koleksiyon durumuyla aynıdır (ürün sahibi kararı
  2026-12-07). Ölçüm (30k satır, kaydırma rasteri): dikişli + kırpmalı etiket Main'e göre ≈ +%22;
  kırpmasız döndürülmüş uç Main'e yakın; satır içi koşu dikişinin ek maliyeti PR'da ölçülür. Yeni
  bir satır içi süs eklenirken aynı ölçüm tekrarlanır (§3.2 L2). Lojistik özet hücresi
  (`.cpLogisticSummaryItem .badge`) taşmayı `overflow:clip` + 8px kırpma payıyla keser; uç kesilmez.
  **Başlık süsleri ölçülmüş bir maliyettir:** dikişli sütun ayracı ve mürekkep alt çizgi (8.0.38'de
  ayrıca kesikli filtre kutusu) başlık etiket katmanlarının rasterini artırır (aynı ölçümde toplam kaydırma
  rasteri CP ≈ +%15, Siparişler ≈ +%10; kare süresi ve ana iş parçacığı değişmez). Kesikli
  kenarlık, düz çizgi ve bit eşlem karo denendi, Main'e eşitlenmedi. Ürün sahibi bu sınırı
  2026-12-07'de açıkça kabul etti; kabul yalnız bu sınır içindir, başlığa yeni süs eklemek
  yeniden ölçüm ve yeni karar ister.
  Koleksiyon durumu bir seçim kutusudur (`select` sözde öğe taşıyamaz), sivri ucu `clip-path` ile
  kalır: odakta kesik uç kalkar, odak halkası tam görünür; kullanıcı rengi (`--kol-status-color`)
  değişmez. Metin rengi %55 durum rengi + %45 `--ui-text` karışımıdır: yerleşik 12 durum rengi
  iki temada da ≥4.5:1 kontrast verir (önceki %72 payda açık temada "Sipariş Onayda" 3.44:1 idi).
- **Toplu iğne:** sabitlenmiş satır göstergesidir (ürün kararı 2026-12-12; CP Tracker,
  Siparişler, Koleksiyon). Ortak kaynak `public/row-pins.js` (`BLRowPins`); tablo kablolaması
  app-main'deki `rowPin*` fonksiyonlarıdır, modül kendi pin çizimini eklemez.
  - Satır başı `.blPinBtn`: ortak `#i-pin` simgesi (iplik renkli iğne başı + verev iğne; daire
    SVG'dedir, CSS köşesiz kalır) yalnız sabitli satırdadır; `--ui-thread-strong` dolu baş.
    Sabitlenmemiş satırın iğnesi, her uygun satırda gizli duran `td.chkCell::after`'dır (SVG'siz;
    glif `--ui-pin-mask` maskesi; Koleksiyon renk opsiyonunda yok). Satır `:hover`/`:focus-within`
    iken yalnız `visibility` değişir: betik, DOM/kutu değişimi ve yerleşim yoktur; tık hücrenin
    sağdaki 20px iğne bölgesine düşerse sabitler (`rowPinRailClick`). Satıra düğme koymak, düğmeyi
    satıra taşımak, başlıkta imleci izleyen bir düğme ya da kutuyu hover'da oluşturmak sanal
    boyamayı veya imleç tablodayken kaydırmayı ölçülebilir biçimde yavaşlatıyordu. Değişiklik işareti `.hasChange` Koleksiyon "değiştirildi"
    köşesiyle aynı accent üçgen köşedir; ayrıntıyı `title` ipucu taşır.
  - Blok: tablonun başında `tr.blPinBand` (colspan bant: başlık, sayı, uyarı/bilgi/tamam çipleri,
    eylem bağlantıları) + `tr.blPinnedRow` satırları (`--ui-thread` %8, Koleksiyon ana kaydı %13
    iplik tonu). Blok sonu `tr.blPinnedLast` kesik iplik alt kenarı + koşu dikişidir.
  - Filtre dışında kalıp "Göster" ile gelen satır `.blPinnedOutside` (hücre opaklığı .72).
  - KPI/hızlı filtre çipi `.kpi.blPinChip` (`::before` iplik çubuğu; kutu gölgesi yok); başlık
    işareti `.blPinHeadGlyph` aynı simgedir. Blok sonu dikişi `--ui-stitch-strong` tokenıdır.
  - CP/Siparişler seçim sütunu iğne için 20px genişler (`ROW_PIN_RAIL_EXTRA`); seçim şeridi
    8px kalır. Koleksiyon iğnesi satır numarası oluğunda durur (oluk 68px).
  Dondurulmuş sütunlar ayrı kalır (`.blFreezePaneDivider`); sabitlenmiş sütun göstergesi yoktur.

Pencere ve yüzey ayrıntıları:

- **Bildirim (askı etiketi):** kısa bildirim `.uiFeedback` kesik sol köşeli etikettir; üst ve alt
  kenarda koşu dikişi, sol ortada gölgesiz delik + iplik. Gölge bölgeden (`--ui-tag-shadow`)
  gelir, kutu gölgesi yoktur. Ton renk + simge + tür etiketiyle ayrılır; tür etiketi
  (`.uiFeedbackKind`) dokuma etikettir, başarı/uyarı/hatada zemini tondur. Kapatma düğmesi
  dikişli küçük karedir. İşlem/ilerleme penceresi (`.uiFeedbackSurface:not(.uiFeedback)`)
  düz çerçeve + overlay gölgesi + iç dikiştir.
- **Boş durum (yama):** `.uiState--empty` ortak çerçeve listesinin dışındadır;
  `--ui-surface-soft` zemin + `-strong` iç dikiş.
- **Çift iğne:** yalnız KPI şeridi (`.bpaHero`, `.lflKpiGrid`) ve ana sayfa içerik
  bloklarının altında; tek tek kartlarda yoktur.
- **Overlok:** yalnız sağdan açılan çekmecelerin serbest kenarında (`.blDetailDrawerPanel`,
  `.bpaDrawer`, `.blvFilterDrawer`): 9px verev şerit + 1px grup çizgisi. Ortadaki
  pencereler ve sabit paneller düz kenarlıdır.
- **Örülen sıra:** belirsiz bekleme (`.plmOpsBar[aria-valuetext]`, yükleme bildirimi
  işareti); belirli ilerleme (`aria-valuenow`) ve native `progress` düzdür. Açılış ve
  durum kutusundaki Thinking Orb onaylı istisna olarak kalır (§6).
- **Jakar bordürü:** rayın ayağında, Görünüm düğmesinin üstünde tek baklava sırası
  (`.railFoot` iki maskeli pseudo); `data-rail="min"` ve hover genişlemede aynı kural.
  Giriş ekranı marka paneli roba: üstte zikzak/yıldız/baklava, altta zikzak (yalnız
  `giris.css` + mevcut tokenlar; yeni varlık yok). Giriş alanları iç dikiş, giriş
  düğmesi dikişli birincil.

Satır seçim şeridi 8px genişliğini ve davranışını korur; yalnız çizimi dikiştir.
Durum, dikiş veya renkle tek başına anlatılmaz: metin, simge veya sayı eşlik eder.

### 10.3 Uygulama durumu

Dil aşamalı uygulanır; uygulanmamış satır hedefi tanımlar, mevcut davranışı değil.

- [x] Temel: melanj + petrol palet, iplik ve dikiş tokenları, guard.
- [x] Kontroller: buton, alan, küçük etiket, seçim kutusu, ipucu, sekme sayacı, kaydırma çubuğu, seçili menü.
- [x] Tablolar: çizgi başlık, sütun ayracı, sütun filtresi, seçim şeridi, tablo içi etiket, durum etiketi, teyel, toplu iğne (sabitlenmiş satır; §10.2).
- [x] Pencere ve yüzeyler: bildirim, boş durum, çift iğne, overlok, yükleme, jakar bordürü, giriş ekranı (onay: ortak onay penceresi yok, pencere başlıkları tam başlıktır; KPI şeridi bitişik şerit düzeni modül düzeni gerektirdiğinden beklemede).
- [x] Yazı: Sofia Sans ailesi + kod/rakam için Martian Mono.

## Kullanıcı işareti ve güncel iş akışları

Kare BL işaretinin ince çerçevesi `icons/icon-mark.png` görseline dahildir.
Windows görev çubuğu, pencere ve kısayol simgeleri aynı açık gri kareyi
`buyerlog.ico` dosyasından kullanır. Giriş ve uygulama içindeki kullanıcı
avatarları logo ile aynı düz zemin, harf ve 1px çerçeve renklerini kullanır.
Karanlık arayüzde açık gri plaka ve koyu harfler görünür. Aydınlık
arayüz için logo `--ui-mark-filter` ile tersine çevrilir. Avatarın tema
değerleri aynı renkleri doğrudan baş harflere ve plakaya uygular.

Satır sıklığı, istisna kutusu, fiyat kaynağı, toplu işlem ve kayıt/ilerleme
yüzeyleri de `ui-components.css` sahibidir; modül CSS dosyaları yalnız ölçü ve
yerleşim taşır. Kullanıcıya bağlı sıklık ayarı yazı ölçeğinden bağımsızdır.

**Paylaşılan bulanık arka plan:** Sidebar hover/klavye ve dialog açılışlarında `--ui-backdrop-blur` ile hafif siyah `--ui-backdrop-tint` birlikte kullanılır. Karartma tek kalıcı `.blWorkspaceBlur` katmanındadır; dialog scrimleri şeffaf kalır, iç içe açılışlar karartmayı katlamaz. Katman açılış/kapanışta `backdrop-filter` ve `opacity` geçişini Motion+ süresiyle yapar. Geçici genişleyen sidebar `--ui-shadow-rail` ile çalışma alanına hafif kenar gölgesi düşürür. Yazılım çiziminde blur kapalıdır; aynı karartma açılıp kapanır. Sidebar genişliği aynı ortak süre/easing ile değişir; reduced-motion her ikisini durdurur. Bu iki ortak kontrol, transform/opacity kuralının sınırlı istisnalarıdır.

Sol menü işaretinin ve üst çubuk kullanıcı düğmesinin dış kutusu 34px, görünen plaka yaklaşık 30px olur. Açılış genel kültür ekranındaki Breathing Orb, 7.0.294 gibi durum metninin solunda 64px ve 12px sağ boşlukla gösterilir.
