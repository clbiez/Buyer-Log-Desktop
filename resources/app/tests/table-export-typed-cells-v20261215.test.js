'use strict';
// Tipli dışa aktarım hücresi: kopyalama ve Excel dosyası para/yüzde/adet
// değerlerini METİN değil sayı + Excel biçimi olarak taşır; değer yoksa boş.
// Kullanıcı bulgusu (2026-12-15): LFL'den yapıştırılan "$ 3,28" metin kalıyor,
// başlıklar gelmiyor, Excel çıktısı BL temasından bağımsız düz tablo.
const test=require('node:test');
const assert=require('node:assert/strict');
const T=require('../public/table-export.js');

function matrix(){
  return T.buildMatrix({
    records:[{cat:'SWEAT',fob:3.2827,chg:5.264191553,qty:117985},{cat:'TAKIM',fob:5.65,chg:null,qty:61955}],
    columns:[{k:'cat',label:'Category'},{k:'fob',label:'W6 FOB'},{k:'chg',label:'FOB Change'},{k:'qty',label:'W6 Units'}],
    cellText:(col,row)=>col.k==='fob'?`$ ${row.fob.toFixed(2).replace('.',',')}`:(row[col.k]==null?'':String(row[col.k])),
    cellValue:(col,row)=>{
      if(col.k==='fob')return {v:row.fob,z:T.FORMATS.usd};
      if(col.k==='chg')return row.chg==null?{v:null}:{v:row.chg/100,z:T.FORMATS.percentSigned,tone:'bad'};
      if(col.k==='qty')return {v:row.qty,z:T.FORMATS.integer};
      return {v:row.cat};
    },
    footer:[{v:'Total',text:'Total'},{v:null,text:''},{v:null,text:''},{v:179940,z:T.FORMATS.integer,text:'179.940'}],
  });
}

