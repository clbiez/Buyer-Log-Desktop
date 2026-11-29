'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

const ROOT=path.join(__dirname,'..');
const read=p=>fs.readFileSync(path.join(ROOT,p),'utf8');
const JS=read('public/release-notes.js');
const CSS=read('public/release-notes.css');
const HTML=read('public/index.html');
const SHARED=read('public/ui-components.css');
const NEXT=JSON.parse(read('public/release-notes/next.json'));
const CLAUDE=fs.readFileSync(path.join(ROOT,'..','..','CLAUDE.md'),'utf8');
const AGENTS=fs.readFileSync(path.join(ROOT,'..','..','AGENTS.md'),'utf8');
const TEST_WORKFLOW=fs.readFileSync(path.join(ROOT,'..','..','.github','workflows','buyerlog-test-release.yml'),'utf8');
const STABLE_WORKFLOW=fs.readFileSync(path.join(ROOT,'..','..','.github','workflows','buyerlog-promote-stable.yml'),'utf8');
const RELEASE_NOTES_SCRIPT=require('../scripts/release-notes.js');

test('visual release notes runtime is syntactically valid and loaded by shell',()=>{
  assert.doesNotThrow(()=>new Function(JS));
  assert.match(HTML,/release-notes\.css\?v=__BL_ASSET_VERSION__/);
  assert.match(HTML,/release-notes\.js\?v=__BL_ASSET_VERSION__/);
});

