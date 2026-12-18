# PLM veri katmanı (server/lib/plm)

> Bu dosyanın `main` dalında bulunması **"PLM temeli birleşti"** işaretidir.
> PLM'den okuyan her yeni özellik bu katmanın fetcher'larını kullanır; CoreNectum'a
> doğrudan `fetch` yazılmaz, yeni bir HTTP istemcisi açılmaz.
>
> Bu belgede gerçek değer yoktur: kodlar, adlar ve örnekler uydurmadır. Depo
> herkese açıktır; gerçek model/kumaş/tedarikçi kodu, kişi adı veya PLM yanıtı
> commit edilmez.

## 1 · Mimari

```
public/*  ──HTTP──▶  server/routes/plm-data-routes.js   (yetki + girdi + yanıt)
                              │
                              ▼
                     server/lib/plm/index.js            (tek giriş: require('./lib/plm'))
                       ├─ plm-endpoints.js   uç nokta kaydı + ALLOWED_ENDPOINTS + salt-okuma bekçisi
                       ├─ plm-client.js      tek HTTP istemcisi (iki şerit, önbellek, hata/zaman aşımı)
                       ├─ plm-normalize.js   saf normalize kuralları
                       ├─ plm-fetchers.js    uç başına fetcher + normalize edici
                       ├─ plm-license.js     lisans çözümü (saf)
                       └─ plm-style-card.js  model kartı toplayıcısı (A,B,C,D,E,G,renk)
```

- **Yalnız okuma.** Kayıttaki her eylem `Get…` ile başlar. `assertReadOnlyRegistry()`
  modül yüklenirken çalışır; `Create/Update/Delete/Save/Set/Assign/Publish/Bulk/Run…`
  adlı bir uç eklenirse uygulama açılmaz. Adı yazma fiiliyle başlayan iki eski
  **okuma** ucu sabit istisnadır (`LEGACY_WRITE_NAMED_READS`):
  `ReportOperations/CreateTechnicalSheetReport` (PDF rapor üretir, PLM verisini
  değiştirmez) ve `StyleMainInformation/SetStyleChildStyleColorAssociation`
  (GET; "Set" = set ürün). Bu listeye ekleme yapılmaz.
- **Kimlik doğrulama.** Bearer token yalnız sunucu RAM'indedir
  (`corenectum-api-settings`). 401/403 o anki token kuşağını reddedilmiş işaretler
  (`markTokenRejected(generation)`); hata nesnesi token değeri taşımaz.
- **İki şerit.**
  - *Sıralı şerit* (`client.call`, eşzamanlılık **1**): yeni fetcher'lar. Aynı anahtarlı
    eşzamanlı çağrılar tek isteği paylaşır. PLM'yi boğmamak için bilinçli olarak sıralıdır.
  - *Toplu şerit* (`client.postJson/getJson/postBuffer`, üst sınır **8**): mevcut toplu
    hatlar (Style List partileri, görseller, istek listesi, teknik föy). Kendi ölçülmüş
    eşzamanlılıklarını korurlar (Style List 3, görsel 5, istek 5); sınır yalnız iş
    çakıştığında devreye girer. Aynı eşzamanlı okuma tek isteğe katılır (sahip, token,
    dil, gövde, sorgu, zaman aşımı ve yeniden deneme anahtarın parçasıdır); ikili rapor
    asla paylaşılmaz. Yanıt önbelleği yoktur.
- **Önbellek** (yalnız sıralı şerit): **normalize edilmiş** sonuç tutulur; ham PLM yanıtı
  (kişi adlarıyla) asla tutulmaz. Anahtar: kullanıcı + uç + gövde + sorgu + dil. LRU, en
  çok 300 kayıt, kullanıcılar arasında paylaşılmaz. Dönen nesne kopyadır.

  | varlık | TTL |
  |---|---|
  | `style` (A,B,C,D,E,G, renk, BOM, ölçü, görsel, istek) | 10 dk |
  | `list` (Style List) | 2 dk |
  | `material`, `trim`, `pattern` | 30 dk |
  | `lookup` (genericlookup, lisans karakteri) | 6 sa |

  `fresh: true` önbelleği okumaz ve yeniler ("PLM'den yenile").
  `invalidate(userId, { styleId | materialId | trimId | patternId })` varlık etiketini siler.
- **Hata/zaman aşımı.** Varsayılan 90 sn zaman aşımı, 3 deneme; 408/429/5xx ve ağ
  hatasında `350·deneme²` ms bekleme. Kodlar: `CORENECTUM_API_TOKEN_REQUIRED`,
  `CORENECTUM_API_TOKEN_INVALID`, `CORENECTUM_API_HTTP_ERROR`, `CORENECTUM_API_TIMEOUT`,
  `CORENECTUM_API_NETWORK_ERROR`, `CORENECTUM_API_INVALID_JSON`,
  `CORENECTUM_API_ENDPOINT_NOT_ALLOWED`, `CORENECTUM_API_METHOD_NOT_ALLOWED`,
  `PLM_API_UNSUCCESSFUL` (`success:false` zarfı), `PLM_REQUEST_CANCELLED` (`signal`).
- **Zarf.** Yanıt `{ data: { coreNectumResultData, message, statusType, success } }`;
  istemci `coreNectumResultData`'yı açar, normalize edici yalnız onu görür.

### Eski istemci (yalnız BOM senkronu)

`server/lib/corenectum-api-client.js` artık yalnız eski BOM kontrolünün
(`server/lib/plm-bom-sync.js`) kullandığı üç ucu tutar: `GetStyleList`,
`GetStyleBomInformation`, `SetStyleChildStyleColorAssociation`. **Kalır:** BOM
senkronunun bu katmana taşınması iptal edildi; BOM Kontrol penceresi senkronun yazdığı
yerel `plm-bom.json`'u okur. Yeni çağıran eklenmez (`tests/plm-data-layer.test.js` bekçisi).

## 2 · Kullanım

```js
const plm = require('./lib/plm');               // server/ içinden
const api = plm.forUser(req.currentUser.id);    // kullanıcıya bağlı fetcher seti
const row = await api.findStyleByPlmCode(code); // { styleId, plmCode, ... }
const general = await api.generalInfo(row.styleId, { fresh: false });
```

