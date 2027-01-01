import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { webcrypto } from 'node:crypto';
const require = createRequire(import.meta.url);
globalThis.SingulyarTrustedDeviceKeys = require('../js/trusted-device-keys.js');
const T = require('../js/wallet-transaction-protocol.js');
const G = require('../js/wallet-spend-guard.js');

async function identity(deviceId) {
  const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  return {
    deviceId,
    privateKey: pair.privateKey,
    publicJwk: await webcrypto.subtle.exportKey('jwk', pair.publicKey)
  };
}

test('empty registry accepts first spend and rejects duplicate', () => {
  let reg = G.createRegistry();
  const a = G.record(reg, 'fp-aaa', 'spend-1', { offerId: 'o1', amountMinor: 100, currency: 'RUB', recordedAt: 1 });
  assert.equal(a.ok, true);
  reg = a.registry;
  const dup = G.record(reg, 'fp-aaa', 'spend-1', { offerId: 'o2', amountMinor: 100, currency: 'RUB', recordedAt: 2 });
  assert.equal(dup.ok, false);
  assert.equal(dup.reason, 'double_spend');
  assert.equal(G.record(reg, 'fp-aaa', 'spend-2', { offerId: 'o3' }).ok, true);
  assert.equal(G.record(reg, 'fp-bbb', 'spend-1', { offerId: 'o4' }).ok, true);
});

test('merge is deterministic and rejects conflicting spend on same key', () => {
  let local = G.record(G.createRegistry(), 'fp-shared', 'slot-x', { offerId: 'offer-A', amountMinor: 500, currency: 'EUR' }).registry;
  let remote = G.record(G.createRegistry(), 'fp-shared', 'slot-x', { offerId: 'offer-B', amountMinor: 500, currency: 'EUR' }).registry;
  const merged = G.merge(local, remote);
  assert.equal(merged.ok, false);
  assert.equal(merged.rejected.length, 1);
  assert.equal(merged.rejected[0].reason, 'double_spend');
  assert.equal(merged.rejected[0].localOfferId, 'offer-A');
  assert.equal(merged.rejected[0].remoteOfferId, 'offer-B');
  assert.equal(merged.registry.conflicts.length, 1);
  assert.equal(G.check(merged.registry, 'fp-shared', 'slot-y').reason, 'device_quarantined');
  const snap = G.exportSnapshot(merged.registry);
  const restored = G.importSnapshot(G.createRegistry(), snap);
  assert.equal(restored.ok, false);
  assert.equal(G.check(restored.registry, 'fp-shared', 'slot-y').reason, 'device_quarantined');
});

test('merge is idempotent for the same offerId', () => {
  let local = G.record(G.createRegistry(), 'fp-1', 's1', { offerId: 'same' }).registry;
  let remote = G.record(G.createRegistry(), 'fp-1', 's1', { offerId: 'same' }).registry;
  const merged = G.merge(local, remote);
  assert.equal(merged.ok, true);
  assert.equal(merged.rejected.length, 0);
});