test('clipboard HTML carries numbers as numbers with Excel number formats and headers',()=>{
  const html=T.toSafeHTML(matrix(),{includeHeaders:true});
  assert.match(html,/<th[^>]*>W6 FOB<\/th>/,'header row is present');
  // Money: invariant x:num, TR decimal content, "$" number format — not the "$ 3,28" text.
  assert.match(html,/<td x:num="3\.2827" style="[^"]*text-align:right;mso-number-format:'\\0022\$ \\0022#,##0\.00';[^"]*">3,2827<\/td>/);
  assert.doesNotMatch(html,/>\$ 3,28</);
  // Percent stays a fraction formatted as %, coloured like the screen.
  assert.match(html,/x:num="0\.05264191553" style="[^"]*mso-number-format:'0\.00%';background-color:#FBEAEA;color:#B23B3A;/);
  // Missing change is an empty cell, never 0.
  assert.doesNotMatch(html,/x:num="0"/);
  assert.match(html,/x:num="117985"[^>]*mso-number-format:'#,##0'/);
  // Total row is part of the copied table.
  assert.match(html,/font-weight:bold;background-color:#F2F4F7;">Total<\/td>/);
});

test('TSV keeps the visible text, headers and total row',()=>{
  const lines=T.toTSV(matrix(),{includeHeaders:true}).split('\r\n');
  assert.equal(lines[0],'Category\tW6 FOB\tFOB Change\tW6 Units');
  assert.equal(lines[1].split('\t')[1],'$ 3,28');
  assert.equal(lines[2].split('\t')[2],'');
  assert.equal(lines.at(-1),'Total\t\t\t179.940');
  assert.equal(T.toTSV(matrix(),{includeHeaders:false,includeFooter:false}).split('\r\n').length,2);
});

test('number formats convert to CSS-safe mso-number-format',()=>{
  // Para/% ekrandaki gibi ("$ 3,28", "+5,30%"); tırnak CSS kaçışıyla (\0022), bölümlü biçimin ilk bölümü + olmadan.
  assert.equal(T.msoNumberFormat(T.FORMATS.usd),'\\0022$ \\0022#,##0.00');
  assert.equal(T.msoNumberFormat(T.FORMATS.try),'\\0022₺ \\0022#,##0.00');
  assert.equal(T.msoNumberFormat(T.FORMATS.percentSigned),'0.00%');
  assert.equal(T.msoNumberFormat(T.FORMATS.text),'\\@');
  assert.equal(T.currencyFormat('TRY'),T.FORMATS.try);
  assert.equal(T.currencyFormat('USD'),T.FORMATS.usd);
  assert.equal(T.plainNumberText(0.1+0.2,','),'0,3');
  assert.equal(T.columnLetter(1),'A');assert.equal(T.columnLetter(27),'AA');
});

// ExcelJS Cell gibi: font/fill/alignment/border/numFmt erişimcileri cell.style nesnesine yazar.
class FakeCell{
  constructor(){this.style={};this.value=null;}
  get font(){return this.style.font;}set font(v){this.style.font=v;}
  get fill(){return this.style.fill;}set fill(v){this.style.fill=v;}
  get alignment(){return this.style.alignment;}set alignment(v){this.style.alignment=v;}
  get border(){return this.style.border;}set border(v){this.style.border=v;}
  get numFmt(){return this.style.numFmt;}set numFmt(v){this.style.numFmt=v;}
}
function fakeSheet(){
  const cells=new Map(),rows=new Map(),cols=new Map(),cf=[];
  const ws={
    getCell(r,c){const key=`${r}:${c}`;if(!cells.has(key))cells.set(key,new FakeCell());return cells.get(key);},
    getRow(r){if(!rows.has(r))rows.set(r,{});return rows.get(r);},
    getColumn(c){if(!cols.has(c))cols.set(c,{});return cols.get(c);},
    addConditionalFormatting(rule){cf.push(rule);},
  };
  return {ws,cells,rows,cols,cf};
}

test('styled ExcelJS sheet: BL header palette, typed values, formula, totals, freeze and filter',()=>{
  const {ws,cells,rows,cols,cf}=fakeSheet();
  const dates=[];
  const result=T.writeExcelJsSheet(ws,{
    columns:[{header:'Category',width:20},{header:'W6 FOB\nEylül 2026',width:14},{header:'W5 FOB',width:14},{header:'FOB Change',width:12,tone:{good:'<',threshold:.0005}},{header:'MB Date'}],
    rows:[[{v:'SWEAT'},{v:3.2827,z:T.FORMATS.usd},{v:3.1186,z:T.FORMATS.usd},{v:0.0526,z:T.FORMATS.percentSigned,f:'B2/C2-1'},{v:new Date(2026,8,1),z:T.FORMATS.date}],
          [{v:'TAKIM'},{v:5.65,z:T.FORMATS.usd},{v:null},{v:null},{v:null}]],
    footer:[{v:'Total'},{v:null},{v:null},{v:null},{v:null}],
  },{writeDate:(cell,date)=>{dates.push(date);cell.value=46000;return true;}});
  const header=cells.get('1:2');
  assert.equal(header.value,'W6 FOB\nEylül 2026');
  assert.equal(header.fill.fgColor.argb,'FFF2F4F7');
  assert.equal(header.font.color.argb,'FF54595F');
  assert.equal(header.alignment.wrapText,true);
  assert.ok(rows.get(1).height>=32,'two-line header gets taller row');
  assert.equal(cells.get('2:2').value,3.2827);assert.equal(cells.get('2:2').numFmt,'"$ "#,##0.00');
  assert.equal(cells.get('2:2').alignment.horizontal,'right');
  assert.deepEqual(cells.get('2:4').value,{formula:'B2/C2-1',result:0.0526});
  assert.equal(cells.get('3:3').value,null,'missing value stays empty');
  assert.equal(cells.get('2:5').value,46000);assert.equal(dates.length,1,'dates go through the timezone-safe serial writer');
  assert.equal(cells.get('4:1').value,'Total');assert.equal(cells.get('4:1').font.bold,true);
  assert.deepEqual(ws.views,[{state:'frozen',ySplit:1,topLeftCell:'A2'}]);
  assert.deepEqual(ws.autoFilter,{from:{row:1,column:1},to:{row:3,column:5}},'filter excludes the total row');
  assert.equal(cols.get(1).width,20);
  assert.equal(result.footerRow,4);
  assert.equal(cf.length,1);assert.equal(cf[0].ref,'D2:D3');
  assert.equal(cf[0].rules[0].operator,'lessThan');assert.equal(cf[0].rules[0].style.font.color.argb,'FF1F7A4D');
  // Performans sözleşmesi: aynı biçimdeki veri hücreleri TEK stil nesnesini paylaşır (ExcelJS stil önbelleği nesne kimliğiyle çalışır).
  assert.equal(cells.get('2:2').style,cells.get('3:2').style,'same USD format → same style object');
  assert.notEqual(cells.get('2:2').style,cells.get('2:1').style,'different format → different style object');
  assert.equal(cells.get('2:5').numFmt,T.FORMATS.date,'date format kept after the serial writer');
});

test('styled ExcelJS sheet keeps detail links as real hyperlinks',()=>{
  const {ws,cells}=fakeSheet();
  T.writeExcelJsSheet(ws,{columns:[{header:'Model'}],rows:[[{v:'DEMO-1',link:'https://plm.example/model/1'}],[{v:'DEMO-2'}]]},{});
  assert.deepEqual(cells.get('2:1').value,{text:'DEMO-1',hyperlink:'https://plm.example/model/1'});
  assert.equal(cells.get('2:1').font.underline,true);
  assert.equal(cells.get('3:1').value,'DEMO-2');assert.equal(cells.get('3:1').font.underline,undefined);
});
