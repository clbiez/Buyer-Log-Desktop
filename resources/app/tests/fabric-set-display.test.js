'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { extractFunction, loadAppMainFunctions } = require('./helpers/app-main-functions');
const engine = require('../public/fabric-cards-engine');
const segments = require('../public/fabric-card-segments');

const raw = '3859-Jersey,30/1,150 gsm,100% Cotton';
const set = 'A - ' + raw + ' / B - ' + raw;
const card = { code:'3859', raw, summary:'Süprem · 30/1 · 150 gsm · 100% Pamuk', summaryEn:'Single Jersey · 30/1 · 150 gsm · 100% Cotton' };
const cards = new Map([['3859',card], ['4256',{...card,code:'4256',raw:raw.replace('3859','4256')}]]);

test('same code displays once in both languages and pastes back as two editable pieces', () => {
  for (const lang of ['en','tr']) {
    const display = engine.displayText(set,cards,lang);
    assert.equal(display,'A+B · 3859 · ' + engine.summaryFor(card,lang));
    assert.equal(engine.resolveInput(display,cards),set);
  }
  assert.deepEqual(engine.parts(set).map(p=>p.label),['A','B']);
  assert.equal(engine.displayText(raw,cards,'en'),engine.summaryFor(card,'en'));
});

test('missing cards, different codes with matching summaries and mixed sets', () => {
  const other = cards.get('4256').raw;
  assert.equal(engine.displayText(set,null,'en'),'A+B · ' + raw);
  assert.equal(engine.resolveInput('A+B · ' + raw,null),set);
  const mixed = set + ' / C - ' + other;
  const display = engine.displayText(mixed,cards,'en');
  assert.equal(display,'A+B · 3859 · ' + card.summaryEn + ' / C · 4256 · ' + card.summaryEn);
  assert.equal(engine.resolveInput(display,cards),mixed);
  assert.equal(engine.displayParts(set.replace(' / B','\nB')+' / C - '+raw,cards)[0].label,'A+B+C');
  assert.equal(engine.displayParts(set.replace('150','180'),null).length,2);
  assert.equal(engine.displayParts(set.replace('150','180'),cards).length,1);
});

test('Collection, CP/Orders, detail cells and Presentation Studio show a single fabric', () => {
  const api = loadAppMainFunctions(['kolFabricApi','kolFabricParts','kolFabricSummary','fabricCardChipsHtml',
    'fabricCardCellParts','fabricCardCellModel','kolFabricCellHtml','cpFabricCellHtml'],{
    window:{BLFabricCards:engine,BLFabricSegments:segments},kolFabricCards:cards,
    kolFabricCardsEnsureLoaded(){},CP_FABRIC_PLM_KEY:'Fabric (PLM)',appLang:'en',escapeHtml:String,norm:String
  });
  const row = {id:1,'Fabric (PLM)':set};
  const cell = api.fabricCardCellParts(set);
  for (const html of [api.kolFabricCellHtml(row,set,''),api.cpFabricCellHtml(row),cell.inner]) {
    assert.match(html,/>A\+B</);
    assert.equal((html.match(/>Single Jersey</g)||[]).length,1);
  }
  assert.equal(cell.tip,'A+B · 3859: ' + card.summaryEn);
  const model = api.fabricCardCellModel(set);
  assert.equal(model[0].label,'A+B');
  assert.equal(model.filter(line=>line.fabric).length,1);
  assert.equal(model[0].fabric.mix,'100% Cotton');
  assert.equal(row['Fabric (PLM)'],set);
});

test('detail text keeps full PLM content and old saved display filters still match', () => {
  const original = raw + ', Soft / Washed';
  const detail = 'A - '+original+' / B - '+original;
  assert.equal(engine.groupedRawText(detail),'A+B · '+original);
  assert.equal(engine.resolveInput(engine.groupedRawText(detail),cards),detail);
  const key = 'Fabric (PLM)';
  const api = loadAppMainFunctions(['fabricFilterValues','coreDeserializeFilters','deserializeColFilters','kolCanonicalFilterSelection'],
    {window:{BLFabricCards:engine},CP_FABRIC_PLM_KEY:key});
  const old = ['A','B'].map(label=>label+' · 3859 · '+card.summaryEn).join(' / ');
  const values = [old, set], expected = engine.displayText(set,cards,'en');
  assert.equal(engine.groupedRawText(old.replaceAll('30/1','70 D')),expected.replace('30/1','70 D'));
  for (const restore of [api.coreDeserializeFilters,api.deserializeColFilters]) {
    const selected = restore({[key]:{values}})[key].values;
    assert.deepEqual([...selected],[expected,set]);
  }
  assert.deepEqual([...api.kolCanonicalFilterSelection('fabric',[old])],[expected]);
});

