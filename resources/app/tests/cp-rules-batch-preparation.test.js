'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const Rules=require('../public/cp-rules-engine');
test('batch preparation preserves default rule/checklist decisions and prepares conditions only once',()=>{
 const rules=Rules.mergeWithDefaults([]),preparedRules=Rules.prepareEvaluation(rules);
 for(const row of [{},{'License':'DEMO','Ex-Factory':'2026-10-12','Order Code':'00123'},{'License':'DISNEY','Loading Type':'Uçak','Order Code':'00345'}]){
  const analysis={sourceRow:row,orderKey:row['Order Code']||'empty',priority:'normal',signals:[],today:'2026-10-06'};
  assert.deepEqual(Rules.evaluateOrder(analysis,{rules,preparedRules,today:'2026-10-06'}),Rules.evaluateOrder(analysis,{rules,today:'2026-10-06'}));
 }
 let reads=0;
 const condition={field:'license',get operator(){reads++;return'eq';},value:'DEMO'};
 const own=[Rules.normalizeRule({id:'test',kind:'priority',target:'critical',conditions:[condition]})];
 own[0].conditions=[condition];reads=0;
 const prepared=Rules.prepareEvaluation(own),afterPrepare=reads;
 for(let i=0;i<1000;i++)assert.equal(Rules.evaluateOrder({sourceRow:{license:'DEMO'},priority:'normal',signals:[]},{rules:own,preparedRules:prepared}).matched.length,1);
 assert.equal(reads,afterPrepare,'condition normalization must not run per order');
});
test('the next batch observes rule edits and does not leak prepared state to other rules',()=>{
 const rules=Rules.normalizeRules([{id:'demo',enabled:true,kind:'priority',target:'critical',conditions:[{field:'License',operator:'eq',value:'DEMO'}]}]);
 const analysis={sourceRow:{License:'DEMO'},orderKey:'demo',priority:'normal',signals:[]};
 assert.equal(Rules.evaluateOrder(analysis,{rules,preparedRules:Rules.prepareEvaluation(rules)}).matched.length,1);
 rules[0].conditions[0].right.value='OTHER';
 assert.equal(Rules.evaluateOrder(analysis,{rules,preparedRules:Rules.prepareEvaluation(rules)}).matched.length,0);
 const other=Rules.normalizeRules([{id:'other',kind:'priority',conditions:[{field:'License',operator:'eq',value:'DEMO'}]}]);
 assert.deepEqual(Rules.evaluateOrder(analysis,{rules:other,preparedRules:Rules.prepareEvaluation(rules)}),Rules.evaluateOrder(analysis,{rules:other}));
});

test('checklist rules share component discovery within one evaluation and respect later edits',()=>{
 const rules=Array.from({length:8},(_,i)=>Rules.normalizeRule({id:'sample'+i,kind:'checklist',enabled:true,
   conditions:[{field:'@daysToLoad',operator:'lte',value:60}]}));
 let scans=0;
 const sourceRow=new Proxy({Category:'Knit'}, {ownKeys(row){scans++;return Reflect.ownKeys(row);}});
 const analysis={orderKey:'demo',sourceRow,daysToLoad:1,priority:'normal',signals:[]};
 const options={rules,plmEvidence:()=>({state:'approved'})};
 Rules.evaluateOrder(analysis,{...options,rules:rules.slice(0,1)});
 const once=scans;
 scans=0;
 const result=Rules.evaluateOrder(analysis,options);
 assert.equal(result.checklistState.sample7,'approved');
 assert.equal(scans,once);
 sourceRow.Category='Set';
 assert.equal(Rules.evaluateOrder(analysis,options).checklistState.sample7,'open');
 const answers={'demo::@set-components':{componentCount:2},'demo::sample7~part~A':{state:'rejected'}};
 assert.equal(Rules.evaluateOrder(analysis,{...options,answers}).checklistState.sample7,'rejected');
});

test('checklist applicability resolves only dependencies and matches the full decision',()=>{
 const analysis={sourceRow:{Category:'Knit'},orderKey:'demo',daysToLoad:1,priority:'normal',signals:[]};
 const rules=Rules.normalizeRules([
   {id:'first',kind:'checklist',enabled:true,conditions:[{field:'@daysToLoad',operator:'lte',value:60}]},
   {id:'second',kind:'checklist',enabled:true,conditions:[{field:'@checklist:first',operator:'eq',value:'approved'}]},
 ]);
 const preparedRules=Rules.prepareEvaluation(rules);
 for(const state of ['approved','rejected']){
   const options={rules,preparedRules,answers:{'demo::first':{state}}};
   const ids=Rules.evaluateOrder(analysis,options).customItems.map(item=>item.id);
   assert.deepEqual(ids,state==='approved'?['first','second']:['first']);
   assert.deepEqual(Rules.evaluateOrder(analysis,{...options,applicabilityOnly:true}),{itemIds:ids});
 }
});