Ortak seçenekler (son parametre): `{ fresh, signal, language: 'tr'|'en' }`.
Kimlikler sayıdır (`styleId`, `materialId`, …); `plmCode` rakamlardan oluşan metindir.
Geçersiz girdi hemen reddedilir (`PLM_STYLE_ID_REQUIRED`, `PLM_CODE_REQUIRED`, …).
Tüm fetcher'lar `Promise` döndürür.

## 3 · Fetcher listesi

| fetcher | uç (method, path) | istek | dönüş |
|---|---|---|---|
| `styleList(params, opts)` | POST `StyleList/GetStyleList` | `styleListBody(params)` | `{ rows: StyleListRow[], totalCount }` |
| `findStyleByPlmCode(code, opts)` | ↑ | `searchText = code`, `pageSize 50`, `includeSetChildParts: true` | tek `StyleListRow`; yoksa `PLM_STYLE_NOT_FOUND` (404), birden çok styleId ise `PLM_STYLE_AMBIGUOUS` (409) |
| `generalInfo(styleId)` — **A** | POST `StyleMainInformation/GetStyleGeneralInformation` | `{ styleId }` | `General` |
| `modelInfo(styleId)` — **B** | POST `ModelMainInformation/GetStyleGeneralInformation` | `{ styleId }` | `Model` |
| `otherInfo(styleId)` — **C** | POST `StyleMainInformation/GetStyleOtherInformation` | `{ styleId }` | `Other` |
| `sizeInfo(styleId)` — **D** | POST `StyleMainInformation/GetStyleSizeInformation` | `{ styleId }` | `Size` |
| `fmhInfo(styleId)` — **E** | POST `StyleMainInformation/GetStyleFMHInformation` | `{ styleId }` | `Fmh` |
| `dateInfo(styleId)` — **G** | POST `StyleMainInformation/GetStyleDateInformation` | `{ styleId }` | `Dates` |
| `styleOptions(styleId)` | POST `StyleMainInformation/GetStyleOptions` | `{ styleId }` | `StyleOption[]` |
| `lookup(typeId)` | GET `genericlookup/get` | `?typeId=&pageMasterName=StyleMain_GeneralInformation` | `{ id, name, code }[]`; **typeId 43 engelli** (`PLM_LOOKUP_TOO_LARGE`) |
| `licenseCharacters(licenseBrandId)` | POST `LicenseCharacter/GetLicenseCharacterListByLicenseBrand` | `{ licenseBrandId }` | `{ id, name }[]` |
| `styleBomInformation(styleId)` | POST `StyleMainInformation/GetStyleBomInformation` | `{ styleId }` | `{ styleId, styleBomId, components: BomComponent[] }` |
| `styleBom(styleId)` | POST `ModelMainInformation/GetStyleBom` | `{ styleId }` | `{ versionName, componentType, componentCode, componentName, componentPlacement, quantity }[]` |
| `fabricById(materialId)` | POST `FabricOperation/GetFabricById` | `{ materialId }` | `Fabric` |
| `fabricWhereUsed(materialId, { pageNumber, pageSize, searchText })` | POST `FabricOperation/GetFabricWhereUsedList` | `{ materialId, pageNumber, pageSize, searchCriteria }` | `{ totalStyleCount, totalQuantity, rows: WhereUsed[] }` |
| `trimById(trimId)` | POST `TrimOperation/GetTrimById` | `{ trimId }` | `TrimLike` |
| `embellishmentById(trimId)` | POST `EmbellishmentOperation/GetEmbellishmentById` | `{ trimId }` | `TrimLike` |
| `measurementInfo(styleId)` | POST `StyleMainInformation/GetStyleMeasurementInformation` | `{ styleId }` | `MeasurementInfo` |
| `measurementDetail(styleId, { includePassiveSizes })` | POST `StyleMainInformation/GetStyleMeasurementDetail` | `{ styleId, includePassiveSizes }` | `MeasurementDetail` |
| `styleSizeList(styleId)` | POST `StyleMainInformation/GetStyleSizeList` | `{ styleId }` | `{ sizeId, sizeName, isMainSize, isPassive }[]` |
| `patternById(patternId)` | POST `PatternOperation/GetPatternById` | `{ patternId }` | güvenli alanlar + `patternId` |
| `patternMeasurementInfo(patternId)` | POST `PatternOperation/GetPatternMeasurementInformation` | `{ patternId }` | güvenli alanlar + `sizeRangeId/Name`, `productSizeId/Code` |
| `patternMeasurementDetail(patternId)` | POST `PatternOperation/GetPatternMeasurementDetail` | `{ patternId }` | `{ unit, poms: PatternPom[] }` |
| `patternWhereUsed(patternId, { pageNumber, pageSize })` | POST `PatternOperation/GetPatternWhereUsedList` | `{ patternId, pageNumber, pageSize }` | `{ totalCount, rows: WhereUsed[] }` |
| `styleImages(styleId)` | POST `StyleMainInformation/GetStyleImages` | `{ styleId }` | `parseStyleImages` çıktısı |
| `requestList(styleId)` | POST `Request/GetRequestList` | `requestListBody(styleId)` | `parseRequestList` çıktısı (numune talebi ekranının eski biçimi, kimlikler metin), kişi alanları (`responsibleUserName`, `approverUserName`) düşürülmüş |
| `setChildColorAssociation(setStyleId)` | GET `StyleMainInformation/SetStyleChildStyleColorAssociation` | `?styleId=` | `childStyleAssociations` çıktısı |
| `technicalSheet(styleId, language)` | POST `ReportOperations/CreateTechnicalSheetReport` (toplu şerit, ikili) | `{ styleId, languageId }` (tr=1, en=2) | `{ buffer, contentType, status }` |
| `invalidateStyle(styleId)` | — | — | silinen önbellek kaydı sayısı |

