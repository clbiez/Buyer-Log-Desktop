'use strict';
// CPR-09: the personal rule layer keeps one evaluation per base analysis and
// reuses it while every input is unchanged; any rule/context change re-evaluates
// every order. Results must stay identical to a full recomputation.
// 2026-12: CP Checklist removed. The answer-scoped (order / product option)
// partial re-evaluation it used to test no longer exists.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const ROOT=path.resolve(__dirname,'..');
const RulesEngine=require('../public/cp-rules-engine');

function browser(){
  const saved=new Map(),listeners=new Map();
  const storage={getItem:k=>saved.has(k)?saved.get(k):null,setItem:(k,v)=>saved.set(k,String(v)),removeItem:k=>saved.delete(k)};
  const counter={evaluations:0};
  const Rules=Object.assign({},RulesEngine,{evaluateOrder(...args){counter.evaluations++;return RulesEngine.evaluateOrder(...args);}});
  const ctx={console,Map,Set,WeakMap,WeakSet,Date,JSON,Promise,localStorage:storage,
    BLStorage:{...storage,actualKey:k=>'user.'+k,native:storage},BL_USER_CONTEXT:{id:'buyer'},
    BLCpRulesEngine:Rules,
    BLCpReadinessEngine:{
      analyzeOrder:row=>({orderKey:row.orderKey,sourceRow:row,qty:row.qty,plmId:row.plmId,modelName:row.modelName,colourCode:row.colourCode,
        priority:'ON_TRACK',daysToLoad:row.daysToLoad,stage:'production',dims:{},riskReasons:[],signals:[]}),
      summarizeAnalyses:orders=>({orders,loadingPlan:{}}),recount:model=>({...model,counted:(model.orders||[]).length}),
    },
    BLCpDecisionRuntime:require('../public/cp-decision-runtime'),
    document:{documentElement:{lang:'en'},querySelector:()=>null,getElementById:()=>null},
    setTimeout:()=>0,clearTimeout:()=>{},
    CustomEvent:class{constructor(type,props){this.type=type;Object.assign(this,props);}},
    addEventListener:(name,f)=>{if(!listeners.has(name))listeners.set(name,[]);listeners.get(name).push(f);},
    dispatchEvent:e=>{(listeners.get(e.type)||[]).forEach(f=>f(e));},showToast:()=>{},
  };
  ctx.window=ctx;ctx.globalThis=ctx;vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT,'public/cp-overview-assistant.js'),'utf8'),ctx);
  return {assistant:ctx.BLCpAssistant,counter};
}
const rows=Array.from({length:40},(_,i)=>({orderKey:'PO'+i,qty:10+i,plmId:String(1000+Math.floor(i/2)),modelName:'Model '+Math.floor(i/2),colourCode:'C'+Math.floor(i/2),daysToLoad:30}));
function describe(result){
  return JSON.stringify([rows.map(row=>{const a=result.byRow.get(row);return a&&[a.orderKey,a.priority,a.trackingTags,a.priorityTags,a.ruleState,(a.matchedRules||[]).map(r=>r.id)];}),
    result.model.counted]);
}
function full(b,list=rows){b.assistant._resetDecisionDelta();return describe(b.assistant.computeDecisionsForRows(list.slice()));}
// A priority rule that matches half the orders, plus a rule depending on it via [@rule:<id>].
function addRules(b){
  const big=RulesEngine.normalizeRule({id:'delta-big',kind:'priority',target:'ACTION_TODAY',name:'Delta big',
    conditions:[{field:'@qty',operator:'gte',value:30}],expressionVersion:RulesEngine.EXPRESSION_VERSION});
  const dependent=RulesEngine.normalizeRule({id:'delta-dependent',kind:'priority',target:'CRITICAL',name:'Delta dependent',
    conditions:[{field:'@rule:delta-big',operator:'eq',value:'matched'},{field:'@qty',operator:'gte',value:45}],expressionVersion:RulesEngine.EXPRESSION_VERSION});
  b.assistant._state.rules=[...b.assistant._state.rules,big,dependent];
}

test('unchanged inputs reuse every evaluation and match a full recomputation', () => {
  const b=browser(),A=b.assistant;addRules(b);
  A.computeDecisionsForRows(rows.slice());
  b.counter.evaluations=0;
  const reused=describe(A.computeDecisionsForRows(rows.slice()));
  assert.equal(b.counter.evaluations,0,'unchanged inputs reuse every evaluation');
  assert.equal(reused,full(b),'reused result equals a full recomputation');
  const result=A.computeDecisionsForRows(rows.slice());
  assert.equal(result.byRow.get(rows[5]).priority,'ON_TRACK');
  assert.equal(result.byRow.get(rows[25]).priority,'ACTION_TODAY');
  assert.equal(result.byRow.get(rows[39]).priority,'CRITICAL','dependent rule resolves through [@rule:]');
});

test('a rule change recomputes every order and matches a full recomputation', () => {
  const b=browser(),A=b.assistant;
  const before=describe(A.computeDecisionsForRows(rows.slice()));
  addRules(b);
  b.counter.evaluations=0;
  const after=describe(A.computeDecisionsForRows(rows.slice()));
  assert.equal(b.counter.evaluations,rows.length);
  assert.notEqual(after,before,'the new rules must change the decision');
  assert.equal(after,full(b));
});

test('a subset computation reuses evaluations and keeps the full list consistent', () => {
  const b=browser(),A=b.assistant;addRules(b);
  const subset=rows.slice(0,10);
  A.computeDecisionsForRows(rows.slice());
  b.counter.evaluations=0;
  A.computeDecisionsForRows(subset.slice());
  assert.equal(b.counter.evaluations,0,'subset orders reuse their evaluations');
  A._state.rules=A._state.rules.filter(rule=>rule.id!=='delta-dependent');
  A.computeDecisionsForRows(subset.slice());
  const result=A.computeDecisionsForRows(rows.slice());
  assert.equal(result.byRow.get(rows[39]).priority,'ACTION_TODAY','the outside order must not keep a stale decision');
  assert.equal(describe(result),full(b));
});

test('a new rule list (even with the same rules) recomputes every order', () => {
  const b=browser(),A=b.assistant;
  A.computeDecisionsForRows(rows.slice());
  A._state.rules=A._state.rules.slice();
  b.counter.evaluations=0;
  A.computeDecisionsForRows(rows.slice());
  assert.equal(b.counter.evaluations,rows.length);
});
