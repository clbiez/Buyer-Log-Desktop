'use strict';
/* CP Yol görünümü arayüz sözleşmesi (2026-12-18). DOM'a sıkı bağlı görünüm için
   kaynak-sözleşme deseni; davranış gerçek uygulamada
   scripts/cp-road-view-ui-acceptance.js ile doğrulanır. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const html = read('public/index.html'), main = read('public/app-main.js'), view = read('public/cp-road-view.js'), perf = read('public/perf-runtime.js');

test('Road view is a lazy third CP view next to Table and Report, with TR/EN labels', () => {
  const picker = html.slice(html.indexOf('id="cpViewPickerMenu"'), html.indexOf('</div>\n            </div>', html.indexOf('id="cpViewPickerMenu"')));
  assert.match(picker, /data-table-report="cp"/);
  assert.match(picker, /data-cp-road-toggle aria-pressed="false"[^>]*data-i18n-title-tr="[^"]+" data-i18n-title-en="Show orders as roads on a shared timeline[^"]*"/);
  assert.match(picker, /data-i18n-tr="Yol görünümü" data-i18n-en="Road view"/);
  assert.equal((html.match(/data-cp-road-toggle/g) || []).length, 1, 'yalnız CP görünüm menüsünde');
  assert.doesNotMatch(html, /<script[^>]+src="cp-road/);
  assert.doesNotMatch(html, /<link[^>]+cp-road\.css/);
  assert.equal((html.match(/<template data-bl-style="cp-road\.css"/g) || []).length, 1);
  // Saf motor görünümden ÖNCE gelir; stil yalnız özellikle yüklenir.
  assert.match(perf, /cpRoad:\['cp-road-engine\.js\?rev=4','cp-road-view\.js\?rev=4'\]/);
  assert.match(perf, /cpRoad:\['cp-road\.css'\]/);
});

test('app-main wires the view to the current CP page and keeps Report and Road mutually exclusive', () => {
  const adapter = main.slice(main.indexOf('function ensureCpRoadView(){'), main.indexOf('function openCpRoadView(){'));
  assert.match(adapter, /ensureFeature\('cpRoad'\)/);
  assert.match(adapter, /\.\.\.roadTableSource\('cp'\)/);
  assert.match(adapter, /ref:row=>lineKeyOfRow\(row\)/);
  assert.match(adapter, /identity:row=>\(\{orderCode:lineCodeOfRow\(row\),\.\.\.lineIdentity\(row\)\}\)/);
  assert.match(adapter, /canManageTemplate:\(\)=>window\.BLHasPermission\?\.\('manageBusinessRules'\)===true/);
  // Model görseli: CP tablosunun satır kaynağı + ortak detay görseli (tembel yükleme, büyük önizleme).
  // Yol her taş okumasında yeniden çizilir; tüm satırlardan görsel dizini kurmak bu yolda yasaktır.
  assert.match(adapter, /imageHtml:cpRoadImageHtml,/);
  const image = main.slice(main.indexOf('function cpRoadImageHtml(row){'), main.indexOf('function ensureCpRoadView(){'));
  assert.match(image, /const \{modelId,colourCode,source\}=tableRowImageSource\(row\);/);
  assert.match(image, /detailImageThumbHtml\(source,[^;]*allowEmpty:true\}\)/);
  assert.doesNotMatch(image + view, /buildIndex|buildDetailImageIndex|BLDetailImages/);
  assert.match(view, /html=adapter\.imageHtml\?\.\(row\)\|\|'';/);
  assert.match(main, /if\(tableKey==='cp'&&!window\.BLTableReportInline\.isActive\('cp'\)&&window\.BLCpRoadView\?\.isActive\(\)\)window\.BLCpRoadView\.setMode\(false\);/);
  assert.match(main, /if\(!api\.isActive\(\)&&window\.BLTableReportInline\?\.isActive\('cp'\)&&ensureTableReportAdapters\(\)\)window\.BLTableReportInline\.setMode\('cp',false\);/);
  // Sayfa aralığı (filtre / sıralama / sayfa) değişince yeniden çizilir; kayıtlı mod ilk CP çiziminde yüklenir.
  assert.match(main, /window\.BLTableReportInline\.schedule\(tableKey\);\n  if\(tableKey==='cp'\)scheduleCpRoadView\(\);/);
  assert.match(main, /'Road view could not be opened\.':'Yol görünümü açılamadı\.'/);
});

test('live signals refresh milestones and the shared template without carrying values', () => {
  assert.match(main, /payload\.area==='cpMilestones'\)\{[\s\S]{0,160}dispatchEvent\(new CustomEvent\('bl:cp-milestones-changed'\)\)/);
  assert.match(main, /payload\.area==='cpRoadTemplate'\)\{\s*window\.dispatchEvent\(new CustomEvent\('bl:cp-road-template-changed'\)\)/);
  assert.match(main, /if\(changed\.has\('cpRoadTemplate'\)&&!liveSyncConnected\)window\.dispatchEvent\(new CustomEvent\('bl:cp-road-template-changed'\)\);/);
  // Ortak senkronla gelen kayıt 'orders' yenilemesiyle gelir: açık görünüm taşları yeniden okur.
  assert.match(main, /if\(window\.BLCpRoadView\?\.isActive\(\)\|\|window\.BLOrdersRoadView\?\.isActive\(\)\)window\.dispatchEvent\(new CustomEvent\('bl:cp-milestones-changed'\)\);/);
  assert.match(view, /root\.addEventListener\('bl:cp-milestones-changed',\(\)=>\{if\(isActive\(\)\|\|pop\)invalidate\(\);\}\);/);
  assert.match(view, /root\.addEventListener\('bl:production-calendar-change',\(\)=>\{scopes\.clear\(\);schedule\(\);\}\);/);
});

test('the view talks only to the CP Road routes and never stores milestone data locally', () => {
  assert.deepEqual([...new Set([...view.matchAll(/fetch\('([^']+)'/g)].map(m => m[1]))].sort(),
    ['/api/cp-road/milestones', '/api/cp-road/milestones/read', '/api/cp-road/template']);
  // Yerelde yalnız görünüm tercihi (mod, yakınlık, özet alanları) tutulur; taş değerleri sunucudadır.
  assert.deepEqual([...view.matchAll(/writeStore\(([A-Z_]+)/g)].map(m => m[1]).sort(), ['FIELDS_KEY', 'MODE_KEY', 'ZOOM_KEY']);
  assert.doesNotMatch(view, /BuyerLogAI|\/api\/lcwai|sessionStorage|window\.appLang|root\.appLang/);
  // Kurallar tek yerde: doğrulama, durumlar, hedef ve tatil bantları motordan gelir.
  for (const name of ['buildRoad', 'validateEntry', 'normalizeEntries', 'offBands', 'validateTemplate', 'normalizeTemplate', 'statusLabel'])
    assert.match(view, new RegExp('R\\.' + name + '\\('), name);
  assert.doesNotMatch(view, /function (validateEntry|buildRoad|targetFor|offBands)\b/);
  // Ortak alanlar kanonik kimlikle; CP'ye özgü lojistik alanlar CP anahtarıyla okunur.
  for (const id of ['orderPlacementDate', 'exFactory', 'inStore', 'retailDate']) assert.match(view, new RegExp(`canonical\\(row,'${id}'\\)`));
  assert.match(view, /runtime\.assess\(country,iso,\{makers\}\)/);
});

test('on-graph editing writes one milestone against the record pinned when the box opened', () => {
  // Taşa tıklama / Enter kutuyu açar; sürükleme yalnız düzenlenebilir taşta ve bırakınca kaydetmez.
  assert.match(view, /if\(node\)\{openNode\(node\);return;\}/);
  assert.match(view, /if\(event\.key!=='Enter'&&event\.key!==' '\)return;/);
  assert.match(view, /\$\{movable\?' data-road-drag':''\}/);
  assert.match(view, /void openPop\(state\.ref,state\.id,\{field:state\.field,from:state\.from,at:state\.at\},null\);/);
  assert.doesNotMatch(view.slice(view.indexOf('function onDragEnd('), view.indexOf('function cancelDrag(')), /savePop|fetch\(/);
  // Yolda boş yere tıklama o güne taş ekler; tıklama zaman penceresiyle değil tek seferlik yutulur.
  assert.match(view, /if\(track&&track\.classList\.contains\('is-editable'\)&&axis\)\{/);
  // Tıklama / sürükleme konumu şeridin ÇİZİLDİĞİ eksenle tarihe çevrilir (kısmi güncellemede eski şerit eski eksendedir).
  assert.match(view, /function laneAxis\(laneEl\)\{return \(laneEl&&drawnAxis\.get\(laneEl\)\)\|\|lastAxis;\}/);
  assert.match(view, /drag=\{axis,ref:laneEl\.dataset\.roadRef,/);
  assert.match(view, /const axis=drag\.axis,r=drag\.track\.getBoundingClientRect\(\),span=axis\.max-axis\.min;/);
  assert.doesNotMatch(view.slice(view.indexOf('function onHostClick('), view.indexOf('function openNode(')), /lastAxis/);
  assert.doesNotMatch(view.slice(view.indexOf('function onDragStart('), view.indexOf('function cancelDrag(')), /lastAxis/);
  assert.doesNotMatch(view, /suppressClickUntil/);
  // Karşılaştırma tabanı kutu açılırken sabitlenir; canlı yenileme yalnız yazılmamış kutuyu tazeler.
  assert.match(view, /try\{state\.base=await baseFor\(state\);\}/);
  assert.match(view, /if\(pop\.mode==='edit'&&!pop\.dirty&&!pop\.saving&&cache\.has\(pop\.ref\)\)\{/);
  // Yalnız bu taş gönderilir; değişmeyen değer gönderilmez.
  assert.match(view, /const next=cleanRaw\(state\.draft\),check=R\.validateEntry\(state\.id,next\),base=state\.base\|\|null;/);
  assert.match(view, /if\(JSON\.stringify\(check\.value\)===contentOf\(state\.id,base\)\)\{/);
  assert.match(view, /const id=identityOf\(state\.lane\.row\),changes=\{\[state\.id\]:\{base,next:check\.value\}\};/);
  assert.match(view, /body:JSON\.stringify\(\{items:\[\{\.\.\.id,changes\}\]\}\)/);
  // Çakışmada güncel kayıt gösterilir, kullanıcının değeri korunur; sessiz ezme yok.
  assert.match(view, /if\(conflict\)\{\s*cache\.set\(state\.ref,R\.normalizeEntries\(conflict\.current\)\);[\s\S]{0,200}state\.base=current;/);
  // Yazılmış değer dışarı tıklamayla ya da sürüklemeyle sessizce atılmaz.
  assert.match(view, /if\(!force&&state\.dirty\)\{/);
  assert.match(view, /if\(pop&&pop\.dirty\)\{cancelDrag\(\);return;\}/);
  // Ekip şablonunu yalnız iş kuralı yetkisi olan kaydeder (kişisel checklist kuralı herkesindir); revizyon kilidi If-Match ile.
  assert.match(view, /const team=canManageTemplate\(\),mine=Boolean\(dialog\.checklists&&dialog\.checklists\.length\);\s*if\(!team&&!mine\)return;/);
  assert.match(view, /const teamChanged=team&&\(dialog\.example\|\|JSON\.stringify\(R\.normalizeTemplate\(value\)\)!==dialog\.baseTeam\);/);
  assert.match(view, /'If-Match':String\(dialog\.revision\)/);
});

test('road rendering stays within the main-thread budget on large pages', () => {
  // Kurulum zaman dilimli (200 şeritte tek görev 110–150 ms ölçülmüştü).
  assert.match(view, /const SLICE_MS=14,WRITES_PER_FRAME=4,IDLE_WAIT_MS=200;/);
  // Kurulum ana iş parçacığı boşalınca başlar: arama sonrası gizli tablonun ertelenmiş işleriyle aynı kareye düşmez.
  assert.match(view, /function idle\(fn\)\{if\(root\.requestIdleCallback\)root\.requestIdleCallback\(\(\)=>fn\(\),\{timeout:IDLE_WAIT_MS\}\);else later\(fn\);\}/);
  assert.match(view, /do\{buildLane\(shown\[built\],today\);built\+\+;\}while\(built<shown\.length&&clock\(\)<until\);/);
  // Görünür şeridin stil + yerleşimi kare başına sınırlı: bir karede en fazla 4 şerit yazılır, yazımlar kare kare ilerler.
  assert.match(view, /while\(painted<shown\.length&&writes<WRITES_PER_FRAME&&clock\(\)<until\)\{/);
  assert.match(view, /if\(painted<shown\.length\)\{nextFrame\(paint\);return;\}/);
  // Görünüm açıldığı çizimde ilk şeritler tablonun gizlendiği karede yazılmaz.
  assert.match(view, /nextFrame\(justShown\?\(\)=>nextFrame\(paint\):paint\);/);
  // Şerit kutuları konumlarında kalır; yalnız içeriği değişen kutu yazılır, aynı kalana dokunulmaz.
  const paint = view.slice(view.indexOf('function paintLanes('), view.indexOf('/* ---------- grafik üstü düzenleme'));
  // Şerit HTML'i boşta hazırlanır; çizim karesi yalnız hazır parçayı yazar.
  assert.match(paint, /while\(prepared<shown\.length&&clock\(\)<until\)\{parts\[prepared\]=laneParts\(shown\[prepared\],axis,today\);prepared\+\+;\}/);
  assert.match(paint, /const index=painted\+\+,part=parts\[index\];/);
  assert.equal((paint.match(/laneParts\(/g) || []).length, 1, 'çizim karesinde şerit HTML üretilmez');
  assert.match(paint, /let slot=lanesEl\.children\[index\];\s*if\(!slot\)\{slot=doc\.createElement\('div'\);lanesEl\.appendChild\(slot\);\}\s*if\(slot\._roadKey!==part\.key\)\{writeLane\(slot,part\);writes\+\+;\}/);
  assert.match(view, /function writeLane\(slot,part\)\{\s*if\(slot\.className!==part\.cls\)slot\.className=part\.cls;\s*if\(slot\.dataset\.roadRef!==part\.ref\)slot\.dataset\.roadRef=part\.ref;\s*slot\.innerHTML=part\.inner;slot\._roadKey=part\.key;\s*\}/);
  // Liste yalnız sonundan büyür / kısalır: ortaya ekleme ya da değiştirme, uygulamanın konumsal
  // (:nth-child) kuralları yüzünden sonraki tüm şeritleri yeniden stillendiriyordu (6 şerit: 18 ms → 0,3 ms).
  assert.doesNotMatch(paint, /\.replaceWith\(|\.insertBefore\(|\.prepend\(|insertAdjacentHTML\('(?:beforebegin|afterbegin|afterend)'/);
  assert.match(paint, /while\(lanesEl\.children\.length>shown\.length\)lanesEl\.lastElementChild\.remove\(\);/);
  assert.match(paint, /const end=lanesEl\.lastElementChild;if\(end&&!end\.classList\.contains\('cpRoadLane'\)\)end\.remove\(\);/);
  assert.doesNotMatch(paint, /lanesEl\.innerHTML=/, 'şeritler toptan yeniden yazılmaz');
  // Sürükleme sürerken şerit değiştirilmez; eski çizim işi bırakılır.
  assert.match(paint, /if\(drag&&drag\.moved\)\{renderPending=true;return;\}/);
  assert.equal((paint.match(/if\(job!==renderJob\)return;/g) || []).length, 2, 'eski çizim işi bırakılır');
  assert.match(paint, /\n  idle\(build\);\n\}\s*$/);
  // Kapanınca şeritler temizlenir: yeniden açılışta eski şeritler tablonun gizlendiği karede yerleşmez.
  assert.match(view, /else\{renderJob\+\+;if\(el\)\{el\.hidden=true;clearLanes\(el\);\}/);
  // Çubuk metinleri değişmediyse yeniden yazılmaz.
  const render = view.slice(view.indexOf('function render(){'), view.indexOf('/* Şeritler zaman dilimli partilerle kurulur'));
  assert.ok(render.length > 200);
  assert.doesNotMatch(render, /\.innerHTML=|\]'\)\.textContent=/);
  // Genişlik, tablo gizlenmeden ÖNCE okunur (zorunlu ikinci yerleşim yok).
  assert.ok(render.indexOf('.clientWidth') > 0 && render.indexOf('.clientWidth') < render.indexOf("wrap.classList.add('cpRoadMode')"));
  // Şerit yazımları belgeyi tarayan workspace-blur eşitlemesini tetiklemez (mevcut işaret).
  assert.match(view, /el\.dataset\.blurSkip='';/);
  assert.match(read('public/workspace-blur.js'), /closest\('\[data-blur-skip\]'\)/);
  // Ekran dışındaki şerit yerleşime girmez (CP tablo satırlarıyla aynı yöntem).
  assert.match(read('public/cp-road.css'), /\.cpRoadLane\{content-visibility:auto;contain-intrinsic-size:auto 76px\}/);
  // Yol kutusu yerleşim sınırıdır: şerit değişimi belgeyi kökten yeniden yerleştirmez (16–30 ms → <8 ms).
  assert.match(read('public/cp-road.css'), /\.cpRoadView\{position:absolute;inset:0;overflow:auto;overscroll-behavior:contain;contain:strict;display:flex;flex-direction:column\}/);
  assert.match(read('public/cp-road.css'), /\.tablewrap\.cpRoadMode\{position:relative;min-height:60vh\}/);
});

test('visible text is bilingual and styles stay on the design system split', () => {
  // Kullanıcıya görünen düz Türkçe metin L()/T() çifti dışında yazılmaz.
  const literals = [...view.matchAll(/(?:textContent|innerHTML)=(['`])([^'`]*[çğıöşüÇĞİÖŞÜ][^'`]*)\1/g)];
  assert.deepEqual(literals.map(m => m[2]), []);
  const css = read('public/cp-road.css');
  assert.doesNotMatch(css, /(?:^|[;{])\s*(?:color|background(?:-color)?|font(?:-size|-weight|-family)?)\s*:/m, 'görünüm ui-components.css içindedir');
  const components = read('public/ui-components.css');
  // Yol lojistik akışının çizgi + kare düğüm dilini kullanır. İki süreç rengi (2026-12-19 ürün kararı):
  // Ex-Factory'ye kadar Üretim (soğuk mavi), Ex-F. sonrası lojistik + satış tek karşıt sıcak renk.
  const phases = { production: 3, logistics: 4, sales: 4 };
  for (const [phase, chart] of Object.entries(phases)) {
    assert.match(components, new RegExp(`html\\[data-ui-system="manifest"\\] \\.cpFlowSeg\\.cpRoadSeg\\.is-done\\.is-p-${phase} \\{background:var\\(--ui-chart-${chart}\\) !important\\n\\}`), phase);
    assert.match(components, new RegExp(`\\.cpFlowSeg\\.cpRoadSeg\\.is-next\\.is-p-${phase}[^{]*\\{color:var\\(--ui-chart-${chart}\\) !important`), phase + ' plan');
  }
  assert.match(components, /html\[data-ui-system="manifest"\] \.cpRoadLegend \.is-p-production i \{background:var\(--ui-chart-3\) !important\n\}/);
  assert.match(components, /html\[data-ui-system="manifest"\] \.cpRoadLegend \.is-p-post i \{background:var\(--ui-chart-4\) !important\n\}/);
  assert.doesNotMatch(components, /cpRoad[^{]*is-p-dev/);
  assert.doesNotMatch(view, /'dev'|Geliştirme|Development/);
  assert.match(view, /const PHASES=\['production','logistics','sales'\];/);
  // Lejant iki süreç; Ex-F. sonrası tam Ex-Factory taşında başlar (yükleme onayı daha erken olsa bile).
  assert.match(view, /item\('production','is-p-production',T\(PHASE_LABELS\.production\)\)\+\s*item\('post','is-p-post',L\('Ex-F\. sonrası','After Ex-F\.'\)\)/);
  assert.match(view, /,exf=when\(road\.milestones\.find\(m=>m\.id==='exFactory'\)\);/);
  assert.match(view, /if\(phase==='logistics'&&exf!=null\)a=exf;/);
  assert.match(components, /html\[data-ui-system="manifest"\] \.cpFlowNode\.cpRoadNode\.is-late \{background:var\(--ui-danger\) !important\n\}/);
  assert.match(components, /html\[data-ui-system="manifest"\] \.cpRoadPop \{z-index:var\(--ui-z-popover\);/);
  assert.match(view, /class="cpFlowTrack cpRoadTrack/);
  assert.match(view, /class="\$\{cls\}"[^`]*data-road-node/);
  assert.match(view, /const cls=`cpFlowNode cpRoadNode /);
});

/* 2026-12-19: sabit üst bölüm, tablo STATUS'u, seçilebilir özet, tablo filtresi/sıralaması,
   isteğe bağlı PLM numune durumu ve kişisel checklist taşları. */
