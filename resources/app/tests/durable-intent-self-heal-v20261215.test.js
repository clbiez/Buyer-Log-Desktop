'use strict';
/* Saha 2026-12-15 (8.0.43): data/server/overrides.json için okunamayan bir yazma niyeti
   (write-recovery/<anahtar>.intent.json) 2 saat 14 dakika boyunca HER overrides yazımını
   "Recovery intent cannot be read" ile düşürdü; kullanıcının Ex-F. revizeleri sunucuya hiç
   ulaşmadı. Açılış kurtarması aynı niyeti karantinaya alıp devam ediyordu (yeniden başlatma
   sorunu "çözdü"), çalışma anı ise yazımı kalıcı olarak kilitliyordu. Sözleşme: kurtarılamayan
   önceki niyet kanıtı silinmeden karantinaya taşınır ve yeni yazım sürer; geçici Windows
   kilit hataları önce yeniden denenir. */
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),fsp=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {createDurableFileRecovery}=require('../server/lib/durable-file-recovery');
const {withFileLeaseAsync}=require('../server/lib/shared-file-transaction');

function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'bl-intent-heal-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const target=path.join(root,'overrides.json'),recovery=path.join(root,'recovery');
  fs.writeFileSync(target,JSON.stringify({_revision:7,value:'stored'}));
  const writer=createDurableFileRecovery({recoveryRoot:recovery,allowedRoots:[root]});
  return {root,target,recovery,writer};
}
// Hedef için yarım kalmış (commit edilmemiş) bir niyet bırakır ve niyet dosyasının yolunu döner.
function leaveIntent(writer,target,recovery){
  const intent=writer.prepareSync(target,Buffer.from(JSON.stringify({_revision:8,value:'unfinished'})));
  const meta=path.join(recovery,fs.readdirSync(recovery).find(name=>name.endsWith('.intent.json')));
  return {intent,meta,payload:path.join(recovery,intent.payload)};
}
function quarantined(recovery){
  const folder=path.join(recovery,'quarantine');
  const names=fs.existsSync(folder)?fs.readdirSync(folder):[];
  const log=names.includes('conflicts.jsonl')?fs.readFileSync(path.join(folder,'conflicts.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line)):[];
  return {folder,names,log};
}
const silenceDataIntegrityLog=t=>{const original=console.error;console.error=()=>{};t.after(()=>{console.error=original;});};

for(const damage of ['corrupt-json','empty','invalid-shape']){
  test(`sync write is not blocked by an unreadable prior intent (${damage}); evidence is quarantined byte-for-byte`,t=>{
    silenceDataIntegrityLog(t);
    const {target,recovery,writer}=fixture(t),{meta}=leaveIntent(writer,target,recovery);
    const bad=damage==='corrupt-json'?'{"version":1,"target":':damage==='empty'?'':JSON.stringify({version:1});
    fs.writeFileSync(meta,bad);
    writer.replaceSync(target,Buffer.from(JSON.stringify({_revision:8,value:'ex-factory revision'})));
    assert.equal(JSON.parse(fs.readFileSync(target,'utf8')).value,'ex-factory revision','new write must reach the target');
    assert.equal(fs.readdirSync(recovery).filter(name=>name.endsWith('.intent.json')).length,0,'no intent may remain to block the next write');
    const q=quarantined(recovery);
    const savedMeta=q.names.find(name=>name.endsWith('.intent.json'));
    assert.ok(savedMeta,'unreadable intent must be preserved in quarantine');
    assert.equal(fs.readFileSync(path.join(q.folder,savedMeta),'utf8'),bad,'quarantine keeps the original bytes');
    assert.ok(q.names.some(name=>name.endsWith('.payload')),'payload of the unfinished write is preserved');
    assert.equal(q.log.length,1);assert.equal(q.log[0].reason,'invalid-intent');assert.match(q.log[0].error,/Recovery intent (cannot be read|is invalid)/);
    // Sonraki yazım da sorunsuz.
    writer.replaceSync(target,Buffer.from(JSON.stringify({_revision:9,value:'next'})));
    assert.equal(JSON.parse(fs.readFileSync(target,'utf8')).value,'next');
  });
}

test('async write is not blocked by an unreadable prior intent; evidence is quarantined',async t=>{
  silenceDataIntegrityLog(t);
  const {target,recovery,writer}=fixture(t),{meta}=leaveIntent(writer,target,recovery);
  fs.writeFileSync(meta,'{broken');
  await withFileLeaseAsync(target,()=>writer.replace(target,Buffer.from('{"value":"async revision"}')));
  assert.equal(JSON.parse(await fsp.readFile(target,'utf8')).value,'async revision');
  const q=quarantined(recovery);
  assert.ok(q.names.some(name=>name.endsWith('.intent.json')));assert.ok(q.names.some(name=>name.endsWith('.payload')));
  assert.equal(q.log[0].reason,'invalid-intent');
});

test('a transient Windows lock on the intent is retried and the prior write is recovered, not quarantined',t=>{
  const {target,recovery,writer}=fixture(t),{meta}=leaveIntent(writer,target,recovery);
  const original=fs.readFileSync;let locked=2;
  fs.readFileSync=function(file,...rest){
    if(path.resolve(String(file))===path.resolve(meta)&&locked>0){locked-=1;throw Object.assign(new Error('EBUSY: resource busy or locked'),{code:'EBUSY'});}
    return original.call(this,file,...rest);
  };
  try{writer.replaceSync(target,Buffer.from(JSON.stringify({_revision:9,value:'latest'})));}finally{fs.readFileSync=original;}
  assert.equal(locked,0,'the lock was hit and retried');
  assert.equal(JSON.parse(fs.readFileSync(target,'utf8')).value,'latest');
  assert.equal(JSON.parse(fs.readFileSync(`${target}.bak`,'utf8')).value,'unfinished','prior unfinished write was completed first (normal recovery)');
  assert.equal(quarantined(recovery).names.length,0,'a transient lock must not quarantine a valid intent');
});

test('unreadable intent error names the underlying cause for field diagnosis',t=>{
  silenceDataIntegrityLog(t);
  const {target,recovery,writer}=fixture(t),{meta}=leaveIntent(writer,target,recovery);
  fs.writeFileSync(meta,'{broken');
  const result=writer.recoverSync();
  assert.equal(result.conflicts,1);
  assert.match(result.errors[0].error,/Recovery intent cannot be read: .*\[SyntaxError\]/,'cause must be visible in the log line');
});

test('a diverged target still blocks exactly one write (CAS guard is unchanged)',t=>{
  const {target,recovery,writer}=fixture(t);leaveIntent(writer,target,recovery);
  fs.writeFileSync(target,JSON.stringify({value:'external'}));
  assert.throws(()=>writer.replaceSync(target,Buffer.from('{"value":"blocked once"}')),{code:'DATA_INTEGRITY_ERROR',message:/Unresolved recovery conflict/});
  assert.equal(JSON.parse(fs.readFileSync(target,'utf8')).value,'external');
  writer.replaceSync(target,Buffer.from('{"value":"after re-read"}'));
  assert.equal(JSON.parse(fs.readFileSync(target,'utf8')).value,'after re-read');
});
