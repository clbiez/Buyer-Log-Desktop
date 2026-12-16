'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

const ROOT=path.join(__dirname,'..');
const read=file=>fs.readFileSync(path.join(ROOT,file),'utf8');
const RADAR=read('public/backlog-radar-layout.js');
const ANALYSIS=read('public/backlog-delivery-analysis.js');
const CSS=read('public/backlog-delivery-analysis.css');
// Manifest appearance lives in the shared contract; module CSS retains layout.
const VISUAL=fs.readFileSync(path.join(__dirname,'..','public','ui-components.css'),'utf8').replace(/html\[data-ui-system="manifest"\] /g,'').replace(/\s*\{\s*/g,'{');
const HTML=read('public/index.html');

test('Backlog chart layout module parses as JavaScript and is loaded by the page',()=>{
  assert.doesNotThrow(()=>new Function(RADAR));
  assert.match(HTML,/src="backlog-radar-layout\.js\?v=__BL_ASSET_VERSION__/);
});

test('Pivot chart reads only top-level groups and canonical visible quantity column',()=>{
  assert.match(RADAR,/tr\[data-depth="0"\]/);
  assert.match(RADAR,/getElementById\('backlogThQty'\)/);
  assert.match(RADAR,/qtyHead\?qtyHead\.cellIndex/);
  assert.match(RADAR,/\.backlogTreeLabel/);
  assert.match(RADAR,/MutationObserver\(schedulePivotRadar\)/);
});

test('Delivery Risk chart is no longer injected into Teslimat Riski Analizi',()=>{
  assert.doesNotMatch(RADAR,/Teslimat Risk Grafiği|Delivery Risk Chart/);
  assert.doesNotMatch(RADAR,/data-risk-radar-card|renderRiskRadar|scheduleRiskRadar/);
  assert.doesNotMatch(RADAR,/refreshRisk/);
});

test('Pivot workspace defaults to half width and supports resize, swap and collapse',()=>{
  assert.match(RADAR,/pivotShare:\.5/);
  assert.match(RADAR,/pointerdown/);
  assert.match(RADAR,/Math\.max\(\.28,Math\.min\(\.72/);
  assert.match(RADAR,/iconButton\('swap'/);
  assert.match(RADAR,/pivot-collapse/);
  assert.match(RADAR,/radar-collapse/);
  assert.match(CSS,/\.backlogPivotRadarWorkspace/);
  assert.match(CSS,/\.backlogWorkspaceSplitter/);
  assert.match(CSS,/grid-template-columns:minmax\(0,1fr\) 7px minmax\(0,1fr\)/);
});

test('Pivot chart keeps filter controls and readable labels',()=>{
  assert.match(RADAR,/pivotHidden:\[\]/);
  assert.match(RADAR,/data-radar-filter-panel="pivot"/);
  assert.match(RADAR,/const width=620,height=390/);
  assert.match(CSS,/\.backlogRadarCard\{[^}]*overflow:visible/);
  assert.match(CSS,/\.backlogRadarBody\{[^}]*overflow:visible/);
  assert.match(CSS,/\.blRadarSvg\{[^}]*overflow:visible/);
  assert.match(CSS,/\.backlogRadarFilterList/);
});

test('Teslimat Riski Analizi KPI etiketleri tek yatay sırada kalır',()=>{
  assert.match(CSS,/\.bdaKpiRow \{[^}]*grid-template-columns: repeat\(6, minmax\(132px, 1fr\)\)[^}]*overflow-x: auto/);
  assert.doesNotMatch(CSS,/\.bdaRiskOverview \.bdaKpiRow\{grid-template-columns:repeat\(3/);
});

test('Risk nedenleri ve Needs Attention kartları ana KPI tasarımını yeniden kullanır',()=>{
  assert.match(ANALYSIS,/class="bdaKpi bdaCause"/);
  assert.match(ANALYSIS,/class="bdaKpiLabel bdaCauseLabel"/);
  assert.match(ANALYSIS,/class="bdaKpiValue bdaCauseValue"/);
  assert.match(ANALYSIS,/class="bdaKpi bdaAttention is-/);
  assert.match(ANALYSIS,/class="bdaKpiLabel bdaAttentionLabel"/);
  assert.match(ANALYSIS,/class="bdaKpiValue bdaAttentionValue"/);
  assert.match(CSS,/\.bdaCauseRow \{[^}]*minmax\(132px, 1fr\)[^}]*gap: 8px/);
  assert.match(CSS,/\.bdaAttentionRow \{[^}]*minmax\(132px, 1fr\)[^}]*gap: 8px/);
});

test('Teslimat Riski Analizi gövdesi kullanıcı tarafından gizlenip gösterilebilir ve tercih saklanır',()=>{
  assert.match(ANALYSIS,/collapsed: false/);
  assert.match(ANALYSIS,/saved\.collapsed/);
  assert.match(ANALYSIS,/collapsed: state\.collapsed/);
  assert.match(ANALYSIS,/class="bdaTitle bdaTitleToggle" data-action="toggleAnalysis"/);
  assert.doesNotMatch(ANALYSIS,/bdaAnalysisToggle|Analizi Göster|Show Analysis|Analizi Gizle|Hide Analysis/);
  assert.match(CSS,/\.bdaTitleToggle/);
  assert.match(ANALYSIS,/state\.collapsed = !state\.collapsed; save\(\)/);
  assert.match(ANALYSIS,/if \(state\.collapsed\) \{[\s\S]*?head\.outerHTML = renderHeader\(\)/);
  assert.match(ANALYSIS,/BLMotionPlus\.disclosure\(body, open/);
  assert.match(ANALYSIS,/if \(open\) render\(\)/, 'reopen refreshes the body lazily while close retains content for motion');
});

test('Requested legacy sections are absent from the Delivery Risk Analysis UI source',()=>{
  assert.doesNotMatch(ANALYSIS,/Otomatik Yorumlar|Automatic Insights/);
  assert.doesNotMatch(ANALYSIS,/Yükleme & Transit Başarımı|Loading & Transit Performance/);
  assert.doesNotMatch(ANALYSIS,/En Riskli Siparişler|Top Risk Orders/);
});

test('Backlog pivot chart persists radar, bar or line chart type',()=>{
  // 2026-12-16 ürün sahibi kararı: varsayılan çubuk; eski radar kayıtları bir kez çubuğa geçer.
  assert.match(RADAR,/pivotChartType:'bar'/);
  assert.match(RADAR,/if\(\(Number\(saved\.chartDefaultsVersion\)\|\|1\)<CHART_DEFAULTS_VERSION\)\{state\.pivotChartType='bar';/);
  assert.match(RADAR,/data-bl-chart-type/);
  assert.match(RADAR,/chartTypeSwitch\('pivot'\)/);
  assert.match(RADAR,/chartSvg\(shown/);
  assert.match(CSS,/\.backlogChartTypeSwitch/);
  assert.match(VISUAL,/\.blChartBar/);
  assert.match(VISUAL,/\.blChartLine/);
});
