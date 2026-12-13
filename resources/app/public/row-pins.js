/* Satır sabitleme (pin) — kişisel görünüm durumu.
   CP Tracker ile Siparişler aynı sipariş satırı anahtarını (lineKeyOfRow / sunucu
   rowLineKey) paylaşır; Koleksiyon'da birim modeldir ve kalıcı kayıt kimliğiyle
   (recordId) saklanır. Pinler yalnız kullanıcının kendi deposundadır
   (BLStorage, hesapla eşitlenir); iş satırına, ortak veriye veya dışa aktarıma
   yazılmaz. Bu modül DOM'suzdur: depo, bölme, değişiklik/tamamlanma algısı ve
   saf HTML üreticileri. Tablolara bağlama app-main.js'tedir. */
(function(root,factory){
  'use strict';
  var api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  if(root)root.BLRowPins=api;
})(typeof window!=='undefined'?window:null,function(){
  'use strict';
  var PREFIX='bl.rowPins.v1.';
  var UI_KEY=PREFIX+'ui';
  var LIMIT=20;
  var KEY_MAX=500;
  // Ekran → pin kapsamı. CP ve Siparişler aynı listeyi paylaşır.
  var SCOPE_BY_TABLE={cp:'orders',orders:'orders',koleksiyon:'collection'};
  var TABLES=['cp','orders','koleksiyon'];
  // Değişiklik işaretinin izlediği alanlar (anlık görüntü kısa adları).
  var SNAPSHOT_FIELDS=['exf','status','qty'];

  function scopeOf(table){return SCOPE_BY_TABLE[table]||'';}
  function storageKey(scope){return PREFIX+scope;}
  function cleanKey(value){
    var key=String(value==null?'':value).trim();
    return key&&key.length<=KEY_MAX?key:'';
  }
  function cleanSnap(value){
    if(!value||typeof value!=='object')return null;
    var out={},any=false;
    SNAPSHOT_FIELDS.forEach(function(field){
      if(value[field]==null)return;
      out[field]=String(value[field]).slice(0,200);any=true;
    });
    return any?out:null;
  }
  function parseState(text){
    var items=[];
    if(text){
      try{
        var data=JSON.parse(text),seen=new Set();
        (data&&Array.isArray(data.items)?data.items:[]).forEach(function(item){
          var key=cleanKey(item&&item.k);
          if(!key||seen.has(key))return;
          seen.add(key);
          items.push({k:key,t:Number(item.t)||0,s:cleanSnap(item.s)});
        });
      }catch(_){items=[];}
    }
    // Başka cihazdan birleşen fazla kayıt: en yeni LIMIT kadarı korunur, sıra eklenme sırasıdır.
    if(items.length>LIMIT){
      items=items.map(function(item,index){return {item:item,index:index};})
        .sort(function(a,b){return (b.item.t-a.item.t)||(a.index-b.index);})
        .slice(0,LIMIT).sort(function(a,b){return a.index-b.index;})
        .map(function(entry){return entry.item;});
    }
    return {items:items};
  }
  function serialize(state){
    return JSON.stringify({v:1,items:state.items.map(function(item){
      var out={k:item.k,t:item.t};if(item.s)out.s=item.s;return out;
    })});
  }
  function parseUi(text){
    var out={collapsed:{}};
    if(!text)return out;
    try{
      var data=JSON.parse(text);
      TABLES.forEach(function(table){if(data&&data.collapsed&&data.collapsed[table]===true)out.collapsed[table]=true;});
    }catch(_){}
    return out;
  }

  /* Satırlar etkin sıralamayı koruyarak ikiye ayrılır: sabitlenenler ve kalanlar. */
  function split(rows,keyOf,keySet){
    var pinned=[],rest=[],list=Array.isArray(rows)?rows:[];
    if(!keySet||!keySet.size){return {pinned:pinned,rest:list};}
    for(var i=0;i<list.length;i++){
      var row=list[i],key=row?keyOf(row):'';
      if(key&&keySet.has(key))pinned.push(row);else rest.push(row);
    }
    return {pinned:pinned,rest:rest};
  }
  /* Önceki anlık görüntüden bu yana değişen izlenen alanlar. Eksik taraf değişiklik sayılmaz. */
  function diff(previous,current){
    var out=[];
    if(!previous||!current)return out;
    SNAPSHOT_FIELDS.forEach(function(field){
      if(previous[field]==null||current[field]==null)return;
      if(String(previous[field])!==String(current[field]))out.push({field:field,from:String(previous[field]),to:String(current[field])});
    });
    return out;
  }

  function createStore(options){
    options=options||{};
    var storage=options.storage||null;
    var now=typeof options.now==='function'?options.now:function(){return Date.now();};
    var emit=typeof options.onChange==='function'?options.onChange:function(){};
    var cache=new Map();
    function raw(key){
      try{return storage&&typeof storage.getItem==='function'?storage.getItem(key):null;}catch(_){return null;}
    }
    function load(scope){
      var key=storageKey(scope),text=raw(key)||'',hit=cache.get(scope);
      if(hit&&hit.text===text)return hit;
      var state=parseState(text);
      hit={text:text,state:state,set:new Set(state.items.map(function(item){return item.k;})),byKey:new Map(state.items.map(function(item){return [item.k,item];}))};
      cache.set(scope,hit);
      return hit;
    }
    function save(scope,state,reason,silent){
      if(!storage||typeof storage.setItem!=='function')throw new Error('Pin storage is unavailable.');
      var key=storageKey(scope);
      if(!state.items.length&&typeof storage.removeItem==='function')storage.removeItem(key);
      else storage.setItem(key,serialize(state));
      cache.delete(scope);
      // Temel anlık görüntü yazımı görünümü değiştirmez: çizim sırasında yeniden çizim tetiklemez.
      if(!silent)emit({scope:scope,reason:reason});
    }
    function cloneState(scope){
      return {items:load(scope).state.items.map(function(item){return {k:item.k,t:item.t,s:item.s?Object.assign({},item.s):null};})};
    }
    var api={
      keys:function(scope){return load(scope).state.items.map(function(item){return item.k;});},
      keySet:function(scope){return load(scope).set;},
      has:function(scope,key){return load(scope).set.has(String(key==null?'':key));},
      count:function(scope){return load(scope).state.items.length;},
      item:function(scope,key){var item=load(scope).byKey.get(String(key==null?'':key));return item?{k:item.k,t:item.t,s:item.s?Object.assign({},item.s):null}:null;},
      /* entries: [{key, snap}] · sınır aşılırsa fazlası reddedilir (sessizce değil: sonuç döner). */
      pin:function(scope,entries){
        var state=cloneState(scope),have=new Set(state.items.map(function(item){return item.k;}));
        var result={added:[],existing:[],rejected:[]},stamp=now();
        (entries||[]).forEach(function(entry){
          var key=cleanKey(entry&&entry.key);
          if(!key)return;
          if(have.has(key)){result.existing.push(key);return;}
          if(state.items.length>=LIMIT){result.rejected.push(key);return;}
          state.items.push({k:key,t:stamp,s:cleanSnap(entry.snap)});have.add(key);result.added.push(key);
        });
        if(result.added.length)save(scope,state,'pin');
        return result;
      },
      unpin:function(scope,keys){
        var drop=new Set((keys||[]).map(function(key){return String(key==null?'':key);}));
        var state=cloneState(scope),before=state.items.length;
        state.items=state.items.filter(function(item){return !drop.has(item.k);});
        var removed=before-state.items.length;
        if(removed)save(scope,state,'unpin');
        return removed;
      },
      clear:function(scope){
        var count=load(scope).state.items.length;
        if(count)save(scope,{items:[]},'clear');
        return count;
      },
      changes:function(scope,key,snap){
        var item=load(scope).byKey.get(String(key==null?'':key));
        return item?diff(item.s,cleanSnap(snap)):[];
      },
      /* İlk görüş: anlık görüntüsü olmayan pinlere sessizce temel yazılır (ör. pin anında satır
         henüz yüklenmemişse). Görülen değişiklik onayı (acknowledge) ise yeni değerleri temel yapar. */
      baseline:function(scope,entries){
        var state=cloneState(scope),byKey=new Map(state.items.map(function(item){return [item.k,item];})),changed=false;
        (entries||[]).forEach(function(entry){
          var item=byKey.get(cleanKey(entry&&entry.key)),snap=cleanSnap(entry&&entry.snap);
          if(item&&!item.s&&snap){item.s=snap;changed=true;}
        });
        if(changed)save(scope,state,'baseline',true);
        return changed;
      },
      acknowledge:function(scope,entries){
        var state=cloneState(scope),byKey=new Map(state.items.map(function(item){return [item.k,item];})),changed=false;
        (entries||[]).forEach(function(entry){
          var item=byKey.get(cleanKey(entry&&entry.key)),snap=cleanSnap(entry&&entry.snap);
          if(item&&snap&&diff(item.s,snap).length){item.s=snap;changed=true;}
        });
        if(changed)save(scope,state,'acknowledge');
        return changed;
      },
      collapsed:function(table){return parseUi(raw(UI_KEY)).collapsed[table]===true;},
      setCollapsed:function(table,value){
        if(TABLES.indexOf(table)<0||!storage||typeof storage.setItem!=='function')return;
        var ui=parseUi(raw(UI_KEY));
        if(value)ui.collapsed[table]=true;else delete ui.collapsed[table];
        storage.setItem(UI_KEY,JSON.stringify({v:1,collapsed:ui.collapsed}));
        emit({scope:scopeOf(table),reason:'collapse'});
      },
    };
    return api;
  }

  function esc(value){
    return String(value==null?'':value).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});
  }
  function T(en,tr,eng){return en?eng:tr;}
  var FIELD_LABELS={exf:['Ex-Factory','Ex-Factory'],status:['Durum','Status'],qty:['Adet','Quantity']};
  function fieldLabel(field,en){var pair=FIELD_LABELS[field]||[field,field];return en?pair[1]:pair[0];}
  function shortcutLabel(platform){return /Mac|iPhone|iPad/i.test(String(platform||''))?'⌥P':'Alt+P';}

  /* Seçim şeridinin yanındaki iğne düğmesi. Sabitli satırda toplu iğne, diğerlerinde
     satır üstüne gelince görünen sessiz iğne: başlık hücresinde tek paylaşılan düğme (ghost; SVG'siz,
     glif CSS maskesi), sabitlenmemiş satır işaretleme taşımaz. Tek tab durağı eklemez (tabindex=-1);
     klavye yolu kısayol ve sağ tık menüsüdür. */
  // Ortak simge (index.html #i-pin): iplik renkli iğne başı + iğne. Manifest köşesiz kalır; daire SVG'dedir.
  var GLYPH='<svg class="ic" aria-hidden="true" focusable="false"><use href="#i-pin"/></svg>';
  function buttonHtml(options){
    options=options||{};
    var en=options.en===true,pinned=options.pinned===true,changes=options.changes||[];
    var label=pinned?T(en,'Sabitlemeyi kaldır','Unpin'):T(en,'Sabitle','Pin');
    var lines=[];
    if(pinned&&changes.length){
      lines.push(T(en,'Son görüşten beri değişti:','Changed since last seen:'));
      changes.forEach(function(change){lines.push(fieldLabel(change.field,en)+': '+change.from+' → '+change.to);});
    }
    if(pinned&&options.note)lines.push(T(en,'Kişisel Not: ','Personal Note: ')+String(options.note).slice(0,240));
    if(!pinned&&options.shortcut)lines.push(T(en,'Kısayol: ','Shortcut: ')+options.shortcut);
    // Hayalet: başlık hücresinde duran tek paylaşılan iğne (satır işaretlemesi yok); ekran okuyucu yolu kısayol/menüdür.
    if(options.ghost===true)return '<button type="button" class="blPinGhost" data-pin-ghost tabindex="-1" aria-hidden="true" data-tip="'+esc(label)+'"'+
      (lines.length?' title="'+esc(lines.join('\n'))+'"':'')+'></button>';
    var cls='blPinBtn'+(pinned?' isPinned':'')+(pinned&&changes.length?' hasChange':'');
    return '<button type="button" class="'+cls+'" data-pin-toggle tabindex="-1" aria-pressed="'+(pinned?'true':'false')+'" aria-label="'+esc(label)+'" data-tip="'+esc(label)+'"'+
      (lines.length?' title="'+esc(lines.join('\n'))+'"':'')+'>'+(pinned?GLYPH:'')+'</button>';
  }

  /* Sabitlenenler bandı: dokuma etiket + sayaç + uyarı/öneri çipleri + eylemler. */
  function bandHtml(options){
    options=options||{};
    var en=options.en===true,count=Number(options.count)||0,shown=Number(options.shown)||0;
    var hidden=Number(options.hidden)||0,completed=Number(options.completed)||0,changed=Number(options.changed)||0;
    var collapsed=options.collapsed===true,only=options.only===true;
    // Birim: CP/Siparişler satır, Koleksiyon model (tüm renk opsiyonlarıyla).
    var model=options.unit==='model';
    var unitTr=model?'model':'satır',unitEn=model?'models':'rows';
    var parts=[];
    parts.push('<span class="blPinBandTick" aria-hidden="true"></span>');
    parts.push('<span class="blPinBandTitle">'+esc(T(en,'Sabitlenenler','Pinned'))+'</span>');
    parts.push('<span class="blPinBandCount">'+shown+'</span>');
    if(collapsed&&shown)parts.push('<span class="blPinBandMeta">'+esc(T(en,shown+' '+unitTr+' gizli',shown+' '+unitEn+' hidden'))+'</span>');
    else parts.push('<span class="blPinBandMeta">'+esc(T(en,'Yalnız siz görürsünüz · sıralama ve sayfadan bağımsız en üstte','Only you see these · on top regardless of sort and page'))+'</span>');
    if(hidden>0){
      var revealed=options.revealed===true;
      parts.push('<span class="blPinBandChip isWarn">'+esc(revealed
        ?T(en,hidden+' filtre dışı sabitlenen gösteriliyor',hidden+' filtered-out pinned '+unitEn+' shown')
        :T(en,hidden+' sabitlenen '+unitTr+' filtre dışında',hidden+' pinned '+unitEn+' are filtered out'))+
        ' · <button type="button" class="blPinBandLink" data-pin-act="reveal" aria-pressed="'+(revealed?'true':'false')+'">'+esc(revealed?T(en,'Gizle','Hide'):T(en,'Göster','Show'))+'</button></span>');
    }
    if(changed>0){
      parts.push('<span class="blPinBandChip isInfo">'+esc(T(en,changed+' sabitlenen değişti',changed+' pinned changed'))+
        ' · <button type="button" class="blPinBandLink" data-pin-act="ack">'+esc(T(en,'Gördüm','Mark seen'))+'</button></span>');
    }
    if(completed>0){
      parts.push('<span class="blPinBandChip isDone">'+esc(T(en,completed+' sabitlenen tamamlandı',completed+' pinned completed'))+
        ' · <button type="button" class="blPinBandLink" data-pin-act="unpin-completed">'+esc(T(en,'Kaldır','Unpin'))+'</button></span>');
    }
    var actions=[];
    if(only)actions.push('<button type="button" class="blPinBandLink" data-pin-act="show-all">'+esc(T(en,'Tüm satırlar','All rows'))+'</button>');
    if(shown&&!only)actions.push('<button type="button" class="blPinBandLink" data-pin-act="collapse" aria-expanded="'+(collapsed?'false':'true')+'">'+esc(collapsed?T(en,'Göster','Show'):T(en,'Daralt','Collapse'))+'</button>');
    if(count)actions.push('<button type="button" class="blPinBandLink" data-pin-act="clear">'+esc(T(en,'Tümünü kaldır','Unpin all'))+'</button>');
    if(actions.length)parts.push('<span class="blPinBandActions">'+actions.join('<span class="blPinBandDot" aria-hidden="true">·</span>')+'</span>');
    return '<td colspan="'+Math.max(1,Number(options.colspan)||1)+'" class="blPinBandCell"><div class="blPinBandInner" role="group" aria-label="'+esc(T(en,'Sabitlenen satırlar','Pinned rows'))+'">'+parts.join('')+'</div></td>';
  }

  /* Sayfa bilgisi eki: "1–50 / 64 + 3 sabit". */
  function rangeSuffix(count,en){
    count=Number(count)||0;
    return count>0?' + '+count+(en?' pinned':' sabit'):'';
  }

  return {
    PREFIX:PREFIX,UI_KEY:UI_KEY,GLYPH:GLYPH,LIMIT:LIMIT,SNAPSHOT_FIELDS:SNAPSHOT_FIELDS.slice(),
    scopeOf:scopeOf,storageKey:storageKey,createStore:createStore,split:split,diff:diff,
    parseState:parseState,buttonHtml:buttonHtml,bandHtml:bandHtml,rangeSuffix:rangeSuffix,shortcutLabel:shortcutLabel,fieldLabel:fieldLabel,
  };
});
