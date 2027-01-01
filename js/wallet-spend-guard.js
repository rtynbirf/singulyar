/* СИНГУЛЯР ·25 — spend guard. Conflict is sticky and quarantines the key fingerprint. */
(function (root) {
  'use strict';
  function text(v) { return typeof v === 'string' && v.trim().length > 0; }
  function norm(v) { return String(v).trim().toLowerCase(); }
  function keyOf(fp, id) { return norm(fp) + '\\0' + String(id).trim(); }
  function createRegistry() {
    return Object.freeze({ protocol:'singulyar.spend-guard/1', used:Object.freeze({}), conflicts:Object.freeze([]), quarantined:Object.freeze({}) });
  }
  function check(reg, fp, id) {
    if (!text(fp)) return {ok:false,reason:'missing_key_fingerprint'};
    if (!text(id)) return {ok:false,reason:'missing_spend_id'};
    if (Object.prototype.hasOwnProperty.call((reg && reg.quarantined)||{}, norm(fp))) return {ok:false,reason:'device_quarantined',conflicts:reg.quarantined[norm(fp)]};
    if (Object.prototype.hasOwnProperty.call((reg && reg.used)||{}, keyOf(fp,id))) return {ok:false,reason:'double_spend',keyFingerprint:norm(fp),spendId:String(id).trim()};
    return {ok:true};
  }
  function record(reg, fp, id, meta) {
    var c=check(reg,fp,id); if(!c.ok)return c;
    var used=Object.assign({},(reg&&reg.used)||{}), k=keyOf(fp,id);
    used[k]=Object.freeze({keyFingerprint:norm(fp),spendId:String(id).trim(),recordedAt:meta&&Number.isSafeInteger(meta.recordedAt)?meta.recordedAt:0,offerId:meta&&text(meta.offerId)?meta.offerId.trim():'',amountMinor:meta&&Number.isSafeInteger(meta.amountMinor)?meta.amountMinor:0,currency:meta&&text(meta.currency)?meta.currency.trim():''});
    return {ok:true,registry:Object.freeze({protocol:'singulyar.spend-guard/1',used:Object.freeze(used),conflicts:Object.freeze(((reg&&reg.conflicts)||[]).slice()),quarantined:Object.freeze(Object.assign({},(reg&&reg.quarantined)||{}))})};
  }
  function merge(local, remote) {
    var base=local&&local.used?local:createRegistry(), incoming=(remote&&remote.used)||{}, current=base;
    var rejected=[], conflicts=((base.conflicts)||[]).slice(), quarantined=Object.assign({},base.quarantined||{});
    Object.keys(incoming).sort().forEach(function(k){
      var e=incoming[k]; if(!e||!text(e.keyFingerprint)||!text(e.spendId))return;
      var existing=(current.used||{})[keyOf(e.keyFingerprint,e.spendId)];
      if(existing){
        if(existing.offerId && e.offerId && existing.offerId===e.offerId && existing.amountMinor===e.amountMinor && existing.currency===e.currency)return;
        var conflict={reason:'double_spend',keyFingerprint:norm(e.keyFingerprint),spendId:e.spendId,localOfferId:existing.offerId||'',remoteOfferId:e.offerId||'',localAmountMinor:existing.amountMinor||0,remoteAmountMinor:e.amountMinor||0,localCurrency:existing.currency||'',remoteCurrency:e.currency||''};
        rejected.push(conflict); conflicts.push(conflict);
        quarantined[norm(e.keyFingerprint)]=(quarantined[norm(e.keyFingerprint)]||[]).concat([conflict]);
        return;
      }
      var result=record(current,e.keyFingerprint,e.spendId,e);
      if(result.ok)current=result.registry;
    });
    /* Merge quarantine/conflict state from remote too; never let a later merge unquarantine. */
    (remote&&remote.conflicts||[]).forEach(function(c){conflicts.push(c);});
    Object.keys((remote&&remote.quarantined)||{}).forEach(function(fp){
      quarantined[fp]=(quarantined[fp]||[]).concat(remote.quarantined[fp]||[]);
    });
    var registry=Object.freeze({protocol:'singulyar.spend-guard/1',used:Object.freeze(Object.assign({},current.used||{})),conflicts:Object.freeze(conflicts),quarantined:Object.freeze(quarantined)});
    return Object.freeze({ok:rejected.length===0 && Object.keys(quarantined).length===0,registry:registry,rejected:Object.freeze(rejected)});
  }
  function recordFromCommit(reg, verified, fp) {
    if(!verified||!verified.ok)return {ok:false,reason:'invalid_commit'};
    var offer=verified.offer||{}, id=verified.spendId||offer.spendId;
    if(!text(id))return {ok:false,reason:'missing_spend_id'};
    return record(reg,fp,id,{recordedAt:verified.committedAt||0,offerId:offer.id,amountMinor:offer.amountMinor,currency:offer.currency});
  }
  function exportSnapshot(reg) {
    var used=(reg&&reg.used)||{};
    return Object.freeze({protocol:'singulyar.spend-guard/1',exportedAt:0,slots:Object.freeze(Object.keys(used).sort().map(function(k){return used[k];})),conflicts:Object.freeze(((reg&&reg.conflicts)||[]).slice()),quarantined:Object.freeze(Object.keys((reg&&reg.quarantined)||{}).sort())});
  }
  function importSnapshot(local,snap) {
    if(!snap||snap.protocol!=='singulyar.spend-guard/1'||!Array.isArray(snap.slots))return {ok:false,reason:'invalid_spend_snapshot'};
    var used={}, duplicateConflicts=[];
    snap.slots.forEach(function(e){
      if(!e||!text(e.keyFingerprint)||!text(e.spendId))throw new Error('invalid_spend_slot');
      var k=keyOf(e.keyFingerprint,e.spendId), normalized={keyFingerprint:norm(e.keyFingerprint),spendId:String(e.spendId).trim(),recordedAt:Number.isSafeInteger(e.recordedAt)?e.recordedAt:0,offerId:text(e.offerId)?e.offerId.trim():'',amountMinor:Number.isSafeInteger(e.amountMinor)?e.amountMinor:0,currency:text(e.currency)?e.currency.trim():''};
      if(used[k]){
        if(used[k].offerId!==normalized.offerId || used[k].amountMinor!==normalized.amountMinor || used[k].currency!==normalized.currency){
          var conflict={reason:'double_spend',keyFingerprint:normalized.keyFingerprint,spendId:normalized.spendId,localOfferId:used[k].offerId,remoteOfferId:normalized.offerId,localAmountMinor:used[k].amountMinor,remoteAmountMinor:normalized.amountMinor,localCurrency:used[k].currency,remoteCurrency:normalized.currency};
          duplicateConflicts.push(conflict);
        }
        return;
      }
      used[k]=Object.freeze(normalized);
    });
    var remote={protocol:'singulyar.spend-guard/1',used:used,conflicts:(Array.isArray(snap.conflicts)?snap.conflicts:[]).concat(duplicateConflicts),quarantined:{}};
    duplicateConflicts.forEach(function(c){remote.quarantined[c.keyFingerprint]=(remote.quarantined[c.keyFingerprint]||[]).concat([c]);});
    (snap.quarantined||[]).forEach(function(fp){remote.quarantined[norm(fp)]=[{reason:'imported_quarantine'}];});
    return merge(local||createRegistry(),remote);
  }
  var api=Object.freeze({protocol:'singulyar.spend-guard/1',createRegistry:createRegistry,check:check,record:record,merge:merge,recordFromCommit:recordFromCommit,exportSnapshot:exportSnapshot,importSnapshot:importSnapshot});
  if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.SingulyarWalletSpendGuard=api;
})(typeof globalThis!=='undefined'?globalThis:this);