**Bilinçli olarak yok:** `GetStyleResponsibleInformation` (sorumlu kişi adları BL'ye alınmaz).

`styleListBody({ pageNumber, pageSize, filters, searchText, includeSetChildParts })`:
`filters[] = { column, operator, value }`; kolon adı `^[A-Za-z][A-Za-z0-9]*$`, operatör
yalnız `0` (eşit) veya `10` (listede; değer dizi ya da virgüllü metin), `pageSize` en çok
200, `searchCriteria.columnNames = ['plmCode','styleName']`, `favoriteGroupId: null`.

`LOOKUP_TYPES` (typeId): `IP_STATE 24`, `WORKFLOW_STATUS 34`, `PRODUCT_MAIN_GROUP 36`,
`GENDER 37`, `EXTERNAL_BRAND 38`, `INTERNAL_BRAND 39`, `PHASE 44`, `DESIGN_SOURCE 50`,
`PRODUCT_FEATURES 52`, `FIT 53`, `PRODUCT_TYPE 64`, `LICENSE_BRAND 66`, `SPECIAL_PERIOD 67`,
`STAGE 90`, `PRODUCT_MAIN_DEFINITION_STATUS 95`, `LABEL_SILHOUETTE 96`, `YES_NO 113`,
`RFID_FEATURE 114`, `YES_NO_ALT 122`, `CE 124`, `CE_DETAIL 125`. `43` (hat, çok büyük) engelli.

### Dönüş alanları (PLM adlarıyla)

- **StyleListRow:** `styleId, plmCode, specialCode, styleName, mainFabricInfo,
  isSetChildPart, setParentStyleId, suggestedLicenseBrandId/Name, isLicenseCompatible,
  colors[{ name, colorCode, hexCode, pantone }]` + `season*, workflowStatus*, orderStatus*,
  merchSubGroup*, merchGroup*, merchBrandAgeGroup*, buyerGroup*, productType*,
  productMainDefinition*, productCategory*, line*, brand*, gender*, ageGroup*, stage*`
  ailesinin `…Id` / `…Name` / `…Code` alanları.
- **General (A):** `styleId, plmCode, lcwCode, styleName, brandId/Name, merchGroupId/Name,
  merchBrandAgeGroupId/Name, merchSubGroupId/Name, buyerGroupId/Name, productCategoryId/Name,
  productMainDefinitionId/Name, internalBrandId/Name, externalBrandId/Name, ageGroupId/Name,
  genderId/Name, workflowStatusId/Name, styleTypeId/Name, numberOfComponent, seasonId/Name,
  lineId/Name, licenseBrandId/Code/Name, licenseCharacterId/Name, isLicenseCompatible,
  suggestedLicenseBrandId/Name, rfIdTypeId/Name, rfIdTrimId/Name, rfIdTypes[], rfIdTrims[],
  shoppingCodeDetails[], isPack, quantity, mainMaterialId/Name, mainMaterialCategoryId,
  isExcludedStyleForMeasurement, isExcludedStyleForRfIdType`.
- **Model (B):** `styleId, plmCode, lcwCode, styleName, productName, orderInfo, createdDate,
  styleTypeId/Name, materialId/Name, materialMainCategoryId, fitThreeDimensionsValue, blockFit,
  workFlowStatusId/Name, isSet, childCount, componentCount, copiedFrom{styleId,styleName,plmCode},
  parentStyle{…}, styleImages[{ imageUrl, isDefault, imageType, imageName }],
  styleOptions[{ id, name, hexCode, pantone, colorCode }], childs[Model]` (tek seviye).
  `createdBy` ve diğer kişi alanları yoktur.
- **Other (C):** `stageId/Name, criticalFeatureIds/Names, specificationIds/Names, phaseIds/Names,
  specialPeriodIds/Names, productMainDefinitionStatusId/Name, productMainDefinitionDescription,
  labelSilhouetteValueId/Name, stylePatternStatuId/Name, isSensetiveFabric, mixAssortmentId/Name,
  isHasSideSeams, isHasWaistBandOrBelt, isMetalDetectorExempt, materialTechnologistControlId/Name,
  rfIdFeatureIds/Names, washInformationId/Name, ceSignId/Name, ceSignDetailId/Name,
  fileDeliveryMeetStatusId/Name, isFastTrack, isRFPO, isProductMainDefinitionCompatible,
  productMainDefinitionAnalysisScore, showCeSignAiWarning, copiedFrom`.
- **Size (D):** `blockFitId/Name, fitThreeDimensionValueId/Name, technicalMeetNotes,
  modelFitReference, styleRiskStatus, modelRiskNote, patternId` (`patternId = blockFitId`,
  kalıp kütüphanesi kimliği).
- **Fmh (E):** `designSourceId/Name/Description, aiPrompt, ipStateId/Name/Description,
  ipStateDescriptionLookupId/Name, resendFMHApproval, inspirationSourceInternetId/Name,
  supplierCollectionDetailId/Name, shoppingCodeIds/Names, shoppingCodeReason,
  shoppingSelectionReasonId/Name`.
- **Dates (G):** `createdDate, modifiedDate, ipStateApprovalDate,
  productMainDefinitionApprovalDate, materialTechnologistDate, deliveryDate` (PLM metni).
- **StyleOption:** `styleOptionId, optionId, code, name, colorId, color,
  colorDetail{ name, hexCode ('#RRGGBB' ya da ''), colorCode, pantone }, colorFamily,
  colorSubType, colorProperty, line, operationalStatu, optionStatu, orderCode, imageUrl`.
- **BomComponent:** `styleBomComponentId, componentType, componentId, componentCode,
  componentName, mainCategoryName, categoryGroupName, categoryName, weight,
  compositionTypeNames[], labelPlacementName, isMain, description, prefix, gauge, quantity,
  library` — `library` = `{ kind:'material', materialId }` | `{ kind:'trim'|'embellishment',
  trimId }` | `null`; ilgili kütüphane fetcher'ına doğrudan verilir. `quantity` sarfiyat değildir.
- **Fabric:** `materialId, code, name, weight, weightUOMId, width, widthUOMId, pus, fine,
  loopLength, warpCount, weftCount, materialCompositionList[{ compositionTypeId,
  compositionTypeName, rate }], materialYarnList[], finishTypeName, sustainableContentName,
  categoryGroup, category`.
- **WhereUsed:** `styleId, plmCode, styleName, seasonName, quantity, workflowStatusName,
  buyerGroupName` (desen ucunda ek güvenli alanlar).
- **TrimLike:** güvenli alanlar + `trimId, categoryName, categoryGroupName, mainCategoryName,
  graphicApprovalStatusId/Name, licenseBrandId/Name, licenseCharacterId/Name,
  workflowStatusId/Name` (şema tam yakalanmadı).
- **MeasurementInfo:** `styleMeasurementId, productSizeId/Code, sizeRangeId/Name,
  fitThreeDimensionValueName, blockFitId/Name, technicalMeetingNotes, modelRiskNote,
  createdDate, modifiedDate, createdDateIso, modifiedDateIso, latestRevisionNumber,
  basedOnRevisionNumber` (tarih "g.a.yyyy" metni; `…Iso` = `YYYY-MM-DD` ya da `null`).
- **MeasurementDetail:** `styleMeasurementId, baseProductSizeId, baseProductSizeCode,
  sizeColumns[{ productSizeId, productSizeCode, isPassive }], hasPassiveSizes,
  passiveProductSizeIds[], unit, poms[]`. Pom: `key (= styleMeasurementPomId; pomCode tekrar
  edebilir), sequence, pomId, styleMeasurementPomId, pomCode, pomName, description,
  descriptionEn, pomPartId/Name, gradeRuleId/Name, toleranceMinusMetric, tolerancePlusMetric,
  sizeValues[{ productSizeId, productSizeCode, pomSizeValue, gradeRuleSizeValue, isDeleted }]`.
  `baseProductSizeCode` yanıtta yoksa önce sütunlardan, sonra beden değerlerinden çözülür.
  `unit = 'cm'` **[Hipotez]**: PLM ekranında birim gösterilmiyor.

## 4 · Normalize kuralları (plm-normalize.js)

| tür | kural |
|---|---|
| metin | `\u0000` atılır, baş/son boşluk kırpılır (PLM dolgu boşluğu: `" No License"`), boş = `""`; nesne metin sayılmaz |
| kimlik (`…Id`) | pozitif güvenli tamsayı, değilse `null` (0 = girilmemiş) |
| sayı | `num`: sonlu sayı ya da `null`; `positiveNum`: fiziksel ölçüde 0 → `null` (en, gramaj, ağırlık) |
| `is…`/`has…` | **üç durumlu**: `true` / `false` / `null`. `null` = PLM'de girilmemiş; `false`'a çevrilmez |
| tarih | PLM metni korunur; ölçü bilgisi tarihleri ayrıca `dmyToIso` ile ISO'ya |
| hex | `#RRGGBB` (büyük harf) ya da `""` |
| liste | `idList`/`textList`: dizi ya da virgüllü metin |
| kişi alanı | **hiç kopyalanmaz.** Bilinen şemalar beyaz listeyle okunur; şeması belirsiz yanıtlar `safeFields` ile okunur ve `isPersonKey` kalıbına uyan anahtar düşer (`…By`, `…ByName`, `…User…`, `…Owner`, `…Designer`, `…Responsible`, `…Merchandiser`, `…Technologist`, `…Email`, `…Phone`, `…FullName`, `designer…`, `responsible…`, `creator…`, `approver…`, `buyer`, `buyerName`, `email`, `phone` …). Statü alanı (`materialTechnologistControlName`) ve tarih (`createdDate`) kalır |

Önbelleğe yalnız bu kurallardan geçmiş çıktı girer.

## 5 · Lisans (plm-license.js)

Kaynak: **A** (`GetStyleGeneralInformation`) `licenseBrandId/Code/Name`,
`licenseCharacterId/Name`. `suggestedLicenseBrand*` yalnız PLM'in AI önerisidir; okunmaz.

| durum | koşul | BL davranışı (arka plan) |
|---|---|---|
| `unlicensed` | marka id `199`, kod `"999"` ya da ad `No License` | lisans boşaltılır (sahiplik kuralı izin verirse) |
| `resolved` | marka lisanslı + karakter dolu | ASAS değeri yazılır; karşılık yoksa yazılmaz, `untranslated` işareti |
| `needs-character` | marka lisanslı, karakter boş | pencere açılmaz; satır işaretlenir, kullanıcı PLM kartında seçer |
| `missing` | PLM'de marka yok | satıra dokunulmaz (ad tahmini kalır) |
| `unavailable` | PLM'e ulaşılamadı / model bulunamadı | satıra dokunulmaz |

Karakter adı `"Marka- Karakter"` gelebilir: marka adı biliniyorsa önek düşülür; bilinmiyorsa
yalnız `"<metin>- <metin>"` ayracı bölünür (`"Web-Hero"` gibi tireli ad bölünmez).

### İçe aktarmada lisans: PLM beklenmez (public/plm-license-resolver.js)

İçe aktarma (PLM seçili, PLM ID ile Ekle — tek ID ya da liste, senkron, PLM Excel, sürükle-bırak)
lisans için PLM'yi **beklemez**: satırlar mevcut akışla (model adından tahmin + ASAS
çevirisi) yazılır. Kayıttan sonra `kolPlmQueueLicenceRefresh` kapsamdaki modelleri arka
plan kuyruğuna verir (`BLPlmLicenseResolver.enqueue`, lazy `plmLicense`).

