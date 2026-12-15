(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.BLTableExport=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';

  /* ===================================================================
     TABLO DIŞA AKTARIM SERIALIZER'I

     Bulunan kusur: Koleksiyon'dan kopyalanan bir model Excel'de ÜÇ satıra
     yayılıyor ve komşu sütunlar dikey olarak birleşiyordu (5:7, 8:10, 11:13).

     Sebep, "üç satırlı bir tablo" üretilmesi DEĞİLDİ — üretilen tablo hep tek
     satırlıydı. Sebep, tek bir HÜCRENİN içinde satır sonu bulunmasıydı:

       · Koleksiyon'un serbest metin sütunları <textarea>'dır; içine üç satırlı
         bir not yapıştırılabilir.
       · Kopyalama bu değeri DOM'dan (textarea.value) okuyup olduğu gibi
         panoya yazıyordu.
       · TSV tarafında ham \n Excel için YENİ SATIR demektir.
       · HTML tarafında Excel, mso-data-placement:same-cell yoksa hücre içi
         satır sonunu satıra böler ve diğer sütunları o satırlar boyunca
         DİKEY BİRLEŞTİRİR. Kullanıcının gördüğü 5:7 tam olarak budur.

     Yani üç satır ve merge, tek bir normalize edilmemiş hücrenin sonucudur.

     Bu modül o normalizasyonun tek yeridir. Kural:

         1 kayıt = 1 dışa aktarım satırı = 1 Excel satırı

     Ekrandaki görsel satır yüksekliği, DOM'da kaç düğüm kullanıldığı ya da
     hücrenin bileşik çizilip çizilmediği bu kuralı DEĞİŞTİREMEZ. UI satırı
     hiçbir zaman doğrudan dışa aktarım satırı olarak kullanılmaz.
     =================================================================== */

  /* Excel'e giden hücrede satır sonu olamaz. Sekme de olamaz: TSV'de yeni
     SÜTUN demektir. Dikey sekme ve form feed'i de alıyoruz; Excel bunları da
     satır ayırıcı sayabiliyor. */
  const CELL_BREAK=/[\r\n\u000B\u000C\u0085\u2028\u2029\t]+/g;

  /* Excel'e "bu hücre içi satır sonu YENİ SATIR değildir" diyen tek şey budur.
     Her <td>'ye konur; tek bir eksik hücre bütün bloğu bölmeye yeter. */
  const SAME_CELL='mso-data-placement:same-cell;';

  function scalarText(value){
    if(value==null)return '';
    if(typeof value==='number'&&!Number.isFinite(value))return '';
    if(typeof value==='object')return '';
    const text=String(value);
    return /^(undefined|NaN|\[object Object\])$/.test(text.trim())?'':text;
  }

  function normalizeCell(value){
    return scalarText(value).replace(CELL_BREAK,' ').replace(/ {2,}/g,' ').trim();
  }

  /* TSV hücresi. Normalize edilmiş metinde ayırıcı kalmaz; yine de tırnak
     kaçışı yapılır ki metnin kendisindeki " Excel'i şaşırtmasın. */
  function tsvCell(value){
    const text=normalizeCell(value);
    return text.indexOf('"')>=0?'"'+text.replace(/"/g,'""')+'"':text;
  }

  function escapeHtml(value){
    return String(value==null?'':value).replace(/[&<>"']/g,ch=>
      ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  }

  /* ===================================================================
     TİPLİ HÜCRE: kopyalama ve Excel dosyası için TEK değer sözleşmesi

     Ekran metni ("$ 3,28", "+5,3%") Excel'e metin olarak gidince para/yüzde
     yeniden elle düzeltilmek zorunda kalınıyordu. Tipli hücre değeri ve
     biçimi ayrı taşır:
       {v: sayı|Date|metin|null, z: Excel sayı biçimi, f: formül (yalnız
        .xlsx), tone: 'good'|'bad'|'muted', text: ekrandaki metin}
     v=null boş hücredir; "değer yok" asla 0 yazılmaz.

     Formül yalnız .xlsx'e yazılır: panoya giden A1 formülü yapıştırılan
     konuma göre kaymaz ve Excel arayüz diline göre (TOPLA/SUM) çözülür.
     =================================================================== */
  /* Tarih biçimi ve takvim günü → Excel seri numarası tek yerden (excel-date-utils):
     her Excel/pano tarihi GG/AA/YY (ürün kuralı 2026-12-15). */
  function excelDates(){
    const api=typeof globalThis!=='undefined'&&globalThis.BLExcelDates||null;
    if(api)return api;
    if(typeof require==='function'){try{return require('./excel-date-utils.js');}catch(_){}}
    return null;
  }
  const DATES=excelDates();
  const DATE_FORMAT=DATES&&DATES.DATE_FORMAT||'dd"/"mm"/"yy';
  const FORMATS=Object.freeze({
    // Para ve % Buyer Log ekranındaki gibi ("$ 3,28", "+5,30%"): ürün sahibi kararı 2026-12-15 (LFL Excel eşliği).
    usd:'"$ "#,##0.00',try:'"₺ "#,##0.00',integer:'#,##0',decimal:'#,##0.00',
    rate:'0.000',rateSigned:'+0.000;-0.000;0.000',percent:'0.00%',percentSigned:'+0.00%;-0.00%;0.00%',
    date:DATE_FORMAT,text:'@',
  });
  function currencyFormat(currency){return String(currency||'').toUpperCase()==='TRY'?FORMATS.try:FORMATS.usd;}
  /* Tek aydınlık dışa aktarım paleti: kopyalama, CP/Orders ve analiz
     dışa aktarımları aynı başlık/kenarlık/anlam renklerini kullanır. */
  const PALETTE=Object.freeze({
    headerBg:'#F2F4F7',headerFg:'#54595F',bodyFg:'#101828',border:'#D0D5DD',copyBorder:'#B4B8BD',
    good:Object.freeze({bg:'#E3F2E9',fg:'#1F7A4D'}),bad:Object.freeze({bg:'#FBEAEA',fg:'#B23B3A'}),muted:Object.freeze({bg:'',fg:'#667085'}),
  });
  function isTypedCell(value){return Boolean(value)&&typeof value==='object'&&!(value instanceof Date)&&Object.prototype.hasOwnProperty.call(value,'v');}
  function typedCell(value){
    if(!isTypedCell(value))return null;
    const v=value.v;
    const clean=(typeof v==='number'&&!Number.isFinite(v))||v===undefined||(v instanceof Date&&isNaN(v))?null:v;
    return {...value,v:clean};
  }
  /* Excel biçim kodunu (ör. "$ "#,##0.00) style içindeki mso-number-format dizgisine çevirir
     (toHTML ve toSafeHTML ortak). Tırnaklar Microsoft'un HTML biçim referansındaki gibi CSS
     kaçışıyla (\0022) yazılır; kaçıştan hemen sonra onaltılık rakam ya da boşluk gelmemelidir.
     Bölümlü biçimin (+0.00%;-0.00%) yalnız ilk bölümü, başındaki + olmadan kullanılır: CSS
     değerinde ';' güvenli değildir. */
  function msoNumberFormat(z){
    const first=String(z||'').split(';')[0].replace(/^\+/,'');
    if(first==='@')return '\\@';
    return first.replace(/\\/g,'\\\\').replace(/"/g,'\\0022').replace(/'/g,'\\0027').replace(/[<>&]/g,'');
  }
  /* Panodaki sayı metni: gruplama yok, tam hassasiyet. Excel HTML'i yerel
     ayarla çözer; Buyer Log'un Excel'i TR olduğu için varsayılan ondalık ','.
     x:num özniteliği ayrıca yerelden bağımsız değeri taşır. */
  function plainNumberText(value,decimal){
    let text=String(Number(value.toPrecision(15)));
    if(/e/i.test(text))text=value.toFixed(10).replace(/0+$/,'').replace(/\.$/,'');
    return decimal&&decimal!=='.'?text.replace('.',decimal):text;
  }
  function pad2(n){return String(n).padStart(2,'0');}
  /* Pano tarih metni GG/AA/YY (ürün kuralı 2026-12-15): düz metin (TSV) ve HTML
     hücre metni aynı; ekrandaki GG.AA.YY yalnız ekranda kalır. Excel değeri x:num
     seri numarasından (yerelden bağımsız) alır ve mso-number-format ile her yerel
     ayarda GG/AA/YY gösterir. Yalnız düz metni okuyan uygulama (ör. ABD ayarlı
     elektronik tablo) "05/12/26"yı ay-önce okuyabilir; bu ürün sahibinin bilinçli
     kararıdır. Buyer Log'un kendi yapıştırması gün-önce okur. */
  function dateText(d){return `${pad2(d.getDate())}/${pad2(d.getMonth()+1)}/${String(d.getFullYear()).slice(-2)}`;}
  // Tarih değeri ya da ekrandaki sayısal gün-ay-yıl metni → GG/AA/YY; tarih değilse aynen.
  function clipboardDateText(value){
    if(value instanceof Date)return isNaN(value)?'':dateText(value);
    const text=dateInfo(value).text;
    return text==null?value:text;
  }
  const MSO_DATE_FORMAT=msoNumberFormat(DATE_FORMAT);
  const MSO_DATE_STYLE=`mso-number-format:'${MSO_DATE_FORMAT}';`;
  function parseDisplayDate(value){
    if(value instanceof Date)return isNaN(value)?null:value;
    // Yalnız saatsiz sayısal gün-ay-yıl; gün-önce kural ve yıl eşlemesi BLExcelDates'te.
    const text=String(value==null?'':value).trim();
    if(/[T\s]/.test(text)||!DATES||typeof DATES.numericDayFirst!=='function')return null;
    const parts=DATES.numericDayFirst(text).parts;
    return parts?new Date(parts.year,parts.month-1,parts.day):null;
  }
  /* Aynı tarih metni büyük kopyada çok kez tekrarlar: metin → {serial, text}
     (Excel seri numarası + GG/AA/YY pano metni; tarih değilse null) tek bir
     sınırlı önbellekte tutulur; düz metin ve HTML aynı ayrıştırmayı paylaşır
     (saf, deterministik; dolunca boşaltılır). */
  const DATE_CACHE=new Map();
  function dateInfo(value){
    if(value instanceof Date){
      if(isNaN(value))return {serial:null,text:''};
      const n=DATES&&typeof DATES.excelSerial==='function'?DATES.excelSerial(value):null;
      return {serial:Number.isFinite(n)?n:null,text:dateText(value)};
    }
    const key=String(value==null?'':value);
    let info=DATE_CACHE.get(key);
    if(info)return info;
    const d=parseDisplayDate(key);
    const n=d&&DATES&&typeof DATES.excelSerial==='function'?DATES.excelSerial(d):null;
    info={serial:Number.isFinite(n)?n:null,text:d?dateText(d):null};
    if(DATE_CACHE.size>=2048)DATE_CACHE.clear();
    DATE_CACHE.set(key,info);
    return info;
  }
  function dateSerial(value){return dateInfo(value).serial;}
  function dateTd(style,value,html){
    const serial=dateSerial(value);
    return `<td${serial!=null?` x:num="${serial}"`:''} style="${style}${MSO_DATE_STYLE}">${html}</td>`;
  }

  /* Kayıtlardan düz bir matris üretir. Tek garanti burada verilir ve
     ihlal edilirse SESSİZCE geçilmez: bir modelin iki kez ya da hiç
     yazılmaması, Excel'de fark edilmesi en zor hatalardandır.
     İsteğe bağlı cellValue tipli hücre (bkz. typedCell), footer ise toplam
     satırının tipli hücreleridir. */
  function buildMatrix(options){
    const records=Array.isArray(options&&options.records)?options.records:[];
    const columns=Array.isArray(options&&options.columns)?options.columns:[];
    const cellText=typeof options.cellText==='function'?options.cellText:(col,row)=>row&&row[col&&col.k];
    const cellValue=typeof options.cellValue==='function'?options.cellValue:null;
    const columnLabel=typeof options.columnLabel==='function'
      ? options.columnLabel : col=>(col&&(col.label||col.k))||'';

    const headers=columns.map(col=>normalizeCell(columnLabel(col)));
    const rawRows=records.map((record,rowIndex)=>
      columns.map(col=>cellText(col,record,rowIndex)));
    const rows=rawRows.map(row=>row.map(normalizeCell));
    const values=cellValue?records.map((record,rowIndex)=>columns.map(col=>typedCell(cellValue(col,record,rowIndex)))):null;
    const footer=Array.isArray(options.footer)&&options.footer.length?columns.map((_,index)=>typedCell(options.footer[index])||{v:null,text:''}):null;

    if(rows.length!==records.length){
      throw new Error(`Dışa aktarım satır sayısı kayıt sayısıyla eşleşmiyor: ${rows.length} ≠ ${records.length}`);
    }
    return {headers,rows,rawRows,values,footer,recordCount:records.length,columnCount:columns.length};
  }
  function footerText(cell){
    if(!cell)return '';
    if(cell.text!=null)return cell.text;
    return cell.v==null?'':cell.v;
  }

  /* Sütunlar TAB, satırlar CRLF. Excel'in TSV okuyucusu CRLF bekler; tek \n
     bazı sürümlerde son sütunu bir sonraki satıra taşıyor. */
  function toTSV(matrix,options){
    const includeHeaders=!options||options.includeHeaders!==false;
    // dateColumns ve tipli Date hücresi panoda GG/AA/YY (clipboardDateText).
    const dateColumns=new Set(options&&Array.isArray(options.dateColumns)?options.dateColumns:[]);
    const values=Array.isArray(matrix.values)?matrix.values:null;
    const lines=[];
    if(includeHeaders)lines.push(matrix.headers.map(tsvCell).join('\t'));
    if(!dateColumns.size&&!values)for(const row of matrix.rows)lines.push(row.map(tsvCell).join('\t'));
    else matrix.rows.forEach((row,rowIndex)=>lines.push(row.map((cell,colIndex)=>{
      const typed=values&&values[rowIndex]&&values[rowIndex][colIndex];
      if(typed&&typed.v instanceof Date)return tsvCell(clipboardDateText(typed.v));
      return tsvCell(dateColumns.has(colIndex)?clipboardDateText(cell):cell);
    }).join('\t')));
    if(matrix.footer&&!(options&&options.includeFooter===false))lines.push(matrix.footer.map(cell=>tsvCell(footerText(cell))).join('\t'));
    return lines.join('\r\n');
  }

  /* Kayıt başına TAM BİR <tr>, sütun başına TAM BİR <td>. rowspan yok,
     dikey birleştirme yok, yardımcı satır yok. */
  function toHTML(matrix,options){
    options=options||{};
    const border=options.border||'thin solid #B4B8BD';
    const headerStyle=options.headerStyle
      ||`background-color:#E3E5E8;color:#54595F;padding:4px 8px;text-align:left;border:${border};font-weight:bold;`;
    const cell=typeof options.cell==='function'?options.cell:()=>({});
    const includeHeaders=options.includeHeaders!==false;

    let body='',hasNumber=false;
    if(includeHeaders){
      body+='<tr>'+matrix.headers.map(label=>
        `<th style="${headerStyle}">${escapeHtml(label)}</th>`).join('')+'</tr>';
    }
    matrix.rows.forEach((row,rowIndex)=>{
      body+='<tr>';
      row.forEach((text,colIndex)=>{
        const extra=cell(colIndex,rowIndex,text)||{};
        // SAME_CELL her hücrede; stil geçersiz kılsa bile en sona eklenir.
        const style=`${extra.style||`padding:3px 8px;border:${border};`}${SAME_CELL}`;
        /* extra.num: Excel'in hesapta kullanacağı TAM değer (x:num); görünen metin ayrıca kalır.
           Excel x:num'u tanımazsa görünen metni okur, yani davranış en kötü eskisi gibidir. */
        // extra.date: tarih hücresi; x:num seri numarası + kanonik GG/AA/YY biçimi.
        const serial=extra.date!=null?dateSerial(extra.date):null;
        const number=serial!=null?serial:(typeof extra.num==='number'&&Number.isFinite(extra.num)?extra.num:null);
        if(number!=null)hasNumber=true;
        // Tarih maskesi sabittir; çağıranın stilinde zaten varsa ikinci kez yazılmaz.
        const format=serial!=null
          ?(style.includes(MSO_DATE_STYLE)?'':MSO_DATE_STYLE)
          :(number!=null&&extra.numFmt?`mso-number-format:'${msoNumberFormat(extra.numFmt)}';`:'');
        body+=`<td${number!=null?` x:num="${number}"`:''} style="${style}${format}">${extra.html||escapeHtml(text)}</td>`;
      });
      body+='</tr>';
    });
    const namespace=hasNumber?' xmlns:x="urn:schemas-microsoft-com:office:excel"':'';
    return `<table${namespace} cellspacing="0" cellpadding="0" style="border-collapse:collapse;font-family:Calibri,Arial,sans-serif;font-size:11pt;">${body}</table>`;
  }

  /* Word/e-posta için bilinçli olarak küçük bir clipboard HTML'i. Bu yol
     ekrandaki DOM'u değil matrix'in kayıt kaynaklı değerlerini kullanır;
     böylece uygulama CSS'i, etkileşimli kontrolleri ve görsel binary'leri
     clipboard'a sızmaz. */
  function toSafeHTML(matrix,options){
    options=options||{};
    const includeHeaders=options.includeHeaders!==false;
    const tableStyle='border-collapse:collapse;font-family:Calibri,Arial,sans-serif;font-size:11pt;';
    const headerStyle='border:1px solid #B4B8BD;padding:4px 6px;text-align:left;vertical-align:top;background-color:#F2F4F7;color:#54595F;font-weight:bold;';
    const cellStyle='border:1px solid #B4B8BD;padding:3px 6px;text-align:left;vertical-align:top;mso-data-placement:same-cell;';
    const rawRows=Array.isArray(matrix?.rawRows)?matrix.rawRows:null;
    /* textColumns: Excel'in tarih/sayıya çevirmemesi gereken sütun sıraları
       (ör. "MARCH 2027" / "22. Week of 2027" görünümündeki tarih sütunu). */
    const textColumns=new Set(options.textColumns instanceof Set?[...options.textColumns]:(Array.isArray(options.textColumns)?options.textColumns:[]));
    const textCellStyle=cellStyle+"mso-number-format:'\\@';";
    /* dateColumns: tarih sütunları; Excel tarihi x:num seri numarasıyla gerçek
       tarih olarak alır, hücre metni ve biçim GG/AA/YY. */
    const dateColumns=new Set(Array.isArray(options.dateColumns)?options.dateColumns:[]);
    /* Büyük kopyada aynı tarih çok kez tekrarlar (30k satırda yüzlerce farklı gün):
       tarih hücresinin <td> HTML'i bu çağrı boyunca metin başına bir kez üretilir
       (stil sabit, çıktı yalnız metne bağlı; sınırlı, çağrı bitince bırakılır). */
    const dateCells=new Map();
    const htmlCell=value=>{
      const text=scalarText(value).replace(/\r\n?|[\u000B\u000C\u0085\u2028\u2029]/g,'\n').replace(/\t/g,' ');
      return text.split('\n').map(escapeHtml).join('<br>');
    };
    /* Tipli h\u00fccre: say\u0131 Excel'e MET\u0130N de\u011fil say\u0131 olarak gider. x:num yerelden
       ba\u011f\u0131ms\u0131z de\u011fer, i\u00e7erik TR ondal\u0131kl\u0131 ham say\u0131, mso-number-format ise
       Buyer Log'daki g\u00f6r\u00fcn\u00fcm ($, \u20ba, %, binlik) \u2014 para/y\u00fczde elle d\u00fczeltilmez. */
    const values=Array.isArray(matrix?.values)?matrix.values:null;
    const decimal=options.decimalSeparator==null?',':String(options.decimalSeparator);
    const baseCell='border:1px solid #B4B8BD;padding:3px 6px;vertical-align:top;mso-data-placement:same-cell;';
    const toneStyle=tone=>{const p=tone&&PALETTE[tone];return p?`${p.bg?`background-color:${p.bg};`:''}color:${p.fg};`:'';};
    const typedTd=(typed,fallbackHtml,extra)=>{
      const tone=toneStyle(typed.tone);
      if(typeof typed.v==='number'&&Number.isFinite(typed.v)){
        const fmt=typed.z?`mso-number-format:'${msoNumberFormat(typed.z)}';`:'';
        return `<td x:num="${typed.v}" style="${baseCell}text-align:right;${fmt}${tone}${extra}">${escapeHtml(plainNumberText(typed.v,decimal))}</td>`;
      }
      if(typed.v instanceof Date)return dateTd(`${baseCell}text-align:left;${tone}${extra}`,typed.v,escapeHtml(dateText(typed.v)));
      if(typed.v==null)return `<td style="${baseCell}text-align:left;${tone}${extra}"></td>`;
      const fmt=typed.z==='@'?"mso-number-format:'\\@';":'';
      return `<td style="${baseCell}text-align:left;${fmt}${tone}${extra}">${fallbackHtml}</td>`;
    };
    let html=`<table xmlns:x="urn:schemas-microsoft-com:office:excel" style="${tableStyle}">`;
    if(includeHeaders)html+='<thead><tr>'+matrix.headers.map(label=>`<th style="${headerStyle}">${escapeHtml(label)}</th>`).join('')+'</tr></thead>';
    html+='<tbody>';
    (matrix.rows||[]).forEach((row,rowIndex)=>{
      html+='<tr>';
      row.forEach((text,colIndex)=>{
        const raw=rawRows?.[rowIndex]?.[colIndex];
        const typed=values?.[rowIndex]?.[colIndex];
        if(typed&&!textColumns.has(colIndex)){html+=typedTd(typed,htmlCell(raw===undefined?text:raw),'');return;}
        if(!textColumns.has(colIndex)&&dateColumns.has(colIndex)){
          const value=raw===undefined?text:raw;
          let cell=typeof value==='string'?dateCells.get(value):undefined;
          if(cell===undefined){cell=dateTd(cellStyle,value,htmlCell(clipboardDateText(value)));if(typeof value==='string'&&dateCells.size<4096)dateCells.set(value,cell);}
          html+=cell;return;
        }
        html+=`<td style="${textColumns.has(colIndex)?textCellStyle:cellStyle}">${htmlCell(raw===undefined?text:raw)}</td>`;
      });
      html+='</tr>';
    });
    if(matrix.footer&&options.includeFooter!==false){
      const strong=`font-weight:bold;background-color:${PALETTE.headerBg};`;
      html+='<tr>'+matrix.footer.map(cell=>typedTd(cell||{v:null},htmlCell(footerText(cell)),strong)).join('')+'</tr>';
    }
    return html+'</tbody></table>';
  }

  /* Tipli sat\u0131rlar\u0131 BL ayd\u0131nl\u0131k temas\u0131yla bir ExcelJS sayfas\u0131na yazar:
     ba\u015fl\u0131k paleti, ince kenarl\u0131k, ger\u00e7ek say\u0131/para/y\u00fczde/tarih bi\u00e7imi,
     form\u00fcl (\u00f6nbellekli sonu\u00e7la), dondurulmu\u015f ba\u015fl\u0131k, otomatik filtre ve
     iste\u011fe ba\u011fl\u0131 toplam sat\u0131r\u0131. ExcelJS'e ba\u011f\u0131ml\u0131 de\u011fildir: ws yaln\u0131z
     getCell/getRow/getColumn/autoFilter/views (ve varsa
     addConditionalFormatting) aray\u00fcz\u00fcn\u00fc sa\u011flamal\u0131d\u0131r.
     spec = {columns:[{header,width,tone}], rows:[[tipli]], footer:[tipli]}
     col.tone = {good:'<'|'>', threshold}: renk form\u00fclle de\u011fi\u015fen de\u011fere
     ko\u015fullu bi\u00e7imle ba\u011flan\u0131r (sabit renk de\u011fil). */
  function argb(hex){return 'FF'+String(hex||'').replace(/^#/,'').toUpperCase();}
  function writeExcelJsSheet(ws,spec,deps){
    deps=deps||{};
    const columns=Array.isArray(spec&&spec.columns)?spec.columns:[];
    const rows=Array.isArray(spec&&spec.rows)?spec.rows:[];
    const edge={style:'thin',color:{argb:argb(PALETTE.border)}};
    const border={top:edge,left:edge,bottom:edge,right:edge};
    const headerFill={type:'pattern',pattern:'solid',fgColor:{argb:argb(PALETTE.headerBg)}};
    /* ExcelJS stil kimliğini stil NESNESİNE göre önbellekler (WeakMap). Hücre başına
       cell.font=… yeni nesne üretip her hücrede stilin yeniden karşılaştırılmasına yol
       açar; aynı biçimdeki hücreler tek paylaşılan stil nesnesini kullanır. Nesne
       paylaşıldığı için yazımdan sonra hücre stili tek tek değiştirilmez. */
    const styleCache=new Map();
    const sharedStyle=(numFmt,bold,fg,underline,fillArgb,horizontal,wrap)=>{
      const key=`${numFmt||''}\u0001${bold?1:0}${underline?1:0}${wrap?1:0}${fg}${fillArgb||''}${horizontal}`;
      let style=styleCache.get(key);
      if(!style){
        style={font:{name:'Calibri',size:10,bold,color:{argb:fg},...(underline?{underline:true}:{})},alignment:{vertical:'middle',horizontal,wrapText:wrap},border};
        if(numFmt)style.numFmt=numFmt;
        if(fillArgb)style.fill=fillArgb===headerFill.fgColor.argb?headerFill:{type:'pattern',pattern:'solid',fgColor:{argb:fillArgb}};
        styleCache.set(key,style);
      }
      return style;
    };
    const write=(cell,raw,extraFont)=>{
      const typed=typedCell(raw)||{v:raw==null?null:raw};
      const v=typed.v;
      if(typed.z)cell.numFmt=typed.z;
      if(typed.f){
        cell.value={formula:String(typed.f).replace(/^=/,''),...(v==null||v===''?{}:{result:v})};
      }else if(v instanceof Date){
        if(!(typeof deps.writeDate==='function'&&deps.writeDate(cell,v)))cell.value=v;
        if(!typed.z)cell.numFmt=FORMATS.date;
      }else if(typeof v==='number')cell.value=v;
      else if(v==null||v==='')cell.value=null;
      else cell.value=typed.link?{text:String(v),hyperlink:String(typed.link)}:String(v);
      const tone=typed.tone&&PALETTE[typed.tone];
      const numeric=typeof v==='number';
      // heading: tablo içi bölüm başlığı (ör. Özet sayfasındaki "KPI") başlık paletini alır.
      const heading=Boolean(typed.heading);
      const fillArgb=tone&&tone.bg?argb(tone.bg):(heading||(extraFont&&extraFont.fill)?headerFill.fgColor.argb:'');
      // numFmt değer yazımından SONRA okunur: writeDate tarih biçimini ayarlayabilir.
      cell.style=sharedStyle(cell.numFmt,Boolean(heading||typed.bold||(extraFont&&extraFont.bold)),argb(tone?tone.fg:(heading?PALETTE.headerFg:PALETTE.bodyFg)),Boolean(typed.link),fillArgb,typed.align||(numeric||v instanceof Date?'right':'left'),typeof v==='string'&&v.length>40);
    };
    let headerLines=1;
    columns.forEach((col,index)=>{
      const label=String(col&&col.header!=null?col.header:'');
      headerLines=Math.max(headerLines,label.split('\n').length);
      const cell=ws.getCell(1,index+1);
      cell.value=label;
      cell.font={name:'Calibri',size:10,bold:true,color:{argb:argb(PALETTE.headerFg)}};
      cell.fill=headerFill;
      cell.alignment={horizontal:'center',vertical:'middle',wrapText:true};
      cell.border=border;
      ws.getColumn(index+1).width=Math.max(6,Math.min(60,Number(col&&col.width)||14));
    });
    ws.getRow(1).height=Math.max(20,headerLines*13+6);
    rows.forEach((row,rowIndex)=>{(row||[]).forEach((value,colIndex)=>write(ws.getCell(rowIndex+2,colIndex+1),value));});
    const lastDataRow=rows.length+1;
    if(Array.isArray(spec.footer)&&spec.footer.length){
      const footerRow=lastDataRow+1;
      columns.forEach((_,colIndex)=>write(ws.getCell(footerRow,colIndex+1),spec.footer[colIndex],{bold:true,fill:true}));
    }
    if(spec.freezeHeader!==false&&columns.length)ws.views=[{state:'frozen',ySplit:1,topLeftCell:'A2'}];
    if(spec.autoFilter!==false&&columns.length)ws.autoFilter={from:{row:1,column:1},to:{row:Math.max(1,lastDataRow),column:columns.length}};
    if(rows.length&&typeof ws.addConditionalFormatting==='function'){
      columns.forEach((col,colIndex)=>{
        const rule=col&&col.tone;if(!rule)return;
        const t=Math.abs(Number(rule.threshold)||0),letter=columnLetter(colIndex+1),ref=`${letter}2:${letter}${lastDataRow}`;
        const style=tone=>({font:{color:{argb:argb(PALETTE[tone].fg)}},fill:{type:'pattern',pattern:'solid',bgColor:{argb:argb(PALETTE[tone].bg)}}});
        const below=rule.good==='>'?'bad':'good',above=below==='good'?'bad':'good';
        ws.addConditionalFormatting({ref,rules:[
          {type:'cellIs',operator:'lessThan',formulae:[String(-t)],style:style(below),priority:1},
          {type:'cellIs',operator:'greaterThan',formulae:[String(t)],style:style(above),priority:2},
        ]});
      });
    }
    return {lastDataRow,footerRow:Array.isArray(spec.footer)&&spec.footer.length?lastDataRow+1:null};
  }
  function columnLetter(index){
    let n=Math.max(1,Math.floor(index)),out='';
    while(n>0){const r=(n-1)%26;out=String.fromCharCode(65+r)+out;n=Math.floor((n-1)/26);}
    return out;
  }

  /* Üretilen HTML'in düzlüğünü mekanik olarak doğrular. Testler için değil,
     ÇAĞRI YOLU için de kullanılabilsin diye burada: bir gün biri araya
     rowspan koyarsa sessizce geçmesin. */
  function assertFlat(html,expectedRows){
    const problems=[];
    if(/rowspan/i.test(html))problems.push('HTML rowspan içeriyor'); // i18n-ignore — geliştirici düzlük doğrulaması, UI metni değil
    if(/<br\b/i.test(html)&&html.indexOf(SAME_CELL)<0){
      problems.push('Çok satırlı hücre var ama mso-data-placement:same-cell yok'); // i18n-ignore — geliştirici düzlük doğrulaması, UI metni değil
    }
    const rowCount=(html.match(/<tr>/gi)||[]).length-(/<th\b/i.test(html)?1:0);
    if(expectedRows!=null&&rowCount!==expectedRows){
      problems.push(`Satır sayısı ${rowCount}, beklenen ${expectedRows}`);
    }
    return {ok:problems.length===0,problems,rowCount};
  }

  return {CELL_BREAK,SAME_CELL,FORMATS,DATE_FORMAT,MSO_DATE_FORMAT,PALETTE,normalizeCell,dateSerial,clipboardDateText,tsvCell,escapeHtml,typedCell,currencyFormat,msoNumberFormat,plainNumberText,columnLetter,buildMatrix,toTSV,toHTML,toSafeHTML,writeExcelJsSheet,assertFlat};
});
