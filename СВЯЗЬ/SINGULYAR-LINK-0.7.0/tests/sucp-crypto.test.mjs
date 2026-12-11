import test from "node:test";
import assert from "node:assert/strict";
import { createIdentity, protectIdentity, fingerprint, encryptMessage, decryptMessage, signIdentity, verifyIdentitySignature, signEnvelope, verifyEnvelope, createSessionOffer, acceptSessionOffer, finishSessionOffer, verifySessionConfirmation, createSessionFinishAck, verifySessionFinishAck, encryptSessionRecord, decryptSessionRecord, canonicalize, canonicalBytes, securityStatus } from "../public/sucp-crypto.js";

test("SUCP crypto prototype: two identities derive matching key and authenticate ciphertext", async () => {
  const alice = await createIdentity();
  const bob = await createIdentity();
  assert.notEqual(await fingerprint(alice.publicKey), await fingerprint(bob.publicKey));
  const metadata = {
    conversation_id: "conversation_0001",
    event_id: "event_identifier_000001",
    sender_account: "account_identifier_0001",
    sender_device: "device_0001",
    scope: { kind: "account", recipient_account: "account_identifier_0002" },
    event_type: "message",
    content_type: "text/plain; charset=utf-8"
  };
  const envelope = await encryptMessage({
    privateKey: alice.privateKey, peerPublicKey: bob.publicKey,
    metadata, plaintext: "Привет, СИНГУЛЯР"
  });
  assert.equal(await decryptMessage({
    privateKey: bob.privateKey, peerPublicKey: alice.publicKey, envelope
  }), "Привет, СИНГУЛЯР");
  const tampered = structuredClone(envelope);
  tampered.scope.recipient_account = "account_identifier_0003";
  await assert.rejects(() => decryptMessage({
    privateKey: bob.privateKey, peerPublicKey: alice.publicKey, envelope: tampered
  }));
  assert.equal(securityStatus.forwardSecrecy, false);
  assert.equal(securityStatus.authenticatedIdentity, true);
});


test("SUCP identity private keys are non-extractable and legacy JWKs migrate without breaking crypto", async () => {
  const legacyEcdh = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const legacySigning = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const legacy = {
    publicKey: await crypto.subtle.exportKey("jwk", legacyEcdh.publicKey),
    privateKey: await crypto.subtle.exportKey("jwk", legacyEcdh.privateKey),
    signingPublicKey: await crypto.subtle.exportKey("jwk", legacySigning.publicKey),
    signingPrivateKey: await crypto.subtle.exportKey("jwk", legacySigning.privateKey)
  };
  const migrated = await protectIdentity(legacy);
  assert.equal(migrated.privateKey.type, "private");
  assert.equal(migrated.privateKey.extractable, false);
  assert.equal(migrated.signingPrivateKey.type, "private");
  assert.equal(migrated.signingPrivateKey.extractable, false);
  await assert.rejects(() => crypto.subtle.exportKey("jwk", migrated.privateKey));
  await assert.rejects(() => crypto.subtle.exportKey("jwk", migrated.signingPrivateKey));
  const proof = await signIdentity(migrated, { purpose: "migration-test" });
  assert.equal(await verifyIdentitySignature({ purpose: "migration-test" }, proof), true);
  const fresh = await createIdentity();
  assert.equal(fresh.privateKey.type, "private");
  assert.equal(fresh.privateKey.extractable, false);
  assert.equal(fresh.signingPrivateKey.type, "private");
  assert.equal(fresh.signingPrivateKey.extractable, false);
  await assert.rejects(() => crypto.subtle.exportKey("jwk", fresh.privateKey));
  await assert.rejects(() => crypto.subtle.exportKey("jwk", fresh.signingPrivateKey));
});

test("SUCP identity: Ed25519 signatures authenticate key packages and reject tampering", async () => {
  const alice = await createIdentity();
  const mallory = await createIdentity();
  const payload = {
    protocol: "SUCP-IDENTITY-1",
    account: "account_0000000001",
    device: "device_00000001",
    publicKey: alice.publicKey,
    signingPublicKey: alice.signingPublicKey,
    issuedAt: 1700000000000
  };
  const proof = await signIdentity(alice, payload);
  assert.equal(await verifyIdentitySignature(payload, proof), true);
  assert.equal(proof.algorithm, "Ed25519");
  assert.equal(await verifyIdentitySignature({ ...payload, device: "device_spoofed" }, proof), false);
  const forged = await signIdentity(mallory, payload);
  assert.equal(await verifyIdentitySignature(payload, forged), true);
  assert.notDeepEqual(forged.publicKey, alice.signingPublicKey);
  assert.notEqual(await fingerprint(alice.publicKey, alice.signingPublicKey), await fingerprint(alice.publicKey, mallory.signingPublicKey));
  assert.equal(securityStatus.authenticatedIdentity, true);
});

