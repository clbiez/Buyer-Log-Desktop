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
  assert.match(view, /root\.addEventListener\('bl:cp-milestones-changed',\(\)=>\{if\(isActive\(\)\|\|editor\)invalidate\(\);\}\);/);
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

test('editor saves only touched milestones against the freshly read server record', () => {
  // Düzenleyici açılınca güncel kayıt okunur (karşılaştırma tabanı), taslak sıfırlanır.
  assert.match(view, /try\{await readOne\(lane\);\}catch\(err\)/);
  assert.match(view, /state\.loading=false;state\.draft=\{\};state\.touched\.clear\(\);state\.baseOf=\{\};renderEditor\(\);/);
  // Yalnız dokunulan taş karşılaştırılır; değişmeyen değer gönderilmez.
  assert.match(view, /if\(!state\.touched\.has\(id\)\|\|!state\.draft\[id\]\)continue;/);
  assert.match(view, /if\(!editor\.touched\.has\(id\)\)return;/);
  assert.match(view, /if\(JSON\.stringify\(check\.value\)!==contentOf\(id,base\)\)changes\[id\]=\{base,next:check\.value\};/);
  // Taban ilk dokunuşta sabitlenir; canlı yenileme dokunulmuş taşın tabanını değiştirmez.
  assert.match(view, /if\(!state\.touched\.has\(id\)\)\{state\.touched\.add\(id\);state\.baseOf\[id\]=\(cache\.get\(state\.ref\)\|\|\{\}\)\[id\]\|\|null;\}/);
  assert.match(view, /const next=cleanRaw\(state\.draft\[id\]\),check=R\.validateEntry\(id,next\),base=state\.baseOf\[id\]\|\|null;/);
  assert.match(view, /body:JSON\.stringify\(\{items:\[\{\.\.\.id,changes\}\]\}\)/);
  // Çakışmada güncel kayıt gösterilir, kullanıcının değeri korunur; sessiz ezme yok.
  assert.match(view, /if\(conflict\)\{\s*cache\.set\(state\.ref,R\.normalizeEntries\(conflict\.current\)\);\s*state\.conflicts=new Set\(conflict\.ids\|\|\[\]\);/);
  // Şablonu yalnız iş kuralı yetkisi olan kaydeder; revizyon kilidi If-Match ile.
  assert.match(view, /if\(!dialog\|\|dialog\.saving\|\|!canManageTemplate\(\)\)return;/);
  assert.match(view, /'If-Match':String\(dialog\.revision\)/);
});

test('visible text is bilingual and styles stay on the design system split', () => {
  // Kullanıcıya görünen düz Türkçe metin L()/T() çifti dışında yazılmaz.
  const literals = [...view.matchAll(/(?:textContent|innerHTML)=(['`])([^'`]*[çğıöşüÇĞİÖŞÜ][^'`]*)\1/g)];
  assert.deepEqual(literals.map(m => m[2]), []);
  const css = read('public/cp-road.css');
  assert.doesNotMatch(css, /(?:^|[;{])\s*(?:color|background(?:-color)?|font(?:-size|-weight|-family)?)\s*:/m, 'görünüm ui-components.css içindedir');
  const components = read('public/ui-components.css');
  assert.match(components, /html\[data-ui-system="manifest"\] \.cpRoadNode\.is-late \{background:var\(--ui-danger\) !important\n\}/);
  assert.match(components, /html\[data-ui-system="manifest"\] \.cpRoadBand\.is-period \{background:color-mix\(in srgb,var\(--ui-danger\) 30%,transparent\) !important\n\}/);
});
