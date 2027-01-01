/**
 * СИНГУЛЯР ·25 — bilateral value-intent protocol core
 * Pure state machine. It records an acknowledged transfer intent; it does NOT
 * move fiat, prevent offline double-spend, or establish legal settlement.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SingulyarValueTransfer = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var EXPONENT = Object.freeze({ JPY: 0, KRW: 0, CLP: 0, BHD: 3, KWD: 3, OMR: 3 });
  function fail(message) { return { ok: false, reason: message }; }
  function text(value) { return typeof value === 'string' && value.trim().length > 0; }
  function party(value, field) {
    if (!value || typeof value !== 'object' || !text(value.deviceId)) {
      throw new TypeError(field + '.deviceId is required');
    }
    return Object.freeze({ deviceId: value.deviceId.trim(), label: text(value.label) ? value.label.trim() : '' });
  }
  function currency(value) {
    if (typeof value !== 'string' || !/^[A-Z]{3}$/.test(value)) {
      throw new TypeError('currency must be an uppercase ISO-4217 code');
    }
    return value;
  }
  function amount(value) {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new TypeError('amountMinor must be a positive safe integer');
    }
    return value;
  }
  function snapshotOffer(input) {
    if (!input || typeof input !== 'object') throw new TypeError('offer is required');
    if (!text(input.id)) throw new TypeError('id is required');
    var from = party(input.from, 'from');
    var to = party(input.to, 'to');
    if (from.deviceId === to.deviceId) throw new TypeError('sender and recipient must differ');
    var ccy = currency(input.currency);
    var createdAt = input.createdAt;
    var expiresAt = input.expiresAt;
    if (!Number.isSafeInteger(createdAt) || createdAt < 0) throw new TypeError('createdAt must be epoch milliseconds');
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= createdAt) throw new TypeError('expiresAt must be after createdAt');
    return Object.freeze({
      protocol: 'singulyar.value-intent/1',
      id: input.id.trim(), from: from, to: to,
      amountMinor: amount(input.amountMinor), currency: ccy,
      currencyExponent: Object.prototype.hasOwnProperty.call(EXPONENT, ccy) ? EXPONENT[ccy] : 2,
      createdAt: createdAt, expiresAt: expiresAt, status: 'offered'
    });
  }
  function createOffer(input) {
    return snapshotOffer(input);
  }
  // A known device ID is authoritative. Never fall back to a mutable display label.
  function samePartyDevice(side, target) {
    if (!side || !target || typeof side !== 'object' || typeof target !== 'object') return false;
    if (text(target.deviceId)) return text(side.deviceId) && side.deviceId === target.deviceId;
    return text(target.label) && text(side.label) && side.label.trim().toLocaleLowerCase() === target.label.trim().toLocaleLowerCase();
  }
  function acknowledgeOffer(offer, receiver, acknowledgementId, now) {
    var checked = snapshotOffer(offer);
    if (!text(acknowledgementId)) throw new TypeError('acknowledgementId is required');
    if (!Number.isSafeInteger(now) || now < 0) throw new TypeError('now must be epoch milliseconds');
    if (now > checked.expiresAt) return fail('offer_expired');
    var who = party(receiver, 'receiver');
    if (who.deviceId !== checked.to.deviceId) return fail('wrong_recipient');
    return Object.freeze({
      protocol: 'singulyar.value-intent/1',
      id: acknowledgementId.trim(), offerId: checked.id,
      from: who, to: checked.from,
      amountMinor: checked.amountMinor, currency: checked.currency,
      createdAt: now, status: 'recipient_acknowledged'
    });
  }
  function recordAcknowledgement(offer, acknowledgement, sender, now) {
    var checked = snapshotOffer(offer);
    if (!acknowledgement || acknowledgement.protocol !== 'singulyar.value-intent/1' ||
        acknowledgement.status !== 'recipient_acknowledged') return fail('invalid_acknowledgement');
    var who;
    try { who = party(sender, 'sender'); } catch (e) { return fail(e.message); }
    if (who.deviceId !== checked.from.deviceId) return fail('wrong_sender');
    if (acknowledgement.offerId !== checked.id ||
        acknowledgement.from.deviceId !== checked.to.deviceId ||
        acknowledgement.to.deviceId !== checked.from.deviceId ||
        acknowledgement.amountMinor !== checked.amountMinor ||
        acknowledgement.currency !== checked.currency) return fail('acknowledgement_mismatch');
    if (!Number.isSafeInteger(now) || now < acknowledgement.createdAt) return fail('invalid_record_time');
    return Object.freeze({
      protocol: 'singulyar.value-intent/1', offerId: checked.id,
      acknowledgementId: acknowledgement.id, status: 'recipient_acknowledged',
      from: checked.from, to: checked.to, amountMinor: checked.amountMinor,
      currency: checked.currency, recordedAt: now
    });
  }
  return Object.freeze({
    protocol: 'singulyar.value-intent/1',
    createOffer: createOffer,
    samePartyDevice: samePartyDevice,
    acknowledgeOffer: acknowledgeOffer,
    recordAcknowledgement: recordAcknowledgement
  });
});
