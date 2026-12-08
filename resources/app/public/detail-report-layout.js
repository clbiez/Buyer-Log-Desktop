/* Read-only report projection. Canonical bindings own field identity; source
   columns remain intact for filtering, search, PLM and Excel export. */
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  if(root)root.BLDetailReportLayout=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  const INTERNAL={model:'modelName',modelKod:'modelName',classification:'category',rowType:'rowType',period:'period',priority:'priority',currency:'currency',price:'price',amount:'amount',quantity:'orderQuantity'};
  const ROLES={
    identity:['orderCode','modelName','plmId','colourCode','colour','specialCode'],
    buyer:['buyer','buyingGroup','category','mag','mmyg','productGroup','line'],
    supplier:['manufacturer','subManufacturer','country','season','deliveryType'],
    context:['source','partial','shipmentFile','containerNo','vesselName','routeProgress','transitDays'],
    status:['orderStatus','status','priority','rowType','period','plmSampleStatus'],
  };
  function fieldId(col,moduleId,canonical){
    return col.canonicalId||canonical?.canonicalId?.(moduleId,col.key)||INTERNAL[col.key]||col.key;
  }
  function roleOf(col,moduleId,canonical){
    const id=fieldId(col,moduleId,canonical);
    for(const [role,ids] of Object.entries(ROLES))if(ids.includes(id))return role;
    return 'field';
  }
  function focusKeys(columns,moduleId,canonical,preferred){
    const wanted=new Set(preferred||[]),extras=[],dates=[],metrics=[],out=[];
    for(const col of columns){
      const id=fieldId(col,moduleId,canonical),def=canonical?.field?.(id);
      if(roleOf(col,moduleId,canonical)!=='field'||id==='currency')out.push(col.key);
      else if(def?.type==='date'||col.type==='date'||col.type==='datetime')dates.push(col.key);
      else if(def?.role==='measure'||['price','amount','orderQuantity','shipmentQuantity','collectionQuantity','remainingUnits'].includes(id))metrics.push(col.key);
      else extras.push(col.key);
    }
    const prioritize=keys=>keys.filter(key=>wanted.has(key)).concat(keys.filter(key=>!wanted.has(key)));
    return [...new Set(out.concat(prioritize(dates).slice(0,3),prioritize(metrics).slice(0,3),prioritize(extras).slice(0,3)))];
  }
  function project(columns,moduleId,canonical,labels){
    const groups=new Map(),singles=[];
    for(const col of columns){
      const role=roleOf(col,moduleId,canonical);
      if(role==='field'){singles.push(col);continue;}
      if(!groups.has(role))groups.set(role,[]);
      groups.get(role).push(col);
    }
    const out=[];
    for(const role of ['status','identity','buyer','supplier','context']){
      const fields=groups.get(role);if(!fields)continue;
      const ids=ROLES[role];
      fields.sort((a,b)=>ids.indexOf(fieldId(a,moduleId,canonical))-ids.indexOf(fieldId(b,moduleId,canonical)));
      out.push({key:'__report_'+role,label:labels[role],fields,reportRole:role,widthPx:role==='identity'?260:role==='status'?145:220});
    }
    const currency=singles.find(col=>fieldId(col,moduleId,canonical)==='currency');
    const price=singles.find(col=>['price','fob'].includes(fieldId(col,moduleId,canonical)));
    for(const col of singles){
      if(col===currency&&price)continue;
      const def=canonical?.field?.(fieldId(col,moduleId,canonical));
      out.push({...col,key:'__report_field_'+col.key,fields:col===price&&currency?[col,currency]:[col],reportRole:def?.type==='number'||['price','amount','orderQuantity'].includes(fieldId(col,moduleId,canonical))?'number':'field',widthPx:def?.type==='date'?110:120});
    }
    return out;
  }
  /* ---- Hücre içi rapor düzeni (CP / Siparişler / Koleksiyon Rapor görünümü ve alt
     detay raporları aynı motoru kullanır) ----
     Sütun ana başlıkları (tablonun grup satırı) raporun sütunlarıdır: her ardışık grup
     tek rapor sütunu olur, alanları tablodaki sırayla alt alta durur (ilk alan birincil
     satır). Ana başlığı olmayan sütun tek başına kalır. Sayısal tek alanlı sütun sağa
     hizalanır. Düzen tercihi {layoutId: [[ana], [2. satır], [3. satır]]} biçimindedir. */
  const clean=value=>String(value==null?'':value).replace(/\s+/g,' ').trim();
  const NUMERIC_TYPES=new Set(['integer','quantity','decimal','currency','percentage','number']);
  function groupProjection(columns){
    const out=[];
    for(const col of columns){
      const group=clean(col.group),last=out[out.length-1];
      if(group&&last&&last.group===group){last.fields.push(col);continue;}
      out.push({key:'__report_group_'+out.length+'_'+(group||col.key),layoutId:JSON.stringify([col.groupId||group||col.key,out.filter(item=>(item.groupId||item.group)===(col.groupId||group)).length]),groupId:col.groupId,label:group||col.label,group,fields:[col]});
    }
    return out.map(col=>{
      const numeric=col.fields.length===1&&NUMERIC_TYPES.has(String(col.fields[0].dataType||col.fields[0].type||''));
      return {...col,reportRole:numeric?'number':'field',widthPx:col.fields.length>1?Math.min(320,150+col.fields.length*14):(numeric?110:140)};
    });
  }
  function orderedLines(col,prefs){
    const fields=new Map(col.fields.map(field=>[field.key,field])),seen=new Set();
    const saved=prefs[col.layoutId||col.key];
    if(!Array.isArray(saved))return [[col.fields[0]].filter(Boolean),col.fields.slice(1),[]];
    const lines=[0,1,2].map(i=>(Array.isArray(saved[i])?saved[i]:[]).flatMap(key=>{
      if(seen.has(key)||!fields.has(key))return [];seen.add(key);return [fields.get(key)];
    }));
    // Hidden or late-loaded fields keep saved positions; genuinely new fields append below.
    col.fields.forEach(field=>{if(!seen.has(field.key))lines[1].push(field);});
    return lines;
  }
  /* Alanı bir satıra taşır; o an görünmeyen alanların kayıtlı yerleri korunur. */
  function moveFieldLines(col,prefs,field,line,before){
    if(!col||!col.fields.some(item=>item.key===field)||line<0||line>2)return null;
    const lines=orderedLines(col,prefs).map(items=>items.map(item=>item.key).filter(k=>k!==field));
    const index=before?lines[line].indexOf(before):-1;lines[line].splice(index<0?lines[line].length:index,0,field);
    const previous=prefs[col.layoutId||col.key];
    if(Array.isArray(previous)){const visible=new Set(col.fields.map(item=>item.key));previous.slice(0,3).forEach((items,i)=>{if(Array.isArray(items))items.forEach((item,j)=>{if(!visible.has(item)&&typeof item==='string')lines[i].splice(Math.min(j,lines[i].length),0,item);});});}
    return lines;
  }
  function editorHtml(col,index,L,esc){
    return '<td><div class="blReportCellEditor" data-tr-group="'+index+'">'+(col.lines||orderedLines(col,{})).map((fields,line)=>
      '<div class="blReportDropLine" data-tr-line="'+line+'"><small>'+esc(line===0?L('Ana bilgi','Primary'):line===1?L('2. satır','Line 2'):L('3. satır','Line 3'))+'</small>'+fields.map(field=>
        '<button type="button" class="tbtn blReportField" draggable="true" data-tr-field="'+esc(field.key)+'" title="'+esc(L('Sürükleyin veya Alt + ok tuşlarıyla taşıyın','Drag or move with Alt + arrow keys'))+'">⠿ '+esc(field.label)+'</button>').join('')+'</div>').join('')+'</div></td>';
  }
  function editorHint(L){return L('Alanları hücre içinde sürükleyin. İlk satır ana bilgidir; düzen tüm kayıtlara uygulanır. Klavye: Alt + yukarı/aşağı ile sırala, Alt + sol/sağ ile satır değiştir.','Drag fields inside each cell. The first line is primary; the layout applies to every record. Keyboard: Alt + up/down to reorder, Alt + left/right to change lines.');}
  /* Düzenleyicinin sürükle-bırak ve Alt + ok olayları. options: editing(), column(group),
     prefs(), move(group,field,line,before). Taşıma yalnız aynı hücre içinde olur. */
  function bindEditor(el,options){
    let drag=null;
    const groupOf=node=>Number(node.closest('[data-tr-group]').dataset.trGroup);
    const clear=()=>el.querySelectorAll('.isDropTarget').forEach(node=>node.classList.remove('isDropTarget'));
    const zoneFor=event=>{const zone=event.target.closest?.('[data-tr-line]');return zone&&drag&&options.editing()&&groupOf(zone)===drag.group?zone:null;};
    el.addEventListener('dragstart',event=>{
      const field=event.target.closest?.('[data-tr-field]');if(!field||!options.editing())return;
      drag={group:groupOf(field),field:field.dataset.trField};
      event.dataTransfer?.setData('text/plain',drag.field);if(event.dataTransfer)event.dataTransfer.effectAllowed='move';
    });
    el.addEventListener('dragover',event=>{const zone=zoneFor(event);if(!zone)return;event.preventDefault();clear();zone.classList.add('isDropTarget');});
    el.addEventListener('dragleave',event=>{const zone=event.target.closest?.('[data-tr-line]');if(zone&&!zone.contains(event.relatedTarget))zone.classList.remove('isDropTarget');});
    el.addEventListener('drop',event=>{
      const zone=zoneFor(event);if(!zone)return;
      event.preventDefault();const target=event.target.closest('[data-tr-field]');
      let before=target?.dataset.trField;
      if(target&&event.clientY>target.getBoundingClientRect().top+target.offsetHeight/2)before=target.nextElementSibling?.dataset.trField;
      const moving=drag;drag=null;clear();
      if(before!==moving.field)options.move(moving.group,moving.field,Number(zone.dataset.trLine),before);
    });
    el.addEventListener('dragend',()=>{drag=null;clear();});
    el.addEventListener('keydown',event=>{
      const button=event.target.closest?.('[data-tr-field]');if(!button||!event.altKey||!options.editing()||!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(event.key))return;
      event.preventDefault();event.stopPropagation();
      const group=groupOf(button),line=Number(button.closest('[data-tr-line]').dataset.trLine),col=options.column(group);if(!col)return;
      const fields=orderedLines(col,options.prefs())[line],index=fields.findIndex(field=>field.key===button.dataset.trField);
      if(event.key==='ArrowLeft'||event.key==='ArrowRight')options.move(group,button.dataset.trField,Math.max(0,Math.min(2,line+(event.key==='ArrowLeft'?-1:1))));
      else if(event.key==='ArrowUp'&&index>0)options.move(group,button.dataset.trField,line,fields[index-1].key);
      else if(event.key==='ArrowDown'&&index<fields.length-1)options.move(group,button.dataset.trField,line,fields[index+2]?.key);
    });
  }
  return {fieldId,roleOf,focusKeys,project,groupProjection,orderedLines,moveFieldLines,editorHtml,editorHint,bindEditor};
});
