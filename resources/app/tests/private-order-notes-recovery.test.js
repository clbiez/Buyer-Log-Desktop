'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path'), os=require('node:os'), vm=require('node:vm');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'private-note-'));
process.env.BUYER_LOG_SERVER_DATA_ROOT=root;
test.after(()=>fs.rmSync(root,{recursive:true,force:true}));
const prefs=require('../server/lib/user-preferences');
const source=name=>fs.readFileSync(path.join(__dirname,'..',name),'utf8');
const storage=source('public/user-storage.js'),server=source('server/server.js');
const key=require('../public/private-order-notes').keyFor('1|DEMO|A');
function client(owner, options={}){
  const calls=[], logs=[], values=new Map(), routes={};
  const app=Object.fromEntries(['get','put','post'].map(m=>[m,(url,...handlers)=>routes[m+url]=handlers.at(-1)]));
  const userAccess={sessionProfile:req=>req.currentUser,roleWorkspaceEntriesAsync:async()=>({})};
  vm.runInNewContext(server.slice(server.indexOf("app.get('/api/user-preferences'"),server.indexOf('const USER_WORKSPACE_MODULES')),{
    app,express:{json:()=>null},userAccess,userPreferences:prefs,apiError:(res,e)=>res.status(e.statusCode||500).json({code:e.code})
  });
  async function fetch(url,init={}){
    const method=(init.method||'GET').toLowerCase();
    calls.push(method+url);
    const res={statusCode:200,status(n){this.statusCode=n;return this;},set(){return this;},json(data){this.data=data;}};
    const req={currentUser:{id:options.session||owner},body:JSON.parse(init.body||'{}')};
    await routes[method+url](req,res);
    return {ok:res.statusCode===200,status:res.statusCode,json:async()=>res.data};
  }
  const window={BLPerf:{mark:name=>logs.push(name)},BL_USER_CONTEXT:{id:owner},localStorage:{
    get length(){return values.size;},key:i=>[...values.keys()][i],getItem:k=>values.get(k)??null,removeItem:k=>values.delete(k),
    setItem(k,v){if(options.full)throw Object.assign(new Error('sensitive text'),{name:'QuotaExceededError'});values.set(k,v);}
  }};
  vm.runInNewContext(storage,{window,fetch:options.fetch||fetch,console:{warn:(...parts)=>logs.push(parts.join(' '))}});
  return {api:window.BLStorage,logs,calls,values,window};
}
test('full local quota does not block an acknowledged private save, reload or deletion',async()=>{
  const options={full:true},c=client('alice',options);
  await c.api.savePrivateNote(key,'sensitive text','alice');
  assert.equal(c.api.getItem(key),'sensitive text');
  assert.equal(prefs.load('alice').entries[key].value,'sensitive text');
  assert.ok(c.logs.join().includes('QuotaExceededError'));
  assert.ok(c.logs.includes('PRIVATE_NOTE_CACHE_QUOTAEXCEEDEDERROR'));
  assert.doesNotMatch(c.logs.join(),/sensitive text|DEMO|alice/);
  await c.api.flushPending();
  assert.deepEqual(c.calls,['put/api/user-preferences']);
  const fresh=client('alice',options);
  await fresh.api.hydrate();
  assert.equal(fresh.api.getItem(key),'sensitive text');
  await fresh.api.savePrivateNote(key,'','alice');
  assert.equal(fresh.api.getItem(key),null);
  assert.ok(prefs.load('alice').deletions[key]);
  await fresh.api.hydrate();
  assert.equal(fresh.api.getItem(key),null);
});
test('an earlier uncacheable preference cannot interrupt note hydration or resurrect stale text',async()=>{
  const opts={},c=client('bob',opts);
  await c.api.savePrivateNote(key,'old','bob');
  const next=client('bob',{full:true});
  next.values.set(next.api.actualKey(key),'old');
  const future='2099-01-01T00:00:00.000Z';
  prefs.merge('bob',{'lcw.todo.pages.v1':{value:'large'},[key]:{value:'new',updatedAt:future}});
  await next.api.hydrate();
  assert.equal(next.api.getItem(key),'new');
  await assert.rejects(next.api.savePrivateNote(key,'stale','bob'),/stale/);
  assert.equal(next.api.getItem(key),'new');
});
test('session and renderer owner must both match for writes and deletes',async()=>{
  const c=client('alice',{session:'other'});
  for(const value of ['private',''])await assert.rejects(c.api.savePrivateNote(key,value,'alice'));
  assert.equal(prefs.load('other').entries[key],undefined);
  assert.equal(prefs.load('other').deletions[key],undefined);
  c.window.BL_USER_CONTEXT.id='other';
  await assert.rejects(c.api.savePrivateNote(key,'private','alice'));
  assert.equal(c.calls.length,2);
});
test('unconfirmed responses never replace an existing note, including deletion',async()=>{
  for(const payload of [{ok:false,status:500},{ok:true,json:async()=>({})},{ok:true,json:async()=>({ok:true,rejected:[{key,reason:'deleted'}]})}]){
    const c=client('a',{fetch:async()=>payload});
    c.values.set(c.api.actualKey(key),'old');
    for(const value of ['new',''])await assert.rejects(c.api.savePrivateNote(key,value,'a'));
    assert.equal(c.api.getItem(key),'old');
  }
});
test('late startup response cannot roll back a confirmed save or restore a deletion',async()=>{
  for(const value of ['new','']){
    let finish;
    const c=client('a',{fetch:async(url,init)=>{
      if(!init.method)return new Promise(resolve=>{finish=resolve;});
      return {ok:true,json:async()=>({ok:true,updatedAt:new Date().toISOString(),rejected:[]})};
    }});
    const pending=c.api.hydrate();
    await c.api.savePrivateNote(key,value,'a');
    finish({ok:true,json:async()=>({entries:{[key]:{value:'obsolete',updatedAt:'2099'}}})});
    await pending;
    assert.equal(c.api.getItem(key),value||null);
  }
});

