'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const PUBLIC=path.join(__dirname,'..','public'),read=f=>fs.readFileSync(path.join(PUBLIC,f),'utf8');
const OWNERS=fs.readdirSync(PUBLIC).filter(f=>f.endsWith('.css'));
const PRINT_SELECTORS=new Set(['.shipCompare','.shipCompare thead th','.shipCompare tbody td','.shipCardPrice','.shipCardMetrics,.shipProductSub,.shipProductMeta,.shipProductQty,.shipDateRow']);
const isPrint=d=>d.file==='ui-components.css'&&d.ancestors.includes('@media print')&&PRINT_SELECTORS.has(d.selector);
// Small structural reader, independent of production dependencies. Retains at-rule ancestry.
function declarations(source){
 const result=[],stack=[];let buffer='',quote='',paren=0;
 source=source.replace(/\/\*[\s\S]*?\*\//g,'');
 for(let i=0;i<source.length;i++){
  const c=source[i];if(quote){buffer+=c;if(c===quote&&source[i-1]!=='\\')quote='';continue;}
  if(c==='"'||c==="'"){quote=c;buffer+=c;continue;}
  if(c==='(')paren++;if(c===')')paren--;
  if(!paren&&c==='{'){stack.push(buffer.trim());buffer='';continue;}
  if(!paren&&(c===';'||c==='}')){
   const m=buffer.trim().match(/^([\w-]+)\s*:\s*([\s\S]+)$/);
   if(m)result.push({prop:m[1],value:m[2].trim().replace(/\s*!important$/,''),selector:(stack.at(-1)||'').replace(/html\[data-ui-system="manifest"\] /g,'').replace(/^:where\(\[data-ui-migrated\]\) /,''),ancestors:[...stack]});
   buffer='';if(c==='}')stack.pop();continue;
  }
  buffer+=c;
 }
 return result;
}
const entries=OWNERS.flatMap(file=>declarations(read(file)).map(d=>({...d,file})));
test('Manifest has one token source; migrated owners never consume legacy appearance aliases',()=>{
 const tokens=new Set(declarations(read('ui-tokens.css')).filter(d=>d.prop.startsWith('--')).map(d=>d.prop));
 // Kayıtlı (@property) tokenlar da aynı tek kaynakta tanımlıdır.
 for(const m of read('ui-tokens.css').matchAll(/@property\s+(--ui-[\w-]+)\s*\{/g))tokens.add(m[1]);
 const failures=[];
 for(const d of entries)for(const m of d.value.matchAll(/var\((--[\w-]+)/g)){
  if(/^--ov-(level|risk)$/.test(m[1])||m[1]==='--check-progress')continue; // data-generated chart dimensions, not appearance
  // User-authored status colors are data (also used by unchanged export); swatches
  // stay narrow. Text height/rate are measured data geometry, not theme aliases.
  if(d.file==='ui-components.css'&&(
   m[1]==='--kol-text-lh'&&d.selector==='#view-koleksiyon.kolSpreadsheetWorkspace #kolTable tbody textarea.editCell'||
   m[1]==='--pd-rate'&&d.selector==='.pdRing::after'||
   m[1]==='--kol-status-color'&&/^#kolTable (?:select|td)/.test(d.selector)||
   m[1]==='--kol-quick-status'&&d.selector==='#kolQuickFilters .kpi[data-kolq-key="durum"]:not(.active) .n'||
   m[1]==='--status-color'&&d.selector==='.kolStatusManagerDot'||
   m[1]==='--swatch'&&d.selector==='.kolStatusSwatch'||
   m[1]==='--kol-dot'&&d.selector==='.kolColourDot::before'))continue;
  // Module-local values may describe measured geometry, never appearance.
  // Undefined geometry is independently rejected by design-token-guard.
  if(!m[1].startsWith('--ui-')&&/^(?:--[\w-]+|(?:min-|max-)?(?:width|height)|padding(?:-.*)?|margin(?:-.*)?|gap|row-gap|column-gap|grid(?:-.*)?|flex(?:-.*)?|inset(?:-.*)?|top|right|bottom|left|transform|contain-intrinsic-size)$/.test(d.prop)&&!/^--(?:acc|card|ink|line|muted|fs-|sans|head|mono|r-)/.test(m[1]))continue;
  if(!tokens.has(m[1]))failures.push(`${d.file} ${d.selector}: ${m[1]}`);
 }
 assert.deepEqual(failures,[]);
 for(const name of ['index.html','select-user.html'])assert.match(read(name),/href="\/?ui-tokens\.css/);
 assert.doesNotMatch(read('index.html'),/design-butunluk|ui-legacy-bridge|theme-transition/);
 for(const f of ['design-butunluk.css','ui-legacy-bridge.css'])assert.equal(fs.existsSync(path.join(PUBLIC,f)),false);
 assert.ok(read('index.html').indexOf('href="ui-startup.css')>read('index.html').indexOf('href="ui-components.css'));
 assert.doesNotMatch(read('giris.css'),/--(?:login-|ui-font-add|ui-font-(?:base|body))\s*:/);
});
// Restored 7.0.294 affordances are owned exclusively by the shared Manifest
// stylesheet. Scope/values are deliberately enumerated: module CSS may not
// create independent borders, outlines or shadows.
const classicSelector = value => value.replace(/html\[data-ui-system="manifest"\] /g,'').replace(/\s+/g,' ').trim();
const classicFrame = d => {
 if(d.file!=='ui-components.css')return false;
 const selector=classicSelector(d.selector);
 const prefixes=[
   ':is(.panel,.cardBox,.modalCard,',
   ':is(.toolbar,.tableActionToolbar)',
   ':is(.navActionBtn,.tbtn,.iconbtn,',
   ':is(.tablewrap,.oabTableWrap,.intakeTableWrap) thead',
   ':is(#cpTable,#ordersTable,#kolTable,#shipTable,#backlogTreeTable) tbody',
   '.miniTable thead th',
   '.miniTable tbody td',
   '.rail .brandMark--image',
   '#currentUserBtn',
   '.topRefreshMenu button',
   ':is(.toolbarMoreMenu,.railAppearanceMenu,#corporateConnections) :is(',
   ':is(.bpaTip,.ovBdTip,',
   'thead tr.groupRow th',
   'thead tr.colRow th.groupBoundary'
 ];
 return prefixes.some(prefix=>selector.startsWith(prefix));
};
const classicRowStripe = d => d.file==='ui-components.css'
 && /\.tablewrap tbody tr(?::has\(|\[aria-selected=)/.test(d.selector)
 && d.prop==='box-shadow'
 && d.value==='inset 3px 0 0 var(--ui-accent)';
const classicBorder = d => classicFrame(d) && ({
 border:['1px solid var(--ui-group-divider)'],
 'border-bottom':['1px solid var(--ui-group-divider)','1px solid var(--ui-row-divider)'],
 'border-right':['1px solid var(--ui-row-divider)'],
 'border-inline-start':['1px solid var(--ui-group-divider)'],
 'border-color':['var(--ui-accent)']
}[d.prop]||[]).includes(d.value);
// Shared input field boundary (7.0.322): surface tone alone was ≈1.04:1, so editable
// fields carry --ui-field-border (≥3:1). Only these exact shared selectors/values.
const SHARED_FIELD_SELECTORS=[
 ':is(input:not([type="checkbox"],[type="radio"],[type="range"],[type="file"],[type="color"],[type="hidden"],[type="button"],[type="submit"],[type="reset"],[type="image"]),select,textarea,.pricingRuleSeasonBtn):not(td *)',
 ':is(input,select,textarea,.pricingRuleSeasonBtn):is(:disabled,[readonly]):not(td *)',
 '.loginForm .inputWrap',
 '[data-ui-migrated] .tableRangePager>input[data-range-page]',
 '[data-ui-migrated] .tableRangePager>input[data-range-page]:disabled',
 '.dateFieldWrap>.datePickerBtn:not(td *)',
 '.dateFieldWrap>.dateKeyboardInput:is(:disabled,[readonly]):not(td *)+.datePickerBtn',
 ':is(.psaMultiTrigger,.lflDimBtn,.lflBreakdownBtn,.oabMultiTrigger,.cpaFieldPickerBtn):not(td *)',
 ':is(.psaMultiTrigger[aria-disabled="true"],.lflDimBtn:disabled,.lflBreakdownBtn:disabled,.oabMultiTrigger:disabled,.cpaFieldPickerBtn:disabled):not(td *)',
 '.endeksmatikMonthControl:not(td *)',
 '[data-ui-migrated="cp-assistant"] .cpaQueueStatusSelect'
];
const sharedFieldBorder = d => d.file==='ui-components.css' && SHARED_FIELD_SELECTORS.includes(classicSelector(d.selector)) && ({
 border:['1px solid var(--ui-field-border)'],
 'border-color':['var(--ui-group-divider)']
}[d.prop]||[]).includes(d.value);
// User-chosen subtle selector boundary; exact shared selector/token only.
const sharedRowSelectionBorder = d => d.file==='ui-components.css' && d.selector==='html:root[data-ui-system="manifest"] body[data-ui-migrated] table input[type="checkbox"]:is(.rowChk,.shipCompareChk,.shipRowChk,[data-tr-check],[data-ship-chk-all],[data-fabric-pick],[data-bin-id],[data-cpa-queue-check],[data-dc-item],[data-dc-toggle-all],[data-ta-pick],[data-ta-all],[data-act="selectRow"],[data-act="selectAll"],[data-xim="include"],#kolSelAll,#shipChkAll,[id$="_selAll"])' && d.prop==='border' && d.value==='1px solid var(--ui-group-divider)';
// Bildirim yüzeyleri (DESIGN_SYSTEM.md §10.2): düz çerçeve yalnız işlem/ilerleme penceresindedir;
// kısa bildirim (askı etiketi) kesik biçimlidir ve çerçeve taşımaz.
const sharedNotificationBorder = d => d.file==='ui-components.css' && classicSelector(d.selector)==='.uiFeedbackSurface:not(.uiFeedback)' && d.prop==='border' && d.value==='1px solid var(--ui-group-divider)';
const sharedAvatarBorder = d => d.file==='ui-components.css' && classicSelector(d.selector)===':is(#currentUserInitials,.userMenuAvatar .blSteelInitials,.suggestionAvatar)' && d.prop==='border' && d.value==='1px solid var(--ui-mark-edge)';
// Ürün sahibi kararı (ortak hücre kartları: Artwork, Kumaş; Koleksiyon Durum rozeti):
// kart/etiket/rozet kenarlığı yalnız bu tam selector'larda ve tasarım tokenlarıyla.
// Genel bir modül istisnası değildir.
// Fiyat Masası matrisi (.pdMatrix) Koleksiyon'un Teklif & Onay / referans kartlarını
// aynı değerlerle kullanır; kapsam genişler, izinli değerler değişmez.
const CELL_CARD_SCOPE=':is(#kolTable,#cpTable,#ordersTable,.pdMatrix,#blDetailTable) tbody ';
// Dikişli kutu (DESIGN_SYSTEM.md §10.2): nötr kart/üretici kutusu --ui-stitch-quiet; tonlu etiket ve
// onaylı üretici --ui-stitch-tone (dikiş tonu currentColor). Ton bağı korunur: aynı kural kendi ton
// tokenını `color` olarak taşımalıdır. İç ayraçlar düz kalır.
const CELL_TAG_TONES={'1':'--ui-chart-3','2':'--ui-chart-4','3':'--ui-chart-5','4':'--ui-chart-8','5':'--ui-accent','eco':'--ui-success','good':'--ui-success','bad':'--ui-danger'};
const hasColor=(selector,token)=>entries.some(e=>e.file==='ui-components.css'&&classicSelector(e.selector)===selector&&e.prop==='color'&&e.value===`var(${token})`);
const cellCardBorder = d => {
 if(d.file!=='ui-components.css')return false;
 const selector=classicSelector(d.selector);
 if(selector===CELL_CARD_SCOPE+'.blCellChip'||selector===CELL_CARD_SCOPE+'.blCellMfr')return d.prop==='border'&&d.value==='var(--ui-stitch-quiet)';
 if(selector===CELL_CARD_SCOPE+'.blCellChip i')return d.prop==='border-inline-start'&&d.value==='1px solid var(--ui-group-divider)';
 if(selector===CELL_CARD_SCOPE+'.blCellMfr em')return d.prop==='border-inline-end'&&d.value==='1px solid var(--ui-group-divider)';
 if(selector===CELL_CARD_SCOPE+'.blCellMfr.isConfirmed')return d.prop==='border'&&d.value==='var(--ui-stitch-tone)'&&hasColor(selector,'--ui-success');
 const tone=selector.startsWith(CELL_CARD_SCOPE+'.blCellTag[data-tone="')&&selector.match(/\[data-tone="(\w+)"\]$/);
 return Boolean(tone&&CELL_TAG_TONES[tone[1]]&&selector===CELL_CARD_SCOPE+`.blCellTag[data-tone="${tone[1]}"]`&&d.prop==='border'&&d.value==='var(--ui-stitch-tone)'&&hasColor(selector,CELL_TAG_TONES[tone[1]]));
};
// Exact shared grid-range rectangle: no new module shadows or broad exemptions.
const sharedGridRangePerimeter = d => d.file==='ui-components.css'
 && classicSelector(d.selector)===':is(#cpTable,#ordersTable,.blDetailDrawer .blDetailTable) tbody td.blGridRangeCell, table[role="grid"] tbody td.blGridRangeCell'
 && d.prop==='box-shadow'
 && d.value.replace(/\s+/g,' ')==='var(--ui-grid-range-top), var(--ui-grid-range-right), var(--ui-grid-range-bottom), var(--ui-grid-range-left)';

const classicFocus = d => classicFrame(d)&&d.prop==='outline'
 && ['1px solid var(--ui-group-divider)','2px solid var(--ui-accent)'].includes(d.value);

// Dikiş dili (DESIGN_SYSTEM.md §10): dikiş, ortak stylesheet'te ve yalnız ortak
// --ui-stitch* tokenının tam değeriyle çizilir. Modül CSS'i, ham `dashed` değeri veya
// tokensız iplik rengi bu izne girmez; desenler ui-tokens.css custom property'sidir.
const sharedStitch = d => d.file==='ui-components.css' && /^var\(--ui-stitch(?:-strong|-on-ink|-baste)?\)$/.test(d.value);

// Kaydırma tutamağı oluğun içinde incelir: saydam kenarlık görünür çizgi değil, tutamağın
// kalınlığını belirleyen boşluktur. Yalnız bu iki tam seçici + tam değer.
const scrollbarThumbInset = d => d.file==='ui-components.css' && (
 d.selector==='::-webkit-scrollbar-thumb:vertical'&&d.prop==='border-left'&&d.value==='calc(var(--ui-scrollbar-gutter) - var(--ui-scrollbar-size-y)) solid transparent'||
 d.selector==='::-webkit-scrollbar-thumb:horizontal'&&d.prop==='border-top'&&d.value==='calc(var(--ui-scrollbar-gutter) - var(--ui-scrollbar-size-x)) solid transparent');

// Exact semantically identical prefiltered header selectors; no broader border exception.
const groupSeparator=id=>['.groupDivider','.groupBoundary'].map(key=>id+' thead :is(.groupRow th.groupDivider,.colRow th.groupBoundary):where('+key+')').join(',');
test('Manifest permits only shared classic frames and existing table/print borders',()=>{
 const failures=[];
 for(const d of entries){
  if(d.prop.startsWith('--')||d.ancestors.some(s=>s.startsWith('@font-face')))continue;
  if(/gradient\(|blur\(/.test(d.value)&&!(d.file==='ui-components.css'&&d.selector.startsWith('.blWorkspaceBlur')&&d.prop==='backdrop-filter'&&/^blur\((0|var\(--ui-backdrop-blur\))\)$/.test(d.value)))failures.push(d);
  if(/radius$/.test(d.prop)&&!/^0$|^var\(--ui-radius\)$/.test(d.value))failures.push(d);
  if(/^border(?!-collapse|-spacing)/.test(d.prop)&&!/radius$/.test(d.prop)&&!/^0(?:\s|$)|^none$/.test(d.value)){
   const row=['#cpTable tbody td','[data-ui-migrated] table tbody td','.blTableReportTable tbody tr[data-id]>td'].includes(d.selector)&&d.prop==='border-bottom'&&d.value==='1px solid var(--ui-row-divider)';
   const group=['#cpTable','#ordersTable','#kolTable'].some(id=>d.selector===groupSeparator(id))&&d.prop==='border-inline-start'&&d.value==='1px solid var(--ui-group-divider)';
   const printRule=isPrint(d)&&d.selector==='.shipCompare tbody td'&&d.prop==='border-bottom'&&d.value==='1px solid var(--ui-print-rule)';
   if(!row&&!group&&!printRule&&!classicBorder(d)&&!sharedFieldBorder(d)&&!sharedRowSelectionBorder(d)&&!sharedNotificationBorder(d)&&!cellCardBorder(d)&&!sharedAvatarBorder(d)&&!sharedStitch(d)&&!scrollbarThumbInset(d))failures.push(d); // explicit shared-surface restoration
  }
  if(d.prop==='outline'&&!/^(?:none|0)$/.test(d.value)){
   const cursor=['.blDetailDrawer .blDetailTable td.blGridActiveCell','#cpTable td.blGridActiveCell,#ordersTable td.blGridActiveCell','[data-ui-migrated] .blDetailTable .blGridActiveCell','#view-koleksiyon.kolSpreadsheetWorkspace #kolTable tbody .kolActiveGridCell,#view-koleksiyon.kolSpreadsheetWorkspace #kolTable tbody .kolSpreadsheetActiveCell'].includes(d.selector);
   if(!/:focus/.test(d.selector)&&!cursor&&!classicFocus(d)&&!sharedStitch(d))failures.push(d);
  }
  if(d.prop==='z-index'&&!/^var\(--ui-z-(below|base|data|raised|sticky|sticky-column|chrome|popover|modal|modal-backdrop|rail-backdrop|modal-menu|tooltip|boot)\)$/.test(d.value))failures.push(d);
  if(d.prop==='box-shadow'&&!/^(none|var\(--ui-shadow-overlay\))$/.test(d.value)&&!(d.file==='ui-components.css'&&d.selector==='html[data-ui-system="manifest"][data-rail="min"] .rail:is(:hover,.railKeyboardOpen)'&&d.value==='var(--ui-shadow-rail)')&&!classicRowStripe(d)&&!sharedGridRangePerimeter(d)&&!(d.file==='ui-components.css'&&((d.selector==='table thead th'&&d.value==='inset 0 -2px 0 var(--ui-text)')||(d.selector==='table thead tr:is(.groupRow,.blDetailGroupRow) th'&&d.value==='inset 0 -1px 0 var(--ui-group-divider)'))))failures.push(d);
 }
 assert.deepEqual(failures,[]);
 assert.match(read('ui-tokens.css'),/--ui-radius:0;/);
});
test('Stitch language is drawn only from the shared thread tokens',()=>{
 const tokens=read('ui-tokens.css');
 for(const [name,value] of [['--ui-stitch','1px dashed var(--ui-thread)'],['--ui-stitch-strong','1px dashed var(--ui-thread-strong)'],['--ui-stitch-on-ink','1px dashed var(--ui-thread-on-ink)'],['--ui-stitch-baste','2px dashed var(--ui-thread-strong)'],
  // Tablolar: ton parametresi yalnız currentColor; nötr kutu grup çizgisi tonunda.
  ['--ui-stitch-tone','1px dashed color-mix(in srgb,currentColor 45%,var(--ui-surface))'],['--ui-stitch-quiet','1px dashed var(--ui-group-divider)'],
  ['--ui-stitch-run-tone','linear-gradient(90deg,color-mix(in srgb,currentColor 60%,transparent) 55%,transparent 0)'],['--ui-stitch-run-y-on-ink','linear-gradient(180deg,var(--ui-thread-on-ink) 55%,transparent 0)'],
  ['--ui-stitch-baste-y','linear-gradient(180deg,var(--ui-thread-strong) 62%,transparent 0)'],['--ui-stitch-baste-y-on-ink','linear-gradient(180deg,var(--ui-thread-on-ink) 62%,transparent 0)'],
  ['--ui-tag-hole','radial-gradient(circle,currentColor 0 2.5px,transparent 3px)']])
  assert.ok(tokens.includes(name+':'+value+';'),name+' token');
 for(const theme of [/:root\{[\s\S]*?--ui-thread:#[0-9a-f]{6};--ui-thread-strong:#[0-9a-f]{6};--ui-thread-on-ink:#[0-9a-f]{6};/,/:root\[data-theme="dark"\]\{[\s\S]*?--ui-thread:#[0-9a-f]{6};--ui-thread-strong:#[0-9a-f]{6};--ui-thread-on-ink:#[0-9a-f]{6};/])assert.match(tokens,theme);
 // Ham kesik çizgi veya iplik renginin doğrudan kullanımı paralel bir dikiş sistemi olur.
 const raw=entries.filter(d=>!d.prop.startsWith('--')&&d.file!=='ui-tokens.css'&&(/\bdashed\b/.test(d.value)||/var\(--ui-thread(?:-strong|-on-ink)?\)/.test(d.value)&&/^(?:border|outline)/.test(d.prop)));
 assert.deepEqual(raw.map(d=>d.file+' '+d.selector+' '+d.prop+':'+d.value),[]);
});
// Tasarım bütünlüğü denetimi (2026-12-12, DESIGN_SYSTEM.md §10.2): segmentin seçili parçası tek
// görünümdür ve dikişi kanonik segment listesinin tamamını kapsar; akışkan yazı boyutu iki ölçek
// tokenı arasında kalır; Koleksiyon durum metni yerleşik paletin her renginde iki temada okunur.
test('Design-integrity audit: segments, fluid type and status tag contrast stay on the system',()=>{
 const css=read('ui-components.css');
 const list=re=>{const m=css.match(re);assert.ok(m,String(re));return m[1].split(',');};
 const segments=list(/html:root\[data-ui-system="manifest"\] :is\(([^)]*)\) > button:is\(\.isActive,/);
 const stitched=new Set(list(/html\[data-ui-system="manifest"\] :is\((\.bpaSeg2,\.gfSegment,[^)]*)\)>button:is\(\.active,/));
 const tabs=list(/html:root\[data-ui-system="manifest"\] :is\((\.ovHomePager,[^)]*)\) > button \{/);
 // .lcChips çipleri küçük etiket dikişini taşır; sayfa sayacı ve teklif sekmeleri kimlikle listelenir.
 const missing=[...segments,...tabs].filter(g=>g!=='.lcChips'&&!stitched.has(g)&&!stitched.has(g.replace(/^\.(quotationStatusTabs|ovHomePager)$/,'#$1')));
 assert.deepEqual(missing,[],'every segment group stitches its selected part');
 const states=re=>{const m=css.match(re);assert.ok(m,String(re));return new Set(m[1].split(','));};
 const tintStates=states(/:is\(\.ovPremiumSegment,[^)]*\) > button:is\(([^)]*\])\) \{background:var\(--ui-selected\)/);
 const stitchStates=states(/:is\(\.bpaSeg2,\.gfSegment,[^)]*\)>button:is\(([^)]*\])\):not\(:focus-visible\)/);
 assert.deepEqual([...tintStates].filter(x=>!stitchStates.has(x)),[],'stitch covers every selected-state spelling');
 for(const g of ['.lcwaiSeg','.lcSeg'])assert.ok(segments.includes(g),g+' uses the shared selected look');
 assert.ok(!/\.lcwaiSeg button\.is-active\s*\{[^}]*--ui-accent/.test(css),'no module-local filled active segment');
 const fluid=entries.filter(d=>d.file==='ui-components.css'&&/^font(-size)?$/.test(d.prop)&&d.value.includes('clamp('));
 assert.ok(fluid.length>=3);
 for(const d of fluid){const m=d.value.match(/clamp\(([^,]+),[^,]+,([^)]+\)?)\)/);assert.ok(m&&/^var\(--ui-font-/.test(m[1].trim())&&/^var\(--ui-font-/.test(m[2].trim()),d.selector+' fluid size is bounded by scale tokens');}
 const share=(prop,base)=>{const m=css.match(new RegExp('td\\.kolStatusTd select\\.kolStatusNoArrow \\{[^}]*'+prop+':color-mix\\(in srgb,var\\(--kol-status-color\\) (\\d+)%,var\\(--ui-'+base+'\\)\\)'));assert.ok(m,prop);return +m[1]/100;};
 const fgShare=share('(?<!-)color','text'),bgShare=share('background-color','surface');
 const hex=h=>[1,3,5].map(i=>parseInt(h.slice(i,i+2),16)),mix=(a,b,p)=>a.map((v,i)=>v*p+b[i]*(1-p));
 const lum=c=>c.map(v=>{v/=255;return v<=0.03928?v/12.92:((v+0.055)/1.055)**2.4;}).reduce((t,v,i)=>t+v*[0.2126,0.7152,0.0722][i],0);
 const ratio=(a,b)=>{const x=lum(a),y=lum(b);return (Math.max(x,y)+0.05)/(Math.min(x,y)+0.05);};
 const tokens=read('ui-tokens.css'),texts=[...tokens.matchAll(/--ui-text:(#[0-9a-f]{6})/g)].map(m=>m[1]),surfaces=[...tokens.matchAll(/--ui-surface:(#[0-9a-f]{6})/g)].map(m=>m[1]);
 assert.equal(texts.length,2);assert.equal(surfaces.length,2);
 const palette=[...read('collection-status-catalog.js').matchAll(/color:'(#[0-9A-Fa-f]{6})'/g)].map(m=>m[1]);
 assert.ok(palette.length>=12);
 for(let t=0;t<2;t++)for(const c of palette){const fg=mix(hex(c),hex(texts[t]),fgShare),bg=mix(hex(c),hex(surfaces[t]),bgShare);assert.ok(ratio(fg,bg)>=4.5,`${c} status text ${ratio(fg,bg).toFixed(2)}:1 (${t?'dark':'light'})`);}
});
// Açılır liste oku (DESIGN_SYSTEM.md §10.2): yerel select, özel tetikleyici ve menü düğmesi aynı
// chevron'u taşır (eskiden yerel ⌄, ince ikon ve dolu ▾ yan yana duruyordu). Saat şeridi yarım çip
// göstermez; Fiyat Masası boş listesi tek dilde yazar.
test('Dropdown arrows share one chevron; clock strip hides overflow behind +N; pricing empty text is monolingual',()=>{
 const tokens=read('ui-tokens.css'),markup=fs.readdirSync(PUBLIC).filter(f=>/\.(js|html)$/.test(f)&&!/^i18n-dictionary/.test(f)).map(f=>[f,read(f)]);
 const icon=read('index.html').match(/<symbol id="i-chevron-down" viewBox="0 0 24 24"><path d="([^"]+)"\/><\/symbol>/);assert.ok(icon,'icon set owns the chevron path');
 // Tek görsel: select ve özel tetikleyiciler aynı tokenı çizer; çizgi ikonun yoludur, rengi her temada --ui-text-muted.
 const muted=[...tokens.matchAll(/--ui-text-muted:#([0-9a-f]{6})/g)].map(m=>m[1]);
 const ink=[...tokens.matchAll(/--ui-chevron-image:url\("[^"]*stroke='%23([0-9a-f]{6})'[^"]*d='([^']+)'/g)].map(m=>{assert.equal(m[2],icon[1],'image draws the icon path');return m[1];});
 assert.deepEqual(ink,muted,'chevron ink equals --ui-text-muted in each theme');
 assert.doesNotMatch(tokens,/--ui-chevron-mask|--ui-select-chevron/,'one chevron image token, no mask layer');
 assert.match(tokens,/--ui-chevron-color:var\(--ui-text-muted\)/);
 // Yerel select oku katmanlı !important ile sahiplenilir: modül zemin kısayolları silemez.
 const layered=entries.filter(d=>d.file==='ui-components.css'&&d.ancestors.includes('@layer bl-control-glyph'));
 const image=layered.find(d=>d.prop==='background-image');assert.ok(image);assert.equal(image.value,'var(--ui-chevron-image)');
 assert.equal(image.selector,'select:not([multiple],[size]:not([size="1"]),.kolStatusNoArrow)');
 assert.ok(image.ancestors.includes('@media (forced-colors:none)'),'high-contrast mode keeps the native arrow');
 assert.ok(layered.some(d=>d.prop==='appearance'&&d.value==='none'&&d.selector===image.selector));
 assert.ok(layered.some(d=>d.prop==='padding-inline-end'&&d.selector===image.selector));
 // Özel tetikleyiciler: glif metni yok; ok .uiChevron ya da ::after zemin görselidir.
 const glyphContent=entries.filter(d=>d.prop==='content'&&/[▾⌄]/.test(d.value)&&!/\[open\]/.test(d.selector));
 assert.deepEqual(glyphContent.map(d=>d.file+' '+d.selector),[],'dropdown pseudo-elements draw the shared image, not a glyph');
 assert.deepEqual(entries.filter(d=>/mask/.test(d.prop)&&/chevron/.test(d.value)).map(d=>d.selector),[],'no chevron mask layer');
 const shared=entries.filter(d=>d.file==='ui-components.css'&&d.prop==='background'&&d.value.startsWith('var(--ui-chevron-image)'));
 assert.equal(shared.length,1);
 // Karma özgüllüklü :is() korunur; her dal sağ uçta sıfır özgüllüklü :where() ön filtresi taşır (evrensel kovaya düşmez).
 const branches=shared[0].selector.split(/,\s*(?=:is\()/);assert.equal(branches[0],'.uiChevron');
 assert.deepEqual(branches.slice(1).map(b=>(b.match(/^:is\(\.kpiGroup>\.kpiGroupLabel,[^)]*\):where\(([^)]+)\)::after$/)||[])[1]),['.kpiGroupLabel','.profileSelectTrigger','summary']);
 for(const cls of ['oabMultiChevron','psaMultiChevron','delTypeChevron','kolPeriodChevron','ovCollectionScopeChevron','trxCaret','cpaFieldChevron'])
  for(const [file,text] of markup)for(const m of text.matchAll(new RegExp(`class="${cls}[^"]*"[^>]*>[^<]*</span>`,'g')))
   assert.equal(m[0],`class="${cls} uiChevron" aria-hidden="true"></span>`,file+' '+cls+' is the shared empty chevron');
 for(const [file,text] of markup){
  // Sütun filtresi üçgeni (thFilterBtn) açılır liste oku değildir; kendi sözleşmesindedir.
  const glyphTriggers=[...text.matchAll(/<(?:button|summary)\b[^>]*aria-haspopup="[^"]*"[^>]*>[^<]*[▾⌄]\s*</g)].map(m=>m[0]).filter(tag=>!tag.includes('thFilterBtn'));
  assert.deepEqual(glyphTriggers,[],file+' menu trigger draws no glyph');
  assert.doesNotMatch(text,/label\+' ▾'|\)\} ▾<\/(?:button|summary)>|">⌄<\/button>/,file+' text trigger draws no glyph');}
 // Simge setinden çizilen oklar da aynı boyut/çizgi/rengi taşır; modül CSS'i ok boyutu yazmaz.
 assert.match(read('ui-components.css'),/:is\(\[aria-haspopup\],\[popovertarget\],\.lflDimBtn,\.lflBreakdownBtn,\.dimFilterBtn\)>svg\.ic:has\(>use\[href="#i-chevron-down"\]\) \{flex:none;width:var\(--ui-chevron-size\) !important;height:var\(--ui-chevron-size\) !important;stroke-width:1\.75 !important;color:var\(--ui-chevron-color\) !important/);
 assert.deepEqual(entries.filter(d=>/\.(lflDimChevron|dimChevron)\b/.test(d.selector)&&/^(width|height)$/.test(d.prop)&&d.file!=='ui-components.css').map(d=>d.file+' '+d.selector),[],'module CSS does not size dropdown chevrons');
 // Saat şeridi: sığmayan çip alt satıra kayıp gizlenir, yerini paneli açan +N alır.
 const home=read('overview-home.css'),pad=read('overview-launchpad.js');
 assert.match(home,/\.ovClockChips\{[^}]*flex-wrap:wrap;[^}]*height:28px;overflow:clip;overflow-clip-margin:4px;\}/);
 assert.doesNotMatch(home,/\.ovClockChips\{[^}]*overflow-x:auto/);
 assert.match(home,/\.ovClockChip\.is-overflow\{visibility:hidden;\}/);assert.match(home,/\.ovClockMore\[hidden\]\{display:none;\}/);
 assert.match(pad,/class="ovClockChip ovClockMore" popovertarget="'\+PANEL_ID\+'" aria-controls="'\+PANEL_ID\+'" hidden><\/button>/);
 assert.match(pad,/new ResizeObserver\(entries=>\{for\(const entry of entries\)fitClockChips\(entry\.target\);\}\)/);
 assert.match(pad,/observedBar=bar;fitObserver\.observe\(bar\)/);
 assert.match(pad,/l==='en'\?' more clocks: show all':' saat daha: tümünü göster'/);
 // Fiyat Masası boş liste metni: Türkçe tarafta "quotation" yok; arama sonucu ayrı söylenir.
 const quotations=read('quotations.js'),start=quotations.indexOf('const byStatus={'),block=quotations.slice(start,quotations.indexOf('host.innerHTML=',start));
 assert.ok(start>0);const pairs=[...block.matchAll(/qLang\('([^']*)','([^']*)'\)/g)];assert.equal(pairs.length,6);
 for(const [,tr] of pairs)assert.doesNotMatch(tr,/quotation/i,tr);
 assert.match(block,/parseTableSearchTerms\(query\)\.length\?qLang\('Aramayla eşleşen fiyat talebi yok\.'/);
});
// Kontroller (DESIGN_SYSTEM.md §10.2): her kontrol türü dikişini tek ortak kuraldan alır ve
// dikiş odak göstergesi değildir; etkileşimli kontrolde odakta yerini odak halkasına bırakır.
test('Controls take their stitch from one shared rule each and yield to the focus ring',()=>{
 const stitch=entries.filter(d=>d.file==='ui-components.css'&&d.prop==='outline'&&sharedStitch(d));
 const rule=(start,value)=>{const found=stitch.filter(d=>d.selector.startsWith(start));assert.equal(found.length,1,start);assert.equal(found[0].value,value,start);return found[0].selector;};
 const strip=':is(.rowChk,.shipCompareChk,.shipRowChk,[data-tr-check],[data-ship-chk-all],[data-fabric-pick],[data-bin-id],[data-cpa-queue-check],[data-dc-item],[data-dc-toggle-all],[data-ta-pick],[data-ta-all],[data-act="selectRow"],[data-act="selectAll"],[data-xim="include"],#kolSelAll,#shipChkAll,[id$="_selAll"])';
 const guarded=[
  [':is(.primary,[data-ui-variant="primary"],','var(--ui-stitch-on-ink)',':not(:focus-visible)'],
  [':is(.navActionBtn,.tbtn,.upl-btn,.lflButton,.cpaBtn,','var(--ui-stitch)',':focus-visible'],
  [':is(.appTop .iconbtn,','var(--ui-stitch)',':focus-visible'],
  [':is(.bpaSeg2,.gfSegment,','var(--ui-stitch)',':not(:focus-visible)'],
  [':is(input:not([type="checkbox"],','var(--ui-stitch)',':focus'],
  ['nav.tabs button.active','var(--ui-stitch)',':not(:focus-visible)'],
  [':is(.activeFilterToken,','var(--ui-stitch)',':focus-visible']
 ];
 for(const [start,value,focus] of guarded)assert.ok(rule(start,value).includes(focus),start+' focus guard');
 // İkincil eylemde sessiz (quiet) ve birincil varyant dikişsiz kalır; alanlarda td editörü hariçtir.
 const secondary=rule(':is(.navActionBtn,.tbtn,.upl-btn,.lflButton,.cpaBtn,','var(--ui-stitch)');assert.match(secondary,/\):not\(\.primary,\[data-ui-variant\],/);
 // Tablo araç çubuğu, hızlı filtre ve görünüm düğmeleri de dikişlidir; yalnız menü öğeleri hariç.
 assert.match(secondary,/\.kpiGroup>\.kpiGroupLabel,\.workspaceQuickRow \.kpi,\.gfKpi,\.mfpStat,\.tableViewPreset,/);assert.ok(secondary.endsWith(':not(.toolbarMoreMenu *)'));
 assert.match(rule(':is(input:not([type="checkbox"],','var(--ui-stitch)'),/:not\(td \*,:disabled,\[readonly\],:focus,/);
 // Seçim kutusu: boş kutunun tek sınırı güçlü iplik; işaretli kutu ters iplik. Satır seçim şeridi hariç.
 const box='[data-ui-migrated] input[type="checkbox"]:not(table '+strip+')';
 assert.deepEqual(stitch.filter(d=>d.selector.startsWith(box)).map(d=>[d.selector.slice(box.length),d.value]),[['','var(--ui-stitch-strong)'],[':is(:checked,:indeterminate)','var(--ui-stitch-on-ink)']]);
 assert.ok(entries.some(d=>d.selector===box+':focus-visible'&&d.prop==='outline'&&d.value==='2px solid var(--ui-accent)'),'checkbox focus ring');
 assert.ok(read('ui-components.css').includes('table input[type="checkbox"]'+strip),'checkbox exclusion matches the row-selection rail list');
 // Sekme sayacı ve ipucu dokuma etikettir (koyu zemin + ters iplik).
 rule(':is(.ovHomePageTab small,','var(--ui-stitch-on-ink)');
 // Kaydırma çubuğu: olukta ince, yumuşak tutamak; fare yaklaşınca o eksende şişer ve verev dikişi
 // gösterir. Standart scrollbar-color/width genel kuralı bu çizimi Chromium'da kapatırdı.
 const tokens=read('ui-tokens.css');
 assert.match(tokens,/:root\{[\s\S]*?--ui-scrollbar-gutter:10px;--ui-scrollbar-reach-distance:28px;\n --ui-scrollbar-thumb:color-mix\(in srgb,var\(--ui-text-muted\) 45%,var\(--ui-canvas\)\);--ui-scrollbar-thumb-reach:color-mix\(in srgb,var\(--ui-text-muted\) 75%,var\(--ui-canvas\)\);--ui-scrollbar-stitch:var\(--ui-stitch-bias-quiet\);/);
 assert.match(tokens,/:root\[data-theme="dark"\]\{[\s\S]*?--ui-scrollbar-thumb:color-mix\(in srgb,var\(--ui-text-muted\) 30%,var\(--ui-surface\)\);--ui-scrollbar-thumb-reach:color-mix\(in srgb,var\(--ui-text-muted\) 55%,var\(--ui-surface\)\);/);
 // Kalınlık miras alınmayan kayıtlı özelliktir: miras alınsaydı her karede bütün alt ağaç yeniden stillenirdi.
 for(const axis of ['x','y'])assert.ok(tokens.includes('@property --ui-scrollbar-size-'+axis+'{syntax:"<length>";inherits:false;initial-value:4px}'),'registered non-inherited size '+axis);
 const thumb=entries.filter(d=>d.file==='ui-components.css'&&d.selector==='::-webkit-scrollbar-thumb');
 for(const [prop,value] of [['--ui-scrollbar-size-x','inherit'],['--ui-scrollbar-size-y','inherit'],['background-color','var(--ui-scrollbar-thumb)'],['background-clip','padding-box']])assert.ok(thumb.some(d=>d.prop===prop&&d.value===value),'thumb '+prop);
 assert.ok(!thumb.some(d=>d.prop==='background-image'),'resting thumb is plain; stitch shows only when reached');
 assert.equal(entries.filter(d=>scrollbarThumbInset(d)).length,2);
 for(const axis of ['x','y'])assert.ok(entries.some(d=>d.file==='ui-components.css'&&d.selector==='[data-bl-scroll-reach~="'+axis+'"]'&&d.prop==='--ui-scrollbar-size-'+axis&&d.value==='var(--ui-scrollbar-gutter)'));
 const reached='[data-bl-scroll-reach~="x"]::-webkit-scrollbar-thumb:horizontal,[data-bl-scroll-reach~="y"]::-webkit-scrollbar-thumb:vertical,::-webkit-scrollbar-thumb:hover';
 assert.ok(entries.some(d=>d.selector===reached&&d.prop==='background-image'&&d.value==='var(--ui-scrollbar-stitch)')&&entries.some(d=>d.selector===reached&&d.prop==='background-color'&&d.value==='var(--ui-scrollbar-thumb-reach)'));
 // Yaklaşmayı tek ortak hareket katmanı izler: kare başına tek ölçüm, yalnız nitelik yazar.
 const motion=read('motion-plus.js');
 assert.match(motion,/doc\.addEventListener\('pointermove',event=>\{if\(event\.pointerType!=='mouse'\)return;reachEvent=event;if\(!reachFrame\)reachFrame=root\.requestAnimationFrame\(scrollReach\);\},\{passive:true\}\)/);
 assert.equal((motion.match(/setAttribute\(REACH_ATTR/g)||[]).length,2);
 assert.doesNotMatch(motion.slice(motion.indexOf('function scrollReach('),motion.indexOf('function setEnabled(')),/\.style\b|classList|querySelector/);
 assert.deepEqual(entries.filter(d=>d.selector==='*'&&/^scrollbar-(?:color|width)$/.test(d.prop)).map(d=>d.file),[]);
});
// Tablolar (DESIGN_SYSTEM.md §10.2): her tablo yüzeyi dikişini tek ortak kuraldan alır. Çizgi başlık
// inset çizgidir (yükseklik/yapışkan ofset değişmez); seçim şeridinin 8px genişliği ve davranışı aynen kalır.
test('Tables take header line, separator, filter, rail, baste and status tag from one shared rule each',()=>{
 const tokens=read('ui-tokens.css'),css=read('ui-components.css'),ui=entries.filter(d=>d.file==='ui-components.css');
 const one=(selector,prop)=>{const found=ui.filter(d=>d.selector===selector&&d.prop===prop);assert.equal(found.length,1,selector+' '+prop);return found[0].value;};
 // Çizgi başlık: bantlar yüzey zemininde; dark blok başlık tokenlarını yeniden tanımlamaz.
 assert.match(tokens,/:root\{[\s\S]*?--ui-header-bg:var\(--ui-surface\);--ui-header-ink:var\(--ui-text\);--ui-group-header-bg:var\(--ui-surface\);--ui-group-header-ink:var\(--ui-text-muted\);/);
 assert.doesNotMatch(tokens.slice(tokens.indexOf(':root[data-theme="dark"]{')),/--ui-(?:group-)?header-(?:bg|ink):/);
 assert.equal(one('table thead th','box-shadow'),'inset 0 -2px 0 var(--ui-text)');
 assert.equal(one('table thead tr:is(.groupRow,.blDetailGroupRow) th','box-shadow'),'inset 0 -1px 0 var(--ui-group-divider)');
 assert.equal(one('thead tr.groupRow th','background'),'var(--ui-group-header-bg)');
 // Sütun ayracı: tutamağın ortasındaki koşu dikişi; başlık izleme katmanı kenarlık çizmez.
 assert.doesNotMatch(read('table-header-tracking.css'),/border/);
 const seam=':is(#cpTable,#ordersTable,#kolTable) thead tr.colRow th:not(:last-child,:has(+th.groupBoundary))>.colResizer:not(:hover)::after';
 assert.match(one(seam,'background'),/^var\(--ui-stitch-run-y\) /);
 assert.equal(one(':is(#cpTable,#ordersTable,#kolTable) thead tr.colRow th','border-inline-end'),'0');
 // Sütun filtresi: çerçevesiz, iplik rengi ▾; etkin filtre metin yüksekliğinde içi beyaz dikişli üçgen.
 assert.equal(ui.filter(d=>d.selector.includes('thFilterBtn')&&d.prop==='outline').length,0,'filter button has no stitched frame');
 assert.match(one('.thFilterBtn','color'),/^var\(--ui-thread-strong\)/);
 const active=':is(.thFilterBtn.filterActive,thead th.columnFilterActive .thFilterBtn)';
 assert.equal(one(active,'color'),'transparent');assert.match(one(active,'background'),/^var\(--ui-filter-mark-active\) .*var\(--ui-font-xs\) no-repeat$/);
 assert.equal((tokens.match(/--ui-filter-mark-active:url\("data:image\/svg\+xml,[^"]*fill='%23fff'[^"]*stroke-dasharray/g)||[]).length,2,'light and dark active filter mark');
 // Seçim şeridi: genişlik/isabet alanı ortak tokenla aynen; boşta koşu dikişi, dolguda ters iplik.
 const strip=':is(.rowChk,.shipCompareChk,.shipRowChk,[data-tr-check],[data-ship-chk-all],[data-fabric-pick],[data-bin-id],[data-cpa-queue-check],[data-dc-item],[data-dc-toggle-all],[data-ta-pick],[data-ta-all],[data-act="selectRow"],[data-act="selectAll"],[data-xim="include"],#kolSelAll,#shipChkAll,[id$="_selAll"])';
 const rail='html:root[data-ui-system="manifest"] body[data-ui-migrated] table input[type="checkbox"]'+strip;
 assert.match(one(rail,'background'),/^var\(--ui-stitch-run-y\) /);
 assert.match(one(rail+'::before','background'),/^var\(--ui-stitch-run-y-on-ink\) .* var\(--ui-accent\)$/);
 assert.match(css,/table input\[type="checkbox"\]:is\(\.rowChk,[^{]*\)\{appearance:none!important;[^}]*width:var\(--ui-row-select-width\)!important/);
 assert.match(tokens,/--ui-row-select-width:8px;/);
 // Teyel: kaydedilmemiş satır uzun kesik dikiş; seçili satırda dolgunun üstünde ters iplik.
 assert.equal(one('.lcRow.isDirty,table tbody tr.rowDirty>td:first-child','background-image'),'var(--ui-stitch-baste-y)');
 // Fiyat Masası hücresi: alan teyeli giriş kutusunun içinde; odakta ortak odak halkası kalır.
 assert.equal(one('.pdMatrix tbody td.pdCell.isUnsaved .pdCellInput:not(:focus)','outline'),'var(--ui-stitch-baste)');
 assert.doesNotMatch(css,/isUnsaved[^{]*\{[^}]*wavy/);
 const dirty='html:root[data-ui-system="manifest"] body[data-ui-migrated] table tr.rowDirty input[type="checkbox"]'+strip;
 assert.match(one(dirty+':checked::after','background'),/^var\(--ui-stitch-baste-y-on-ink\) /);
 // Durum = askı etiketi: ortak .badge kuralı; ton kuralları yalnız renk verir (dikişi sıfırlamaz).
 // Sivri uç kırpma değil, zemin rengini miras alan döndürülmüş karedir (satır başına maske çizdirmez);
 // tablo satırında koşu dikişi çizilmez (büyük tabloda kaydırma rasteri, L2 ölçümü).
 assert.equal(ui.filter(d=>d.selector==='.badge'&&d.prop==='clip-path').length,0,'badge tip must not clip');
 assert.equal(one('.badge::after','transform'),'translate(-50%,-50%) scaleX(.6) rotate(45deg)');
 assert.equal(one('.badge::after','background-color'),'inherit');
 assert.equal(ui.filter(d=>d.selector==='table tbody .badge'&&d.prop==='background-image').length,0,'table-row tags keep the shared running stitch');
 assert.equal(one('table tbody .badge::before','clip-path'),'none');
 assert.equal(one('.badge','background-image'),'var(--ui-stitch-run-tone),var(--ui-stitch-run-tone)');
 assert.deepEqual(ui.filter(d=>/(?:^|[\s,])\.b-(?:red|copper|orange|yellow|blue|teal|green|gray)\b/.test(d.selector)&&d.prop==='background').map(d=>d.selector),[]);
 // Koleksiyon durumu (kullanıcı rengi): kesik uç yalnız odak dışında; odak halkası kesilmez.
 assert.equal(one('#kolTable td.kolStatusTd select.kolStatusNoArrow','border'),'0');
 assert.match(one('#kolTable td.kolStatusTd select.kolStatusNoArrow:not(:focus)','clip-path'),/^polygon\(/);
 // Kesik uç yalnız küçük etiket öğesinde; satır/hücre bütününe uygulanmaz (büyük tablo boyama maliyeti).
 assert.deepEqual(ui.filter(d=>d.prop==='clip-path'&&/polygon/.test(d.value)&&!d.selector.includes('::')&&/\b(?:td|tr|th)(?:[.:\[][^\s>]*)?$/.test(d.selector)).map(d=>d.selector),[]);
});
test('only the shared, four-token grid range perimeter uses a new inset shadow',()=>{
 const ranges=entries.filter(d=>sharedGridRangePerimeter(d));
 assert.equal(ranges.length,1, 'Shared range border must be defined once in Manifest');
 const css=read('ui-components.css');
 for(const side of ['top','right','bottom','left']) {
   assert.match(css,new RegExp('td\\.blGridRange'+side[0].toUpperCase()+side.slice(1)+' \\{[\\s\\S]*?--ui-grid-range-'+side+':inset'));
   assert.match(read('ui-tokens.css'),new RegExp('--ui-grid-range-'+side+':inset 0 0 0 0 transparent'));
 }
});
test('Manifest fonts scale and only transform/opacity may animate',()=>{
 const failures=[];
 for(const d of entries){
  if(d.prop.startsWith('--'))continue;
  if(d.prop==='font-size'&&/^[\d.]+px/.test(d.value))failures.push(d);
  if(d.prop==='font'&&/(?:^|\s)[\d.]+px(?:\/|\s)/.test(d.value))failures.push(d);
  if(d.ancestors.some(s=>s.startsWith('@keyframes'))&&!['opacity','transform'].includes(d.prop))failures.push(d);
  if(/^transition(?:-property)?$/.test(d.prop)&&!/^none/.test(d.value)){
   // Native section disclosures need intrinsic block-size interpolation and
   // discrete content visibility. This exception belongs only to the shared
   // details pseudo-element, with canonical timing and motion guards.
   if(d.file==='ui-motion.css'&&d.selector===':root:not([data-bl-motion="off"]):not([data-bl-motion-visibility="hidden"]) details:not([data-bl-disclosure="overlay"])::details-content'&&
     d.value==='block-size var(--ui-motion-disclosure) var(--ui-ease),content-visibility var(--ui-motion-disclosure) allow-discrete')continue;
   // Kaydırma tutamağının kalınlığı: yalnız kapsayıcıdaki kayıtlı, miras alınmayan iki özellik.
   if(d.file==='ui-motion.css'&&d.selector===':where(:root:not([data-bl-motion="off"]):not([data-bl-motion-visibility="hidden"])) :where([data-bl-scroll-reach])'&&
     d.value==='--ui-scrollbar-size-x var(--ui-motion-enter) var(--ui-ease),--ui-scrollbar-size-y var(--ui-motion-enter) var(--ui-ease)')continue;
   for(const part of d.value.split(','))if(!/^(transform|opacity)\b/.test(part.trim())&&!(d.file==='ui-motion.css'&&((d.selector==='.blWorkspaceBlur'&&part.trim().startsWith('backdrop-filter var(--ui-motion-overlay)'))||(d.selector===':root:not([data-bl-motion="off"]) .rail'&&part.trim().startsWith('width var(--ui-motion-overlay)')))))failures.push(d);
  }
 }
 assert.deepEqual(failures,[]);
 for(const file of ['ui-components.css','ui-startup.css','giris.css'])assert.match(read(file),/prefers-reduced-motion:reduce/);
 for(const file of ['overview-global-flow.js','overview-global-flow-earth.js'])assert.match(read(file),/function (?:wantsAnimation|animationWanted)\(\)\{return document.documentElement.dataset.uiSystem!=='manifest'/);
});
// Ürün sahibi kararı: modül kapsayıcıları, KPI kartları, durum kutuları ve menü
// öğeleri ortak 1px --ui-group-divider sınırı taşır; yalnız ortak çerçeve kuralından.
// Boş durum yamadır (DESIGN_SYSTEM.md §10.2): çerçeve listesinden çıkar, tek ortak kuralda
// yumuşak zemin + iç dikiş (dikiş tek sınır → güçlü iplik) taşır.
test('Module containers, KPI cards, empty states and menu items carry the shared frame',()=>{
 const css=read('ui-components.css');
 const frame=css.slice(css.indexOf(':is(.panel,.cardBox,.modalCard,'),css.indexOf('border:1px solid var(--ui-group-divider) !important;',css.indexOf(':is(.panel,.cardBox,.modalCard,')));
 for(const cls of ['.mfpCard','.mfpTile','.psaCard','.psaKpi','.pricingMetric','.ocWorkspace','.dmPanel','.autoWorkspace','.lcwaiChatMain','.lcTable','.uiState:not(.uiState--empty)','.kpiGroup','.gfKpi'])assert.ok(frame.includes(cls),cls);
 assert.ok(!/\.uiState[,)]/.test(frame),'empty states are a patch, not a framed box');
 const patch=entries.filter(d=>d.file==='ui-components.css'&&/uiState--empty/.test(d.selector.replace(/:not\(\.uiState--empty\)/g,''))&&/^(?:background|outline|border)$/.test(d.prop));
 assert.deepEqual(patch.map(d=>[d.selector,d.prop,d.value]),[['.uiState--empty','background','var(--ui-surface-soft)'],['.uiState--empty','outline','var(--ui-stitch-strong)']]);
 assert.match(css,/:is\(\.toolbarMoreMenu,\.railAppearanceMenu,#corporateConnections\) :is\([^)]*\) \{border:1px solid var\(--ui-group-divider\) !important;box-shadow:none !important/);
});
// Pencere ve yüzeyler (DESIGN_SYSTEM.md §10.2): her dikiş türü tek ortak kuraldan gelir; desenler
// ui-tokens.css'tedir. Askı etiketi, dokuma etiket, çift iğne, overlok, jakar ve örülen sıra.
test('Window and surface stitches come from one shared rule each',()=>{
 const css=read('ui-components.css'),tokens=read('ui-tokens.css');
 const one=(selector,prop,value)=>{const found=entries.filter(d=>d.file==='ui-components.css'&&d.selector===selector&&d.prop===prop);assert.equal(found.length,1,selector+' '+prop);assert.equal(found[0].value,value,selector+' '+prop);};
 // Askı etiketi: kesik sol köşe, koşu dikişi, gölgesiz delik ve iplik; kapatma dikişli kare.
 one('.uiFeedback.uiFeedbackSurface','clip-path','polygon(14px 0,100% 0,100% 100%,14px 100%,0 calc(100% - 14px),0 14px)');
 one('.uiFeedback.uiFeedbackSurface','border','0');
 one('.uiFeedback.uiFeedbackSurface::before','background-image','var(--ui-tag-eyelet)');
 one('.uiFeedbackClose:not(:focus-visible)','outline','var(--ui-stitch-strong)');
 assert.ok(entries.some(d=>d.selector==='.uiFeedbackClose:focus-visible'),'close keeps its focus state');
 assert.match(tokens,/--ui-tag-eyelet:radial-gradient\(circle,var\(--ui-canvas\)[^;]*var\(--ui-field-border\)[^;]*\);/);
 // Dokuma etiket: bildirim türü koyu zemin + ters iplik; ton yalnız başarı/uyarı/hatada zemine geçer.
 one('.uiFeedbackKind','outline','var(--ui-stitch-on-ink)');
 one(':is(.uiFeedback--success,.uiFeedback--warning,.uiFeedback--error) .uiFeedbackKind','background','var(--ui-feedback-tone)');
 // Çift iğne yalnız KPI şeridi ve ana sayfa içerik bloklarındadır.
 const hem=':is(.bpaHero,.lflKpiGrid,.ovHome>[data-overview-widget])::after';
 one(hem,'border-top','var(--ui-stitch)');one(hem,'border-bottom','var(--ui-stitch)');
 // Overlok yalnız sağdan açılan çekmecelerin serbest kenarındadır.
 one(':is(.blDetailDrawerPanel,.bpaDrawer,.blvFilterDrawer)::before','background','var(--ui-stitch-bias) 0 0/9px 100% no-repeat border-box,var(--ui-group-divider) content-box');
 // Jakar bordürü: rayın ayağında iki maskeli baklava; desen yalnız token.
 one('.railFoot::before,.railFoot::after','mask','var(--ui-jacquard-baklava) center top/16px 22px repeat-x');
 one('.railFoot::after','mask-image','var(--ui-jacquard-baklava-thread)');
 for(const name of ['baklava','yildiz','zikzak'])for(const suffix of ['','-thread'])assert.match(tokens,new RegExp('--ui-jacquard-'+name+suffix+':url\\("data:image/svg\\+xml,'));
 // Örülen sıra yalnız belirsiz beklemede hareket eder; belirli ilerleme (aria-valuenow) düz kalır.
 one('.plmOpsBar[aria-valuetext]','mask','var(--ui-knit-mask) left center/8px 10px repeat-x');
 const knit=entries.filter(d=>d.prop==='animation'&&/blKnitRow/.test(d.value));
 assert.equal(knit.length,1);
 assert.ok(knit[0].ancestors.includes('@media (prefers-reduced-motion:no-preference)'));
 for(const guard of [':not([data-bl-motion="off"])',':not([data-bl-motion-visibility="hidden"])',':not([data-bl-render="software"])'])assert.ok(knit[0].ancestors.at(-1).split(',').every(s=>s.includes(guard)),guard);
 assert.doesNotMatch(css,/\.plmOpsBar\[aria-valuenow\]/);
});
// Hover ipuçları iki türdür ve her tür görünümünü tek ortak kuraldan alır. Metin ipuçları
// (araç ipucu, yenileme ayrıntısı, hücre önizleme, salt okunur notu) dokuma etikettir:
// --ui-text zemin, açık yazı, ters iplik iç dikişi (DESIGN_SYSTEM.md §10.2). Grafik ipuçları
// seri/durum tonlu veri taşır; yüzey rengini korur ve 1px sınır + overlay gölgesi alır
// (sınırsız beyaz ipucu tablo zemininde kayboluyordu).
test('Every hover tooltip takes its frame from one shared rule per kind',()=>{
 const css=read('ui-components.css');
 const woven=css.match(/:is\((\.blTip,[^)]*)\),\s*html\[data-ui-system="manifest"\] #view-koleksiyon\.kolSpreadsheetWorkspace #kolTable td\.kolSpreadsheetReadonly:hover::after \{background:var\(--ui-text\) !important;color:var\(--ui-surface\) !important;outline:var\(--ui-stitch-on-ink\) !important;outline-offset:-3px !important;box-shadow:var\(--ui-shadow-overlay\) !important;\}/);
 assert.ok(woven,'shared woven tooltip rule');
 const chart=css.match(/:is\((\.bpaTip,[^)]*)\) \{border:1px solid var\(--ui-group-divider\) !important;box-shadow:var\(--ui-shadow-overlay\) !important;\}/);
 assert.ok(chart,'shared chart tooltip frame rule');
 const wovenList=woven[1].split(','),chartList=chart[1].split(',');
 for(const cls of ['.blTip','.topRefreshDetail','.kolTextPreviewPopup'])assert.ok(wovenList.includes(cls),cls);
 for(const cls of ['.bpaTip','.ovBdTip','.ovCollectionMonthTip','.globalFlowTooltip','.backlogChartTooltip'])assert.ok(chartList.includes(cls),cls);
 // Hiçbir ipucu kuralı ortak sınırı/gölgeyi/dikişi geri almaz veya ayrıca tanımlamaz;
 // dokuma ipuçları zemin ve yazı rengini de yalnız ortak kuraldan alır.
 const shared=d=>d.selector.startsWith(':is(.blTip,')||d.selector.startsWith(':is(.bpaTip,');
 const wovenNames=wovenList.map(c=>c.slice(1)).concat(['kolSpreadsheetReadonly:hover::after']);
 const tipNames=wovenNames.concat(chartList.map(c=>c.slice(1)));
 const targets=(d,names)=>d.selector.split(',').map(s=>s.trim().split(/[\s>+~]+/).pop()).some(tail=>names.some(n=>tail.endsWith('.'+n)||tail.includes('.'+n+':')||tail.includes('.'+n+'.')));
 const own=entries.filter(d=>d.file==='ui-components.css'&&!shared(d)&&(
  /^(border|box-shadow|outline)$/.test(d.prop)&&tipNames.some(n=>d.selector.includes(n))||
  /^(background|background-color|color)$/.test(d.prop)&&targets(d,wovenNames)));
 assert.deepEqual(own.map(d=>`${d.selector} ${d.prop}`),[]);
});
test('Main column separators cover both header tiers; classic frames do not add a body grid',()=>{
 const ids=['#cpTable','#ordersTable','#kolTable'];
 const rules=entries.filter(d=>d.prop==='border-inline-start'&&ids.some(id=>d.selector===groupSeparator(id)));
 assert.equal(rules.length,3);
 for(const [i,id] of ids.entries()){
  assert.equal(rules[i].selector,groupSeparator(id));
  assert.equal(rules[i].value,'1px solid var(--ui-group-divider)');
  assert.doesNotMatch(rules[i].selector,/tbody|td\b/);
 }
 const additional=entries.filter(d=>d.prop.startsWith('border')&&d.value==='1px solid var(--ui-group-divider)'&&!rules.includes(d));
 assert.ok(additional.length>0,'Restored surfaces must be bordered');
 assert.ok(additional.every(d=>classicBorder(d)||sharedRowSelectionBorder(d)||sharedNotificationBorder(d)||cellCardBorder(d)),'Only approved shared surfaces may add another group divider');
});
test('Shared button contract covers interaction states and restricts explicit variants',()=>{
 const source=read('ui-components.css');
 for(const state of [':hover',':focus-visible',':active',':disabled','[aria-pressed="true"]','[aria-busy="true"]','[aria-invalid="true"]','[data-state="loading"]','[data-state="error"]','.ovPremiumEmpty'])assert.ok(source.includes(state),state);
 const variants=new Set(['primary','quiet']);
 for(const file of fs.readdirSync(PUBLIC).filter(f=>/\.(?:js|html|css)$/.test(f)))for(const m of read(file).matchAll(/data-ui-variant=["']([^"']+)["']/g))assert.ok(variants.has(m[1]),`${file}: ${m[1]}`);
 assert.match(source,/\[data-ui-variant="primary"\]/);
 assert.match(source,/\[data-ui-variant="quiet"\]/);
});
test('Notes dialog keeps canonical behavior hooks, labelled field and keyboard focus containment',()=>{
 const s=read('app-main.js'),body=s.slice(s.indexOf('function openNotesEditor('),s.indexOf('// Explicit note saves'));
 for(const hook of ['_notesEditorModal','_notesEditorTitle','noteEditorArea','notesEditorClose','notesEditorCancel','notesEditorSave'])assert.ok(body.includes(hook));
 assert.match(body,/data-ui-variant="primary"/);assert.match(body,/aria-labelledby="_notesEditorTitle"/);
 assert.match(body,/e\.key==='Tab'/);assert.match(body,/e\.shiftKey&&document\.activeElement===first/);assert.match(body,/!e\.shiftKey&&document\.activeElement===last/);
 assert.match(body,/saveNotesEditorTargets\(targets,next,Boolean\(options\.ownNotes\),rich\)/);
});
test('Unauthenticated asset serving is a fixed UI-only list before auth gates',()=>{
 const server=fs.readFileSync(path.join(__dirname,'..','server','server.js'),'utf8');
 const start=server.indexOf('// Fixed UI-only allowlist.'),end=server.indexOf('// Kullanıcı seçimi ekranı',start),block=server.slice(start,end);
 assert.ok(start>0&&start<server.indexOf('app.use(auth.requireAuth)'));
 assert.match(block,/\['giris\.css', 'ui-tokens\.css', 'ui-components\.css', 'ui-appearance\.js', 'motion-plus-theme\.js', 'motion-plus\.js'\]/);
 assert.doesNotMatch(block,/express\.static|req\.path|\*|\.json|\.xlsx/);
 assert.match(block,/IBMPlexSans\.woff2/);
 // Giriş ekranı gövde + başlık ailesini çizer; tablo başlığı ve mono aileleri oturum ister.
 assert.match(block,/\['sofia-sans-latin\.woff2', 'sofia-sans-latin-ext\.woff2', 'sofia-sans-extra-condensed-latin\.woff2', 'sofia-sans-extra-condensed-latin-ext\.woff2', 'IBMPlexSans\.woff2', 'IBMPlexMono\.woff2'\]/);
 assert.doesNotMatch(block,/semi-condensed|martian-mono|barlow/);
 // Giriş ekranının önceden yüklediği her font oturumsuz listede olmalı (yoksa ön yükleme 401 alır).
 const preloads=[...read('select-user.html').matchAll(/<link rel="preload" href="\/vendor\/fonts\/([\w.-]+\.woff2)" as="font" type="font\/woff2" crossorigin>/g)].map(m=>m[1]);
 assert.equal(preloads.length,4);
 for(const file of preloads)assert.ok(block.includes(`'${file}'`),file);
});
test('Migrated Plan and Execute module styles contain only layout and data geometry',()=>{
 const modules=['backlog-date-range.css','backlog-overview.css','backlog-plan-actual.css','backlog-delivery-analysis.css','backlog-presentation.css','detail-drawer.css','cp-overview-assistant.css'];
 const failures=[];
 for(const file of modules)for(const d of declarations(read(file))){
  if(/^(?:color|accent-color|background(?:-.*)?|border(?!-collapse|-spacing)(?:-.*)?|box-shadow|text-shadow|font(?:-.*)?|letter-spacing|line-height|text-transform|fill|stroke(?:-.*)?|outline(?:-.*)?|animation(?:-.*)?|transition(?:-.*)?|filter|backdrop-filter|z-index)$/.test(d.prop))failures.push({file,...d});
  if(/var\(--(?:acc|card|ink|line|muted|fs-|sans|head|mono|r-)/.test(d.value))failures.push({file,...d});
 }
 assert.deepEqual(failures,[]);
 for(const file of ['backlog-plan-actual.js','backlog-radar-layout.js'])assert.doesNotMatch(read(file),/<circle\b|stroke-dasharray=/);
 // User-requested exception: only the Overview loaded-share chart is circular.
 const overview=read('backlog-overview.js'),start=overview.indexOf('function ring(value){'),end=overview.indexOf('\nfunction hero(',start);
 assert.ok(start>=0&&end>start);
 assert.equal((overview.slice(start,end).match(/<circle\b/g)||[]).length,2);
 assert.doesNotMatch(overview.slice(0,start)+overview.slice(end),/<circle\b|stroke-dasharray=/);
 assert.match(read('backlog-chart.js'),/<rect x="'\+\(x-2\.6\)/);
 assert.match(read('backlog-chart.js'),/c:symbol val="circle"/,'native Excel chart geometry remains an export-only exception');
});

test('Commercial module CSS owns layout only; charts use square marks',()=>{
 const modules=['collection-spreadsheet.css','collection-analytics.css','pricing-desk.css','pricing-workspace.css','price-supplier-analysis.css','manufacturers.css','license-cards.css','lfl.css','open-costing.css'];
 const failures=[];
 for(const file of modules)for(const d of declarations(read(file))){
  if(/^(?:color|accent-color|background(?:-.*)?|border(?!-collapse|-spacing)(?:-.*)?|box-shadow|text-shadow|font(?:-.*)?|letter-spacing|line-height|text-transform|fill|stroke(?:-.*)?|outline(?:-.*)?|animation(?:-.*)?|transition(?:-.*)?|filter|backdrop-filter|(?:-webkit-)?mask(?:-.*)?|z-index)$/.test(d.prop))failures.push({file,...d});
  if(/var\(--(?:acc|card|ink|line|muted|fs-|sans|head|mono|r-)/.test(d.value))failures.push({file,...d});
 }
 assert.deepEqual(failures,[]);
 for(const name of ['pricing-desk.js','price-supplier-analysis.js'])assert.doesNotMatch(read(name),/<circle\b|stroke-dasharray=/);
});

test('Operations module CSS owns layout only; loading avoids decorative canvas',()=>{
 const modules=['automations-fields.css','data-maintenance.css','user-management.css','lcwai-assistant.css','plm-sync-guide.css','buyerlog-guide.css','data-management.css','release-notes.css'];
 const failures=[];
 for(const file of modules)for(const d of declarations(read(file))){
  if(/^(?:color|accent-color|background(?:-.*)?|border(?!-collapse|-spacing)(?:-.*)?|box-shadow|text-shadow|font(?:-.*)?|letter-spacing|line-height|text-transform|fill|stroke(?:-.*)?|outline(?:-.*)?|animation(?:-.*)?|transition(?:-.*)?|filter|backdrop-filter|(?:-webkit-)?mask(?:-.*)?|z-index)$/.test(d.prop))failures.push({file,...d});
  if(/var\(--(?:acc|card|ink|line|muted|fs-|sans|head|mono|r-)/.test(d.value))failures.push({file,...d});
 }
 assert.deepEqual(failures,[]);
 assert.match(read('index.html'),/<script[^>]*thinking-orb-breathing\.js/);
 assert.match(read('index.html'),/<script[^>]*thinking-orb-working\.js/);
 for(const file of ['automations.js','lcwai-assistant.js','user-management.js','plm-sync-guide.js'])assert.match(read(file),/BLLayerSystem\?\.openDialog/);
 assert.match(read('lcwai-chat.js'),/lcwaiMsg is-user[^]*?lcwaiMsgWho/);
});

test('Remaining module CSS owns layout only; nested output forms use the shared dialog stack',()=>{
 const modules=['command-palette.css','dual-week-datepicker.css','excel-import.css','excel-templates.css','overview-global-flow.css','overview-home.css','table-search-help.css'];
 const failures=[];
 for(const file of modules)for(const d of declarations(read(file))){
  if(/^(?:color|accent-color|background(?:-.*)?|border(?!-collapse|-spacing)(?:-.*)?|box-shadow|text-shadow|font(?:-.*)?|letter-spacing|line-height|text-transform|fill|stroke(?:-.*)?|outline(?:-.*)?|animation(?:-.*)?|transition(?:-.*)?|filter|backdrop-filter|(?:-webkit-)?mask(?:-.*)?|z-index)$/.test(d.prop))failures.push({file,...d});
  if(/var\(--(?:acc|card|ink|line|muted|fs-|sans|head|mono|r-)/.test(d.value))failures.push({file,...d});
 }
 assert.deepEqual(failures,[]);
 assert.match(read('index.html'),/<body[^>]*data-ui-migrated="manifest"/);
 for(const file of ['excel-templates.js','overview-home.js'])assert.match(read(file),/BLLayerSystem\?\.openDialog/);
 const editor=read('lcwai-output-editor.js');
 assert.match(editor,/host\.setAttribute\('role','dialog'\)/);
 assert.match(editor,/BLLayerSystem\?\.openDialog\(host,\{onClose:closeDialog\}\)/);
 assert.match(editor,/function closeDialog\(\)[^\n]*BLLayerSystem\?\.closeDialog\(el\)/);
 assert.match(editor,/host\.setAttribute\('aria-label',title\)/);
 assert.doesNotMatch(editor,/dialog\.releaseKeyboard/);
});

test('every module and shell layout file is free of private appearance definitions',()=>{
 const owners=new Set(['ui-tokens.css','ui-components.css','ui-startup.css','giris.css','ui-motion.css','thinking-orbs.css']);const failures=[];
 for(const file of OWNERS.filter(f=>!owners.has(f)))for(const d of declarations(read(file))){
  if(d.prop.startsWith('--')&&/var\(--ui-(?:text|accent|danger|surface|warning|success|chart|font-(?:body|mono|heading))/.test(d.value))failures.push({file,...d});
  if(/^(?:color|accent-color|color-scheme|background(?:-.*)?|border(?!-collapse|-spacing)(?:-.*)?|box-shadow|text-shadow|font(?:-.*)?|letter-spacing|line-height|text-transform|fill|stroke(?:-.*)?|outline(?:-.*)?|animation(?:-.*)?|transition(?:-.*)?|filter|(?:-webkit-)?backdrop-filter|z-index)$/.test(d.prop))failures.push({file,...d});
 }
 assert.deepEqual(failures,[]);
});

test('Motion+ CSS owner is limited to transform/opacity and short canonical timing',()=>{
 const source=read('ui-motion.css');
 const nativeSelector=':root:not([data-bl-motion="off"]):not([data-bl-motion-visibility="hidden"]) details';
 const nativeValues={'interpolate-size':['allow-keywords'],'block-size':['0','auto'],'overflow':['clip']};
 const failures=declarations(source).filter(d=>!['animation','transition','opacity','transform'].includes(d.prop)&&
   !(d.selector.startsWith(nativeSelector)&&d.selector.endsWith('::details-content')&&nativeValues[d.prop]?.includes(d.value)));
 assert.deepEqual(failures,[]);
 assert.match(source,/prefers-reduced-motion:reduce/);
 assert.match(source,/var\(--ui-motion-page\)/);
 assert.match(source,/var\(--ui-motion-overlay\)/);
 assert.doesNotMatch(source,/infinite|#[0-9a-f]{3,8}\b|rgba?\(/i);
});

test('Earth markers share square geometry, local scaled fonts and static route emphasis',()=>{
 const earth=read('overview-global-flow-earth.js');
 assert.doesNotMatch(earth,/ctx\.arc\(|createRadialGradient|PointPrimitiveCollection/);
 assert.match(earth,/getPropertyValue\('--ui-font-add'\)/);
 assert.match(earth,/getPropertyValue\('--ui-font-mono'\)/);
 assert.doesNotMatch(earth,/font:'[^']*\d+px/);
 assert.match(earth,/Rota yönü sabit işaretlerle gösterilir/);
});
