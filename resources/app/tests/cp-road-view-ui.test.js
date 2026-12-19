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
  assert.match(perf, /cpRoad:\['cp-road-engine\.js\?rev=1','cp-road-view\.js\?rev=1'\]/);
  assert.match(perf, /cpRoad:\['cp-road\.css'\]/);
});

test('app-main wires the view to the current CP page and keeps Report and Road mutually exclusive', () => {
  const adapter = main.slice(main.indexOf('function ensureCpRoadView(){'), main.indexOf('function openCpRoadView(){'));
  assert.match(adapter, /ensureFeature\('cpRoad'\)/);
  assert.match(adapter, /rows:\(\)=>tableRangeVisibleRows\('cp'\),total:\(\)=>tableRangeTotalRows\('cp'\)/);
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
  assert.match(main, /if\(window\.BLCpRoadView\?\.isActive\(\)\)window\.dispatchEvent\(new CustomEvent\('bl:cp-milestones-changed'\)\);/);
  assert.match(view, /root\.addEventListener\('bl:cp-milestones-changed',\(\)=>\{if\(isActive\(\)\|\|pop\)invalidate\(\);\}\);/);
  assert.match(view, /root\.addEventListener\('bl:production-calendar-change',\(\)=>\{scopes\.clear\(\);schedule\(\);\}\);/);
});

test('the view talks only to the CP Road routes and never stores milestone data locally', () => {
  assert.deepEqual([...new Set([...view.matchAll(/fetch\('([^']+)'/g)].map(m => m[1]))].sort(),
    ['/api/cp-road/milestones', '/api/cp-road/milestones/read', '/api/cp-road/template']);
  // Yerelde yalnız görünüm tercihi (mod, yakınlık) tutulur; taş değerleri sunucudadır.
  assert.deepEqual([...view.matchAll(/writeStore\(([A-Z_]+)/g)].map(m => m[1]).sort(), ['MODE_KEY', 'ZOOM_KEY']);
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
  // Şablonu yalnız iş kuralı yetkisi olan kaydeder; revizyon kilidi If-Match ile.
  assert.match(view, /if\(!dialog\|\|dialog\.saving\|\|!canManageTemplate\(\)\)return;/);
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
  assert.match(view, /item\('is-p-production',T\(PHASE_LABELS\.production\)\)\+item\('is-p-post',L\('Ex-F\. sonrası','After Ex-F\.'\)\)/);
  assert.match(view, /,exf=when\(road\.milestones\.find\(m=>m\.id==='exFactory'\)\);/);
  assert.match(view, /if\(phase==='logistics'&&exf!=null\)a=exf;/);
  assert.match(components, /html\[data-ui-system="manifest"\] \.cpFlowNode\.cpRoadNode\.is-late \{background:var\(--ui-danger\) !important\n\}/);
  assert.match(components, /html\[data-ui-system="manifest"\] \.cpRoadPop \{z-index:var\(--ui-z-popover\);/);
  assert.match(view, /class="cpFlowTrack cpRoadTrack/);
  assert.match(view, /class="\$\{cls\}"[^`]*data-road-node/);
  assert.match(view, /const cls=`cpFlowNode cpRoadNode /);
});
