import test from "node:test";
import assert from "node:assert/strict";
import {
  createIdentity, fingerprint
} from "../public/sucp-crypto.js";
import {
  createReceiptPayload, signReceipt, verifyReceipt, toSngCommReceiptEvent, RECEIPT_PROTOCOL
} from "../public/sucp-receipts.js";

test("receipt is signed by the pinned receiving device and bound to the exact message", async () => {
  const sender = await createIdentity();
  const receiver = await createIdentity();
  const payload = createReceiptPayload({
    conversationId: "conv_test_01", messageId: "evt_message_01",
    fromDevice: "device_receiver", toDevice: "device_sender",
    state: "RECEIVED", at: "2026-12-13T00:00:00.000Z"
  });
  const signed = await signReceipt(receiver, payload);
  const peer = {
    device: "device_receiver",
    signingPublicKey: receiver.signingPublicKey,
    fingerprint: await fingerprint(receiver.publicKey, receiver.signingPublicKey)
  };
  assert.equal(payload.protocol, RECEIPT_PROTOCOL);
  assert.throws(() => toSngCommReceiptEvent(signed), /verifyReceipt/);
  assert.equal(await verifyReceipt(signed, {
    peer, localDevice: "device_sender", conversationId: "conv_test_01",
    messageId: "evt_message_01", expectedState: "RECEIVED"
  }), true);
  assert.deepEqual(toSngCommReceiptEvent(signed), {
    type: "delivered", at: payload.at, actorId: "device_receiver",
    evidence: { kind: "device-receipt", ref: "ed25519:" + signed.proof.signature }
  });
  assert.equal(await verifyReceipt(signed, {
    peer, localDevice: "device_sender", conversationId: "conv_test_01",
    messageId: "evt_other", expectedState: "RECEIVED"
  }), false);
  assert.equal(await verifyReceipt(signed, {
    peer: { ...peer, signingPublicKey: sender.signingPublicKey },
    localDevice: "device_sender", conversationId: "conv_test_01",
    messageId: "evt_message_01", expectedState: "RECEIVED"
  }), false);
  assert.equal(await verifyReceipt({
    ...signed, payload: { ...signed.payload, extraMeaning: "not in protocol" }
  }, {
    peer, localDevice: "device_sender", conversationId: "conv_test_01",
    messageId: "evt_message_01", expectedState: "RECEIVED"
  }), false);
  assert.equal(await verifyReceipt({
    ...signed, payload: { ...signed.payload, protocol: "other-protocol" }
  }, {
    peer, localDevice: "device_sender", conversationId: "conv_test_01",
    messageId: "evt_message_01", expectedState: "RECEIVED"
  }), false);
});

test("receipt rejects unsupported states, self-receipts and non-canonical times", () => {
  const base = {
    conversationId: "conv_test_01", messageId: "evt_message_01",
    fromDevice: "device_receiver", toDevice: "device_sender",
    state: "RECEIVED", at: "2026-12-13T00:00:00.000Z"
  };
  assert.throws(() => createReceiptPayload({ ...base, state: "SENT" }), /unsupported/);
  assert.throws(() => createReceiptPayload({ ...base, toDevice: base.fromDevice }), /must differ/);
  assert.throws(() => createReceiptPayload({ ...base, at: "2026-12-13" }), /ISO-8601/);
});

test("UNDERSTOOD is an explicit recipient assertion, not inferred from RECEIVED", async () => {
  const identity = await createIdentity();
  const payload = createReceiptPayload({
    conversationId: "conv_test_02", messageId: "evt_message_02",
    fromDevice: "device_receiver", toDevice: "device_sender",
    state: "UNDERSTOOD", at: "2026-12-13T00:00:01.000Z"
  });
  const signed = await signReceipt(identity, payload);
  assert.equal(signed.payload.state, "UNDERSTOOD");
  assert.notEqual(signed.payload.state, "RECEIVED");
  assert.equal(await verifyReceipt(signed, {
    peer: { device: "device_receiver", signingPublicKey: identity.signingPublicKey },
    localDevice: "device_sender", conversationId: "conv_test_02",
    messageId: "evt_message_02", expectedState: "UNDERSTOOD"
  }), true);
  assert.throws(() => toSngCommReceiptEvent(signed), /state-specific human acknowledgement\/perceived event/);
});

test("ACKNOWLEDGED is a separate signed human action between device receipt and understanding", async () => {
  const identity = await createIdentity();
  const payload = createReceiptPayload({
    conversationId: "conv_test_03", messageId: "evt_message_03",
    fromDevice: "device_receiver", toDevice: "device_sender",
    state: "ACKNOWLEDGED", at: "2026-12-13T00:00:02.000Z"
  });
  const signed = await signReceipt(identity, payload);
  assert.equal(signed.payload.state, "ACKNOWLEDGED");
  assert.notEqual(signed.payload.state, "RECEIVED");
  assert.notEqual(signed.payload.state, "UNDERSTOOD");
  assert.equal(await verifyReceipt(signed, {
    peer: { device: "device_receiver", signingPublicKey: identity.signingPublicKey },
    localDevice: "device_sender", conversationId: "conv_test_03",
    messageId: "evt_message_03", expectedState: "ACKNOWLEDGED"
  }), true);
  assert.throws(() => toSngCommReceiptEvent(signed), /state-specific human acknowledgement\/perceived event/);
});
