(function(global){
  'use strict';

  // Hata mesajları aktif arayüz dilinde üretilir (app-main appLang).
  const uiEn=()=>typeof appLang!=='undefined'&&appLang==='en';
  const pending=new Map();
  const scriptStates=new Map();
  const styleStates=new Map();
  const documentBootAt=Number(global.__BL_DOCUMENT_BOOT_AT);
  const runtimeOrigin=Number.isFinite(documentBootAt)?documentBootAt:((global.performance&&typeof global.performance.now==='function')?global.performance.now():Date.now());
  const runtimeMetrics=new Map();
  const runtimeMarks=[];
  const specs={
    xlsx:{global:'XLSX',files:['vendor/xlsx-style.js'],after(){if(global.BLExcelDates&&global.XLSX)global.BLExcelDates.installSheetJsHooks(global.XLSX);if(global.BLExcelExportSize&&global.XLSX)global.BLExcelExportSize.installSheetJsHook(global.XLSX);}},
    jszip:{global:'JSZip',files:['vendor/jszip.min.js']},
    exceljs:{global:'ExcelJS',files:['vendor/exceljs-shim.js','vendor/exceljs.min.js']},
    // Global Flow · Earth 3D: yalnız Earth görünümü açıldığında yüklenir (CESIUM_BASE_URL çağıran tarafından ayarlanır).
    cesium:{global:'Cesium',files:['vendor/cesium/Cesium.js']},
    pdf:{global:'pdfjsLib',files:['vendor/pdf.min.js','vendor/jspdf.umd.min.js'],after(){if(global.pdfjsLib)global.pdfjsLib.GlobalWorkerOptions.workerSrc=withVersion('vendor/pdf.worker.min.js');}},
  };

  // Surum, bu betigin kendi <script src="...?v=X"> etiketinden okunur. Boylece surum
  // numarasi burada ikinci kez elle tutulmaz; set-version.js tek basina yeterlidir.
  const VER=(function(){try{const src=(document.currentScript&&document.currentScript.src)||'';const m=src.match(/[?&]v=([^&]+)/);return m?decodeURIComponent(m[1]):'';}catch(e){return '';}})();
  /* 7.0.323: sunucu sayfaya tembel betiklerin içerik özetlerini gömer
     (#blAssetHashes). Özet taşıyan adres kalıcı önbelleğe alınabilir; özeti
     olmayan dosya eskisi gibi her açılışta yeniden doğrulanır. */
  const ASSET_HASHES=(function(){try{const el=document.getElementById('blAssetHashes');const map=el?JSON.parse(el.textContent||'{}'):{};return map&&typeof map==='object'&&!Array.isArray(map)?map:{};}catch(e){return {};}})();
  function withVersion(src){
    if(!VER||/[?&]v=/.test(src))return src;
    let out=src+(src.includes('?')?'&':'?')+'v='+encodeURIComponent(VER);
    const hash=ASSET_HASHES[String(src).split(/[?#]/)[0]];
    if(typeof hash==='string'&&/^[0-9a-f]{16}$/.test(hash))out+='&h='+hash;
    return out;
  }

  function scriptKey(src){
    try{return new URL(src,document.baseURI).href;}catch(_){return src;}
  }
  function markLoaded(el,key){
    el.dataset.blState='loaded';
    scriptStates.set(key,{state:'loaded',element:el});
  }
  function markFailed(el,key,error){
    el.dataset.blState='error';
    scriptStates.set(key,{state:'error',element:el,error:error});
  }
  function existingStaticScriptIsReady(el){
    if(!el||el.dataset.blLazy)return false;
    if(el.readyState==='loaded'||el.readyState==='complete')return true;
    // Parser ile eager yüklenmiş bir <script> için `load` olayı, lazy loader
    // aynı etiketi daha sonra bulduğunda çoktan geçmiş olabilir. Modern
    // HTMLScriptElement'te readyState güvenilir/standart değildir; document
    // interactive/complete ise parser-script'in yürütmesi kesinlikle bitmiştir.
    return document.readyState==='interactive'||document.readyState==='complete';
  }
  function loadScript(rawSrc){
    const src=withVersion(rawSrc);
    const key=scriptKey(src);
    const known=scriptStates.get(key);
    if(known?.state==='loaded')return Promise.resolve(known.element);
    if(known?.state==='loading')return known.promise;
    // Removing a pending script cannot guarantee it will never execute. Keep
    // a timeout latched until document reload so retry cannot execute it twice.
    if(known?.error?.code==='BL_SCRIPT_TIMEOUT')return Promise.reject(known.error);
    if(known?.state==='error')scriptStates.delete(key);

    let existing=[...document.scripts].find(el=>scriptKey(el.src||'')===key || el.dataset.blLazy===rawSrc || el.dataset.blLazy===src);
    if(existing?.dataset.blState==='loaded'){
      markLoaded(existing,key);
      return Promise.resolve(existing);
    }
    if(existing?.dataset.blState==='error'){
      try{existing.remove();}catch(_){}
      existing=null;
    }

    const el=existing||document.createElement('script');
    const promise=new Promise((resolve,reject)=>{
      let settled=false,timer;
      const cleanup=()=>{clearTimeout(timer);el.removeEventListener('load',onLoad);el.removeEventListener('error',onError);};
      const onLoad=()=>{if(settled)return;settled=true;cleanup();markLoaded(el,key);resolve(el);};
      const onError=()=>fail(false);
      const fail=timedOut=>{if(settled)return;settled=true;cleanup();const error=new Error(rawSrc+(uiEn()?' could not be loaded.':' yüklenemedi.'));if(timedOut)error.code='BL_SCRIPT_TIMEOUT';markFailed(el,key,error);reject(error);};
      el.addEventListener('load',onLoad,{once:true});
      el.addEventListener('error',onError,{once:true});
      timer=setTimeout(()=>{fail(true);try{el.remove();}catch(_){}},30000);
      if(!existing){
        el.src=src;
        el.async=true;
        el.dataset.blLazy=rawSrc;
        el.dataset.blState='loading';
        document.head.appendChild(el);
      }else{
        el.dataset.blState=el.dataset.blState||'loading';
        // Daha önce DOM'a eklenmiş ve artık yüklenmiş bir betiğin load olayı geçmiş
        // olabilir. Eager parser-script'leri document hazırsa yüklenmiş kabul et;
        // aksi halde geçmiş bir `load` event'ini sonsuza kadar bekleriz.
        if(existingStaticScriptIsReady(el))queueMicrotask(onLoad);
      }
    });
    scriptStates.set(key,{state:'loading',element:el,promise});
    return promise;
  }

  /* Geçici yükleme hatası (sunucu kısa süre meşgul/yeniden başlıyor) bütün
     modülü kullanılamaz bırakmasın: başarısız betik bir kez, kısa bir
     beklemeyle yeniden istenir. loadScript hatalı kaydı zaten temizler. */
  async function loadScriptWithRetry(rawSrc){
    try{return await loadScript(rawSrc);}
    catch(error){if(error?.code==='BL_SCRIPT_TIMEOUT')throw error;await new Promise(resolve=>setTimeout(resolve,600));return loadScript(rawSrc);}
  }

  async function ensureLibrary(name){
    const spec=specs[name];if(!spec)throw new Error((uiEn()?'Unknown performance module: ':'Bilinmeyen performans modülü: ')+name);
    if(global[spec.global] && (name!=='pdf'||global.jspdf?.jsPDF)){spec.after?.();return global[spec.global];}
    if(!pending.has(name))pending.set(name,(async()=>{
      for(const file of spec.files)await loadScriptWithRetry(file);
      spec.after?.();
      if(!global[spec.global] || (name==='pdf'&&!global.jspdf?.jsPDF))throw new Error(name+(uiEn()?' library could not be started.':' kütüphanesi başlatılamadı.'));
      return global[spec.global];
    })().finally(()=>pending.delete(name)));
    return pending.get(name);
  }

  const features={
    startupGuide:['buyerlog-guide-data.js?rev=2','buyerlog-trivia-data.js?rev=2','buyerlog-trivia.js?rev=3','buyerlog-guide.js?rev=3'],
    excelImport:['excel-import-workbook.js?rev=1','excel-import-match.js?rev=1','excel-import-plan.js?rev=1','excel-import-profiles.js?rev=1','excel-import-ai.js?rev=1','excel-import-wizard.js?rev=2'],
    versionHistory:['version-history.js'],
    // fx.js deferredUi'nin SONUNDA da listelidir; o zincir yavaşlar ya da bir
    // dosyası düşerse Ön Maliyet kur penceresi BLFX'siz kalmasın diye burada da var.
    openCosting:['fx-calculation-engine.js','fx-import-engine.js','fx.js','open-costing-engine.js','open-costing.js'],
    // Kur Excel'i yükleme (Veri Yönetimi › Kur) BLFX'i bağımsız ister.
    fx:['fx-calculation-engine.js','fx-import-engine.js','fx.js'],
    fxAi:['lcwai-assistant.js?rev=1'],
    // v7.175 — otomasyon asistanı (şablonlar, "Hazır mı?", AI yönergesi) saf
    // yardımcıdır; iki görünüm dosyası da onu window'dan okur, bu yüzden önce.
    automations:['automation-assistant.js','automation-composer.js','automations.js'],
    // Genel LCW AI çalışma alanı: ortak istemci + güvenli Markdown + görünüm.
    lcwaiChat:['lcwai-assistant.js?rev=1','lcwai-markdown.js?rev=1','lfl-calculation-engine.js','lcwai-lfl-query.js','lcwai-data-query.js?rev=1','lcwai-chat.js?rev=1'],
    // LCW AI Çıktı Düzenleyici + çıktı şablonları: yalnız "Düzenle"/"Şablonlar" ile yüklenir.
    lcwaiOutputEditor:['lcwai-output-layout.js?rev=7','lcwai-output-editor.js?rev=9'],
    // Presentation Studio (Koleksiyon › Sunum Oluştur): saf motor/çizim/PPTX yazıcısı editörden ÖNCE.
    presentationStudio:['lcwai-output-source.js?rev=2','presentation-studio-engine.js?rev=2','presentation-studio-render.js?rev=2','presentation-studio-pptx.js?rev=1','presentation-studio-ai.js?rev=1','presentation-studio.js?rev=2'],
    lfl:['lfl-calculation-engine.js','lfl.js?rev=20261117-strict-detail-images'],
    // v7.0.229 — Üreticiler sayfası: saf motor ve ortak rehber görünümden ÖNCE.
    // email-groups.js deferredUi ile AYNI adla listelenir; loadScript tek kez yükler.
    manufacturers:['manufacturer-cards-engine.js?rev=1','email-groups.js?rev=2','manufacturers.js?rev=1'],
    licensecards:['license-cards-engine.js?rev=4','license-atlas-engine.js?rev=2','license-supplier-atlas.js?rev=3','license-map-editor.js?rev=1','license-cards.js?rev=8'],
    licenseFob:['license-cards-engine.js?rev=4','license-cards.js?rev=8'],
    orderLicenseAtlas:['license-atlas-engine.js?rev=2','license-supplier-atlas.js?rev=3','order-license-atlas-engine.js?rev=1','order-license-atlas.js?rev=1'],
    collectionTools:['collection-spreadsheet-engine.js?rev=2','collection-spreadsheet.js?rev=12','pricing-workspace-engine.js?rev=3','quotations.js?rev=9','pricing-desk-engine.js?rev=3','pricing-desk.js?rev=3','collection-analytics-engine.js','price-supplier-insights-engine.js','price-supplier-analysis.js'],
    // v9.46 — Backlog teslimat riski analizi. Sıra önemli: iki saf motor
    // görünüm katmanından ÖNCE yüklenir (görünüm ikisini de window'dan okur).
    // order-decision-engine.js index.html'de eager yüklenir; burada yeniden
    // listelemek geçmiş `load` event'ine takılabilen duplicate-script beklemesi
    // yaratıyordu. Lazy grup yalnız gerçekten lazy bağımlılıkları içerir.
    backlogAnalysis:['backlog-delivery-engine.js','backlog-delivery-insights.js','backlog-delivery-analysis.js','backlog-plan-actual-report.js?rev=2','backlog-plan-actual.js?rev=3','backlog-presentation-report.js?rev=2','backlog-presentation.js?rev=2'],
    mbExFactoryCalculator:['mb-ex-factory-engine.js','mb-ex-factory-calculator.js'],
    // Sarfiyat Hesaplama: yalnız Araçlar menüsünden açılınca; saf motor görünümden ÖNCE.
    fabricConsumptionCalculator:['fabric-consumption-engine.js','fabric-consumption-calculator.js'],
    // Yol Süreleri › İthalat Yol Süresi Analizi: saf motor görünümden ÖNCE yüklenir.
    transitAnalysis:['transit-analysis.js','transit-stage-model.js','transit-analysis-ui.js'],
    /* v9.48 — CP üretim öncelikleri. Sıra önemli: iki saf motor görünümden
       ÖNCE yüklenir; görünüm ikisini de window'dan okur. */
    /* backlog-delivery-engine.js BURADA ZORUNLU: CP hazırlık motoru teslimat
       sonucunu ondan okur (tek kanonik kaynak). Listede olmadığı sürüm canlıda
       her siparişi sessizce "Hesaplanamıyor" gösteriyordu. */
    globalFlowEarth:['overview-global-flow-earth.js?rev=20261018'],
    // Kullanıcı menüsü → Ön Ayar Paylaşımı; yalnız ilk açılışta yüklenir.
    presetShare:['preset-share.js?rev=1'],
    // Kullanıcı menüsü → Sorun Bildir / tanı paylaşımı; yalnız ilk açılışta yüklenir.
    diagnosticsShare:['diagnostics-share-ui.js?rev=1'],
    syncHealth:['sync-health-ui.js'],
    // Sync durumu › OneDrive aktarım uyarısı: yalnız uyarı varken yüklenir.
    syncTransport:['sync-transport-ui.js?rev=1'],
    masterReleases:['master-releases-ui.js'],
    /* PLM numune talepleri (CoreNectum Requests): iki dosya görünümden ÖNCE yüklenir. deferredUi'de de listelidir (sağ tık
       penceresi); loadScript aynı dosyayı tek kez yükler. */
    cpAssistant:['backlog-delivery-engine.js','cp-readiness-engine.js','cp-rules-engine.js','plm-sample-requests-engine.js','plm-sample-requests.js','cp-decision-runtime.js','orders-priority-engine.js','orders-priority.js','cp-managed-rules.js?rev=20261101','cp-overview-assistant.js?rev=20261105-workspace'],
    exceptionInbox:['backlog-delivery-engine.js','cp-readiness-engine.js','exception-inbox.js','exception-inbox-view.js'],
    /* Sipariş checklist'leri (CP › Checklist): yalnız kullanıcının kayıtlı checklist'i varken
       ya da Checklist penceresi açılınca yüklenir. Koşul dili CP kural motorudur (aynı dosya,
       cpAssistant ile tek kez yüklenir); türetilmiş alan gerekirse cpAssistant ayrıca istenir. */
    orderChecklists:['cp-rules-engine.js','order-checklists.js?rev=2','order-checklists-ui.js?rev=2'],
    /* CP BOM Kontrol: yalnız Araçlar menüsünden açılınca yüklenir. Saf motor
       görünümden ÖNCE gelir. */
    bomControl:['plm-bom-control-engine.js?rev=2','bom-control.js?rev=3'],
    /* PLM Kartı: yalnız sağ tık menüsünden (ya da PLM SYNC'teki toplu alım
       penceresinden) açılınca yüklenir. Saf motor görünümden ÖNCE gelir. */
    plmStyleCard:['plm-card-engine.js?rev=1','plm-product-card-readiness.js?rev=1','plm-card-checks.js?rev=1','plm-style-card.js?rev=3'],
    /* PLM Ölçü Tablosu: yalnız sağ tık menüsünden açılınca yüklenir. Saf fark
       modülü görünümden ÖNCE gelir. */
    plmMeasurement:['plm-measurement-diff.js?rev=1','plm-measurement.js?rev=1'],
    /* PLM kumaş: model kartı kumaş bölümü + toplu alım fırsatları. Kart açılıp
       PLM'den okunduktan sonra (ya da PLM SYNC menüsünden) yüklenir; saf
       motorlar görünümden ÖNCE gelir. Modal/CSS plmStyleCard grubundadır. */
    plmFabric:['plm-fabric-summary.js?rev=1','plm-fabric-bulk.js?rev=1','plm-fabric-card.js?rev=1'],
    /* PLM Sezon Hunisi: yalnız Koleksiyon › Araçlar menüsünden açılınca yüklenir.
       Saf motor görünümden ÖNCE gelir. */
    plmSeasonFunnel:['plm-season-funnel-engine.js?rev=1','plm-season-funnel.js?rev=1'],
    /* CP Yol görünümü: yalnız CP görünüm menüsünden açılınca ya da kayıtlı mod açıkken
       CP çizilirken yüklenir. Saf motor görünümden ÖNCE gelir. */
    cpRoad:['cp-road-engine.js?rev=2','cp-road-view.js?rev=2'],
    /* İçe aktarmada PLM lisans çözümü: yalnız PLM içe aktarma/senkron
       sırasında yüklenir. */
    plmLicense:['plm-license-resolver.js?rev=1'],
    // Overview'un ilk çizimine gerekmeyen yardımcılar UI_READY sonrasında
    // ortak lazy-loader ile yüklenir. Sekmeye geçiş bunları aynı promise ile
    // bekler; böylece işlevler kaybolmaz, yalnız açılış kritik yolundan çıkar.
    /* lcwai-assistant.js — LCW AI ortak istemcisi (window.BuyerLogAI). AI paneli
       açan modüller (Otomasyon, CP Kuralları) onu ayrıca _loadScript ile
       ister; aynı dize tek kez yüklenir. */
    /* user-access-ui.js LCW AI istemcisi ve güncelleme testinin hemen ardından gelir: açılış
       perdesinin "profil" kapısı ona bağlıdır ve diğer ertelenmiş modüllerin
       yüklenmesini beklemez. */
    deferredUi:[
      'lcwai-assistant.js?rev=1','update-test-ui.js?rev=6','user-access-ui.js?rev=APP-UPDATE-V3','formula-engine.js','formula-columns.js','plm-sample-requests-engine.js','plm-sample-requests.js','plm-bom.js','row-context-menu.js','plm-operations.js','plm-image-package-import.js?rev=2','email-groups.js?rev=2',
      'quick-filter-groups.js','kpi-groups.js','automation-notices.js',
      /* v7.81 — horizon-editor.js kaldırıldı: kişisel ufuk düzenleyicisi
         artık yok, ufuk Veri Yönetimi'nden yönetiliyor. */'override-sync.js','backup-manager.js','fx-calculation-engine.js','fx-import-engine.js','fx.js',
    ],
    /* 7.0.323 — Kullanıcı yönetimi ekranı (~200 KB) yalnız menüden açıldığında
       yüklenir; açılış sonrası deferredUi zincirinden çıkarıldı. */
    userManagement:['user-management.js'],
    /* v7.81 — Veri Yönetimi ekranı açılış kritik yolunda DEĞİLDİR: günlük
       kullanımda hiç açılmayan bir kurulum ekranıdır. Sekmeye ilk geçişte
       yüklenir (§11). */
    dataManagement:['data-management-picker.js?rev=2','data-management-filter.js?rev=3','data-management-source.js?rev=2','data-management-mapping.js?rev=1','data-management-cpcolumns.js?rev=1','data-management-matchrule.js?rev=1','data-management-query.js?rev=1','data-management-connection.js?rev=1','data-cleanup.js?rev=2','data-management.js?rev=15'],
  };
  // Yüklenmesi TAMAMLANMIŞ özellikler: çağıran "ilk kez mi yüklendi" ayrımını
  // yapabilsin (ör. sekmeye her girişte tabloyu yeniden çizmemek için).
  const loadedFeatures=new Set();
  function isFeatureLoaded(name){return loadedFeatures.has(String(name));}
  // Inert anchors retain the original cascade position, including shared overrides.
  const featureStyles={
    openCosting:['open-costing.css'],automations:['automations-fields.css'],orderChecklists:['automations-fields.css'],lfl:['lfl.css'],
    manufacturers:['manufacturers.css','backlog-plan-actual.css'],licensecards:['license-cards.css'],licenseFob:['license-cards.css'],orderLicenseAtlas:['license-cards.css'],
    collectionTools:['collection-analytics.css','price-supplier-analysis.css','pricing-workspace.css','pricing-desk.css','collection-spreadsheet.css'],
    backlogAnalysis:['backlog-delivery-analysis.css','backlog-plan-actual.css','backlog-presentation.css'],
    excelImport:['excel-import.css'],presentationStudio:['presentation-studio.css'],dataManagement:['data-maintenance.css','data-management.css'],
    mbExFactoryCalculator:['mb-ex-factory-calculator.css'],
    fabricConsumptionCalculator:['fabric-consumption-calculator.css'],
    userManagement:['user-management.css'],exceptionInbox:['exception-inbox.css'],bomControl:['bom-control.css'],plmStyleCard:['plm-style-card.css'],plmMeasurement:['plm-measurement.css'],plmSeasonFunnel:['plm-season-funnel.css'],cpRoad:['cp-road.css'],
  };
  const featureViews={
    openCosting:'#view-opencosting',automations:'#view-automations',lfl:'#view-lfl',
    manufacturers:'#view-manufacturers',licensecards:'#view-licensecards',
    collectionTools:'#view-koleksiyon,#view-quotations,#view-pricinghistory,#view-priceanalysis',
    backlogAnalysis:'#view-backlog',dataManagement:'#view-source',
  };
  function loadStyle(file){
    const anchor=document.querySelector('template[data-bl-style="'+file+'"]');
    if(!anchor)return Promise.reject(new Error(file+(uiEn()?' style anchor is missing.':' stil konumu bulunamadı.')));
    const src=anchor.dataset.href,key=scriptKey(src);
    if(styleStates.has(key))return styleStates.get(key);
    const el=document.createElement('link');el.rel='stylesheet';el.href=src;el.dataset.blLazyStyle=file;
    const promise=new Promise((resolve,reject)=>{
      let timer;
      const finish=error=>{clearTimeout(timer);el.onload=el.onerror=null;if(error){el.remove();styleStates.delete(key);reject(error);}else resolve(el);};
      const fail=()=>finish(new Error(file+(uiEn()?' could not be loaded.':' yüklenemedi.')));
      el.onload=()=>finish();el.onerror=fail;timer=setTimeout(fail,30000);
      anchor.before(el);
    });
    styleStates.set(key,promise);
    return promise;
  }
  function featureCodeReady(name){
    if(name==='versionHistory'&&Array.isArray(global.BL_VERSION_HISTORY))return true;
    if(name==='openCosting'&&typeof global.initOpenCosting==='function'&&global.BLFX)return true;
    if(name==='fx'&&global.BLFX)return true;
    if(name==='automations'&&typeof global.initAutomationStudio==='function'&&global.BLAutomationComposer)return true;
    if(name==='lfl'&&typeof global.initLFL==='function')return true;
    if(name==='lcwaiChat'&&typeof global.initLcwAiChat==='function'&&global.BLMarkdown)return true;
    if(name==='lcwaiOutputEditor'&&global.BLOutputEditor&&global.BLOutputLayout)return true;
    if(name==='presentationStudio'&&global.BLPresentationStudio&&global.BLPresentationEngine&&global.BLPresentationRender&&global.BLPresentationPptx&&global.BLOutputSource)return true;
    if(name==='manufacturers'&&typeof global.initManufacturersPage==='function'&&global.BLEmailGroups)return true;
    if(name==='collectionTools'&&typeof global.initPriceSupplierAnalysis==='function'&&global.BLCollectionSpreadsheet)return true;
    if(name==='backlogAnalysis'&&global.BLBacklogAnalysis&&global.BLBacklogPlanActual&&global.BLBacklogPresentation)return true;
    if(name==='transitAnalysis'&&global.BLTransitAnalysis&&global.BLTransitAnalysisUI)return true;
    // Eski/yarım bir BLCpAssistant objesi cache'ten kalmış olabilir. Unified
    // Priority tablosu ancak computeDecisionsForRows API'si gerçekten varsa
    // hazır sayılır; yalnız objenin varlığı lazy yüklemeyi kısa devre etmemeli.
    if(name==='cpAssistant'&&global.BLCpAssistant&&typeof global.BLCpAssistant.computeDecisionsForRows==='function')return true;
    if(name==='orderChecklists'&&global.BLOrderChecklistsUI&&global.BLCpRulesEngine)return true;
    return false;
  }
  const FEATURE_LOADER_DELAY_MS=300;
  function mountFeatureLoader(view){
    // Görsel yardımcıdır: başarısız olursa modül yüklemesini asla bozmaz.
    try{
      // Yalnız ekranda olan bölüm: aynı grubun gizli modüllerine kutu/orb eklenmez.
      if(!view||typeof view.prepend!=='function'||!view.getClientRects?.().length||view.querySelector(':scope > .blFeatureLoading'))return null;
      const box=document.createElement('div');box.className='blFeatureLoading';
      const title=uiEn()?'Preparing the screen…':'Ekran hazırlanıyor…';
      // Genel kültür kartını açılış perdesiyle yüklenen BLTrivia izleyicisi ekler.
      if(global.BLUI&&typeof global.BLUI.renderState==='function')global.BLUI.renderState(box,{kind:'loading',title});
      else box.innerHTML='<div class="uiState uiState--loading" role="status" aria-live="polite" aria-busy="true"><div class="uiStateBody"><b>'+title+'</b></div></div>';
      view.prepend(box);
      return box;
    }catch(_){return null;}
  }
  /* Arka plan zincirinde düşmesi diğer dosyaları engellememesi gereken
     dosyalar. LCW AI istemcisi deferredUi'nin başındadır; tek başına
     yüklenemezse (ör. 30 sn zaman aşımı) zincirin tamamı kesilip ham dosya adıyla
     uyarı gösteriliyordu. AI paneli açan modüller istemciyi zaten kendileri ister. */
  const optionalFeatureFiles={deferredUi:new Set(['lcwai-assistant.js?rev=1'])};
  async function ensureFeature(name){
    const files=features[name];if(!files)throw new Error((uiEn()?'Unknown feature module: ':'Bilinmeyen özellik modülü: ')+name);
    const key='feature:'+name;
    if(loadedFeatures.has(name))return;
    if(!pending.has(key)){
      // Dosyalar paralel indirilir, yürütme sırası korunur (sıralı loadScript).
      // Eskiden her dosya bir öncekinin bitmesini bekleyip ancak sonra
      // indiriliyordu; 18 dosyalık grup açılış perdesini ~1 sn uzatıyordu.
      const views=featureViews[name]?[...document.querySelectorAll(featureViews[name])]:[];
      views.forEach(view=>view.setAttribute('data-bl-styles-loading',''));
      // Gizli bölüm boş görünmesin: yükleme uzarsa ortak yükleme kutusu (sonra genel kültür kartı)
      // gösterilir. Gecikme, hızlı açılışların kutu/orb maliyetini hiç ödememesi içindir.
      let loaders=[];const loaderTimer=views.length?setTimeout(()=>{loaders=views.map(mountFeatureLoader);},FEATURE_LOADER_DELAY_MS):0;
      const codeReady=featureCodeReady(name);
      if(!codeReady)preloadScripts(files);
      pending.set(key,(async()=>{
        try{
          await Promise.all((featureStyles[name]||[]).map(loadStyle));
          if(!codeReady){
            for(const file of files){
              try{await loadScriptWithRetry(file);}
              catch(error){
                // İsteğe bağlı dosya düşerse zincirin geri kalanı (kullanıcı
                // erişimi, sağ tık menüsü, kur…) yine yüklenir; o dosyayı
                // gerçekten kullanan modül onu kendi _loadScript çağrısıyla ister.
                if(!optionalFeatureFiles[name]?.has(file))throw error;
                console.warn('İsteğe bağlı modül yüklenemedi:',file,error);
              }
            }
          }
          loadedFeatures.add(name);
        }finally{
          clearTimeout(loaderTimer);views.forEach(view=>view.removeAttribute('data-bl-styles-loading'));loaders.forEach(box=>box?.remove());
        }
      })().finally(()=>pending.delete(key)));
    }
    return pending.get(key);
  }
  const preloaded=new Set();
  function preloadScripts(files){
    if(!document.head)return;
    for(const file of files){
      const src=withVersion(file),key=scriptKey(src);
      if(preloaded.has(key)||scriptStates.has(key)||[...document.scripts].some(el=>scriptKey(el.src||'')===key))continue;
      preloaded.add(key);
      try{const link=document.createElement('link');link.rel='preload';link.as='script';link.fetchPriority='low';link.href=src;document.head.appendChild(link);}catch(_){}
    }
  }

  function clock(){return global.performance&&typeof global.performance.now==='function'?global.performance.now():Date.now();}
  function begin(name){return {name:String(name||'metric'),startedAt:clock()};}
  function record(name,value){
    const numeric=Math.max(0,Number(value)||0),key=String(name||'metric');
    const current=runtimeMetrics.get(key)||{count:0,totalMs:0,maxMs:0,lastMs:0};
    current.count++;current.totalMs+=numeric;current.lastMs=numeric;current.maxMs=Math.max(current.maxMs,numeric);runtimeMetrics.set(key,current);
    return numeric;
  }
  function mark(name,detail=null){
    const key=String(name||'MARK'),atMs=Math.max(0,clock()-runtimeOrigin);
    const entry={name:key,atMs,detail:detail&&typeof detail==='object'?{...detail}:detail};
    runtimeMarks.push(entry);while(runtimeMarks.length>80)runtimeMarks.shift();
    try{global.performance?.mark?.(key);}catch(_){/* optional browser timeline */}
    return entry;
  }
  function timeline(){return runtimeMarks.map(entry=>({...entry,detail:entry.detail&&typeof entry.detail==='object'?{...entry.detail}:entry.detail}));}
  function end(token){return token?record(token.name,clock()-token.startedAt):0;}
  function snapshot(){return Object.fromEntries([...runtimeMetrics].map(([key,value])=>[key,{...value,avgMs:value.count?value.totalMs/value.count:0}]));}
  function createBoundedCache(maxEntries=32){
    if(global.BLAnalysisCache?.create)return global.BLAnalysisCache.create(maxEntries);
    const entries=new Map(),limit=Math.max(1,Number(maxEntries)||32);
    const api={get(key){if(!entries.has(key))return undefined;const value=entries.get(key);entries.delete(key);entries.set(key,value);return value;},has:key=>entries.has(key),set(key,value){entries.delete(key);entries.set(key,value);while(entries.size>limit)entries.delete(entries.keys().next().value);return api;},delete:key=>entries.delete(key),clear:()=>entries.clear(),get size(){return entries.size;}};
    return api;
  }
  function throttle(fn, wait=100){
    let timer=0,last=0,pending=null;
    const run=()=>{timer=0;last=Date.now();const args=pending;pending=null;if(args)fn(...args);};
    return (...args)=>{pending=args;const remaining=Math.max(0,(Number(wait)||0)-(Date.now()-last));if(!timer)timer=setTimeout(run,remaining);};
  }
  function debounce(fn, wait=150){
    let timer=0;
    const wrapped=(...args)=>{clearTimeout(timer);timer=setTimeout(()=>{timer=0;fn(...args);},Math.max(0,Number(wait)||0));};
    wrapped.cancel=()=>{clearTimeout(timer);timer=0;};
    return wrapped;
  }
  // Development tanısı için 50 ms üzerindeki browser long task'ları sayılır.
  // Production konsoluna hiçbir şey yazılmaz; değerler yalnız istenirse snapshot()
  // üzerinden okunur.
  try{
    if('PerformanceObserver' in global){
      const observer=new PerformanceObserver(list=>list.getEntries().forEach(entry=>record('longTaskMs',entry.duration)));
      observer.observe({entryTypes:['longtask']});
    }
  }catch(_){/* unsupported browser */}

  /* Tanı paylaşımı: yukarıdaki ölçümler (yalnız sayılar ve sabit adlar) açılıştan
     3 dk sonra ve 10 dk'da bir sunucuya gider; sunucu bunları cihazın paylaşılan
     tanı özetine ekler (server/lib/diagnostics-share.js). Ölçüm yolu değişmez. */
  function diagnosticsPayload(){
    const mem=global.performance&&global.performance.memory,MB=1048576;
    return JSON.stringify({metrics:snapshot(),timeline:timeline(),uptimeMs:Math.max(0,clock()-runtimeOrigin),
      activeModule:String(global.document&&global.document.body&&global.document.body.dataset.activeTab||''),
      memory:mem?{usedMb:mem.usedJSHeapSize/MB,totalMb:mem.totalJSHeapSize/MB,limitMb:mem.jsHeapSizeLimit/MB}:null});
  }
  function sendDiagnostics(onExit){
    try{
      const url='/api/diagnostics/client-perf';
      if(onExit&&global.navigator&&typeof global.navigator.sendBeacon==='function'){global.navigator.sendBeacon(url,new Blob([diagnosticsPayload()],{type:'application/json'}));return;}
      if(typeof global.fetch==='function')global.fetch(url,{method:'POST',credentials:'same-origin',keepalive:true,headers:{'Content-Type':'application/json'},body:diagnosticsPayload()}).catch(()=>{});
    }catch(_){/* tanı gönderimi uygulamayı etkilemez */}
  }
  try{
    const loc=global.location;
    if(loc&&/^https?:$/.test(loc.protocol)&&!/select-user\.html$/.test(loc.pathname)){
      setTimeout(()=>{sendDiagnostics(false);setInterval(()=>sendDiagnostics(false),10*60000);},3*60000);
      global.addEventListener('pagehide',()=>sendDiagnostics(true));
    }
  }catch(_){/* unsupported environment */}

  mark('APP_BOOT_START');
  mark('FRONTEND_BOOT_START');
  mark('FRONTEND_BOOTSTRAP_START');
  global.BLPerf={ensureLibrary,ensureFeature,isFeatureLoaded,begin,end,record,mark,timeline,snapshot,origin:()=>runtimeOrigin,createBoundedCache,throttle,debounce,_loadScript:loadScript};
})(window);
