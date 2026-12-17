'use strict';
/* Izgara seçim özeti ("2×3 · 6 hücre") tablonun ALTINDAKİ durum satırında durur.
   Araç çubuğundayken dar pencerede (1000–1200 px) hücreye basınca belirip çubuğu
   ikinci satıra taşıyor, tabloyu 28 px aşağı itiyordu: hücredeki düğmeye (alt
   detay oku, "plana göre …" yazısı) ilk tıklama ve sürükleyerek seçim kayıyordu. */
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const read=f=>fs.readFileSync(path.join(__dirname,'../public',f),'utf8');
const APP=read('app-main.js'),HTML=read('index.html');

function extractFunction(source,name){
  const start=source.indexOf(`function ${name}(`);
  assert.ok(start>=0,`${name} bulunmalı`);
  let depth=0;
  for(let i=source.indexOf('{',start);i<source.length;i++){
    if(source[i]==='{')depth++;
    if(source[i]==='}'&&--depth===0)return source.slice(start,i+1);
  }
  assert.fail(`${name} kapanmıyor`);
}

function harness(activeTab,lang='tr'){
  const node={id:'gridSelectionStatus',hidden:true,textContent:'',parentElement:{id:'home'}};
  const footers={},tables={};
  for(const [key,id] of [['cp','cpTable'],['orders','ordersTable'],['koleksiyon','kolTable']]){
    const footer={key,classList:{contains:c=>c==='workspaceTableFooter'},appendChild(child){child.parentElement=this;}};
    footers[key]=footer;
    tables[id]={closest:sel=>sel==='.tablewrap'?{nextElementSibling:footer}:null};
  }
  const document={body:{dataset:{activeTab}},getElementById:id=>id==='gridSelectionStatus'?node:(tables[id]||null)};
  const src=extractFunction(APP,'gridSelectionStatusHost')+'\n'+extractFunction(APP,'updateGridSelectionStatus');
  const update=new Function('document','appLang',`${src};return updateGridSelectionStatus;`)(document,lang);
  return {node,footers,update};
}

test('seçim özeti etkin tablonun alt durum satırına taşınır ve TR/EN yazılır',()=>{
  for(const [tab,lang,text] of [['cp','tr','2×3 · 6 hücre'],['orders','en','2×3 · 6 cells'],['koleksiyon','tr','2×3 · 6 hücre']]){
    const {node,footers,update}=harness(tab,lang);
    update(tab,{label:'2×3',cells:6});
    assert.equal(node.parentElement,footers[tab],tab+' alt durum satırı');
    assert.equal(node.hidden,false);
    assert.equal(node.textContent,text);
  }
});

test('seçim yokken veya başka sekmedeyken özet gizlenir ve yeri değişmez',()=>{
  const {node,update}=harness('orders');
  update('cp',{label:'1×1',cells:1});
  assert.equal(node.hidden,true);assert.equal(node.textContent,'');assert.equal(node.parentElement.id,'home');
  update('orders',null);
  assert.equal(node.hidden,true);assert.equal(node.parentElement.id,'home');
});

test('özet artık araç çubuğuna taşınan paylaşılan eylemlerden biri değildir',()=>{
  const shared=APP.match(/const _sharedTableActionIds=\[([^\]]*)/);
  assert.ok(shared,'_sharedTableActionIds bulunmalı');
  assert.doesNotMatch(shared[1],/gridSelectionStatus/);
  for(const call of APP.match(/appendSharedTableActions\('[^']+',\[[^\]]*\]\)/g)||[])assert.doesNotMatch(call,/gridSelectionStatus/,call);
  assert.match(APP,/appendSharedTableActions\('cpTableActions',\['undoBtn','redoBtn','navCopy','navCopyMenuBtn'\]\)/);
  assert.match(APP,/appendSharedTableActions\('ordersTableActions',\['undoBtn','redoBtn','navCopy','navCopyMenuBtn','navExcelBtn'\]\)/);
  const tag=HTML.match(/<span id="gridSelectionStatus"[^>]*>/)?.[0]||'';
  assert.match(tag,/\shidden(\s|>)/,'ilk açılışta boş özet yer kaplamaz');
  assert.doesNotMatch(tag,/data-tb-overflow/,'özet artık duyarlı araç çubuğunun öğesi değildir');
});

test('tablonun üstü/altı boy değiştirince tablo yüksekliği yeniden hesaplanır',()=>{
  /* Dar Siparişler'de hızlı filtre çipleri veri gelince ikinci satıra geçiyor;
     yükseklik yeniden hesaplanmazsa alt durum satırı (artık seçim özeti de) ve
     yatay kaydırma çubuğu pencerenin altında kalıyordu. */
  const block=APP.slice(APP.indexOf('function fitTableHeights('),APP.indexOf('// ================= touchpad/ctrl+wheel'));
  assert.match(block,/if\(previous>0&&height>0&&previous!==height\)changed=true;/,'sekme açılışı (0 → boy) ikinci kez hesaplanmaz');
  assert.match(block,/if\(changed&&!fitFrame\)fitFrame=requestAnimationFrame\(\(\)=>\{fitFrame=0;fitTableHeights\(\);\}\);/);
  assert.match(block,/\['cpContent','ordersContent'\]\.forEach\(id=>\{const el=document\.getElementById\(id\);if\(el\)fitObserver\.observe\(el\);\}\)/);
});
