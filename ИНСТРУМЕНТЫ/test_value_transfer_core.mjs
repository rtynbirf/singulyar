import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const P = require('../js/value-transfer-core.js');

const offerInput = {
  id: 'offer-001', from: { deviceId: 'grandma-phone', label: 'Grandma' },
  to: { deviceId: 'child-phone', label: 'Grandchild' },
  amountMinor: 2000, currency: 'BRL', createdAt: 1000, expiresAt: 9000
};

test('offer is immutable and uses integer minor units', () => {
  const offer = P.createOffer(offerInput);
  assert.equal(offer.status, 'offered');
  assert.equal(offer.amountMinor, 2000);
  assert.equal(offer.currencyExponent, 2);
  assert.ok(Object.isFrozen(offer));
  assert.ok(Object.isFrozen(offer.from));
});

test('rejects fractional, zero, unsafe and invalid currency amounts', () => {
  for (const amountMinor of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => P.createOffer({ ...offerInput, amountMinor }), /amountMinor/);
  }
  assert.throws(() => P.createOffer({ ...offerInput, currency: 'brl' }), /ISO-4217/);
});

test('recipient can acknowledge; unrelated device cannot', () => {
  const offer = P.createOffer(offerInput);
  const ack = P.acknowledgeOffer(offer, { deviceId: 'child-phone' }, 'ack-001', 2000);
  assert.equal(ack.status, 'recipient_acknowledged');
  assert.equal(P.acknowledgeOffer(offer, { deviceId: 'stranger' }, 'ack-002', 2000).reason, 'wrong_recipient');
});

test('expired offer is rejected', () => {
  const offer = P.createOffer(offerInput);
  assert.equal(P.acknowledgeOffer(offer, { deviceId: 'child-phone' }, 'ack-expired', 9001).reason, 'offer_expired');
});

test('sender records only a matching recipient acknowledgement', () => {
  const offer = P.createOffer(offerInput);
  const ack = P.acknowledgeOffer(offer, { deviceId: 'child-phone' }, 'ack-001', 2000);
  const recorded = P.recordAcknowledgement(offer, ack, { deviceId: 'grandma-phone' }, 2100);
  assert.equal(recorded.status, 'recipient_acknowledged');
  assert.equal(recorded.amountMinor, 2000);
  assert.equal(recorded.currency, 'BRL');
  assert.equal(P.recordAcknowledgement(offer, ack, { deviceId: 'attacker' }, 2100).reason, 'wrong_sender');
});

test('mismatched amount or currency is rejected', () => {
  const offer = P.createOffer(offerInput);
  const ack = P.acknowledgeOffer(offer, { deviceId: 'child-phone' }, 'ack-001', 2000);
  assert.equal(P.recordAcknowledgement(offer, { ...ack, amountMinor: 2001 }, { deviceId: 'grandma-phone' }, 2100).reason, 'acknowledgement_mismatch');
  assert.equal(P.recordAcknowledgement(offer, { ...ack, currency: 'CNY' }, { deviceId: 'grandma-phone' }, 2100).reason, 'acknowledgement_mismatch');
});

test('JPY minor-unit exponent is zero', () => {
  const offer = P.createOffer({ ...offerInput, currency: 'JPY', amountMinor: 20 });
  assert.equal(offer.currencyExponent, 0);
});


test('device identity never falls back to a matching display label', () => {
  const target = { deviceId: 'receiver-01', label: 'Grandma' };
  assert.equal(P.samePartyDevice({ deviceId: 'receiver-01', label: 'Other name' }, target), true);
  assert.equal(P.samePartyDevice({ deviceId: 'attacker-99', label: 'Grandma' }, target), false);
  assert.equal(P.samePartyDevice({ label: 'Grandma' }, target), false);
  assert.equal(P.samePartyDevice({ deviceId: 'attacker-99', label: 'Grandma' }, { label: 'Grandma' }), true);
});
