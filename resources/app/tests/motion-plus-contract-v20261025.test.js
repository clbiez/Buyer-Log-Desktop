'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const publicRoot=path.join(__dirname,'..','public'),read=f=>fs.readFileSync(path.join(publicRoot,f),'utf8');

function harness({reduced=false,hidden=false,off=false,activeCell=false}={}){
  const calls=[],timeouts=new Map();let next=0;
  const box=(x=10,y=20)=>({x,y,left:x,top:y,right:x+80,bottom:y+30,width:80,height:30});
  const node=(tag='TD',x=10,y=20)=>({
    tagName:tag,isConnected:true,hidden:false,textContent:'Saved data',dataset:{},
    getBoundingClientRect:()=>box(x,y),closest:()=>null,matches:()=>false,querySelector:()=>null,
    animate(frames,options){const call={tag,frames,options,cancelled:false};calls.push(call);return {cancel(){call.cancelled=true;},addEventListener(){}};}
  });
  const cells=[node('TD',10,20),node('TD',90,20),node('TD',10,50),node('TD',90,50)];
  if(activeCell)cells[0].matches=()=>true;
  const rows=[node('TR',10,20),node('TR',10,50)];
  rows.forEach((row,i)=>{row.cells=cells.slice(i*2,i*2+2);row.querySelector=selector=>row.cells.find(cell=>cell.matches(selector))||null;});
  const table=node('TABLE');table.tBodies=[{rows}];
  const card=node('DIV');
  const view=node('SECTION');
  view.querySelectorAll=s=>s==='table'?[table]:s.includes('.bpaTile')?[card]:[];
  view.querySelector=()=>null;
  const body={dataset:{activeTab:'cp'},addEventListener(){}};
  const doc={documentElement:{dataset:{blMotion:off?'off':'on'}},body,
    visibilityState:hidden?'hidden':'visible',readyState:'complete',
    querySelector:()=>view,querySelectorAll:()=>[],addEventListener(){}};
  const root={document:doc,innerWidth:1200,innerHeight:800,
    matchMedia:()=>({matches:reduced,addEventListener(){}}),
    setTimeout(fn,delay){const id=++next;timeouts.set(id,{fn,delay});return id;},
    clearTimeout:id=>timeouts.delete(id),addEventListener(){}};
  vm.runInNewContext(read('motion-plus.js'),{window:root});
  function flush(){
    let guard=0;
    while(timeouts.size){if(++guard>20)throw Error('Timer loop');
      const entries=Array.from(timeouts.entries()).sort((a,b)=>a[1].delay-b[1].delay);
      for(const [id,t] of entries){if(timeouts.delete(id))t.fn();}
    }
  }
  return {root,doc,view,cells,calls,flush};
}
test('Motion+ loads after canonical styles before first paint and mounts controls after the document is parsed',()=>{
 const html=read('index.html');
 assert.ok(html.indexOf('ui-components.css')<html.indexOf('ui-motion.css'));
 const motionAt=html.indexOf('src="motion-plus.js?');
 assert.ok(motionAt>html.indexOf('ui-motion.css')&&motionAt<html.indexOf('</head>'));
 assert.ok(html.indexOf('kpi-motion.js')<html.indexOf('selection-action-bar.js'));
 assert.match(read('motion-plus.js'),/if\(doc\.readyState==='loading'\)doc\.addEventListener\('DOMContentLoaded',mount,\{once:true\}\)/);
 assert.match(read('ui-tokens.css'),/--ui-motion-table:390ms/);
 assert.match(read('ui-motion.css'),/prefers-reduced-motion:reduce/);
 assert.match(fs.readFileSync(path.resolve(publicRoot,'..','..','..','DESIGN_SYSTEM.md'),'utf8'),/Motion\+ zorunlu hareket sözleşmesidir/);
 assert.doesNotMatch(read('kpi-motion.js'),/data\.uiSystem==='manifest'.*overview/);
});
test('Table entrance staggers rows, preserves cell text and only replays on activation',()=>{
 const h=harness();h.flush();
 const rows=h.calls.filter(x=>x.tag==='TR');
 assert.equal(rows.length,2);
 assert.equal(rows[0].options.delay,390*.18);
 assert.equal(rows[1].options.delay,390*(.18+.06));
 assert.deepEqual(h.cells.map(c=>c.textContent),Array(4).fill('Saved data'));
 assert.equal(rows[0].frames[0].transform,'translate3d(0,10px,0)');
 assert.equal(rows[0].frames[0].opacity,0);
 assert.equal(rows[0].options.fill,'backwards');
 assert.equal(h.calls.filter(x=>x.tag==='TD').length,0,'no individual cell effects');
 h.root.BLMotionPlus.activate(false);h.flush();
 assert.equal(h.calls.filter(x=>x.tag==='TR').length,2,'same active tab cannot repeat on redraw');
 h.root.BLMotionPlus.activate(true);h.flush();
 assert.equal(h.calls.filter(x=>x.tag==='TR').length,4,'explicit activation may replay');
});
test('Active cell is skipped and reduced motion, hidden tab and opt-out bypass animation',()=>{
 const a=harness({activeCell:true});a.flush();
 assert.equal(a.calls.filter(c=>c.tag==='TR').length,1,'the whole active row stays still');
 for(const config of [{reduced:true},{hidden:true},{off:true}]){
   const h=harness(config);h.flush();
   assert.equal(h.calls.length,0,JSON.stringify(config));
   assert.equal(h.root.BLMotionPlus.enabled(),false);
 }
});
test('Motion+ never creates full-table observers, infinite animations or new hard-coded colors',()=>{
 const script=read('motion-plus.js'),css=read('ui-motion.css');
 assert.match(script,/slice\(0,2\)/);assert.match(script,/bounds.right<=host.left/);assert.doesNotMatch(script,/cells.*slice\(0,12\)/);
 assert.doesNotMatch(script,/subtree\s*:\s*true|setInterval\(/);
 assert.doesNotMatch(css,/#[0-9a-f]{3,8}\b|rgba?\(|gradient\(/i);
 assert.doesNotMatch(css,/animation:[^;]*(?:infinite|loop)/i);
 assert.match(script,/blMotion!=='off'/);
});

test('Layout slides translate in both axes, clear on exit and respect motion preferences',()=>{
 const {root,view,calls}=harness();
 const effect=root.BLMotionPlus.layoutSlide(view,-25,12);
 assert.equal(effect.id,'bl-motion-layout-slide');
 assert.equal(calls.at(-1).frames[0].transform,'translate(-25px,12px)');
 assert.equal(calls.at(-1).frames[1].transform,'none');
 assert.equal(calls.at(-1).options.duration,240);
 assert.equal(calls.at(-1).options.fill,'backwards');
 root.BLMotionPlus.setEnabled(false);
 assert.equal(calls.at(-1).cancelled,true);
 for(const config of [{reduced:true},{hidden:true},{off:true}]){
   const probe=harness(config);
   assert.equal(probe.root.BLMotionPlus.layoutSlide(probe.view,24,12),null);
 }
});

test('Overview page slides follow direction, shared timing and cancellation',()=>{
 const h=harness();
 h.root.getComputedStyle=()=>({getPropertyValue:()=> '420ms'});
 for(const [kind,x] of [['page-next',48],['page-prev',-48]]){
   const animation=h.root.BLMotionPlus.play(kind,h.view);
   const call=h.calls.at(-1);
   assert.equal(call.frames[0].transform,`translate3d(${x}px,0,0)`);
   assert.equal(call.frames[1].transform,'translate3d(0,0,0)');
   assert.equal(call.options.duration,420);
   assert.equal(call.options.fill,'none','no persistent transform after the slide');
   assert.equal(call.options.iterations,undefined,'page slides never loop');
   animation.cancel();assert.equal(call.cancelled,true);
 }
 h.root.BLMotionPlus.play('page-next',h.view);
 h.root.BLMotionPlus.setEnabled(false);
 assert.equal(h.calls.at(-1).cancelled,true,'disabling motion cancels an in-flight slide');
});

test('Overview page slides respect motion and visibility preferences',()=>{
 for(const config of [{reduced:true},{hidden:true},{off:true}]){
   const h=harness(config);
   assert.equal(h.root.BLMotionPlus.play('page-next',h.view),null);
   assert.equal(h.root.BLMotionPlus.play('page-prev',h.view),null);
   assert.equal(h.calls.length,0);
 }
 const h=harness();h.doc.body.dataset.activeTab='overview';
 h.doc.documentElement.dataset.overviewMotion='paused';
 assert.equal(h.root.BLMotionPlus.play('page-next',h.view),null);
 h.doc.documentElement.dataset.overviewMotion='playing';h.view.hidden=true;
 assert.equal(h.root.BLMotionPlus.play('page-prev',h.view),null);
});

test('KPI counter does not overlap Motion+ and returns the exact canonical string',()=>{
 const frames=[],el={textContent:'726.300',getBoundingClientRect:()=>({width:80,bottom:25,top:5})};
 const view={querySelectorAll:()=>[el]};
 const document={documentElement:{dataset:{}},querySelector:()=>view,addEventListener(){}};
 const window={document,innerHeight:800,matchMedia:()=>({matches:false}),
   requestAnimationFrame:callback=>frames.push(callback),setTimeout(){}};
 vm.runInNewContext(read('kpi-motion.js'),{window,performance:{now:()=>0}});
 window.BLKpiMotion.run(view);
 assert.equal(frames.length,1);
 frames.shift()(0);
 frames.shift()(320);
 window.BLKpiMotion.run(view);
 assert.equal(frames.length,1,'a second motion trigger must not restart an in-flight counter');
 frames.shift()(700);
 assert.equal(el.textContent,'726.300');
 window.BLKpiMotion.run(view);
 assert.equal(frames.length,0,'finished values are not restarted');
});
test('KPI counter drops out if its cell is rerendered during animation',()=>{
 const frames=[],el={textContent:'726.300',getBoundingClientRect:()=>({width:80,bottom:25,top:5})};
 const view={querySelectorAll:()=>[el]};
 const document={documentElement:{dataset:{}},querySelector:()=>view,addEventListener(){}};
 const window={document,innerHeight:800,matchMedia:()=>({matches:false}),
   requestAnimationFrame:callback=>frames.push(callback),setTimeout(){}};
 vm.runInNewContext(read('kpi-motion.js'),{window,performance:{now:()=>0}});
 window.BLKpiMotion.run(view);
 frames.shift()(0);el.textContent='4.000';frames.shift()(300);
 assert.equal(el.textContent,'4.000','canonical source wins over the abandoned animation');
});

test('content reflow interpolates height, cancels interrupted motion and respects selection and preferences',()=>{
 const h=harness();h.flush();h.calls.length=0;
 const node=h.view;
 const first=h.root.BLMotionPlus.reflow(node,{top:0,height:60});
 assert.ok(first);
 assert.equal(h.calls[0].frames[0].height,'60px');
 assert.equal(h.calls[0].frames[1].height,'30px');
 assert.equal(h.calls[0].options.duration,390);
 h.root.BLMotionPlus.reflow(node,{top:10,height:90});
 assert.equal(h.calls[0].cancelled,true,'a rapid toggle replaces the running effect');
 node.querySelector=()=>({});const count=h.calls.length;
 h.root.BLMotionPlus.reflow(node,{top:0,height:60});assert.equal(h.calls.length,count,'selected data stays still');
 for(const options of [{reduced:true},{hidden:true},{off:true}]){
  const s=harness(options);s.flush();s.root.BLMotionPlus.reflow(s.view,{top:0,height:60});assert.equal(s.calls.length,0);
 }
});

test('pivot disclosure animates a bounded set of real rows and commits the update under reduced motion',()=>{
 const h=harness();h.flush();h.calls.length=0;
 const make=(text,top)=>({textContent:text,isConnected:true,hidden:false,closest:()=>null,querySelector:()=>null,
  getBoundingClientRect:()=>({left:10,right:400,top,bottom:top+30,width:390,height:30}),
  animate(frames,options){h.calls.push({frames,options});return {addEventListener(){}};}});
 const table={querySelector:()=>null,tBodies:[{rows:[make('group',20),make('total',50)]}]};
 let updated=0;
 h.root.BLMotionPlus.pivotChange(table,()=>{updated++;table.tBodies[0].rows=[make('group',20),...Array.from({length:100},(_,i)=>make('new'+i,50+i*30)),make('total',3080)];});
 assert.equal(updated,1);assert.ok(h.calls.length>0&&h.calls.length<=8);
 assert.ok(h.calls.every(call=>call.options.duration===390));
 const reduced=harness({reduced:true});reduced.flush();
 reduced.root.BLMotionPlus.pivotChange(table,()=>updated++);assert.equal(updated,2);assert.equal(reduced.calls.length,0);
});

test('Akış selection animates only the checkbox fill with shared cancellation and motion guards',()=>{
 const h=harness();h.flush();h.calls.length=0;
 assert.ok(h.root.BLMotionPlus.play('row-select',h.cells[0]));
 assert.equal(h.calls[0].options.pseudoElement,'::before');assert.equal(h.calls[0].options.duration,360);
 assert.deepEqual(Array.from(h.calls[0].frames,f=>f.transform),['scaleY(0)','scaleY(1)']);
 h.root.BLMotionPlus.play('row-deselect',h.cells[0]);
 assert.deepEqual(Array.from(h.calls[1].frames,f=>f.transform),['scaleY(1)','scaleY(0)']);
 for(const config of [{off:true},{reduced:true},{hidden:true}]){const quiet=harness(config);quiet.flush();assert.equal(quiet.root.BLMotionPlus.play('row-select',quiet.cells[0]),null);}
});