test('the bar, notice and axis stay on top while lanes scroll', () => {
  assert.match(view, /el\.innerHTML='<div class="cpRoadTop"><div class="cpRoadBar">[\s\S]*?<div class="cpFlowAxisRow cpRoadAxisRow" data-road-axis><\/div><\/div><div class="cpRoadLanes" data-road-lanes><\/div>';/);
  const css = read('public/cp-road.css');
  assert.match(css, /\.cpRoadTop\{position:sticky;top:0\}/);
  assert.doesNotMatch(css, /\.cpRoadAxisRow\{position:sticky/);
  assert.match(read('public/ui-components.css'), /\.cpRoadTop \{z-index:var\(--ui-z-sticky\);background:var\(--ui-surface\) !important/);
});

test('right column is the CP table Status; the order summary is the user\'s choice of CP columns', () => {
  const app = read('public/app-main.js');
  const status = app.match(/function cpRoadStatus\(row\)\{[\s\S]*?\n\}/)[0];
  assert.match(status, /row\._partialViewActive/);
  assert.match(status, /cpLogisticHasDetails\(row\)\?cpLogisticStatusGroups\(row\):\[\]/);
  assert.match(status, /label:statusDisplay\(row\.STATUS\),tone:statusTone\(row\.STATUS\)/);
  assert.match(status, /if\(cpManualStatusLive\(row\)\)/);
  assert.match(view, /`<div class="cpFlowResult cpRoadResult">\$\{statusHtml\(lane\.row\)\}`/);
  assert.match(view, /<span class="cpRoadHead is-end">\$\{esc\(statusHead\(\)\)\}<\/span>/, 'column header is the table’s Status label');
  // Başlık eksenle aynı anda okunur: dil değişiminde önceki çizimin etiketi yeni dilin metniyle karışmaz.
  assert.match(view, /function statusHead\(\)\{return \(columnsList\(\)\.find\(column=>column\.key==='STATUS'\)\|\|\{\}\)\.label\|\|L\('Durum','Status'\);\}/);
  assert.doesNotMatch(view, /let statusLabel=/, 'no label cached from an earlier render');
  assert.match(view, /badge b-\$\{BADGE_TONES\.has\(item\.tone\)\?item\.tone:'gray'\}/);
  // Özet: tablonun sütun sırası, TR/EN etiketi ve hücre metni; kullanıcı başına kayıt.
  assert.match(app, /function roadFieldText\(tableKey,row,key\)\{[\s\S]{0,200}tableCellDisplayText\(tableKey,column,row,/);
  assert.match(app, /const snapshot=detailTableViewSnapshot\(tableKey\);/);
  assert.match(app, /columns:\(\)=>roadColumns\('cp'\),\s*fieldText:\(row,key\)=>roadFieldText\('cp',row,key\)/);
  assert.match(app, /columns:\(\)=>roadColumns\('orders'\),fieldText:\(row,key\)=>roadFieldText\('orders',row,key\)/);
  assert.match(view, /const DEFAULT_SUMMARY=Object\.freeze\(\['C\.Code','Colour','Country','Manufacturer','Ex-factory','Retail Date'\]\),MAX_SUMMARY=8;/);
  assert.match(view,/root\.BLStorage\.setItem\(LABELS_KEY,JSON\.stringify\(labels\)\)/);
  assert.equal(read('public/user-storage.js').split("'buyerlog.cpRoadLabels.'").length,3);
  assert.match(read('server/lib/user-preferences.js'),/'buyerlog\.cpRoadLabels\.'/);
  assert.match(read('public/user-storage.js'), /'buyerlog\.cpRoadFields\.'/);
});

test('filter and sort are the table\'s own header filter and sort state', () => {
  const app = read('public/app-main.js');
  assert.match(app, /openFilter:\(key,anchor\)=>openHeaderFilter\('cp',key,anchor,renderCP\)/);
  assert.match(app, /sort:\(key,dir\)=>\{state\.cpSort=dir\?\{key,dir:dir<0\?-1:1\}:\{key:null,dir:1\};renderCP\(\);\}/);
  assert.match(view, /adapter\.sort\?\.\(sort\.closest\('\[data-cols-key\]'\)\.dataset\.colsKey,now===0\?1:now>0\?-1:0\)/);
  assert.match(app, /columnState:key=>\(\{filtered:colFilterActive\('cp',key\),sort:state\.cpSort&&state\.cpSort\.key===key/);
  assert.match(view, /adapter\.openFilter\?\.\(filter\.closest\('\[data-cols-key\]'\)\.dataset\.colsKey,filter\)/);
  // Filtre paneli body'dedir; oradaki seçim Sütunlar kutusunu kapatmaz. Yol, tablo yeniden çizilince güncellenir.
  assert.match(view, /target\.closest\?\.\('\.colFilterPanel'\)\)return;closeCols\(false\);/);
  assert.match(view, /if\(colsPop\)renderCols\(\);/);
  assert.doesNotMatch(view, /state\.cpSort|colFilters/, 'the view never touches table state directly');
});

test('PLM sample statuses are optional in the team template and personal checklists join the road', () => {
  assert.match(view, /<input type="checkbox" data-t="plm"/);
  assert.match(view, /lane\.plm=tpl\.showPlm===false\?\{\}:plmOf\(lane\.row\);/);
  assert.match(view, /R\.buildRoad\(\{facts:lane\.facts,entries:cache\.get\(lane\.ref\)\|\|\{\},plm:lane\.plm,checklists:lane\.checklists,/);
  // Unchecked row: anchor/offset disabled with a dash; checking fills the example offset.
  assert.match(view, /placeholder="—"/);
  assert.match(view, /anchor\.disabled=offset\.disabled=!box\.checked;/);
  // Checklist rules are validated by the road engine and saved through the checklist module (personal store).
  assert.match(view, /rule=raw\?R\.checklistRule\(raw\):null;/);
  assert.match(view, /adapter\.setChecklistRules\?\.\(rules\)===true/);
  const app = read('public/app-main.js');
  assert.match(app, /checklists:row=>\{const ui=window\.BLOrderChecklistsUI;if\(ui\?\.roadItems\)return ui\.roadItems\(row\);if\(cpChecklistDefined\(\)\)void cpChecklistEnsure\(\);return \[\];\}/, 'checklist files load only for users who have checklists');
  assert.match(view, /if\(step\)\{stepChecklist\(state,Number\(step\.dataset\.popChkStep\)\);return;\}/);
  assert.match(read('public/cp-road.css'), /\.cpRoadNode\.is-chk,\.cpRoadLegend \.is-chk i\{clip-path:polygon/);
});

/* Saha 2026-12-19: STATUS "In Production" iken Ex-F. "Happened" ve Ex-F.'ye orijinal tarihten bir "Target"
   gösteriliyordu. Gerçekleşme satırın operasyon aşamasından (tablodaki STATUS) okunur; orijinal Ex-F. bilgi
   olarak kalır ama adı "Target" değil "Original Ex-Factory"dir. */
test('system dates follow the row stage from the table Status; the original Ex-F. is not called a target', () => {
  const stage = main.match(/function cpRoadStage\(row\)\{[\s\S]*?\n\}/)[0];
  assert.match(stage, /BR\.isLoadingApprovalGivenStatus\?\.\(status\)\?'LOADING_APPROVAL':\(BR\.operationalStageOf\(status\)\|\|''\)/);
  assert.match(stage, /status=row&&row\.STATUS/);
  assert.match(main, /status:cpRoadStatus,\n\s*stage:cpRoadStage,/);
  assert.match(view, /let stage='';try\{stage=adapter\.stage\?\.\(lane\.row\)\|\|'';\}catch\(_\)\{stage='';\}/);
  assert.match(view, /calendar:tpl\.shiftToWorkday\?lane\.scope\.calendar:null,stage\}\);/);
  assert.match(view, /m\.status==='overdue'\?L\('Gerçekleşmedi · tarih geçti','Not happened · date passed'\)/);
  assert.match(view, /const ring=hollow\|\|\(m\.source==='system'&&m\.status!=='done'\);/);
  assert.match(view, /L\(`Ex-F\. revize \$\{signed\(s\.exShift\)\} \$\{dayUnit\(\)\}`,`Ex-F\. revised \$\{signed\(s\.exShift\)\} \$\{dayUnit\(\)\}`\)/);
  assert.match(view, /if\(source==='original'\)return L\('Original Ex-Factory','Original Ex-Factory'\);/);
  assert.match(view, /parts\.push\(targetName\(m\)\+' '\+fmt\(m\.target\.date\)/);
});

test('key dates (Ex-F. / loading approval, MB, Retail) have their own colours and a larger marker; the inner square keeps the status', () => {
  const css = read('public/cp-road.css'), ui = read('public/ui-components.css'), tokens = read('public/ui-tokens.css');
  // Kullanıcı yükleme onayı ile Ex-F.'yi tek grup saydı: aynı renk.
  assert.match(view, /const KEY_DATES=Object\.freeze\(\{exFactory:'exf',loading:'exf',inStore:'mb',retail:'retail'\}\);/);
  assert.match(view, /\$\{key\?` is-key is-key-\$\{key\}`:''\}/);
  assert.match(view, /item\('exf','is-node is-key is-key-exf',L\('Ex-F\. \/ Yükleme onayı','Ex-F\. \/ Loading approval'\)\)\+\s*item\('mb','is-node is-key is-key-mb',L\('MB','MB'\)\)\+\s*item\('retail','is-node is-key is-key-retail',L\('Retail','Retail'\)\)/);
  assert.match(css, /\.cpRoadNode\.is-key\{top:20px;width:14px;height:14px;margin-left:-7px\}/);
  assert.match(css, /\.cpRoadNode\.is-key:is\(\.is-target,\.is-planned,\.is-late,\.is-warn,\.is-early\)::after\{content:'';position:absolute;inset:3px\}/);
  for (const key of ['exf', 'mb', 'retail'])
    assert.match(ui, new RegExp(`\\.cpFlowNode\\.cpRoadNode\\.is-key-${key},html\\[data-ui-system="manifest"\\] \\.cpRoadLegend \\.is-key-${key} i \\{background:var\\(--ui-road-key-${key}\\) !important`));
  for (const [tone, color] of [['late', 'danger'], ['warn', 'warning'], ['early', 'success']])
    assert.match(ui, new RegExp(`\\.cpFlowLane\\.cpRoadLane \\.cpFlowNode\\.cpRoadNode\\.is-key\\.is-${tone}::after \\{background:var\\(--ui-${color}\\) !important`));
  // Durum rengi çift şeritteki içi boş kuralından sonra gelir (eşit özgüllükte sonraki kazanır).
  assert.ok(ui.indexOf('.cpFlowLane.cpRoadLane:nth-child(even) .cpRoadNode.is-key:is(.is-target,.is-planned)::after') < ui.indexOf('.cpFlowLane.cpRoadLane .cpFlowNode.cpRoadNode.is-key.is-late::after'));
  // Retail çizgisi yolda geç (kırmızı) ile karışmaz; lojistik akışındaki kırmızı çizgi değişmez.
  assert.match(ui, /\.cpRoadTrack \.cpFlowMark\.is-retail \{background:color-mix\(in srgb,var\(--ui-road-key-retail\) 70%,transparent\) !important/);
  assert.match(ui, /\] \.cpFlowMark\.is-retail \{background:color-mix\(in srgb,var\(--ui-danger\) 70%,transparent\) !important/);
  assert.match(tokens, /:root\{[\s\S]*?--ui-road-key-exf:var\(--ui-accent\);--ui-road-key-mb:var\(--ui-thread-strong\);--ui-road-key-retail:#[0-9a-f]{6};/);
  assert.match(tokens, /:root\[data-theme="dark"\]\{[\s\S]*?--ui-road-key-retail:#[0-9a-f]{6};\n\}/);
});

test('lost time: red range on the road, added from any milestone or the add chooser, tied to a process, with a reason', () => {
  const css = read('public/cp-road.css'), ui = read('public/ui-components.css');
  assert.match(view, /const FIELDS=\['start','date','until','target','status','note','label','process'\];/);
  assert.match(view, /<span class="cpRoadPeriod\$\{lost\?' is-lost':''\}" role="button"/);
  assert.match(view, /labels\.push\(\{pos:\(x\(a\)\+x\(b\)\)\/2,id:period\.id,at:from,title,text:lost\?lostLabel\(lane,period\):[^\n]+,tone:lost\?'late':'warn',rank:1\}\);/);
  assert.match(view, /return L\('Kayıp zaman','Lost time'\)\+\(name\?' · '\+name:''\)\+': '\+fmt\(period\.from\)\+' – '\+fmt\(period\.to\)/);
  assert.match(view, /if\(s\.lostDays\)detail\.push\(L\(`kayıp zaman \$\{num\(s\.lostDays\)\} g`,`lost time \$\{num\(s\.lostDays\)\} d`\)\);/);
  // Süreç seçimi + gerekçe; taş kutusundan (sistem taşı dahil) aynı sürece bağlı kayıt açılır.
  assert.match(view, /<select data-f="process"\$\{dis\}>\$\{processOptions\(lane,d\.process\)\}<\/select>/);
  assert.match(view, /L\('Genel \(sürece bağlı değil\)','General \(no process\)'\)/);
  assert.match(view, /L\('Gerekçe \(ör\. numune geç geldi\)','Reason \(e\.g\. sample arrived late\)'\)/);
  assert.match(view, /function lostButton\(state\)\{\n  const item=R\.itemFor\(state\.id\);\n  if\(!item\|\|item\.type==='period'\|\|!laneEditable\(state\.lane\)\)return '';/);
  assert.match(view, /lines\.filter\(Boolean\)\.map\(text=>`<span class="cpRoadPopLine">\$\{esc\(text\)\}<\/span>`\)\.join\(''\)\+\(reason\?`<small class="cpRoadPopHint">\$\{esc\(reason\)\}<\/small>`:''\)\+lostButton\(state\);/);
  assert.match(view, /if\(target&&date&&date>target\)return \{from:R\.addDays\(target,1\),to:date\};/);
  // Yazılmış değer sorulmadan atılmaz.
  assert.match(view, /async function openLost\(\)\{\n  const state=pop;if\(!state\)return;\n[^\n]*\n  if\(state\.dirty\)\{closePop\(false\);return;\}/);
  // Boş kimlik kayıt okunduktan sonra seçilir (dolu aralığın üzerine yazılmaz).
  assert.match(view, /if\(!cache\.has\(lane\.ref\)\)\{\n    try\{await readOne\(lane\);\}[^\n]*\n    if\(pop!==state\)return;\n  \}\n  const id=freeLost\(lane\);/);
  assert.match(view, /`<button type="button" class="tbtn" data-pop-add="\$\{lost\}">\$\{esc\(L\('Kayıp zaman','Lost time'\)\)\}<\/button>`/);
  assert.match(view, /item\('lost','is-lost',L\('Kayıp zaman','Lost time'\)\)/);
  assert.match(css, /\.cpRoadPeriod\.is-lost\{top:23px;height:8px\}/);
  assert.match(ui, /\.cpRoadPeriod\.is-lost,html\[data-ui-system="manifest"\] \.cpRoadLegend \.is-lost i \{background:var\(--ui-danger\) !important/);
});

test('Orders has a separate read-only Road view using the current Orders page and permissions', () => {
  const menu = html.slice(html.indexOf('id="ordersViewPickerMenu"'), html.indexOf('id="ordersActiveFilters"'));
  assert.match(menu, /data-table-report="orders"[\s\S]*data-orders-road-toggle[^>]*aria-pressed="false"[\s\S]*data-i18n-tr="Yol görünümü" data-i18n-en="Road view"/);
  const adapter = main.slice(main.indexOf('function ensureOrdersRoadView(){'), main.indexOf('function scheduleOrdersRoadView(){'));
  assert.match(adapter, /\.\.\.roadTableSource\('orders'\),loadedRows:ordersRoadRows/);
  assert.match(main, /canEdit:\(\)=>false/);
  assert.match(main, /canReadMilestones:\(\)=>window\.BLCanAccessArea\?\.\('cp'\)===true/);
  assert.match(view, /activeTab!==tableKey/);
  assert.match(view, /F\.value\(row,tableKey,id\)/);
  assert.match(view, /runtime\.rowCountry\(row,tableKey\)/);
  assert.match(read('public/user-storage.js'), /'buyerlog.ordersRoadMode.','buyerlog.ordersRoadZoom.','buyerlog.ordersRoadFields.'/);
});

test('Orders resolves window placeholders in page order and only requests missing windows once per draw', () => {
  const start = main.indexOf('function ordersRoadRows(');
  const end = main.indexOf('function ensureOrdersRoadView(', start);
  const requests = [], pending = index => ({ _rmPending: true, _rmIndex: index });
  const pinned = { _id: 12 }, loaded = { _id: 401 };
  const store = { rows: { 401: loaded, 601: pending(601), 605: pending(605) } };
  const read = new Function('ordersRMWindowedActive', 'ordersRM', 'ORDERS_RM_WINDOW', 'ordersRMEnsureWindow',
    main.slice(start, end) + ';return ordersRoadRows;')(() => true, store, 200, index => requests.push(index));
  const page = [pinned, pending(601), pending(401), pending(605)];
  assert.deepEqual(read(page), [pinned, loaded]);
  assert.deepEqual(requests, [3]);
  store.rows[601] = { _id: 601 };
  store.rows[605] = { _id: 605 };
  assert.deepEqual(read(page).map(row => row._id), [12, 601, 401, 605]);
  assert.deepEqual(requests, [3]);
  assert.ok(page[1]._rmPending, 'the road view does not mutate the table slice');
});

test('legend filters match individual road features, including parallel work, periods and overlapping calendar bands', () => {
  const R = require('../public/cp-road-engine');
  const today = '2026-12-20', past = '2026-12-10', future = '2027-01-10';
  const selected = new Set(), bands = [];
  const section = (start, end) => view.slice(view.indexOf(start), view.indexOf(end));
  const match = new Function('R', 'roadFilters', 'bandsOf',
    section('const PHASES=', 'const PHASE_LABELS=') +
    section('const when=m=>', 'function segmentsOf(') +
    section('function* laneBands(', 'function trackHtml(') +
    section('const KEY_DATES=', 'function drawLegend(') +
    section('function matchesRoad(', 'function hasChecklists(') + 'return matchesRoad;')(R, selected, () => bands);
  function keys(facts, entries = {}, checklists = []) {
    const road = R.buildRoad({facts, entries, checklists, today, stage:'PRODUCTION', template:{items:{}}});
    return [...view.matchAll(/item\('([^']+)','is-/g)].map(m => m[1]).filter(key => {
      selected.clear();
      selected.add(key);
      return match({road, facts, checklists}, {}, R.ordinal(today));
    });
  }
  assert.deepEqual(keys({}), []);
  assert.deepEqual(keys({opd:past, exFactory:future, retail:future, inStore:'2027-01-15'}),
    ['production','post','exf','mb','retail','done','target','elapsed','next']);
  assert.deepEqual(keys({originalExFactory:past}), ['original']);
  assert.deepEqual(keys({loading:past}), ['exf','warn','target']);
  assert.deepEqual(keys({}, {inspection:{date:past,status:'failed'}}), ['failed','late']);
  assert.deepEqual(keys({}, {custom1:{label:'Demo',start:past}}), ['start','elapsed']);
  assert.deepEqual(keys({}, {artwork:{start:past,status:'open',target:future}}), ['warn','target','elapsed','next']);
  assert.deepEqual(keys({}, {ld:{date:today,status:'done',target:past}}), ['done','late']);
  assert.deepEqual(keys({}, {closure:{date:past,until:today},lost1:{date:past,until:today,note:'Demo'}}), ['closure','lost']);
  assert.deepEqual(keys({}, {}, [{id:'chk_demo01', name:'Demo'}]), ['checklist']);
  for (const level of ['turkey','holiday','closure']) {
    bands.push({level,from:past,to:past});
    assert.deepEqual(keys({opd:today}), ['done']);
    assert.deepEqual(keys({opd:past}), ['done',level]);
    bands.pop();
  }
});

function processView(lang) {
  const R = require('../public/cp-road-engine');
  const win = {BLCpRoad:R, document:{documentElement:{lang}, addEventListener(){}}, addEventListener(){}};
  new Function('window', view.replace('return Object.freeze({register,', 'return Object.freeze({trackHtml,editHtml,register,'))(win);
  const api = win.BLCreateRoadView('cp');
  const today = '2026-12-10', min = R.ordinal('2026-08-01');
  const axis = {min, max:min+160, ticks:[], x:n=>(n-min)*100/160};
  const lane = {row:{}, facts:{}, scope:{}, road:R.buildRoad({today, template:{items:{}}, entries:{
    pps:{start:'2026-11-13',status:'open'}, fabric:{start:'2026-09-14',date:'2026-11-15',status:'done'},
    custom1:{label:'AOP CAD',start:'2026-08-24'}, inspection:{start:'2026-11-13',date:today,status:'failed'}
  }})};
  return {lane, track:()=>api.trackHtml(lane,axis,today), edit:(id,draft)=>api.editHtml({id,lane,draft,base:draft})};
}

test('Road process labels are shared by approvals, inspections and Other events in both languages', () => {
  for (const [lang, labels] of [['tr',['Başlangıç','Devam Etmekte','Bitiş','Reddedildi']],['en',['Start','In progress','End','Rejected']]]) {
    const {edit,track} = processView(lang);
    for (const id of ['fabric','inspection','custom1','production','dummyPo','pps_2','custom4_2']) {
      for (const [i,draft] of [{start:'2026-08-24'},{start:'2026-08-24',status:'open'},{date:'2026-12-01'},{date:'2026-12-01',status:'failed'}].entries()) {
        const chips = [...edit(id,draft).matchAll(/data-pop-status="\w+" aria-pressed="(\w+)"[^>]*>([^<]+)/g)];
        assert.deepEqual(chips.map(c=>c[2]),labels,id);
        assert.equal(chips.find(c=>c[1]==='true')?.[2],labels[i]);
      }
    }
    assert.doesNotMatch(edit('closure',{}),/data-pop-status/);
    const text = [...track().matchAll(/data-road-process="(\w+)".*?aria-label="([^"]*)"/g)];
    for (const [,id,label] of text) assert.ok(label.includes(' · '+labels[{custom1:0,pps:1,fabric:2,inspection:3}[id]]+' · '),label);
  }
});

test('Road stacks parallel rows by actual start, keeps catalog ties and reorders after an edit', () => {
  const {lane,track} = processView('tr');
  const rows = ()=>[...track().matchAll(/data-road-process="(\w+)"/g)].map(m=>m[1]);
  assert.deepEqual(rows(),['custom1','fabric','pps','inspection']);
  assert.deepEqual(lane.road.milestones.map(m=>m.id),['fabric','pps','inspection','custom1']);
  lane.road.milestones.find(m=>m.id==='custom1').interval.from='2026-12-01';
  assert.deepEqual(rows(),['fabric','pps','inspection','custom1']);
  assert.deepEqual(lane.road.summary.failed,['inspection']);
});
