'use strict';

/* v9.58'de CP Overview detay modülleri ayrı bir iç ızgarada yönetiliyordu.
   Ana ekran (v2) modelinde her modül doğrudan bir widget'tır; dört kırılım
   tek "Aktif Sipariş Kırılımı" widget'ında birleşti, CP Öncelik Radarı
   Üretim Odağı'ndaki öncelik dağılım çubuğuna katıldı. Bu dosya o geçişin
   kullanıcı kaydını kaybetmediğini koruyordu; 8.0.30'da karar widget'ları kataloğdan kalktı. */
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ROOT=path.join(__dirname,'..');
const INDEX=fs.readFileSync(path.join(ROOT,'public','index.html'),'utf8');
const VIEW=fs.readFileSync(path.join(ROOT,'public','cp-overview-assistant.js'),'utf8');
const CPA_CSS=fs.readFileSync(path.join(ROOT,'public','cp-overview-assistant.css'),'utf8');
const layout=require('../public/overview-layout.js');

// 8.0.30: karar widget'ları ürün sahibi kararıyla Genel Bakış kataloğundan kaldırıldı; eski (v1)
// kayıtlar artık taşınmaz, bir kez yeni varsayılana döner (overview-home-layout testi).
test('CP karar widget\'ları Genel Bakış kataloğunda yoktur; eski kayıt onları geri getirmez',()=>{
  for(const key of ['checklistRules','dataCoverage','breakdown','pulse','deadline','exceptionInbox'])assert.ok(!layout.widgets.includes(key),key);
  assert.doesNotMatch(INDEX,/data-overview-detail-widget|id="ovDetailGrid"|id="ovContent"/);
  assert.ok(!layout.widgets.includes('priorityRadar'));
  const migrated=layout.normalize({order:['oab','overviewContent'],hidden:['notes'],details:{order:['season','country','attention'],hidden:['dataCoverage','priorityRadar'],widths:{country:'third'}}});
  assert.deepEqual(migrated,layout.defaults());
  assert.ok(!migrated.pages.some(page=>page.items.some(item=>['breakdown','dataCoverage','checklistRules'].includes(item.key))));
});

test('Kurallar özeti ve Veri Kapsamı bağımsız hostlara çizilir',()=>{
  assert.match(INDEX,/id="cpAssistant"/);
  assert.doesNotMatch(INDEX,/id="cpAssistantAttention"/);
  assert.match(INDEX,/id="cpAssistantCoverage"/);
  assert.match(VIEW,/function attentionHost\(\)/);
  assert.match(VIEW,/function coverageHost\(\)/);
  assert.doesNotMatch(VIEW,/attention\.innerHTML = attentionCard\(\)/);
  // 2026-12: CP Checklist özeti kaldırıldı; ana host yalnız Kurallar özetini çizer.
  assert.match(VIEW,/container\.innerHTML = overviewWidgetHtml\(summary\)/);
  assert.doesNotMatch(VIEW,/cpaChecklistOverview/);
  assert.doesNotMatch(VIEW,/state\.perspective === 'manager'/);
  assert.match(VIEW,/coverage\.innerHTML = coverageCard\(summary\)/);
});

test('v9.58 iki görünür kart eşit sütun, tek kartta tam genişlik kullanır',()=>{
  assert.match(CPA_CSS,/\.cpaGrid\{[^}]*grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(CPA_CSS,/\.cpaGrid\.is-single\{[^}]*grid-template-columns:minmax\(0,1fr\)/);
});

test('CP Öncelik Radarı yerine Öncelikler kartında tıklanabilir dağılım çubuğu vardır',()=>{
  assert.match(VIEW,/class="cpaMix"/);
  assert.match(VIEW,/class="cpaMixSeg tone-\$\{esc\(item\.tone\)\}"[^`]*data-cpa-priority="\$\{esc\(item\.key\)\}"/);
  assert.match(CPA_CSS,/\.cpaMix\{/);
  assert.doesNotMatch(INDEX,/id="ovPriorityRadar"/);
});