test('import preserves conflicting duplicate slots inside one snapshot', () => {
  const snap = {
    protocol: 'singulyar.spend-guard/1',
    slots: [
      { keyFingerprint: 'fp-dup', spendId: 'slot-1', offerId: 'offer-A' },
      { keyFingerprint: 'fp-dup', spendId: 'slot-1', offerId: 'offer-B' }
    ],
    conflicts: [],
    quarantined: []
  };
  const imported = G.importSnapshot(G.createRegistry(), snap);
  assert.equal(imported.ok, false);
  assert.equal(imported.rejected.length, 0);
  assert.equal(imported.registry.conflicts.length, 1);
  assert.equal(G.check(imported.registry, 'fp-dup', 'slot-2').reason, 'device_quarantined');
  const roundTrip = G.importSnapshot(G.createRegistry(), G.exportSnapshot(imported.registry));
  assert.equal(roundTrip.ok, false);
  assert.equal(G.check(roundTrip.registry, 'fp-dup', 'slot-2').reason, 'device_quarantined');
});
test('same offerId with changed amount or currency is a spend-slot conflict', () => {\n  const local = G.record(G.createRegistry(), 'fp-equiv', 'slot-e', { offerId: 'offer-same', amountMinor: 100, currency: 'EUR' }).registry;\n  const amountConflict = G.merge(local, G.record(G.createRegistry(), 'fp-equiv', 'slot-e', { offerId: 'offer-same', amountMinor: 200, currency: 'EUR' }).registry);\n  assert.equal(amountConflict.ok, false);\n  assert.equal(amountConflict.registry.conflicts.length, 1);\n  assert.equal(G.check(amountConflict.registry, 'fp-equiv', 'slot-next').reason, 'device_quarantined');\n  const snapshot = { protocol: 'singulyar.spend-guard/1', slots: [\n    { keyFingerprint: 'fp-equiv', spendId: 'slot-e', offerId: 'offer-same', amountMinor: 100, currency: 'EUR' },\n    { keyFingerprint: 'fp-equiv', spendId: 'slot-e', offerId: 'offer-same', amountMinor: 100, currency: 'USD' }\n  ] };\n  const imported = G.importSnapshot(G.createRegistry(), snapshot);\n  assert.equal(imported.ok, false);\n  assert.equal(G.check(imported.registry, 'fp-equiv', 'slot-next').reason, 'device_quarantined');\n});\n\ntest('export/import snapshot preserves slots and detects conflict', () => {
  let reg = G.record(G.createRegistry(), 'fp-z', 'sid-1', { offerId: 'o1', amountMinor: 10, currency: 'USD' }).registry;
  const snap = G.exportSnapshot(reg);
  assert.equal(snap.protocol, 'singulyar.spend-guard/1');
  assert.equal(snap.slots.length, 1);
  const imp = G.importSnapshot(G.createRegistry(), snap);
  assert.equal(imp.ok, true);
  assert.equal(G.check(imp.registry, 'fp-z', 'sid-1').ok, false);
  const conflict = G.importSnapshot(reg, {
    protocol: 'singulyar.spend-guard/1',
    slots: [{ keyFingerprint: 'fp-z', spendId: 'sid-1', offerId: 'other' }]
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.rejected[0].reason, 'double_spend');
});

test('two devices with same restored key cannot both commit the same spendId', async () => {
  const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const publicJwk = await webcrypto.subtle.exportKey('jwk', pair.publicKey);
  const fp = await SingulyarTrustedDeviceKeys.fingerprint(publicJwk);
  const deviceA = { deviceId: 'dev-A', privateKey: pair.privateKey, publicJwk };
  const deviceB = { deviceId: 'dev-B', privateKey: pair.privateKey, publicJwk };
  const receiver = await identity('receiver-01');
  const registry = {
    'dev-A': { fingerprint: fp, publicJwk },
    'dev-B': { fingerprint: fp, publicJwk },
    'receiver-01': {
      fingerprint: await SingulyarTrustedDeviceKeys.fingerprint(receiver.publicJwk),
      publicJwk: receiver.publicJwk
    }
  };
  const sharedSpendId = 'shared-restored-slot-42';
  const base = {
    id: 'offer-from-A', fromDeviceId: 'dev-A', toDeviceId: receiver.deviceId,
    amountMinor: 1500, currency: 'RUB', createdAt: 1000, expiresAt: 50000, spendId: sharedSpendId
  };
  const offerA = await T.createOffer(base, deviceA, deviceA.privateKey, deviceA.publicJwk);
  const ackA = await T.acceptOffer(offerA, receiver, 2000, receiver.privateKey, receiver.publicJwk, registry);
  const commitA = await T.finalizeOffer(offerA, ackA, deviceA, 2100, deviceA.privateKey, deviceA.publicJwk, registry);
  const verifiedA = await T.verifyCommit(commitA, registry, 2200);
  assert.equal(verifiedA.ok, true);
  assert.equal(verifiedA.spendId, sharedSpendId);
  let spendReg = G.createRegistry();
  const recA = G.recordFromCommit(spendReg, verifiedA, fp);
  assert.equal(recA.ok, true);
  spendReg = recA.registry;

  const baseB = { ...base, id: 'offer-from-B', fromDeviceId: 'dev-B' };
  const offerB = await T.createOffer(baseB, deviceB, deviceB.privateKey, deviceB.publicJwk);
  const ackB = await T.acceptOffer(offerB, receiver, 3000, receiver.privateKey, receiver.publicJwk, registry);
  const commitB = await T.finalizeOffer(offerB, ackB, deviceB, 3100, deviceB.privateKey, deviceB.publicJwk, registry);
  const verifiedB = await T.verifyCommit(commitB, registry, 3200);
  assert.equal(verifiedB.ok, true);
  const recB = G.recordFromCommit(spendReg, verifiedB, fp);
  assert.equal(recB.ok, false);
  assert.equal(recB.reason, 'double_spend');
});

test('different spendIds under same restored key are allowed', async () => {
  const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const publicJwk = await webcrypto.subtle.exportKey('jwk', pair.publicKey);
  const fp = await SingulyarTrustedDeviceKeys.fingerprint(publicJwk);
  const sender = { deviceId: 's1', privateKey: pair.privateKey, publicJwk };
  const receiver = await identity('r1');
  const registry = {
    s1: { fingerprint: fp, publicJwk },
    r1: { fingerprint: await SingulyarTrustedDeviceKeys.fingerprint(receiver.publicJwk), publicJwk: receiver.publicJwk }
  };
  let spendReg = G.createRegistry();
  for (const slot of ['slot-1', 'slot-2']) {
    const input = {
      id: 'offer-' + slot, fromDeviceId: 's1', toDeviceId: 'r1', amountMinor: 100, currency: 'USD',
      createdAt: 1, expiresAt: 99999, spendId: slot
    };
    const offer = await T.createOffer(input, sender, sender.privateKey, sender.publicJwk);
    const ack = await T.acceptOffer(offer, receiver, 10, receiver.privateKey, receiver.publicJwk, registry);
    const commit = await T.finalizeOffer(offer, ack, sender, 20, sender.privateKey, sender.publicJwk, registry);
    const v = await T.verifyCommit(commit, registry, 30);
    assert.equal(v.ok, true);
    const r = G.recordFromCommit(spendReg, v, fp);
    assert.equal(r.ok, true, slot);
    spendReg = r.registry;
  }
});
