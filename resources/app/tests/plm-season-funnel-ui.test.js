'use strict';
/* PLM Sezon Hunisi arayüz sözleşmesi: Koleksiyon › Araçlar'dan tembel açılış,
   kapsam (seçili, yoksa görünen satırlar; kanonik plmId), tek okuma ucu ve
   ortak tasarım sistemi. DOM'a sıkı bağlı pencere için kaynak-sözleşme deseni. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');

test('Season Funnel is a lazy Collection tool with TR/EN labels', () => {
  const html = read('public/index.html');
  const tools = html.slice(html.indexOf('id="kolToolsMenu"'), html.indexOf('id="kolMoreWrap"'));
  assert.match(tools, /data-plm-season-funnel aria-haspopup="dialog"[^>]*data-i18n-title-en="PLM workflow stages of the Collection styles"/);
  assert.match(tools, /data-i18n-tr="Sezon Hunisi" data-i18n-en="Season Funnel"/);
  assert.equal((html.match(/data-plm-season-funnel/g) || []).length, 1, 'yalnız Koleksiyon Araçlar menüsünde');
  assert.doesNotMatch(html, /<script[^>]+src="plm-season-funnel/);
  // Stil açılışta yüklenmez; tembel yükleyici yalnız index'teki şablon konumunu kullanır
  // (konum yoksa özellik "stil konumu bulunamadı" hatasıyla açılmaz).
  assert.doesNotMatch(html, /<link[^>]+plm-season-funnel\.css/);
  assert.equal((html.match(/<template data-bl-style="plm-season-funnel\.css"/g) || []).length, 1);

  const perf = read('public/perf-runtime.js');
  // Saf motor görünümden ÖNCE yüklenir.
  assert.match(perf, /plmSeasonFunnel:\['plm-season-funnel-engine\.js\?rev=1','plm-season-funnel\.js\?rev=1'\]/);
  assert.match(perf, /plmSeasonFunnel:\['plm-season-funnel\.css'\]/);
});

test('scope is the selected Collection rows, else the visible rows, keyed by canonical plmId', () => {
  const main = read('public/app-main.js');
  const start = main.indexOf('function plmSeasonFunnelScope(){');
  assert.ok(start > 0);
  const scope = main.slice(start, main.indexOf('\n}\n', start));
  assert.match(scope, /kolValidSelectedRows\(\)/);
  assert.match(scope, /selected\.length\?selected:filteredKol\(\)/);
  assert.match(scope, /value\(row,'collection','plmId'\)/);
  assert.doesNotMatch(scope, /row\[['"]PLM/);
  assert.match(main, /async function openPlmSeasonFunnel\(trigger\)\{[\s\S]{0,260}ensureFeature\('plmSeasonFunnel'\)[\s\S]{0,120}BLPlmSeasonFunnelWindow\.open\(\{models,scope,trigger\}\)/);
  assert.match(main, /querySelectorAll\('\[data-plm-season-funnel\]'\)[\s\S]{0,320}openPlmSeasonFunnel\(opener\|\|item\)/);
  assert.match(main, /'The season funnel could not be opened\.':'Sezon hunisi açılamadı\.'/);
});

test('the window reads PLM once through the funnel route and recomputes locally', () => {
  const ui = read('public/plm-season-funnel.js');
  // Tek ağ çağrısı: salt-okuma huni ucu. Kırılım/filtre değişimi PLM'ye gitmez.
  assert.deepEqual([...ui.matchAll(/fetch\('([^']+)'/g)].map(m => m[1]), ['/api/plm/season-funnel']);
  assert.match(ui, /body: JSON\.stringify\(\{ plmCodes, fresh: fresh === true \}\)/);
  assert.match(ui, /E\.buildFunnel\(rows, \{ breakdown: view\.breakdown, \.\.\.view\.filters \}\)/);
  // Kod kuralı ve kapsam sınırı sunucuyla aynı motordan gelir; kopya kural yok.
  assert.match(ui, /E\.coreId\(model && model\.plmId\)/);
  assert.match(ui, /E\.validateFunnelScope\(\{ plmCodes \}\)/);
  assert.doesNotMatch(ui, /function numericId|MAX_BL_MODELS\s*=/);
  // Kapatınca süren okuma iptal edilir, dil dinleyicisi bırakılır.
  assert.match(ui, /const close = \(\) => \{\s*view\.controller\?\.abort\(\);\s*document\.removeEventListener\('bl:language-changed', onLanguage\);/);
  assert.match(ui, /signal: controller\.signal|requestRows\(plmCodes, fresh, controller\.signal\)/);
  assert.doesNotMatch(ui, /BuyerLogAI|\/api\/lcwai|localStorage|sessionStorage/);
});

test('the window uses shared dialog, motion and design-system primitives', () => {
  const ui = read('public/plm-season-funnel.js');
  for (const cls of ['cpaModalOverlay', 'cpaModal', 'cpaSeg', 'cpaTable', 'cpaWarn', 'cpaEmpty', 'cpaBtn', 'plmOpsBar']) assert.ok(ui.includes(cls), cls);
  assert.match(ui, /role="dialog" aria-modal="true" aria-labelledby=/);
  assert.match(ui, /bindDialogKeyboard\?\.\(overlay, \{ onEscape: close \}\)/);
  assert.match(ui, /BLMotionPlus\.play\('overlay'/);
  assert.match(ui, /BLMotionPlus\.play\('card', list\)/);
  assert.match(ui, /document\.addEventListener\('bl:language-changed', onLanguage\)/);
  assert.match(ui, /role="progressbar"[^`]*aria-valuetext=/);
  // Veri yalnız yerleşim özelliğine (çubuk genişliği) değişken olarak girer; renk üretilmez.
  assert.match(ui, /style="--psf-w:\$\{width\}%"/);
  assert.doesNotMatch(ui, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);

  const css = read('public/plm-season-funnel.css');
  assert.doesNotMatch(css, /color|background|font|border|#[0-9a-f]{3,8}\b/i, 'modül CSS yalnız yerleşim taşır');
  const shared = read('public/ui-components.css');
  assert.match(shared, /\.psfBar>i \{background:var\(--ui-accent\) !important/);
  assert.match(shared, /\.psfTotal\.is-on,html\[data-ui-system="manifest"\] \.psfCell\.is-on \{background:var\(--ui-selected\) !important;color:var\(--ui-selected-ink\) !important/);
});

test('visible window text is bilingual and server error text is not shown in English', () => {
  const ui = read('public/plm-season-funnel.js');
  for (const [tr, en] of [
    ['Sezon Hunisi', 'Season Funnel'],
    ["PLM\\'den yenile", 'Refresh from PLM'],
    ['Alt grup', 'Subgroup'],
    ['Sipariş aşaması', 'Order stage'],
    ['İş akışı durumu yok', 'No workflow status'],
    ['Listeyi kapat', 'Close list'],
  ]) assert.ok(ui.includes(`L('${tr}', '${en}')`), tr);
  assert.match(ui, /const detail = isEn\(\) \? '' : String\(error && error\.message \|\| ''\)\.trim\(\);/);
  assert.match(ui, /PLM_FUNNEL_TOO_MANY_MODELS[\s\S]{0,120}engine\(\)\.MAX_BL_MODELS/);
});