test('non-adjacent matching pieces round-trip in label order without absorbing other codes', () => {
  const mixed = 'A - '+raw+' / B - '+cards.get('4256').raw+' / C - '+raw;
  const display = engine.displayText(mixed,cards,'tr');
  assert.match(display,/^A\+C · 3859 .* \/ B · 4256 /);
  assert.equal(engine.resolveInput(display,cards),mixed);
});

test('detail drawer keeps the original card lookup and groups clipboard, accessible text and Excel', () => {
  const drawer = require('../public/detail-drawer');
  const source = require('node:fs').readFileSync(require.resolve('../public/detail-drawer'),'utf8');
  const vm = require('node:vm');
  const field = {key:'plmFabric'}, col = {fields:[field]}, row = Object.freeze({plmFabric:set});
  const ctx = vm.createContext({
    root:{BLFabricCards:engine,BLCellChips:{cardHtml(kind,value){
      assert.equal(kind,'fabric');
      assert.equal(value,set);
      return {cls:'hasCard',title:'A+B',inner:'card'};
    }}},
    active:{},cardKindOf:drawer.cardKindOf,clean:String,escapeHtml:String,
    valueOf:(f,r)=>r[f.key],rawValueOf:(f,r)=>r[f.key],hasValue:Boolean
  });
  vm.runInContext(['textValue','reportCellText','reportCell','excelValueOf']
    .map(name=>extractFunction(source,name)).join('\n'),ctx);
  const expected = 'A+B · '+raw;
  assert.equal(ctx.reportCellText(col,row),expected);
  assert.equal(ctx.excelValueOf(field,row),expected);
  assert.ok(ctx.reportCell(col,row).includes('<span class="blDetailSrText">'+expected+'</span>'));
  assert.equal(ctx.textValue({key:'note'},{note:set}),set);
});

test('uncoded PLM component lines share only identical, non-empty fabric descriptions', () => {
  const fabric = 'Single Jersey, 150 gsm, 100% Cotton';
  const raw = 'A - '+fabric+'\nB - '+fabric;
  const display = 'A+B · '+fabric;
  assert.equal(engine.displayText(raw,cards,'en'),display);
  assert.equal(engine.groupedRawText(raw),display);
  assert.equal(engine.resolveInput(display,cards),raw.replace('\n',' / '));
  assert.equal(engine.groupedRawText('A - —\nB - —'),'A - —\nB - —');
  assert.equal(engine.groupedRawText(raw.replace('150','180')),raw.replace('150','180'));
  const api = loadAppMainFunctions(['kolFabricApi','kolFabricParts','fabricCardCellParts','cpFabricCellHtml'],{
    window:{BLFabricCards:engine},kolFabricCards:cards,kolFabricCardsEnsureLoaded(){},
    CP_FABRIC_PLM_KEY:'Fabric (PLM)',appLang:'en',escapeHtml:String,norm:String
  });
  assert.ok(api.cpFabricCellHtml({'Fabric (PLM)':raw}).includes('>'+display+'</td>'));
});

test('PLM BOM combines only the fabric cells while keeping one row per child style', () => {
  const pieces = ['A','B','C','D'].map(label=>Object.freeze({label,fabric:label==='C'?'Other':raw}));
  assert.deepEqual(engine.componentFabricCells(pieces),[
    {text:'A+B+D · '+raw,span:2},null,{text:'Other',span:1},{text:'A+B+D',span:1}
  ]);
  assert.deepEqual(engine.componentFabricCells([{label:'A'},{label:'B'}]),[{text:'',span:1},{text:'',span:1}]);
});