test("SUCP envelope: Ed25519 authenticates ciphertext and rejects metadata/ciphertext changes", async () => {
  const alice = await createIdentity();
  const bob = await createIdentity();
  const envelope = {
    protocol: "sucp", version: 1, conversation_id: "conv_signed_0001",
    event_id: "evt_signed_0000000001", sender_account: "acct_alice_0001",
    sender_device: "device_alice_001", scope: { kind: "group", group_id: "conv_signed_0001", epoch: 0 },
    event_type: "message", content_type: "application/octet-stream",
    crypto: { suite: "test", nonce: "nonce" }, ciphertext: "opaque-ciphertext"
  };
  const signed = await signEnvelope(alice, envelope);
  assert.equal(await verifyEnvelope(signed, alice.signingPublicKey), true);
  assert.equal(await verifyEnvelope(signed, bob.signingPublicKey), false);
  const tampered = { ...signed, ciphertext: "replaced-ciphertext" };
  assert.equal(await verifyEnvelope(tampered, alice.signingPublicKey), false);
  const changedMetadata = { ...signed, event_id: "evt_replayed_as_new" };
  assert.equal(await verifyEnvelope(changedMetadata, alice.signingPublicKey), false);
});

test("SUCP session handshake: signed ephemeral ECDH transcript and mutual key confirmation", async () => {
  const alice = await createIdentity();
  const bob = await createIdentity();
  const context = { conversationId: "conv_session_test", initiatorDevice: "alice-device", responderDevice: "bob-device" };
  const offer = await createSessionOffer(alice, context);
  assert.equal(offer.ephemeralPrivateKey.type, "private");
  assert.equal(offer.ephemeralPrivateKey.extractable, false, "ephemeral initiator key must be non-extractable");
  assert.equal("d" in offer.offer.ephemeralPublicKey, false, "wire offer must contain only the ephemeral public key");
  const accepted = await acceptSessionOffer(bob, alice.signingPublicKey, offer);
  const finished = await finishSessionOffer(alice, bob.signingPublicKey, offer, accepted.signedAnswer, accepted.confirmation);
  assert.equal(await verifySessionConfirmation(accepted.session, finished.confirmation), true);
  assert.equal(accepted.session.transcriptHash, finished.session.transcriptHash);
  assert.equal(accepted.session.role, "responder");
  assert.equal(finished.session.role, "initiator");
  await assert.rejects(() => finishSessionOffer(alice, bob.signingPublicKey, offer, accepted.signedAnswer, btoa("invalid")));
  const altered = structuredClone(accepted.signedAnswer);
  altered.answer.nonce = "replayed-or-tampered";
  await assert.rejects(() => finishSessionOffer(alice, bob.signingPublicKey, offer, altered, accepted.confirmation));
  const otherIdentity = await createIdentity();
  await assert.rejects(() => acceptSessionOffer(bob, otherIdentity.signingPublicKey, offer));
});


test("SUCP canonical transcript encoding is key-order independent and rejects non-JSON values", () => {
  const a = { z: 1, nested: { beta: true, alpha: "связь" }, list: [1, null, "x"] };
  const b = { list: [1, null, "x"], nested: { alpha: "связь", beta: true }, z: 1 };
  assert.equal(canonicalize(a), canonicalize(b));
  assert.deepEqual(canonicalBytes(a), canonicalBytes(b));
  assert.equal(canonicalize(-0), "0");
  assert.throws(() => canonicalize({ bad: undefined }), /JSON values only/);
  assert.throws(() => canonicalize({ bad: Number.NaN }), /non-finite/);
  const cyclic = {}; cyclic.self = cyclic;
  assert.throws(() => canonicalize(cyclic), /cyclic/);
  assert.throws(() => canonicalize(new Date()), /plain objects/);
});


test("SUCP session records use directional traffic keys, sequence nonces and reject replay/tampering", async () => {
  const alice = await createIdentity();
  const bob = await createIdentity();
  const offer = await createSessionOffer(alice, { conversationId: "conv_records", initiatorDevice: "alice", responderDevice: "bob" });
  const accepted = await acceptSessionOffer(bob, alice.signingPublicKey, offer);
  const finished = await finishSessionOffer(alice, bob.signingPublicKey, offer, accepted.signedAnswer, accepted.confirmation);
  assert.equal(await verifySessionConfirmation(accepted.session, finished.confirmation), true);
  const metaA = { conversation_id:"conv_records", event_id:"evt_1", sender_account:"alice", sender_device:"alice", event_type:"message", content_type:"text/plain" };
  const metaB = { conversation_id:"conv_records", event_id:"evt_2", sender_account:"bob", sender_device:"bob", event_type:"message", content_type:"text/plain" };
  const fromAlice = await encryptSessionRecord(finished.session, metaA, "hello bob");
  const fromBob = await encryptSessionRecord(accepted.session, metaB, "hello alice");
  assert.equal(await decryptSessionRecord(accepted.session, fromAlice), "hello bob");
  assert.equal(await decryptSessionRecord(finished.session, fromBob), "hello alice");
  await assert.rejects(() => decryptSessionRecord(accepted.session, fromAlice), /replay/);
  const altered = { ...fromBob, event_id:"evt_tampered" };
  await assert.rejects(() => decryptSessionRecord(finished.session, altered));
  assert.equal(fromAlice.direction, "a2b");
  assert.equal(fromBob.direction, "b2a");
  assert.equal(fromAlice.sequence, 0);
  assert.equal(fromBob.sequence, 0);
});