- **Kapsam** (`kolPlmPrepareLicences`, ağ yok): Koleksiyon'da olmayan model her zaman;
  mevcut model yalnız lisansı boşsa ve tasarım kaynağı lisanslıysa. Yalnız bu içe
  aktarmanın yazdığı satırlar (atlanan mevcut model girmez). Lisansı daha önce PLM'den
  gelen (`_plmSource.licenseSource === 'plm'`) modelde ad tahmini yazılmaz ve sorulmaz;
  sonraki senkron PLM lisansını tahminle ezmez.
- **Sıra ve iptal**: istek başına 10 model, istekler arka arkaya; sunucu da modelleri tek
  tek okur (serial şerit). Bildirimdeki "Durdur", `cancel()` ya da çalışma alanı değişimi
  açık isteği keser; sunucu istemci bağlantıyı kesince kalan modelleri okumaz. Yazılmamış
  sonuçlar atılır. İptal edilebilir PLM çağrısı birleştirmeye (dedupe) girmez.
- **Yazma**: yalnız `BLCollectionSpreadsheetBridge.batchEdit` (`source: 'plm-licence'`,
  geri alınabilir); 50 sonuçta bir ya da iş bitince. Açık pencere, `aria-busy` düğme
  (süren içe aktarma/senkron), sürükle-bırak ya da değeri değişmiş hücre editörü varken
  beklenir.
- **Sahiplik**: lisans boşsa ya da içe aktarmanın yazdığı son PLM değerine
  (`_plmValues.lisans`) eşitse yazılır (`kolPlmClassifyChanges` ile aynı kural);
  kullanıcının girdiği değer ezilmez. Yazılan değer `_plmValues.lisans` olur.
- **Değer**: aynı PLM ID'nin ASAS siparişindeki tek lisans → onaylı PLM→ASAS çevirisi →
  "olduğu gibi taşı" → ASAS kataloğunda birebir ad. Hiçbiri yoksa yazılmaz.
