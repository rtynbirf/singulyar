/* СИНГУЛЯР ·25 — guard против offline double-spend при shared restored key.
 * Чистое ядро: (keyFingerprint, spendId) используется ровно один раз.
 * Не двигает фиат, не заменяет settlement. Детерминированный reject на merge. */
(function (root) {
  'use strict';

  function text(v) {
    return typeof v === 'string' && v.trim().length > 0;
  }

  function keyOf(fingerprint, spendId) {
    return fingerprint.trim().toLowerCase() + '\0' + spendId.trim();
  }

  function createRegistry() {
    return Object.freeze({ protocol: 'singulyar.spend-guard/1', used: Object.freeze({}), conflicts: Object.freeze([]), quarantined: Object.freeze({}) });
  }

  function check(registry, keyFingerprint, spendId) {
    if (!text(keyFingerprint)) return { ok: false, reason: 'missing_key_fingerprint' };
    if (!text(spendId)) return { ok: false, reason: 'missing_spend_id' };
    var used = (registry && registry.used) || {};
    var k = keyOf(keyFingerprint, spendId);
    if (Object.prototype.hasOwnProperty.call(used, k)) {
      return {
        ok: false,
        reason: 'double_spend',
        keyFingerprint: keyFingerprint.trim().toLowerCase(),
        spendId: spendId.trim()
      };
    }
    return { ok: true };
  }

  function record(registry, keyFingerprint, spendId, meta) {
    var chk = check(registry, keyFingerprint, spendId);
    if (!chk.ok) return chk;
    var prev = (registry && registry.used) || {};
    var next = Object.assign({}, prev);
    var k = keyOf(keyFingerprint, spendId);
    next[k] = Object.freeze({
      keyFingerprint: keyFingerprint.trim().toLowerCase(),
      spendId: spendId.trim(),
      recordedAt: meta && Number.isSafeInteger(meta.recordedAt) ? meta.recordedAt : 0,
      offerId: meta && text(meta.offerId) ? meta.offerId.trim() : '',
      amountMinor: meta && Number.isSafeInteger(meta.amountMinor) ? meta.amountMinor : 0,
      currency: meta && text(meta.currency) ? meta.currency.trim() : ''
    });
    return {
      ok: true,
      registry: Object.freeze({
        protocol: 'singulyar.spend-guard/1',
        used: Object.freeze(next)
      })
    };
  }

  function merge(local, remote) {
    var base = (local && local.used) ? local : createRegistry();
    var incoming = (remote && remote.used) || {};
    var keys = Object.keys(incoming).sort();
    var current = base;
    var rejected = [];\n    var conflicts = Array.isArray(base.conflicts) ? base.conflicts.slice() : [];\n    var quarantined = Object.assign({}, base.quarantined || {});
    for (var i = 0; i < keys.length; i++) {
      var entry = incoming[keys[i]];
      if (!entry || !text(entry.keyFingerprint) || !text(entry.spendId)) continue;
      var chk = check(current, entry.keyFingerprint, entry.spendId);
      if (!chk.ok) {
        var existing = current.used[keyOf(entry.keyFingerprint, entry.spendId)];
        if (existing && existing.offerId && entry.offerId && existing.offerId === entry.offerId) {
          continue;
        }
        rejected.push({
          reason: 'double_spend',
          keyFingerprint: entry.keyFingerprint,
          spendId: entry.spendId,
          localOfferId: existing ? existing.offerId : '',
          remoteOfferId: entry.offerId || ''
        });
        continue;
      }
      var res = record(current, entry.keyFingerprint, entry.spendId, entry);
      if (res.ok) current = res.registry;
    }
    return Object.freeze({
      ok: rejected.length === 0,
      registry: current,
      rejected: Object.freeze(rejected.slice())
    });
  }

  function recordFromCommit(spendRegistry, commitVerifyResult, keyFingerprint) {
    if (!commitVerifyResult || !commitVerifyResult.ok) {
      return { ok: false, reason: 'invalid_commit' };
    }
    var spendId = commitVerifyResult.spendId || (commitVerifyResult.offer && commitVerifyResult.offer.spendId);
    if (!text(spendId)) return { ok: false, reason: 'missing_spend_id' };
    if (!text(keyFingerprint)) return { ok: false, reason: 'missing_key_fingerprint' };
    return record(spendRegistry, keyFingerprint, spendId, {
      recordedAt: commitVerifyResult.committedAt || 0,
      offerId: commitVerifyResult.offer && commitVerifyResult.offer.id,
      amountMinor: commitVerifyResult.offer && commitVerifyResult.offer.amountMinor,
      currency: commitVerifyResult.offer && commitVerifyResult.offer.currency
    });
  }

  function exportSnapshot(registry) {
    var used = (registry && registry.used) || {};
    var list = Object.keys(used).sort().map(function (k) { return used[k]; });
    return Object.freeze({
      protocol: 'singulyar.spend-guard/1',
      exportedAt: 0,
      slots: Object.freeze(list),\n      conflicts: Object.freeze((registry && registry.conflicts || []).slice()),\n      quarantined: Object.freeze(Object.keys((registry && registry.quarantined) || {}).sort())
    });
  }

  function importSnapshot(local, snapshot) {
    if (!snapshot || snapshot.protocol !== 'singulyar.spend-guard/1') {
      return { ok: false, reason: 'invalid_spend_snapshot' };
    }
    var remoteUsed = {};
    var slots = Array.isArray(snapshot.slots) ? snapshot.slots : [];
    for (var i = 0; i < slots.length; i++) {
      var s = slots[i];
      if (!s || !text(s.keyFingerprint) || !text(s.spendId)) continue;
      remoteUsed[keyOf(s.keyFingerprint, s.spendId)] = Object.freeze({
        keyFingerprint: s.keyFingerprint.trim().toLowerCase(),
        spendId: s.spendId.trim(),
        recordedAt: Number.isSafeInteger(s.recordedAt) ? s.recordedAt : 0,
        offerId: text(s.offerId) ? s.offerId.trim() : '',
        amountMinor: Number.isSafeInteger(s.amountMinor) ? s.amountMinor : 0,
        currency: text(s.currency) ? s.currency.trim() : ''
      });
    }
    return merge(local || createRegistry(), { protocol: 'singulyar.spend-guard/1', used: remoteUsed });
  }

  var api = Object.freeze({
    protocol: 'singulyar.spend-guard/1',
    createRegistry: createRegistry,
    check: check,
    record: record,
    merge: merge,
    recordFromCommit: recordFromCommit,
    exportSnapshot: exportSnapshot,
    importSnapshot: importSnapshot
  });

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SingulyarWalletSpendGuard = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
