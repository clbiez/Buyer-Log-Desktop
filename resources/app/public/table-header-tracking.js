/* Buyer Log — shared CP / Orders / Collection grouped heading tracking. */
(function(){
  'use strict';
  const ids=['cpTable','ordersTable','kolTable'], wraps=new Set(), pending=new Set();
  function computeTrack(group,viewport,freezeEdge,isFrozen){
    if(!group||group.right<=group.left)return {visible:false,dx:0,maxWidth:0};
    const minX=isFrozen?viewport.left:Math.max(viewport.left,freezeEdge||viewport.left);
    const left=Math.max(group.left,minX),right=Math.min(group.right,viewport.right);
    if(right-left<8)return {visible:false,dx:0,maxWidth:0};
    return {visible:true,dx:Math.round((left+right-group.left-group.right)/2),maxWidth:Math.max(0,Math.floor(right-left-12))};
  }
  window.BLTableGroupTracking=Object.freeze({computeTrack});
  function update(wrap){
    const table=wrap.querySelector('table'),thead=table&&table.tHead;
    if(!thead||!wrap.clientWidth)return;
    const viewport=wrap.getBoundingClientRect();
    const frozenEdge=thead.querySelector('tr.colRow th.frzLEdge');
    // İki bölmeli dondurmada donmuş bölme kendi içinde kayar; sınırı bölme genişliğidir.
    const pane=Number(table.getAttribute('data-bl-freeze-pane'))||0;
    const paneRight=pane?viewport.left+wrap.clientLeft+pane:Infinity;
    const freezeRight=frozenEdge?Math.min(frozenEdge.getBoundingClientRect().right,paneRight):viewport.left;
    const frozenView={left:viewport.left,right:Math.min(viewport.right,paneRight)};
    // Üç geçiş: etiketleri kur (yaz) → tüm başlık ölçülerini oku → stilleri yaz. Sabit yerleşimli
    // tabloda grup başlığının yatay geometrisi etikete bağlı değildir; başlık başına oku-yaz-oku her
    // grupta ayrı bir zorunlu yerleşim üretiyordu (CP: çizim başına 7 yerleşim, 30–45 ms).
    const tracked=[];
    thead.querySelectorAll('tr.groupRow th[data-grp]').forEach(th=>{
      let label=th.querySelector(':scope > .blGroupFollowLabel');
      if(!label){
        const nodes=[...th.childNodes].filter(node=>node.nodeType===3&&node.textContent.trim());
        if(!nodes.length)return;
        label=document.createElement('span');
        label.className='blGroupFollowLabel';
        th.insertBefore(label,nodes[0]);
        nodes.forEach(node=>label.appendChild(node));
      }
      tracked.push({th,label});
    });
    tracked.forEach(item=>{item.rect=item.th.getBoundingClientRect();});
    tracked.forEach(({th,label,rect})=>{
      const frozen=th.classList.contains('frzL');
      const result=computeTrack(rect,frozen?frozenView:viewport,freezeRight,frozen);
      // 'visible' yazılmaz: gizli bir ata (ör. modül yüklenirken bölüm) etiketi de gizlemeli.
      label.style.visibility=result.visible?'':'hidden';
      if(result.visible){
        label.style.maxWidth=result.maxWidth+'px';
        label.style.transform='translate3d('+result.dx+'px,0,0)';
      }
    });
  }
  function schedule(wrap){
    if(pending.has(wrap))return;
    pending.add(wrap);
    requestAnimationFrame(()=>{
      pending.delete(wrap);
      if(wrap.isConnected)update(wrap);
    });
  }
  function install(){
    ids.forEach(id=>{
      const table=document.getElementById(id),wrap=table&&table.closest('.tablewrap'),thead=table&&table.tHead;
      if(!wrap||!thead||wraps.has(wrap))return;
      wraps.add(wrap);
      wrap.addEventListener('scroll',()=>schedule(wrap),{passive:true});
      wrap.addEventListener('blfreezepanescroll',()=>schedule(wrap));
      // Both header renderers replace rows; observe just those children.
      new MutationObserver(()=>schedule(wrap)).observe(thead,{childList:true});
      if(typeof ResizeObserver==='function'){
        const observer=new ResizeObserver(()=>schedule(wrap));
        observer.observe(wrap);
        observer.observe(table);
      }
      schedule(wrap);
    });
    window.addEventListener('resize',()=>wraps.forEach(schedule),{passive:true});
    document.addEventListener('pointerup',()=>wraps.forEach(schedule),true);
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',install,{once:true});
  else install();
})();