- **İşaret**: `needs-character` / `untranslated` satırda `_plmSource.licenseStatus`;
  License hücresi boşsa mevcut ⚠ düzeniyle açıklama gösterilir. PLM kartı karakter
  listesini (`licenseCharacters`) açar; seçim `applyChoice` ile yazılır
  (`source: 'plm-card-licence'`, çeviri yoksa ad olduğu gibi).
- **PLM'e ulaşılamazsa** (oturum yok dahil): satıra dokunulmaz, tek bildirim.

## 6 · Model kartı (plm-style-card.js + public/plm-card-engine.js)

`loadStyleCard(api, { styleId | plmCode }, { fresh, signal, language })` bölümleri sırayla
okur: `general (A), model (B), other (C), size (D), fmh (E), dates (G), options`. Bölüm hatası
`card.errors[bölüm] = { code, message }` olarak kaydedilir; oturum/iptal hatası işi durdurur;
hiçbir bölüm okunamazsa ilk hata atılır. Ek alanlar: `plmCode, styleName, license,
children` (`B.isSet` ise `childs`, kendisi hariç), `fetchedAt`.
`styleLinkFromCard(card)` → `plm-style-links` kaydı `{ plmId, styleId, styleName, specialCode, season }`.

**Alan eşlemesinin tek tablosu:** `public/plm-card-engine.js` → `PLM_CARD_FIELDS`.

