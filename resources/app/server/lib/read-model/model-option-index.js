'use strict';
/* Yüzey sayım satırı dizini (C1, 2026-12-06): CP (cp-query.js) ve Siparişler (orders-facets.js) yüzeyleri her
 * istekte eşleşen TÜM satırlar için BLModelOptionStats model / opsiyon / sipariş anahtarlarını yeniden üretiyordu
 * (30k satırda yüzey isteğinin ~yarısı). Anahtar yalnız satır içeriğine bağlıdır; filtre/arama yalnız hangi
 * satırların sayılacağını değiştirir. Veri kümesi satır dizisi başına bir kez her satıra yoğun tamsayı kimlik
 * verilir (Int32Array × 3; metinler kurulumdan sonra tutulmaz), istekte yalnız eşleşen kimlikler sayılır.
 *
 * Eşdeğerlik: getModelOptionStats kümeye keyText(anahtar) ekler. Anahtar parçaları zaten keyText çıktısıdır
 * (büyük harf, boşluğu daraltılmış) ve önekler sabittir; keyText bu biçimde birebirdir, bu yüzden ham anahtarın
 * eşitliği son anahtarın eşitliğiyle aynıdır (getOrderCount ham anahtarı kullanır). Sıra numarasına bağlı anahtar
 * (kimliksiz + modelsiz/renksiz satır: `unknown-row:<i>`, `row:<i>`) içeren veri kümesinde dizin kurulmaz; istek
 * gerçek fonksiyonlara eşleşen satırlarla düşer. Parite: tests/read-model-model-option-index.test.js.
 *
 * Geçerlilik: işçideki veri kümesi satır dizisi nesil boyunca değişmez (çözme sırasında hazırlanır; satır yaması
 * yeni dizi + yeni satır nesnesi üretir — cp-computed-task virtualDataset). Dizin satır DİZİSİNE bağlı WeakMap'te
 * durur: dizi düşünce (veri kümesi işçi LRU'sundan çıkınca) dizin de düşer; yamalı dizi kendi dizinini kurar.
 */
const optionStats=require('../../../public/model-option-stats');

const indexes=new WeakMap();
let builds=0;
const indexDependent=key=>key==='row:0'||key.startsWith('unknown-row:');

function build(rows){
  builds++;
  const n=rows.length,model=new Int32Array(n),option=new Int32Array(n),order=new Int32Array(n);
  const maps=[new Map(),new Map(),new Map()];
  const idOf=(map,key)=>{if(!key)return -1;let id=map.get(key);if(id===undefined){id=map.size;map.set(key,id);}return id;};
  for(let i=0;i<n;i++){
    const row=rows[i];
    if(!row||typeof row!=='object'){model[i]=option[i]=order[i]=-1;continue;}
    // getModelOptionStats varsayılan yolu: optionKey'in 3. argümanı aynı satırın model anahtarı.
    const modelKey=optionStats.modelKey(row,0),optionKey=optionStats.optionKey(row,0,modelKey);
    if(indexDependent(modelKey)||indexDependent(optionKey))return {exact:false};
    model[i]=idOf(maps[0],modelKey);option[i]=idOf(maps[1],optionKey);order[i]=idOf(maps[2],optionStats.orderKey(row));
  }
  return {exact:true,model,option,order,sizes:maps.map(map=>map.size)};
}
function indexOf(rows){
  let index=indexes.get(rows);
  if(index===undefined){index=build(rows);indexes.set(rows,index);}
  return index;
}
/* pageModelOptionStats: getModelOptionStats(eşleşenler,{optionMode:'unique'}) + getOrderCount(eşleşenler).
   rows: veri kümesi satır dizisi; matched: eşleşen satırların bu dizideki sıra numaraları (sonuç sırası). */
function modelOptionStats(rows,matched){
  const index=indexOf(rows);
  if(!index.exact){
    const list=matched.map(i=>rows[i]);
    const stats=optionStats.getModelOptionStats(list,{optionMode:'unique'});
    return {rowCount:stats.rowCount,modelCount:stats.modelCount,optionCount:stats.optionCount,orderCount:optionStats.getOrderCount(list)};
  }
  const count=(ids,size)=>{
    const seen=new Uint8Array(size);let distinct=0;
    for(let j=0;j<matched.length;j++){const id=ids[matched[j]];if(id>=0&&!seen[id]){seen[id]=1;distinct++;}}
    return distinct;
  };
  return {rowCount:matched.length,modelCount:count(index.model,index.sizes[0]),optionCount:count(index.option,index.sizes[1]),orderCount:count(index.order,index.sizes[2])};
}
function stats(){return {builds};}

module.exports={indexOf,modelOptionStats,stats};
