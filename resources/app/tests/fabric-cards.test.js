'use strict';

/* Koleksiyon kumaş kartları.
   - Saf motor (public/fabric-cards-engine.js) canlı test edilir.
   - Sunucu sözlüğü (server/lib/fabric-cards.js) geçici veri kökünde canlı test edilir.
   - app-main.js entegrasyonu kaynak sözleşmesiyle denetlenir: PLM metni satırda
     kalır, hücre kart özetini gösterir, içe aktarımlar eksik kartları otomatik üretir. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.BUYER_LOG_SERVER_DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'buyerlog-fabric-cards-'));

const engine = require('../public/fabric-cards-engine.js');
const store = require('../server/lib/fabric-cards');
const prompts = require('../server/lib/lcwai/lcwai-prompt');

const ROOT = path.join(__dirname, '..');
const APP = fs.readFileSync(path.join(ROOT, 'public', 'app-main.js'), 'utf8');
const HTML = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');

const SUPREM = '3859-Örme,Süprem,30/1 Ne,Compact Penye,Pamuk,150 gsm,100% Pamuk,Reaktif,Silikon + Dikiş Kolaylığı Apresi,Enzim,32,28,Sürdürülebilir İçerik Yok'; // i18n-ignore
const TWO_THREAD = '361819-Örme,İki İplik,30/1,Poliester,Pamuk,20/1,Pamuk,220 gsm,%80 Pamuk, %20 Poliester,Reaktif, Dispers,Silikon + Dikiş Kolaylığı Apresi, Enzim,28,Sürdürülebilir İçerik Yok'; // i18n-ignore

test('kumaş kodu yalnız metnin başındaki "1234-" kalıbından okunur', () => {
  assert.equal(engine.codeOf(SUPREM), '3859');
  assert.equal(engine.codeOf(TWO_THREAD), '361819');
  assert.equal(engine.codeOf('Örme,Süprem,150 gsm'), ''); // i18n-ignore
  assert.equal(engine.codeOf('Pamuk 3859-150'), ''); // i18n-ignore
});

test('9 haneli kod ve takım modelin A/B kumaşları ayrı kart kodu olarak okunur', () => {
  const SCUBA = '100000627-Örme,Soft Touch Scuba,230 gsm,40/1,%47 Poliester, %48 Viskoz, %5 Elastan'; // i18n-ignore
  assert.equal(engine.codeOf(SCUBA), '100000627');
  assert.equal(engine.ruleCard(SCUBA).code, '100000627');
  assert.equal(engine.ruleCard(SCUBA).summary, 'Soft Touch Scuba · 230 gsm · 48% Viskoz 47% Polyester 5% Elastan'); // i18n-ignore
  const SET = `A - ${SUPREM}\nB - ${TWO_THREAD}`;
  assert.deepEqual(engine.parts(SET).map(part => [part.label, part.code]), [['A', '3859'], ['B', '361819']]);
  assert.equal(engine.parts(SET)[1].raw, TWO_THREAD, 'her kumaş kendi PLM metniyle analiz edilir');
  assert.deepEqual(engine.parts('A - 3859-Örme,Süprem B - 32181-Örme,İki İplik').map(part => part.code), ['3859', '32181']); // i18n-ignore
  const cards = new Map([['3859', { code: '3859', summary: 'Süprem 150' }], ['361819', { code: '361819', summary: 'İki İplik 220' }]]); // i18n-ignore
  assert.equal(engine.displayText(SET, cards, 'tr'), 'A · 3859 · Süprem 150 / B · 361819 · İki İplik 220'); // i18n-ignore
  assert.deepEqual(engine.missingCodes([{ fabric: SET }, { fabric: SCUBA }], new Map([['3859', {}]])).map(item => item.code), ['361819', '100000627']);
  assert.equal(store.normalizeCode('100000627'), '100000627');
});

test('kural kartı PLM metninden kısa özet çıkarır ve değer uydurmaz', () => {
  const card = engine.ruleCard(SUPREM);
  assert.equal(card.code, '3859');
  assert.equal(card.summary, 'Süprem · 30/1 Ne · 150 gsm · 100% Pamuk'); // i18n-ignore
  assert.ok(card.summary.length <= engine.SUMMARY_MAX);
  assert.equal(card.details.weight, '150 gsm');
  const blend = engine.ruleCard(TWO_THREAD);
  assert.equal(blend.details.composition, '80% Pamuk 20% Poliester'); // i18n-ignore
  assert.equal(engine.ruleCard('9999-Örme').details.weight, ''); // i18n-ignore
});

test('özet iki dillidir: TR ve EN, aynı sayılarla', () => {
  const card = engine.ruleCard(SUPREM);
  assert.equal(card.summaryEn, 'Single Jersey · 30/1 Ne · 150 gsm · 100% Cotton');
  assert.equal(engine.ruleCard(TWO_THREAD).summaryEn, 'Two Thread · 220 gsm · 80% Cotton 20% Poliester');
  assert.equal(engine.ruleCard('370380-Interlock,70,Denye Continue Flament 140 gsm,100%Polyester').summary, 'Interlock · 70 Denye · 140 gsm · 100% Polyester', 'TR özette kumaş tipi PLM yazımıyla kalır'); // i18n-ignore
  const cards = new Map([['3859', card]]);
  assert.equal(engine.displayText(SUPREM, cards, 'tr'), card.summary);
  assert.equal(engine.displayText(SUPREM, cards, 'en'), card.summaryEn);
  // Yalnız TR özetli eski kart EN'de sözlük çevirisiyle görünür.
  assert.equal(engine.summaryFor({ summary: 'Süprem · 100% Pamuk' }, 'en'), 'Single Jersey · 100% Cotton'); // i18n-ignore
  const ai = engine.validateAiCards([
    'code=3859|summary=Süprem · 150 gsm · 100% Pamuk|summaryEn=Single Jersey · 150 gsm · 100% Cotton', // i18n-ignore
    'code=4207|summary=Süprem · 180 gsm|summaryEn=Single Jersey · 999 gsm', // i18n-ignore — uydurma EN sayı
  ], [{ code: '3859', raw: SUPREM }, { code: '4207', raw: '4207-Örme,Süprem,180 gsm' }]); // i18n-ignore
  assert.equal(ai.cards['3859'].summaryEn, 'Single Jersey · 150 gsm · 100% Cotton');
  assert.equal(ai.cards['4207'].summarySource, 'ai');
  assert.equal(ai.cards['4207'].summaryEn, 'Single Jersey · 180 gsm', 'doğrulanamayan EN özet TR çevirisine düşer');
});

test('LCW AI önerisi deterministik doğrulayıcıdan geçer', () => {
  const requested = [{ code: '3859', raw: SUPREM }, { code: '361819', raw: TWO_THREAD }];
  const result = engine.validateAiCards([
    'code=3859|summary=Süprem · 30/1 Ne Penye · 150 gsm · 100% Pamuk|weight=150 gsm|yarn=40/1 Ne', // i18n-ignore
    'code=361819|summary=İki İplik · 999 gsm', // i18n-ignore — uydurma gramaj
    'code=111111|summary=Uydurma kumaş', // i18n-ignore — istenmeyen kod
  ], requested);
  assert.equal(result.cards['3859'].summarySource, 'ai');
  assert.equal(result.cards['3859'].details.weight, '150 gsm');
  assert.equal(result.cards['3859'].details.yarn, '', 'kaynakta olmayan sayı atılır');
  assert.equal(result.cards['361819'].summarySource, 'rule', 'doğrulanamayan öneri kural kartına düşer');
  assert.equal(result.cards['111111'], undefined);
  assert.deepEqual(result.rejected.map(item => item.reason).sort(), ['unknown-code', 'unsupported-number']);
});

test('kartı olan kod tekrar istenmez; tablo metni kart özetidir', () => {
  const cards = new Map([['3859', { code: '3859', summary: 'Süprem 150' }]]); // i18n-ignore
  const missing = engine.missingCodes([{ fabric: SUPREM }, { fabric: SUPREM }, { fabric: TWO_THREAD }, { fabric: 'Pamuk' }], cards); // i18n-ignore
  assert.deepEqual(missing.map(item => item.code), ['361819']);
  assert.equal(engine.displayText(SUPREM, cards), 'Süprem 150'); // i18n-ignore
  assert.equal(engine.displayText(TWO_THREAD, cards), TWO_THREAD);
  assert.deepEqual(engine.aiContext([{ code: '3859', raw: SUPREM }, { code: '3859', raw: SUPREM }]).fabrics, [`3859 :: ${SUPREM}`]);
});

test('sunucu sözlüğü kartı saklar, onlyMissing düzenlemeyi ezmez, silme çalışır', async () => {
  const actor = { id: 'u1', displayName: 'Buyer' };
  const first = await store.upsertFabricCards([{ code: '3859', summary: 'Süprem 150 gsm', summarySource: 'ai', raw: SUPREM }], actor); // i18n-ignore
  assert.equal(first.updated, 1);
  const manual = await store.upsertFabricCards([{ code: '3859', summary: 'Benim özetim', summaryEn: 'My summary', summarySource: 'manual' }], actor); // i18n-ignore
  assert.equal(manual.updated, 1);
  assert.equal(manual.cards[0].summaryEn, 'My summary');
  assert.equal(manual.cards[0].raw, SUPREM, 'PLM metni korunur');
  const auto = await store.upsertFabricCards([{ code: '3859', summary: 'Yeni AI', summarySource: 'ai' }], actor, null, { onlyMissing: true }); // i18n-ignore
  assert.equal(auto.updated, 0);
  assert.equal(store.loadFabricCards().cards['3859'].summary, 'Benim özetim'); // i18n-ignore
  assert.equal((await store.upsertFabricCards([{ code: 'abc', summary: 'x' }, { code: '4207', summary: '' }], actor)).updated, 0);
  const removed = await store.deleteFabricCard('3859', actor);
  assert.equal(removed.deleted, true);
  assert.equal(store.loadFabricCards().cards['3859'], undefined);
});

test('LCW AI sözleşmesi tek kayıtta tanımlı ve cevap biçimi şekil olarak denetlenir', () => {
  assert.ok(prompts.contractFor('fabric-card'));
  const built = prompts.buildPrompt({ source: 'fabric-card', task: 'x', context: engine.aiContext([{ code: '3859', raw: SUPREM }]), lang: 'en' });
  assert.equal(built.contract, 'fabric-card');
  assert.match(built.prompt, /3859 :: 3859-/);
  assert.match(built.prompt, /"Polyester" in the Turkish "summary" and "Poliester" in the English "summaryEn"/);
  const trPrompt = prompts.buildPrompt({ source: 'fabric-card', task: 'x', context: engine.aiContext([{ code: '3859', raw: SUPREM }]), lang: 'tr' });
  assert.match(trPrompt.prompt, /Türkçe "summary" içinde "Polyester", İngilizce "summaryEn" içinde "Poliester"/);
  const parsed = prompts.parseStructured('{"cards":["code=3859|summary=Suprem"]}', 'fabric-card');
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.data.cards, ['code=3859|summary=Suprem']);
});

test('Koleksiyon tablosu PLM metnini korur, kart özetini gösterir ve içe aktarımda eksik kartları önerir', () => {
  assert.ok(HTML.indexOf('fabric-cards-engine.js') > 0 && HTML.indexOf('fabric-cards-engine.js') < HTML.indexOf('app-main.js'), 'motor app-main.js öncesinde yüklenir');
  // Kart dalı; hücre "düz metin" görünümüne çevrilmişse (fabricView) metin hücresi kalır.
  assert.match(APP, /\}else if\(c\.k==='fabric'&&!kolCellViewIsText\(r,'fabric'\)&&kolFabricParts\(val\)\.length\)\{\n\s*kolFabricCardsEnsureLoaded\(\);\n\s*html\+=kolFabricCellHtml\(r,val,rc\);/);
  assert.match(APP, /\.kolFabricTd\[data-fabric-id\]'\)\.forEach\(cell=>cell\.addEventListener\('dblclick'/);
  // 2026-12-15: filtre değeri sütun başına çözülen okuyucudan gelir (kolFilterValueReader).
  assert.match(APP, /if\(key==='fabric'\)return row=>kolFabricDisplay\(kolEffectiveValue\(row,key\)\);/);
  assert.equal((APP.match(/kolFabricCardsAfterImport\(/g) || []).length, 7, 'tanım + dört PLM içe aktarma akışı + PLM Sync "güncel" yolu + kuyruk devamı');
  // PLM Sync: AI/rule kartları onay penceresi olmadan yalnız eksik kodlara kaydedilir.
  assert.match(APP, /if\(auto\)\{[\s\S]{0,250}const cards=still\.map\([\s\S]{0,200}kolFabricCardsSave\(cards,\{onlyMissing:true\}\)/);
  assert.match(APP, /context:api\.aiContext\(batch,approvedStyles\)/);
  assert.match(APP, /api\.applyLearnedStyle\(card,raw,approvedStyles\)/);
  assert.match(APP, /kolFabricAutoQueue\.push\(\.\.\.list\)/);
  assert.match(APP, /if\(!result\.ok\|\|!result\.hasMore\|\|!result\.created\)break/);
  // Satırdaki PLM kumaş metni kart işlemlerinde yazılmaz.
  const block = APP.slice(APP.indexOf('// ================= KOLEKSİYON KUMAŞ KARTLARI'), APP.indexOf('function kolPlmListStatusOptions('));
  assert.doesNotMatch(block, /\.fabric\s*=(?!=)/);
});


test('fabric blends use numeric descending order and suffix percent signs in both languages',()=>{
  const raw='360236-Dokuma,Gabardin,250 gsm,15*15,%2 Yün, %2 Poliamid, %8 Akrilik, %6 Viskoz, %37 Pamuk, %45 Poliester,İpliği Boyalı'; // i18n-ignore
  const tr='45% Polyester 37% Pamuk 8% Akrilik 6% Viskoz 2% Yün 2% Poliamid'; // i18n-ignore
  const en='45% Poliester 37% Cotton 8% Acrylic 6% Viscose 2% Wool 2% Polyamide';
  const card=engine.ruleCard(raw);
  assert.equal(card.details.composition,'45% Poliester 37% Pamuk 8% Akrilik 6% Viskoz 2% Yün 2% Poliamid','original PLM detail stays unchanged'); // i18n-ignore
  assert.equal(card.summary,'Gabardin · 250 gsm · '+tr);
  assert.equal(card.summaryEn,'Gabardin · 250 gsm · '+en);
  const old={code:'360236',summary:'Gabardin · 2% Yün 45% Poliester 37% Pamuk',summaryEn:'Gabardin · 2% Wool 45% Polyester 37% Cotton'};
  assert.equal(engine.summaryFor(old,'tr'),'Gabardin · 45% Polyester 37% Pamuk 2% Yün');
  assert.equal(engine.summaryFor(old,'en'),'Gabardin · 45% Poliester 37% Cotton 2% Wool');
  assert.equal(engine.translateTerms('%100 Pamuk','tr'),'100% Pamuk'); // i18n-ignore
  assert.equal(engine.normalizeComposition('100% Cotton'),'100% Cotton');
  assert.equal(engine.displayText(raw,new Map([['360236',card]]),'tr'),card.summary);
});


test('existing mixed-language summaries are fully localized without altering source details',()=>{
  const raw='357459-Örme,Üç İplik,30/1 Pamuk,70 D Poliester,280 gsm,%65 Pamuk,%35 Poliester'; // i18n-ignore
  const mixed={
    code:'357459',raw,
    summary:'Üç İplik Sardonsuz · 280 gsm · 65% Cotton 35% Poliester',
    summaryEn:'Three Thread Terry · 280 gsm · 65% Pamuk 35% Polyester',
    details:{composition:'65% Pamuk 35% Poliester'}
  }; // i18n-ignore
  assert.equal(engine.summaryFor(mixed,'tr'),'Üç İplik Sardonsuz · 280 gsm · 65% Pamuk 35% Polyester');
  assert.equal(engine.summaryFor(mixed,'en'),'Three Thread Terry · 280 gsm · 65% Cotton 35% Poliester');
  const saved=engine.normalizeCard(mixed);
  assert.equal(saved.summary,engine.summaryFor(mixed,'tr'));
  assert.equal(saved.summaryEn,engine.summaryFor(mixed,'en'));
  assert.equal(saved.details.composition,'65% Pamuk 35% Poliester','source detail is never translated in storage');
  assert.equal(engine.translateTerms('Three Thread Terry','tr',{translateTypes:true}),'Üç İplik Havlu');
  assert.equal(engine.translateTerms('Three Thread Terry','tr'),'Three Thread Terry','original type preservation remains the default');
});

test('Polyester spelling is consistent in TR/EN rule, AI, manual and legacy saved cards',async()=>{
  const raw='364632-Örme,Üç İplik,70 D,240 gsm,65% Pamuk,35% Poliester'; // i18n-ignore
  const rule=engine.ruleCard(raw);
  assert.match(rule.summary,/65% Pamuk 35% Polyester/);
  assert.match(rule.summaryEn,/65% Cotton 35% Poliester/);
  assert.equal(rule.details.composition,'65% Pamuk 35% Poliester','PLM detail spelling stays original');
  assert.equal(engine.translateTerms('100% Poliester','tr'),'100% Polyester'); // i18n-ignore
  assert.equal(engine.translateTerms('100% Polyester','en'),'100% Poliester');
  assert.equal(engine.translateTerms('Geri Dönüşümlü Polyester','en'),'Recycled Poliester'); // i18n-ignore
  assert.equal(engine.translateTerms('Recycled Poliester','tr'),'Geri Dönüşümlü Polyester'); // i18n-ignore
  assert.equal(engine.normalizeSummaryPolyester('Polyesterli karışım','en'),'Polyesterli karışım','whole words only'); // i18n-ignore

  const ai=engine.validateAiCards([
    'code=364632|summary=Üç İplik · 240 gsm · 65% Pamuk 35% Poliester|summaryEn=Three Thread · 240 gsm · 65% Cotton 35% Polyester|composition=65% Pamuk 35% Poliester', // i18n-ignore
  ],[{code:'364632',raw}]).cards['364632'];
  assert.equal(ai.summary,'Üç İplik · 240 gsm · 65% Pamuk 35% Polyester'); // i18n-ignore
  assert.equal(ai.summaryEn,'Three Thread · 240 gsm · 65% Cotton 35% Poliester');
  assert.equal(ai.details.composition,'65% Pamuk 35% Poliester','AI detail is source data');
  assert.equal(ai.raw,raw);

  const legacy={
    code:'364632',summary:'Özel Üç İplik · 35% Poliester 65% Pamuk',
    summaryEn:'Custom Three Thread · 35% Polyester 65% Cotton',
    summarySource:'manual',raw,details:{composition:'65% Pamuk 35% Poliester'},
  }; // i18n-ignore
  const loaded=store.normalizeStore({cards:{364632:legacy}}).cards['364632'];
  assert.equal(loaded.summary,'Özel Üç İplik · 65% Pamuk 35% Polyester'); // i18n-ignore
  assert.equal(loaded.summaryEn,'Custom Three Thread · 65% Cotton 35% Poliester');
  assert.equal(loaded.details.composition,legacy.details.composition);
  assert.equal(loaded.raw,raw,'persisted original PLM text is not rewritten');
  assert.equal(loaded.summarySource,'manual');
  assert.equal(engine.summaryFor(legacy,'tr'),loaded.summary);
  assert.equal(engine.summaryFor(legacy,'en'),loaded.summaryEn);

  const fromClient=engine.normalizeCard(legacy);
  assert.equal(fromClient.summary,loaded.summary);
  assert.equal(fromClient.summaryEn,loaded.summaryEn);
  const saved=await store.upsertFabricCards([legacy],{id:'u1',displayName:'Buyer'});
  assert.equal(saved.cards.find(card=>card.code==='364632').summary,loaded.summary);
  assert.equal(saved.cards.find(card=>card.code==='364632').summaryEn,loaded.summaryEn);
  assert.equal(engine.displayText(raw,new Map([['364632',legacy]]),'en'),loaded.summaryEn);
  assert.equal(engine.summaryFor({summary:'Üç İplik · 35% Poliester'},'en'),'Three Thread · 35% Poliester'); // i18n-ignore
});

test('no arbitrary text limits: UI and persistent server preserve complete summaries and details',()=>{
  const long='Pamuk '+('detay '.repeat(170));
  const card=engine.normalizeCard({code:'360236',summary:long,summaryEn:long,details:{composition:long,yarn:long},raw:'360236-Örme'});
  assert.equal(card.summary.length,long.trim().length);
  assert.equal(card.details.composition,long.trim());
  const normalized=store.normalizeCard(card);
  assert.equal(normalized.summary,long.trim());
  assert.equal(normalized.details.yarn,long.trim());
  assert.equal(normalized.details.composition,long.trim());
  assert.equal(engine.SUMMARY_MAX,Infinity);
  assert.equal(engine.DETAIL_MAX,Infinity);
  assert.doesNotMatch(APP,/maxlength="\$\{(?:api|kolFabricApi\(\))\.(?:SUMMARY_MAX|DETAIL_MAX)\}"/);
});

test('Collection Fabric detail facets use same-card AND semantics, active filter persistence and whole-dataset filtering',()=>{
  assert.match(APP,/function kolFabricDetailMatches\(row,omitKey/);
  assert.match(APP,/return fabricCardDetailsMatch\(kolFabricDetailsForRow\(row\),kolFabricDetailFilters,omitKey\)/);
  assert.match(APP,/if\(group\.part&&details\.part!==group\.part\)continue;\n\s*if\(fabricFacetGroupPasses\(details,group\)\)\{found=true;break;\}/);
  assert.match(APP,/if\(!passesKolColFilters\(r\)\|\|!kolFabricDetailMatches\(r\)\) return false/);
  assert.match(APP,/fabricDetails:Object\.fromEntries/);
  assert.match(APP,/if\(key==='fabric'\)kolFabricDetailPanel\(panel\)/);
  assert.match(APP,/kind:'fabricDetail'/);
  const css=fs.readFileSync(path.join(ROOT,'public','collection-spreadsheet.css'),'utf8');
  assert.match(css,/\.kolFabricFacetPanel/);
});

test('Collection copy, range clipboard, and the Excel exporter use visible Fabric Card summary',()=>{
  const sheet=fs.readFileSync(path.join(ROOT,'public','collection-spreadsheet.js'),'utf8');
  assert.match(APP,/if\(c\.k==='fabric'\)return kolFabricDisplay\(v\)/);
  assert.match(sheet,/coord\.key==='fabric'&&typeof global\.kolFabricDisplay==='function'/);
  assert.match(APP,/if\(c\.k==='fabric'\)\{cell\.value=kolExportSingleLineText\(kolFabricDisplay\(raw\)\)/);
  assert.match(APP,/function kolStyleExportValue\(field,row\)[\s\S]*?if\(field\.k==='fabric'\)return kolFabricDisplay\(raw\)/);
});


test('previously edited cards become bounded, family-matched LCW AI style examples',()=>{
  const raw='18942-Örme,Şardonlu Üç İplik,30/1 Pamuk,70 D Poliester,20/1 Pamuk,280 gsm,%70 Pamuk,%30 Poliester'; // i18n-ignore
  const next='18943-Örme,Şardonlu Üç İplik,24/1 Pamuk,50 D Poliester,18/1 Pamuk,260 gsm,%80 Pamuk,%20 Poliester'; // i18n-ignore
  const saved={code:'18942',raw,summarySource:'manual',updatedAt:'2026-10-23T18:00:00Z',
    summary:'Üç İplik Şardonlu · 30/70/20 · 280 gsm · 70% Pamuk 30% Polyester',
    summaryEn:'Three Thread Terry · 30/70/20 · 280 gsm · 70% Cotton 30% Poliester'};
  const unrelated={...saved,code:'18888',raw:'18888-Dokuma,Gabardin,180 gsm',summary:'Gabardin · 180 gsm',summaryEn:'Gabardine · 180 gsm'};
  const automatic={...saved,code:'18889',summarySource:'ai'};
  const cards=new Map([['18942',saved],['18888',unrelated],['18889',automatic]]);
  const context=engine.aiContext([{code:'18943',raw:next}],cards);
  assert.equal(context.fabrics.length,1);
  assert.equal(context.learnedExamples.length,1);
  assert.equal(context.learnedExamples[0].summary,'Üç İplik Şardonlu · 30/70/20 · 280 gsm · 70% Pamuk 30% Polyester');
  assert.equal(context.learnedExamples[0].plm,raw);
  assert.equal(engine.aiContext([{code:'3859',raw:SUPREM}],cards).learnedExamples,undefined,
    'different fabric family must not leak into prompts');
});

test('human-edited bilingual style transfers without copying another fabric measurements',()=>{
  const original='18942-Örme,Şardonlu Üç İplik,30/1 Pamuk,70 D Poliester,20/1 Pamuk,280 gsm,%70 Pamuk,%30 Poliester'; // i18n-ignore
  const next='18943-Örme,Şardonlu Üç İplik,24/1 Pamuk,50 D Poliester,18/1 Pamuk,260 gsm,%80 Pamuk,%20 Poliester'; // i18n-ignore
  const saved={code:'18942',raw:original,summarySource:'manual',
    summary:'Üç İplik Şardonlu · 30/70/20 · 280 gsm · 70% Pamuk 30% Polyester',
    summaryEn:'Three Thread Terry · 30/70/20 · 280 gsm · 70% Cotton 30% Poliester'};
  const base=engine.ruleCard(next);
  const edited=engine.applyLearnedStyle(base,next,new Map([['18942',saved]]));
  assert.match(edited.summary,/^Üç İplik Şardonlu · /);
  assert.match(edited.summaryEn,/^Three Thread Terry · /);
  assert.match(edited.summary,/260 gsm/);
  assert.match(edited.summary,/24\/50\/18/,'learned compact-yarn format uses current source counts');
  assert.doesNotMatch(edited.summary,/30\/70\/20/);
  assert.match(edited.summaryEn,/80% Cotton 20% Poliester/);
  assert.doesNotMatch(edited.summary,/280 gsm|70% Pamuk/);
  assert.equal(edited.details.weight,base.details.weight);
  const noBrush=next.replace('Şardonlu ','');
  assert.deepEqual(engine.applyLearnedStyle(base,noBrush,new Map([['18942',saved]])),base,
    'brushed user preference must not spread to non-brushed fabric');
});

test('negative sustainability ("Sürdürülebilir İçerik Yok") stays a detail but never reaches the summary tag',()=>{
  const engine=require('../public/fabric-cards-engine');
  assert.equal(engine.summarySustainability('Sürdürülebilir İçerik Yok'),''); // i18n-ignore
  assert.equal(engine.summarySustainability('No sustainable content'),'');
  assert.equal(engine.summarySustainability('SÜRDÜRÜLEBİLİR İÇERİK YOK, Organik Pamuk'),'Organik Pamuk'); // i18n-ignore
  assert.equal(engine.summarySustainability('BCI Pamuk'),'BCI Pamuk'); // i18n-ignore
  assert.equal(engine.summarySustainability('Recycled Polyester'),'Recycled Polyester');
  assert.equal(engine.summarySustainability(''),'');
  const card=engine.ruleCard('4207-Örme,Süprem,24 Ne Compact Penye Pamuk,180 gsm,%100 Pamuk,Reaktif,Sürdürülebilir İçerik Yok'); // i18n-ignore
  assert.equal(card.details.sustainability,'Sürdürülebilir İçerik Yok'); // i18n-ignore
  assert.doesNotMatch(card.summary+card.summaryEn,/Sürdürülebilir|Sustainab/i); // i18n-ignore
  const fs=require('node:fs'),path=require('node:path');
  const app=fs.readFileSync(path.join(__dirname,'../public/app-main.js'),'utf8');
  assert.match(app,/eco=norm\(window\.BLFabricCards\?\.summarySustainability\?\.\(card\?\.details\?\.sustainability\)/);
});