| id | PLM kaynağı | BL alanı | dönüşüm |
|---|---|---|---|
| `season` | A `seasonName` | `season` | sezon kodu (`W26…` → `W26`) |
| `line` | A `lineName` | `line` | onaylı PLM→ASAS çevirisi |
| `productMainGroup` | A `brandName` | — | salt okunur |
| `merchGroup` | A `merchGroupName` | — | salt okunur |
| `merchSubGroup` | A `merchSubGroupName` | `mag` | `" - "` öncesi kod |
| `productMainDefinition` | A `productMainDefinitionName` | `productMainDefinition` | onaylı PLM→ASAS çevirisi |
| `fit` | D `fitThreeDimensionValueName` | `fit` | — |
| `blockFit` | D `blockFitName` | — | salt okunur |
| `erpCode` | A `lcwCode` | `specialCode` | — |
| `workflowStatus` | A `workflowStatusName` | — | salt okunur (BL `durum` BL'nin kendi iş akışıdır) |
| `stage` | C `stageName` | — | salt okunur |

Kural: BL boşsa doldurulur (`fill`); BL dolu ve farklıysa **ezilmez**, "BL'de X, PLM'de Y"
uyarısı ve "PLM değerini al" eylemi gösterilir (`differs`); çeviri bilinmiyorsa tahmin
yapılmaz (`untranslated`). Yazım yalnız `BLCollectionSpreadsheetBridge.batchEdit` ile olur
(geri alınabilir; satır yetkisi ve bağlı model kuralları korunur).

### Kart denetimleri (public/plm-card-checks.js)

Kartın altına iki bölüm eklenir; ikisi de yalnız gösterir, PLM'e yazmaz.

- **Ürün kartı hazırlığı** — `public/plm-product-card-readiness.js` → `fromCard(card)`.
  Zorunlu alan listesinin tek yeri `DEFAULT_REQUIRED_FIELDS`; açılan modelin kartının
  zaten okuduğu bölümlerden (A/B/D/E) hesaplanır, ek istek yok. `is…` alanında `null`
  eksik, `false` geçerlidir. Aşama adındaki sayı ≥ 5 (`5-Approved / Create Product Card`)
  ise liste gizlenir.
- **BOM kontrolü** — `public/plm-bom-control-engine.js` (K1–K14 + Y1–Y9). Kart açılınca
  **yerel** kontrol koşar: `plm-bom.json` kaydı + kartın genel bilgisi, PLM isteği yok.
  "Ayrıntılı kontrol" yalnız bu modeli okur: `generalInfo`, `modelInfo`, BOM (set ise
  çocuklar) ve kumaş/aksesuar/baskı kütüphane kayıtları (sıralı, en çok
  `MAX_LIBRARY_READS = 60`). Okunamayan veri kusur değil **doğrulanamadı**dır; kayıtlı
  BOM ana kumaş/gramaj/kompozisyon tutmadığı için Y1–Y3 yalnız ayrıntılı kontrolde
  denetlenir. Kütüphane/grafik "onaylı" değerleri bilinmediğinden
  `server/lib/plm-bom-check.js` → `APPROVAL = {}`; Y5/Y6 bu tanımlanana kadar
  doğrulanamadı döner.
- **CP BOM Kontrol penceresi** — `public/bom-control.js`, kural katmanı motorun 3.
  bölümü. Yalnız kumaş (Material) ve süsleme (Embellishment) dışındaki kalemler
  (`isCheckedItem`; sunucu `/api/plm-sync/bom/control` yükünü aynı süzgeçle daraltır ve
  kalem görselini yalnız doğrulanmış PLM ek adresiyse ve yanıtta kalem başına bir kez
  verir — `bomControlModels`). `itemMatrix` modeller
  arası kuralları her grupta (varsayılan: kategori = Ürün Klasman) ayrı çalıştırır;
  `evaluateRules` kullanıcının kalem kurallarıdır (`only` / `except` / `require` /
  `forbid`, alan + değerler; boş değer "(Boş)"). Gruplama ve kural alanları ortak alan
  sözlüğündendir. İşaret, gruplama ve kurallar kişiseldir, hesapla senkron
  `lcw.cp.bomControl.v1` altında; eski sürüm alanları korunur. Gerçek uygulama kabulü:
  `scripts/bom-control-ui-acceptance.js`.

## 7 · HTTP route'ları (plm-data-routes.js, hepsi `requireArea('koleksiyon')`)

| route | girdi | çıktı |
|---|---|---|
| `POST /api/plm/style-card` | `{ plmCode \| styleId, fresh, language }` | `{ ok, card, styleLinks }` — kayıtlı styleId eskimişse PLM koduyla yeniden çözülür; `fresh` denetim kaydı `PLM_STYLE_CARD_REFRESH` |
| `GET /api/plm/license-characters` | `?licenseBrandId=&brandName=` | `{ ok, items: { id, name, displayName }[] }` |
| `POST /api/plm/license/resolve` | `{ items: { plmId, styleId? }[] }` (en çok 100; istemci 10'ar gönderir) | `{ ok, results: { plmId, styleId, status, brand, character, token, error? }[], styleLinks }` — bağlantı kesilirse kalan modeller okunmaz |
| `POST /api/plm/season-funnel` | `{ plmCodes: string[], fresh }` (en çok 2000) | `{ ok, requested, rows, notFound, ambiguous, unreadable, errors, requests, fetchedAt }` — ayrı dosya `plm-season-funnel-routes.js`, aynı alan yetkisi; bkz. §11 |

Kumaş route'ları ayrı dosyadadır (`plm-fabric-routes.js`), bkz. §10.

`POST /api/plm/bom-check` (`plm-bom-check-routes.js`, `requireArea('koleksiyon')`):
`{ plmCode, general }` → yerel kontrol, PLM isteği yok; `{ plmCode, styleId, detail: true,
language }` → yalnız bu modeli PLM'den okur, bağlantı kesilirse kalan okumalar iptal edilir.
Çıktı `{ ok, phase, result: { findings, errors, warnings, unverified }, approval, … }`.

## 8 · Yeni uç eklerken

1. `plm-endpoints.js` `DEFS`'e `{ path, method, entity }` ekle (eylem `Get…` olmalı).
2. `plm-fetchers.js`'e beyaz listeli normalize edici + fetcher ekle; kişi alanı alma.
3. Sentetik fixture ile `tests/plm-data-layer.test.js`'e test ekle; bu belgeyi güncelle.

## 9 · Ölçü tablosu ve fark modülü (plm-olcu)

Sağ tık → **PLM Ölçü Tablosu** (Koleksiyon, CP, Siparişler). Lazy özellik
`plmMeasurement` (`perf-runtime.js`): `public/plm-measurement-diff.js` +
`public/plm-measurement.js` + `plm-measurement.css`. Yalnız okuma: route'lar
yalnız aşağıdaki temel fetcher'ları çağırır (`tests/plm-measurement-readonly-guard.test.js`).

| Katman | Dosya | Görev |
|---|---|---|
| Adaptör | `server/lib/plm-measurement-table.js` | Temel normalize çıktısını (`measurementDetail`, `patternMeasurementDetail`, `measurementInfo`, `patternWhereUsed`) ortak tablo biçimine indirir. `require`/ağ yok. |
| Fark | `public/plm-measurement-diff.js` | Saf UMD modül (`window.BLPlmMeasurementDiff` / `require`). Ağ, DOM, saat, dil bilmez. |
| Route | `server/routes/plm-measurement-routes.js` | `requireAnyArea('koleksiyon','cp','orders')`. |
| Pencere | `public/plm-measurement.js` | `BLPlmMeasurement.openForRow(row, moduleId)` / `openForPlm(plmCode, title)`. |

**Tablo biçimi** (adaptör çıktısı, fark modülünün girdisi):

```
{ source:'style'|'pattern', id, measurementId, baseSizeCode, sizeCodes[], hasPassiveSizes, unit:'cm' (varsayım),
  poms: [{ key, code, occurrence, sequence, pomId, name, description, descriptionEn, part, gradeRule,
           tolerance:{ minus, plus } (mutlak), critical (yalnız kalıp; true|false|null),
           values: { [productSizeCode]: { value, grade } } }],
  warnings: [ 'unexpectedShape'|'noPoms'|'pomWithoutCode'|'baseSizeUnknown'|'baseSizeNotInColumns'|'tooManyPoms'|'tooManySizes' ] }
```

Pasif bedenler (`passiveProductSizeIds` / `isPassive`) ve `isDeleted` hücreler
tabloya girmez; yalnız silinmiş hücrelerde görünen beden sütun olmaz.

**Açık iş — ikinci ölçü normalizer'ı:** Sarfiyat (`server/lib/corenectum-measurement-api.js`
→ `normalizeMeasurement`) aynı `GetStyleMeasurementDetail` yanıtını kendisi çözer.
Temel + bu adaptörden geçirmek denendi: sarfiyat testleri değişmeden geçti, ama
120 POM × 12 beden yanıtta çağrı başına süre 0,15 ms → ~1,0 ms çıktı (temel
normalize ~0,54 ms + adaptör ~0,70 ms). Tekrarlanabilir gerileme olduğu için
birleştirilmedi. Ortaklaştırmadan önce temel normalize ve adaptör maliyeti
düşürülmeli ya da sarfiyat temelin önbellekli `measurementDetail` fetcher'ına
taşınmalı (ağ yolu değişir; ayrı iş). Bilinen fark: sarfiyat normalizer'ı nesne
biçimli `sizeColumns` gelirse `"[object Object]"` sütunu üretir ve toleransı
işaretiyle taşır; canlı yanıtta sütunlar metin olduğundan bugün tetiklenmez.

**Fark modülü imzası** (plm-pano carry-over dahil yeniden kullanım için):

```
diffMeasurementTables(reference, target, { threshold = 0.5, toleranceSource = 'reference', criticalFirst = false })
  → { threshold, toleranceSource, baseSize:{ reference, target, changed, known },
      sizes:{ order, common, added, removed },
      rows:[{ key, code, occurrence, status:'matched'|'added'|'removed', ambiguous, critical,
              reference, target, tolerance:{ minus, plus, from },
              cells:{ [beden]:{ reference, target, delta, status, overThreshold, overTolerance } },
              maxAbsDelta, overThresholdCount, overToleranceCount }],
      summary:{ matched, added, removed, ambiguousRows, ambiguousCodes, cellsCompared, changedCells,
                overThresholdCells, overToleranceCells, rowsOverThreshold, rowsOverTolerance } }

alignMany(tables, { reference = 0, size = referansın baz bedeni, threshold, toleranceSource, criticalFirst })
  → { size, referenceIndex, threshold, toleranceSource,
      columns:[{ index, source, id, baseSizeCode, hasSize, reference }],
      rows:[{ key, code, occurrence, name, critical, ambiguous, present[], values[], deltas[], overThreshold[], overTolerance[] }] }
```

Eşleme ve fark kuralları (ürün kararıyla değiştirilebilir varsayılanlar *ile işaretli):

- POM: trim edilmiş `pomCode` + aynı kod içindeki sıra (`occurrence`, `sequence` sırası).
- *Bir kod iki tarafta farklı sayıda tekrarlanıyorsa o kodun tüm satırları `ambiguous` işaretlenir (fark yine hesaplanır).
- Beden: `productSizeCode`. Baz beden değişimi `baseSize.changed` ile bildirilir.
- Fark = target − reference, 0.01'e yuvarlanır; |fark| ≥ eşik vurgulanır (eşik 0 → her değişim).
- *Tolerans referans taraftan, yoksa diğer taraftan; yönlüdür (artış `plus`, azalış `minus`); eşitlik aşım değildir.
- Yeni/çıkan POM ve beden ayrı listelenir; kopya farkı `copiedFrom` yoksa gösterilmez.

**Route'lar** (hepsi `POST`, `fresh:true` önbelleği atlar ve `PLM_MEASUREMENT_REFRESH` yalnız model yenilemede denetlenir):

| Route | Gövde | Yanıt |
|---|---|---|
| `/api/plm/measurement/style` | `{ plmCode \| styleId, fresh, language }` | `{ style, header, table, copiedFrom, pattern:{ patternId, name }, errors{model,info,detail}, styleLinks }` |
| `/api/plm/measurement/styles` | `{ items:[{ styleId?, plmCode? }] (≤12), fresh }` | `{ results:[{ styleId, plmCode, table, error? }], styleLinks }` — yalnız ölçü detayı, sıralı |
| `/api/plm/measurement/pattern` | `{ patternId, fresh }` | `{ pattern:{ patternId, sizeRange, baseSize }, table, errors }` |
| `/api/plm/measurement/pattern/where-used` | `{ patternId, pageNumber, pageSize ≤200 }` | `{ items:[{ styleId, plmCode, styleName, season, workflowStatus }], total, pageNumber, pageSize, hasMore }` |

**WhereUsed şema varsayımı [Bilinmiyor]:** `GetPatternWhereUsedList` yanıtı
canlı yakalanmadı. Temel okuyucu `styleId`/`plmCode` taşıyan ilk diziyi satır
kabul eder; adaptör satırları `styleId` (yoksa `plmCode`) ile tekilleştirir;
`hasMore` `totalCount` varsa ona, yoksa tekilleştirmeden önceki satır sayısına göre hesaplanır. Gerçek yanıt farklı
çıkarsa yalnız temel okuyucu ve `whereUsedPage` güncellenir.

## 10 · Kumaş: standart özet, kullanan modeller, toplu alım

Hesap saf UMD motorlardadır (Node `require` + tarayıcı global); görünüm
`public/plm-fabric-card.js`'tedir. Tarayıcıda üçü `plmFabric` tembel grubundadır
(`perf-runtime.js`); modal ve CSS `plmStyleCard` grubundan gelir. PLM'ye yazma yoktur.

**Kumaş satırı:** `componentType === "Material"` (büyük/küçük harf ve Türkçe karakter
duyarsız). Kumaş kimliği `materialIdOf(row)` = `materialId`, yoksa `componentId`;
`canonicalId` baştaki `_`, `.0` ve sıfırları atar. Örgü/dokuma ayrımı **yapılmaz**:
`mainCategoryName` ne olursa olsun Material satırı kumaştır.

### `public/plm-fabric-summary.js` → `BLPlmFabricSummary`

| işlev | dönüş |
|---|---|
| `isMaterialRow(row)`, `materialIdOf(row)`, `canonicalId(v)` | kumaş satırı tanıma ve kimlik |
| `summarize(rows)` | `{ items, missingWeight, missingComposition }`; aynı materialId tek kalemde birleşir, kullanım yerleri (`description`) eklenir |
| `format(rowsOrSummary, 'tr'\|'en')` | tek satır: `Ana: Three Thread 260 gsm 65% Pamuk 35% Polyester (GÖVDE) · Ribana: …` |
| `formatItem(item, lang)`, `roleLabel(item, lang)` | tek kalem / rol etiketi |
| `signature(rowsOrSummary)` | dilden bağımsız kumaş seti imzası (`materialId@gsm`, sıralı); carry-over karşılaştırması için |

Kalem: `{ materialId, code, name, category, type, gsm, composition, compositionSource, usages[], isMain, placement, role, roleIndex }`.
Sıra: ana kumaş (`isMain` ya da yerleşim "Main Fabric"), sonra yerleşim numarası
(`2.Fabric`), sonra BOM sırası. Rol: `main`, `rib`, `jersey`, `interlock` (kategori +
grup adından), `fabric-N`, `fabric`. Gramaj `weight` (pozitif), yoksa
`prefix + componentName` metninden; karışım `compositionTypeNames`
(`"65,00% Cotton"` → `65% Cotton`), yoksa metinden. PLM'de girilmemiş gramaj/karışım
yazılmaz (0 gsm yok), eksik sayısı ayrıca döner. Terim çevirisi kumaş kartlarıyla
aynıdır (`BLFabricCards.translateTerms`).

### `public/plm-fabric-bulk.js` → `BLPlmFabricBulk`

| işlev | dönüş |
|---|---|
| `group({ collection, orders, boms }, { season \| seasons, minModels = 2 })` | `{ groups, opportunities, stats: { models, modelsWithoutBom, modelsWithoutFabric }, seasons, minModels }` |
| `whereUsedView(response, { currentStyleId, currentPlmCode, blPlmIds, season \| seasons })` | `{ rows, seasons, plmQuantity, unknownQuantityRows, inBlCount, excludedCurrent, totalStyleCount, partial }` |
| `seasonsOf(input)`, `plmIdOf(v)`, `quantityOf(v)` | yardımcılar (`quantityOf`: TR/EN binlik ayırıcı; okunamayan ya da negatif → `null`) |

`collection`/`orders`: `{ plmId, season, quantity, label? }[]` (app-main bunları
`BLCanonicalFields` ile `collectionQuantity` / `orderQuantity` bağlarından üretir).
`boms`: `{ [plmId]: BomComponent[] }`, `Map` ya da `plmId => rows` işlevi.
Grup: `{ materialId, code, name, category, gsm, composition, models[], modelCount, collectionQty, ordersQty, seasons[], opportunity }`.

- **Koleksiyon ve sipariş adedi yan yana gösterilir, toplanmaz** (plan ve onaylı adet
  aynı modeli iki kez sayar). Kullanıcı değiştirebilir.
- Adedi okunamayan satır toplamı sıfırlamaz: `{ total, rows, unknownRows }`; hiç adet
  yoksa `total: null`.
- Çok sezonlu bir modelin adedi sezonlara bölünmez; sezon filtresi modeli seçer.
- Siparişler yüklenmemişse (`orders: null`) sipariş adedi "yüklenmedi" notuyla `—` olur.
- `whereUsedView` açık modeli (styleId ya da PLM kodu) listeden çıkarır, BL
  Koleksiyon'daki modelleri `inBl` ile işaretler. `quantity` PLM'nin kendi alanıdır,
  **anlamı doğrulanmadı**: arayüzde "PLM adedi" diye gösterilir, BL adetleriyle toplanmaz.

### Görünümler (`public/plm-fabric-card.js` → `BLPlmFabricCard`)

- **Model kartı "Kumaşlar (PLM BOM)" bölümü** — yalnız satır kartında (PLM koduyla
  eklemede yok). Kart PLM'den okunduktan sonra `plmFabric` grubu yüklenir ve
  `POST /api/plm/style-fabrics` çağrılır; "PLM'den yenile" `fresh` ile geçer. Bölüm:
  kopyalanabilir tek satır özet, eksik gramaj/karışım notu, kumaş tablosu, kumaş başına
  "Kullanan modeller" düğmesi.
- **"Bu kumaşı kullanan diğer modeller"** — düğmeye basınca `POST /api/plm/fabric-where-used`
  (tek sayfa, 200 model). Kart açıkken sonuç bellekte tutulur. Sezon filtresi okunan
  sayfaya uygulanır; `totalStyleCount` okunandan büyükse "ilk N model okundu" notu çıkar.
- **Toplu alım fırsatları** — Koleksiyon › PLM SYNC menüsü. **PLM'ye istek atmaz**:
  kumaş satırları PLM Senkronizasyonu'nun yerel BOM deposundan
  (`POST /api/plm-sync/bom/fabrics`, 1000'erli parçalar) okunur. Eski depo kaydında
  (`coverage: 'decorations-only'`) kumaş satırı yoktur; model "BOM'u yok ya da eski"
  sayılır, "kumaşsız" sayılmaz. Yerel depo gramaj/karışım tutmadığı için grup adı
  kategori + kod + addır.
  Gruplama sezon değişince bir kez hesaplanır; en çok modeli olan ilk 200 fırsat
  gösterilir ("Tümünü göster" ile hepsi), modellerin listesi grup açılınca çizilir.

| route | girdi | çıktı |
|---|---|---|
| `POST /api/plm/style-fabrics` | `{ styleId, fresh }` | `{ ok, styleId, fabrics }` — yalnız Material satırları, beyaz listeli alanlar; BOM başka styleId dönerse `PLM_BOM_STYLE_MISMATCH` (502) |
| `POST /api/plm/fabric-where-used` | `{ materialId, fresh }` | `{ ok, materialId, pageSize: 200, totalStyleCount, totalQuantity, rows }` |
| `POST /api/plm-sync/bom/fabrics` | `{ plmIds }` (en çok 1000) | `{ ok, entries: { [plmId]: { plmId, coverage, fetchedAt, fabrics } }, requested, found, revision, updatedAt }` — PLM çağrısı yok |

Sarfiyat aracının `fabricLines` (`server/lib/corenectum-bom-api.js`) kumaş satırını
ayrıca `mainCategoryName` Knit/Woven ile süzer; iki tanımın tek yerde birleşmesi
(`isMaterialRow` / `materialIdOf`) sarfiyat tarafının işidir.

## 11 · Sezon Hunisi (Koleksiyon › Araçlar)

BL'deki modellerin PLM iş akışı durumuna göre dağılımı. Tek mod: **BL'deki modellerim**
(Koleksiyon'da seçili satırlar, seçim yoksa görünen satırlar; kimlik kanonik `plmId`).
PLM'de tüm sezonu tarayan mod yoktur. PLM'ye yalnız okuma yapılır;
`ReportBuilder/RunStyleReport` kullanılmaz.

| katman | dosya | görev |
|---|---|---|
| saf motor (UMD) | `public/plm-season-funnel-engine.js` | `coreId`, satır beyaz listesi (`normalizeFunnelRow`), kapsam doğrulama (`validateFunnelScope`: en çok 2000 kod), `buildFunnel`, `modelsFor`, `filterOptions`. İstemci ve sunucu aynı kuralı kullanır. |
| sunucu servisi | `server/lib/plm-season-funnel-service.js` | `loadFunnelRows(api, { plmCodes }, { fresh, signal })` |
| route | `server/routes/plm-season-funnel-routes.js` | `POST /api/plm/season-funnel`, `requireArea('koleksiyon')`; istemci bağlantıyı keserse okuma durur; yalnız `fresh` okuma `PLM_SEASON_FUNNEL_REFRESH` denetim kaydı yazar |
| pencere | `public/plm-season-funnel.js` + `.css` | tembel özellik `plmSeasonFunnel` (perf-runtime) |

**Okuma.** Kodlar 100'lük partilerle, sıralı şeritte `styleList` ile okunur:
`filters:[{ column:'plmCode', operator:10, value:[…] }]`, `includeSetChildParts:true`,
sayfa 200, parti başına en çok 5 sayfa. Her kod tek bir listeye düşer:
- `rows`: tek styleId'li eşleşme.
- `ambiguous`: koda birden çok styleId döndü; hunide yer almaz.
- `notFound`: parti tam okundu, kod gelmedi.
- `unreadable`: parti hata verdi ya da sayfa sınırına takıldı; "bulunamadı" sayılmaz.

Token eksik/geçersiz ve iptal hataları okumayı durdurur. Diğer parti hataları
`errors` listesine yalnız `{ code, message }` olarak girer (en çok 5).

**Önbellek.** Ayrı önbellek yoktur: veri katmanının liste önbelleği (2 dk) kullanılır.
"PLM'den yenile" `fresh:true` ile atlar. Kırılım (alt grup / sipariş aşaması) ve
sezon, alt grup ve buyer grup filtreleri istemcide `buildFunnel` ile yeniden hesaplanır.
Bu işlemler PLM'ye yeni çağrı yapmaz.

**Aşama sırası.** İş akışı durum id'leri sıralı değildir. Sıra ad önekindeki sayıdan
gelir (`"10 - …"`). Numarasız durumlar sonra, ada göre gelir; durumu olmayan modeller en sondadır.

**Görsel.** Kategorik renk paleti kullanılmaz. Biçim aşama × kırılım matrisidir:
aşama toplamı tek tonlu vurgu çubuğu, hücreler tıklanabilir sayılardır. Hücreye
tıklayınca o hücrenin model listesi açılır (en çok 500 satır gösterilir).