test('release archive reuses Buyer Log guide and trivia component language',()=>{
  assert.match(CSS,/\.blRnCard\{display:grid/);
  assert.match(CSS,/\.blTriviaProgress/);
  assert.match(SHARED,/\.blRn[^}]*var\(--ui-accent\)/);
  assert.equal((CSS.match(/#[0-9a-fA-F]{3,8}\b/g)||[]).length,0);
});

test('users several stable versions behind can expand unseen chronological changes from a bounded summary',()=>{
  assert.match(JS,/eligible\.filter\(e=>cmp\(e\.version,last\)>0\)/);
  assert.match(JS,/sort\(\(a,b\)=>cmp\(a\.version,b\.version\)\)/);
  assert.match(JS,/lastSeenStable/);
  assert.match(JS,/snapshot\.plan\.candidates\.map\(loadRelease\)/);
  assert.match(JS,/changes\.length<6/);
});

test('post-update screen opens directly on every new visual detail card, without summary click',async()=>{
  const vm=require('node:vm');
  const begin=JS.indexOf('async function showUnseen(){');
  const end=JS.indexOf('function bind(){',begin);
  assert.ok(begin>=0&&end>begin,'automatic release-notes opener must exist');
  const requested=[],focuses=[];
  const plan={candidates:[{version:'7.0.331'},{version:'7.0.332'},{version:'7.0.333'}],entries:[{version:'7.0.333'}]};
  const context={
    openGeneration:0,state:null,
    ver:()=> '7.0.333',readSeen:()=> '7.0.330',loadIndex:async()=>({releases:[]}),
    automaticPlan:()=>plan,
    loadRelease:async entry=>{requested.push(entry.version);return {...entry,changes:[{visual:{kind:'screenshot',src:'change.png'}}]};},
    waitForBoot:async()=>{},ensureDialog:()=>{},renderState:async()=>{
      assert.equal(context.state.summary,false,'summary must not be the first screen');
      assert.equal(context.state.releases.length,3,'keep the full unseen change history');
      assert.equal(context.state.index,0,'open on first detail card');
    },
    dialog:{open:false,showModal(){this.open=true;},querySelector(selector){return {focus(){focuses.push(selector);}};}}
  };
  await vm.runInNewContext(JS.slice(begin,end)+'; showUnseen();',context);
  assert.deepEqual(requested,['7.0.331','7.0.332','7.0.333']);
  assert.equal(context.dialog.open,true);
  assert.deepEqual(focuses,['[data-rn-close]']);
  assert.equal(context.state.ackVersion,'7.0.333');
});

test('release archive sorts legacy two-part versions below newer semantic versions',()=>{
  const start=JS.indexOf('function versionParts(v){');
  const end=JS.indexOf('const ver=',start);
  assert.ok(start>=0&&end>start,'version comparator helpers must exist');
  const helpers=new Function(JS.slice(start,end)+';return {cmp,versionKey};')();
  assert.ok(helpers.cmp('7.0.213','7.137')>0,'7.0.213 must sort newer than historical 7.137');
  assert.ok(helpers.cmp('7.0.211','7.82')>0,'7.0.211 must sort newer than historical 7.82');
  assert.equal(helpers.versionKey('7.137'),'7.0.137');
  assert.equal(helpers.versionKey('7.0.137'),'7.0.137');
  assert.match(JS,/visual=new Set\(\(await loadIndex\(\)\)\.releases\.map\(x=>versionKey\(x\.version\)\)\)/);
});

test('release cards always expose readable copy, zoomable visuals and explicit navigation',()=>{
  assert.match(JS,/function description\(change,release\)/);
  assert.match(JS,/pick\(release\?\.summary\)/);
  assert.match(JS,/data-rn-zoom/);
  assert.match(JS,/openVisual\(/);
  assert.match(JS,/blRnNavBtn--next/);
  assert.match(SHARED,/\.blRnCopy \{[^}]*background:var\(--ui-surface\)/);
  assert.match(CSS,/\.blRnLightbox\{/);
  assert.match(CSS,/\.blRnZoomHint\{/);
  assert.match(CSS,/\.blRnNavBtn\{/);
});

test('pending release-note contract has bilingual detail and verified post-change PNG screenshots',()=>{
  if(!NEXT.changes.length){
    assert.equal(NEXT.publishedAt,'');
    return;
  }
  for(const change of NEXT.changes){
    for(const key of ['module','title','body']){
      assert.ok(change[key]?.tr?.trim(),key+' tr missing');
      assert.ok(change[key]?.en?.trim(),key+' en missing');
    }
    // CLAUDE.md §4.2 + scripts/release-notes.js: varsayılan metin notudur
    // (kind="none", her tipte). Ekran görüntüsü yalnız istenirse eklenir ve
    // eklendiğinde aşağıdaki PNG kuralına tabi kalır.
    if(RELEASE_NOTES_SCRIPT.isNonVisual(change)){
      assert.equal(change.visual.src,undefined);
      if(change.visual.reason)assert.ok(change.visual.reason.tr?.trim()&&change.visual.reason.en?.trim(),'reason tr/en');
      continue;
    }
    assert.ok(change.visual?.alt?.tr&&change.visual?.alt?.en);
    assert.ok(change.visual?.caption?.tr&&change.visual?.caption?.en);
    const asset=path.join(ROOT,'public','release-notes','next-assets',change.visual.src);
    assert.ok(fs.existsSync(asset));
    if(NEXT.bootstrapVisual===true){
      assert.ok(['screenshot','component-preview'].includes(change.visual?.kind));
    }else{
      assert.equal(change.visual?.kind,'screenshot');
      assert.equal(change.visual?.capture,'post-change');
      assert.match(change.visual?.src||'',/\.png$/i);
      assert.doesNotThrow(()=>RELEASE_NOTES_SCRIPT.inspectPngScreenshot(asset,change.visual.src));
    }
  }
});

test('release-note image guard detects archived corruption and unreadable crops',()=>{
  const good=path.join(ROOT,'public','release-notes','7.0.219','01-transit-date-type-fix.png');
  const truncated=path.join(ROOT,'public','release-notes','7.0.219','priority-checklist-rules.png');
  assert.doesNotThrow(()=>RELEASE_NOTES_SCRIPT.inspectPngScreenshot(good,'good screenshot'));
  assert.throws(()=>RELEASE_NOTES_SCRIPT.inspectPngScreenshot(truncated,'truncated screenshot'),/truncated|tamamlanmamış|CRC|piksel/i);
  assert.match(JS,/function screenshotDimensionsOk\(img\)/);
  assert.match(JS,/function bindScreenshotGuard\(stage,change,release\)/);
  assert.match(JS,/old or unverified screenshot|Eski veya doğrulanmamış ekran görüntüsü/);
});

test('Codex and Claude contracts require the same visual release-note workflow',()=>{
  assert.match(CLAUDE,/Görsel stable sürüm notları/);
  assert.match(CLAUDE,/release-notes\/next\.json/);
  assert.match(CLAUDE,/visual: \{ "kind": "none" \}/);
  assert.match(CLAUDE,/yalnız kullanıcı açıkça isterse/);
  assert.match(CLAUDE,/visual\.capture="post-change"/);
  assert.match(CLAUDE,/kayıpsız PNG/);
  assert.match(AGENTS,/release-notes\/next\.json/);
  assert.match(AGENTS,/yalnız kullanıcı isterse/);
  assert.doesNotMatch(AGENTS,/PNG ekran görüntüsü\*\*;/,'screenshot must not be a default gate');
});

test('TEST seals notes and STABLE promotion persists immutable archive',()=>{
  assert.match(TEST_WORKFLOW,/release:notes:seal/);
  assert.match(STABLE_WORKFLOW,/release-notes\.js seal "\$PROMOTE_VERSION" --reset/);
  assert.match(STABLE_WORKFLOW,/git push origin HEAD:main/);
});

test('text-only notes are valid for every type; reason optional but bilingual; screenshots stay validated',()=>{
  const os=require('node:os');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bl-rn-'));
  const assets=path.join(dir,'next-assets');fs.mkdirSync(assets);
  const file=path.join(dir,'next.json');
  const base={schemaVersion:1,publishedAt:'2026-11-11',bootstrapVisual:false,title:{tr:'Başlık',en:'Title'},summary:{tr:'Özet',en:'Summary'}};
  const change=(type,visual)=>({id:'c-'+type,type,module:{tr:'Senkron',en:'Sync'},title:{tr:'Düzeltme',en:'Fix'},body:{tr:'Gövde',en:'Body'},visual});
  const reason={tr:'Arka plan senkron düzeltmesi; ekranda değişiklik yok.',en:'Background sync fix; nothing changes on screen.'};
  const run=changes=>{fs.writeFileSync(file,JSON.stringify({...base,changes}));return RELEASE_NOTES_SCRIPT.validateNext({file,assets});};
  try{
    assert.equal(run([change('fix',{kind:'none',reason})]).changes.length,1);
    assert.equal(run([change('improvement',{kind:'none',reason})]).changes.length,1);
    assert.equal(run([change('feature',{kind:'none'})]).changes.length,1);
    assert.equal(run([change('fix',{kind:'none'})]).changes.length,1);
    assert.throws(()=>run([change('fix',{kind:'none',reason:{tr:'yalnız tr'}})]),/reason/);
    assert.throws(()=>run([change('fix',{kind:'none',reason,src:'x.png'})]),/src/);
    assert.throws(()=>run([change('fix',{kind:'screenshot',src:'missing.png'})]),/bulunamadı/);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
  assert.equal(RELEASE_NOTES_SCRIPT.visualAssetName({visual:{kind:'none',reason}}),null);
  assert.equal(RELEASE_NOTES_SCRIPT.visualAssetName({visual:{kind:'screenshot',src:'a.png'}}),'a.png');
  assert.match(JS,/v\?\.kind==='none'/);
  assert.match(JS,/pick\(v\.reason\)/);
  // Gerekçesiz metin notu "ekranda görünmeyen değişiklik" diye etiketlenmez.
  assert.match(JS,/Text release note/);
});