test("SUCP nonce prefix is session-bound across fresh handshakes", async () => {
  const alice = await createIdentity();
  const bob = await createIdentity();
  const make = async () => {
    const offer = await createSessionOffer(alice, { conversationId:"conv_nonce_epoch", initiatorDevice:"alice", responderDevice:"bob" });
    const accepted = await acceptSessionOffer(bob, alice.signingPublicKey, offer);
    const finished = await finishSessionOffer(alice, bob.signingPublicKey, offer, accepted.signedAnswer, accepted.confirmation);
    return encryptSessionRecord(finished.session, {
      conversation_id:"conv_nonce_epoch",event_id:"evt_nonce_"+offer.offer.sessionId,
      sender_account:"alice",sender_device:"alice",event_type:"message",content_type:"text/plain"
    },"nonce uniqueness");
  };
  const first = await make();
  const second = await make();
  assert.equal(first.sequence,0);
  assert.equal(second.sequence,0);
  assert.notEqual(first.session_id,second.session_id);
  assert.notEqual(first.nonce,second.nonce,"fresh sessions must not repeat the nonce prefix");
});

test("SUCP concurrent sends allocate unique monotonic nonces per direction", async () => {
  const alice = await createIdentity();
  const bob = await createIdentity();
  const offer = await createSessionOffer(alice, { conversationId:"conv_concurrent", initiatorDevice:"alice", responderDevice:"bob" });
  const accepted = await acceptSessionOffer(bob, alice.signingPublicKey, offer);
  const finished = await finishSessionOffer(alice, bob.signingPublicKey, offer, accepted.signedAnswer, accepted.confirmation);
  assert.equal(await verifySessionConfirmation(accepted.session, finished.confirmation), true);
  const records = await Promise.all(Array.from({length:64}, (_,i) =>
    encryptSessionRecord(finished.session, {
      conversation_id:"conv_concurrent", event_id:"evt_"+i,
      sender_account:"alice", sender_device:"alice", event_type:"message",
      content_type:"text/plain"
    }, "message "+i)
  ));
  const sequences = records.map(x=>x.sequence).sort((a,b)=>a-b);
  assert.deepEqual(sequences, Array.from({length:64},(_,i)=>i));
  assert.equal(new Set(records.map(x=>x.nonce)).size, 64);
  const plaintexts = await Promise.all(records.map(x=>decryptSessionRecord(accepted.session,x)));
  assert.equal(new Set(plaintexts).size,64);
  assert.equal(accepted.session.rxSeen.size,64);
});


test("SUCP FINISH_ACK: initiator stays pending until responder proves receipt of FINISH", async () => {
  const alice = await createIdentity();
  const bob = await createIdentity();
  const offer = await createSessionOffer(alice, { conversationId:"conv_finish_ack", initiatorDevice:"alice", responderDevice:"bob" });
  const accepted = await acceptSessionOffer(bob, alice.signingPublicKey, offer);
  const finished = await finishSessionOffer(alice, bob.signingPublicKey, offer, accepted.signedAnswer, accepted.confirmation);
  assert.equal(await verifySessionConfirmation(accepted.session, finished.confirmation), true);
  assert.equal(await verifySessionFinishAck(finished.session, "invalid"), false);
  const ack = await createSessionFinishAck(accepted.session);
  assert.equal(await verifySessionFinishAck(finished.session, ack), true);
  assert.equal(await verifySessionFinishAck(accepted.session, ack), false);
  const altered = await createSessionOffer(alice, { conversationId:"other", initiatorDevice:"alice", responderDevice:"bob" });
  const otherAccepted = await acceptSessionOffer(bob, alice.signingPublicKey, altered);
  const otherFinished = await finishSessionOffer(alice, bob.signingPublicKey, altered, otherAccepted.signedAnswer, otherAccepted.confirmation);
  assert.equal(await verifySessionFinishAck(otherFinished.session, ack), false);
});
