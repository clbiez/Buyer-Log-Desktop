'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const rules = require('../public/business-rules');
const {resolveColumnSchema} = require('../public/column-schema');
const source = fs.readFileSync(path.join(__dirname, '../public/app-main.js'), 'utf8');
function extract(start, end) {
  const from = source.indexOf(start), to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from);
  return source.slice(from, to);
}
function sorter(columns, resolve, note, rank) {
  return new Function('BLBusinessRules', 'COLS_BY_TABLE', 'columnSchemaFor', 'readPrivateOrderNote', 'priorityRank',
    extract('function sortRows(', '/* Boş tablo yönlendirmesi') + '\nreturn sortRows;')(rules, columns, resolve, note, rank);
}

test('one schema lookup per sort, one conversion per row, no cached row values after edits', () => {
  let lookups = 0, conversions = 0;
  const sort = sorter({cp:[{k:'qty'}], orders:[{k:'qty'}]}, () => {
    lookups++;
    return {sortType:'number', sortValue:v=>{ conversions++; return Number(v); }};
  });
  const rows = Array.from({length:1000}, (_,i)=>({qty:String((i*11)%31)}));
  const before = rows.slice();
  assert.deepEqual(sort(rows,'qty',1), before.slice().sort((a,b)=>a.qty-b.qty));
  assert.equal(lookups,1);
  assert.equal(conversions,rows.length);
  assert.deepEqual(rows,before);
  rows[4].qty = '200';
  assert.equal(sort(rows,'qty',-1)[0],rows[4]);
  assert.equal(lookups,2);
});

test('both directions preserve dates, missing values, Turkish text, chronology and stable ties', () => {
  for(const [key,type,values] of [
    ['Ex-factory','date',['2026-03-27','2026-03-02',null,'2026-03-02','bad','2025-01-01']],
    ['Order Quantity','int',['10','2','02',null,'',-1,'4,5','abc']],
    ['Manufacturer','ro',['İpek 10','ıhlamur','İpek 2','ipek 2','',null,'Çağrı','  A ']],
    ['Season','ro',['W7','S5','6W','S7','W6','unknown','',null]],
    ['Custom','ro',['JULY 2027','MAY 2027','2027-06','S6','W6','unknown','']]
  ]) {
    const rows = Object.freeze(values.map(v=>Object.freeze({[key]:v})));
    const column = {k:key,type};
    const schema = resolveColumnSchema(column,rows);
    const sort = sorter({cp:[],orders:[column]},()=>schema);
    for (const dir of [1,-1]) {
      const expected = rows.slice().sort((a,b)=>{
        const x=a[key], y=b[key], sx=schema.sortValue(x), sy=schema.sortValue(y);
        if(key!=='Season' && sx!=null && sy!=null && ['number','date'].includes(schema.sortType))return (sx-sy)*dir;
        if(!rules.chronologyParts(x)&&!rules.chronologyParts(y))
          return String(x??'').trim().localeCompare(String(y??'').trim(),'tr',{numeric:true,sensitivity:'base'})*dir;
        return rules.compareChronologicalValues(x,y,dir);
      });
      sort(rows,key,dir).forEach((row,i)=>assert.equal(row,expected[i]));
    }
  }
});

test('private notes and priority are read once per row without changing source records', () => {
  const rows=[3,1,2].map(id=>Object.freeze({id,Priority:id}));
  let notes=0,ranks=0;
  const sort=sorter({cp:[{k:'note',personalNote:true}],orders:[]},()=>null,
    row=>{notes++;return 'A'+row.id;}, value=>{ranks++;return value;});
  assert.deepEqual(sort(rows,'note',1).map(r=>r.id),[1,2,3]);
  assert.deepEqual(sort(rows,'Priority',-1).map(r=>r.id),[3,2,1]);
  assert.equal(notes,3);
  assert.equal(ranks,3);
});

test('unfreezing clears sticky state without measuring widths, freezing uses measured offsets', () => {
  let left=0, reads=0, frozen=true;
  const cell=()=>({style:{left:'100px'},classList:{remove(){},add(){}}});
  const row={children:[cell(),cell(),cell()]};
  const table={querySelectorAll:()=>row.children,closest:()=>({classList:{toggle:(_,value)=>{frozen=value;}}})};
  const api=new Function('document','getFreeze','freezeColumnWidths',
    extract('function applyFreeze(', 'function applyFreezePlanToRow(')+'\nreturn {applyFreeze,applyFreezeToRow,freezeLayoutFor};')(
      {getElementById:()=>table},()=>({left}),()=>{reads++;return [31,75,100];});
  api.applyFreeze('ordersTable','orders',true);
  assert.equal(frozen,false);
  assert.equal(row.children[0].style.left,'');
  row.children[1].style.left='31px';
  api.applyFreezeToRow('cpTable','cp',row,true);
  assert.equal(row.children[1].style.left,'');
  assert.equal(api.freezeLayoutFor(table,'cp',true),null);
  assert.equal(reads,0);
  left=2;
  assert.deepEqual(api.freezeLayoutFor(table,'cp',true).leftOffsets,[0,31,106]);
  api.applyFreezeToRow('cpTable','cp',row,true);
  assert.equal(row.children[2].style.left,'106px');
  assert.equal(reads,2);
});

test('paging keeps unchanged columns and header handlers within the same render', () => {
  const code=extract('function renderFullTable(', 'const renderToken=');
  assert.match(code,/const reuseHeader=pageOnly&&/);
  assert.match(code,/if\(!reuseHeader\)buildColgroup/);
  assert.ok(code.indexOf('if(!reuseHeader){')>0 && code.indexOf('if(!reuseHeader){') < code.indexOf('thead.innerHTML = theadHtml'));
});

test('collection parent lookup is local to a draw and recovers from failed renders', () => {
  const groups=require('../public/collection-model-groups');
  let builds=0, scans=0;
  const api={
    effectiveValue(...args){scans++;return groups.effectiveValue(...args);},
    createValueReader(rows){builds++;return groups.createValueReader(rows);}
  };
  const parent={modelGroupId:'a',modelGroupRole:'parent',modelSharedValues:{modelName:'A'}};
  const variant={modelGroupId:'a',modelGroupRole:'variant'};
  const rows=[parent,variant];
  const {draw,get}=new Function('window','kolRows',
    extract('function kolEffectiveValue(', 'function kolEffectiveEndeksmatikRow(')+
    'return {draw:withKolValueReader,get:kolEffectiveValue};')({BLCollectionModelGroups:api},rows);
  assert.throws(()=>draw(()=>{
    for(let i=0;i<100;i++)assert.equal(get(variant,'modelName'),'A');
    throw new Error('cancel');
  }),/cancel/);
  assert.equal(scans,0);
  rows[0]={...parent,modelSharedValues:{modelName:'B'}};
  assert.equal(get(variant,'modelName'),'B');
  assert.equal(scans,1);
  draw(()=>{
    assert.equal(get(variant,'modelName'),'B');
    variant.variantOverrides={modelName:''};
    assert.equal(get(variant,'modelName'),'');
  });
  assert.equal(builds,2);
});
