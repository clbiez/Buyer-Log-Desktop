'use strict';
// Tarih aralığı paneli her açılışta kapalı başlar (ürün sahibi kararı 2026-12-15):
// eski sürümün sakladığı "açık" tercihi geri yüklenmez; kapalı başlık aktif aralığı
// ya da "Tüm tarihler" özetini tek satırda gösterir.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('../public/backlog-date-range.js'),'utf8');

function mountWith(saved,inputs={},lang='tr'){
  const stubs=new Map(),stored={};
  const stub=()=>({value:'0',max:'10',textContent:'',hidden:false,disabled:false,style:{setProperty(){}},classList:{toggle(){}},setAttribute(){},focus(){}});
  const host={innerHTML:'',classList:{toggle(){}},setAttribute(){},contains:()=>false,addEventListener(){},
    querySelector(selector){if(!stubs.has(selector))stubs.set(selector,stub());return stubs.get(selector);}};
  const storage={getItem:key=>key==='lcw.backlog.dateRange.v1'?JSON.stringify(saved):null,setItem:(key,value)=>{stored[key]=value;}};
  const document={body:{dataset:{activeTab:'backlog'}},documentElement:{lang},activeElement:null,
    getElementById:id=>id==='backlogDateRange'?host:(id in inputs?{value:inputs[id]}:null)};
  const window={BLStorage:storage};
  const context={window,document,MutationObserver:class{observe(){}},Intl,Date,JSON,Math,Number,String,Object};
  context.globalThis=context;
  vm.runInNewContext(source,context);
  window.BLBacklogDateRange.mount({apply(){}});
  return {host,summary:stubs.get('[data-range-summary]'),body:stubs.get('[data-range-body]'),stored};
}

test('date range panel starts collapsed even when an older session saved it open',()=>{
  const {host,body}=mountWith({selected:'ex',unit:'month',collapsed:false,position:0});
  assert.match(host.innerHTML,/data-range-toggle aria-expanded="false"/);
  assert.equal(body.hidden,true,'panel body must be hidden on first render');
  assert.match(host.innerHTML,/data-range-field="ex" aria-pressed="true"/,'date field choice is still restored');
});

test('collapsed header always shows a one-line summary',()=>{
  assert.equal(mountWith({}).summary.textContent,'Tüm tarihler');
  assert.equal(mountWith({}).summary.hidden,false);
  assert.equal(mountWith({},{},'en').summary.textContent,'All dates');
  const active=mountWith({},{backlogInStoreFrom:'2026-10-01',backlogInStoreTo:'2026-10-31'});
  assert.match(active.summary.textContent,/^MB tarihi: 01 Eki 2026 → 31 Eki 2026$/);
});
