'use strict';
const OD=require('../../public/order-decision-engine');
const Rules=require('../../public/cp-rules-engine');
const CP=require('../../public/cp-readiness-engine');
const {hash,error}=require('./operation-utils');
// v7.0.290 — managedRules(): Moderatörün tüm kullanıcılara yayımladığı set.
// Çalışan kural listesi ekrandakiyle aynı katmanlardan kurulur.
// 2026-12 — CP Checklist kaldırıldı: tek kural deposu lcw.cp.rules.priority.v1.
// Eski checklist kuralları ve onlara bağlı kurallar Rules.effectiveRules
// içindeki dropChecklistRules ile düşer; kalıcı kopya bir sonraki kayıtta küçülür.
const PRIORITY_KEY='lcw.cp.rules.priority.v1';
function createCpRulePreferences(preferences,userAccess,managedRules=()=>null) {
  function context(profile){
    // Assistant settings are personal keys; only rule stores belong to the
    // inherited workspace categories supported by Buyer Log.
    const effective=preferences.load(profile.id).entries;
    const read=key=>{try{return effective[key]?.value?JSON.parse(effective[key].value):{};}catch(_){throw error('OFFICE_RULE_STORE_UNREADABLE',409);}};
    const assistant=read('lcw.cp.assistant.v1');
    return {settings:{...CP.DEFAULT_SETTINGS,targetType:assistant.settings?.targetType==='inStore'?'inStore':'retail'}};
  }
  function snapshot(profile) {
    const key=PRIORITY_KEY,personal=preferences.load(profile.id),effective=preferences.effectiveWorkspaceEntries(profile.id,userAccess.roleWorkspaceEntries?.(profile)||{});
    const entry=effective.entries[key],own=personal.entries[key]||null;
    let payload={version:1,rules:[],deletedRuleIds:[]};
    if(entry?.value){try{payload=JSON.parse(entry.value);}catch(_){throw error('OFFICE_RULE_STORE_UNREADABLE',409);}}
    if(!payload||!Array.isArray(payload.rules))throw error('OFFICE_RULE_STORE_UNREADABLE',409);
    const managed=managedRules();
    const priorityCatalog=OD.effectivePriorityCatalog(payload.priorityCatalog,managed?.priorityCatalog);
    return {key,own,payload,priorityCatalog,rules:Rules.effectiveRules(payload.rules,payload.deletedRuleIds||[],managed).filter(r=>r.kind==='priority'),hash:hash(JSON.stringify({own,entry,deletion:personal.deletions[key]||null}))};
  }
  function saveRule(profile,rule,before,options={}) {
    if(snapshot(profile).hash!==before.hash)throw error('OFFICE_PREVIEW_CHANGED',409);
    if(before.rules.some(r=>r.id===rule.id&&r.managed===true))throw error('OFFICE_RULE_MANAGED',409);
    const rules=before.rules.filter(r=>r.id!==rule.id&&r.managed!==true).concat(rule);
    if(rules.length>100)throw error('OFFICE_RULE_CAPACITY',413);
    const payload={...before.payload,version:1,rules,deletedRuleIds:(before.payload.deletedRuleIds||[]).filter(id=>id!==rule.id)};
    const saved=preferences.applyEntryChanges(profile.id,{[before.key]:JSON.stringify(payload)},[],{expectedEntries:{[before.key]:before.own},assertAuthority:options.assertAuthority});
    if(saved.rejected.length)throw error('OFFICE_RULE_SAVE_FAILED',409);
    const after=snapshot(profile);
    if(JSON.stringify(after.rules.find(r=>r.id===rule.id))!==JSON.stringify(rule))throw error('OFFICE_RULE_VERIFY_FAILED',409);
    return {verified:true,ruleId:rule.id,scope:'owner-personal-cp-rules',entries:{[before.key]:saved.entries[before.key]},rollbackToken:{kind:'priority',key:before.key,before:before.own,after:saved.entries[before.key]}};
  }
  function restoreRule(profile,token,options={}) {
    if(token.key!==PRIORITY_KEY)throw error('OFFICE_ROLLBACK_INVALID',422);
    const set=token.before?{[token.key]:token.before.value}:{},remove=token.before?[]:[token.key];
    const saved=preferences.applyEntryChanges(profile.id,set,remove,{expectedEntries:{[token.key]:token.after},assertAuthority:options.assertAuthority});
    return {verified:true,restored:true,entries:token.before?{[token.key]:saved.entries[token.key]}:{},removed:remove};
  }
  return {ruleSnapshot:snapshot,saveRule,restoreRule,context};
}
module.exports={createCpRulePreferences};