test('editor keeps a failed draft in this tab, retries once and separates rendering errors',async()=>{
  const c=client('ui',{fetch:async()=>({ok:false,status:500})});
  const drafts=new Map(), events={}, warnings=[];
  const document={
    addEventListener:(name,fn)=>{events[name]=fn;},
    getElementById:()=>null,body:{appendChild(){}},
    createElement(){
      const controls={};
      return this.modal={dataset:{},addEventListener(){},remove(){this.closed=true;},
        querySelector(selector){
          return controls[selector]??={setAttribute(){},focus(){},setSelectionRange(){},addEventListener(name,fn){this[name]=fn;}};
        }};
    },
    querySelectorAll(){throw new Error('sensitive text');}
  };
  c.window.document=document;
  c.window.sessionStorage={getItem:k=>drafts.get(k)??null,setItem:(k,v)=>drafts.set(k,v),removeItem:k=>drafts.delete(k)};
  vm.runInNewContext(source('public/private-order-notes.js'),{window:c.window,console:{warn:(...args)=>warnings.push(args.join(' '))}});
  function open(line='demo'){
    events.click({target:{closest:()=>({dataset:{blPrivateNoteKey:line}})},preventDefault(){},stopPropagation(){}});
    const modal=document.modal;
    return {modal,area:modal.querySelector('textarea'),save:modal.querySelector('.notesEditorSave').click};
  }
  const first=open();
  first.area.value='sensitive text';
  await first.save();
  assert.ok(!first.modal.closed&&!first.area.readOnly);
  assert.equal(first.area.value,'sensitive text');
  first.modal.querySelector('.notesEditorClose').click();
  assert.equal(open('second').area.value,'');
  const retry=open();
  assert.equal(retry.area.value,'sensitive text');
  let writes=0;
  c.api.savePrivateNote=async()=>{writes++;};
  await Promise.all([retry.save(),retry.save()]);
  assert.equal(writes,1);
  assert.equal(drafts.size,0);
  assert.ok(retry.modal.closed);
  assert.match(warnings.join(),/SAVE HTTP_500/);
  assert.match(warnings.join(),/RENDER/);
  assert.doesNotMatch(warnings.join(),/sensitive text/);
});
