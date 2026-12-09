import test from "node:test";
import assert from "node:assert/strict";
import { createIdentity, fingerprint, encryptMessage, decryptMessage, securityStatus } from "../public/sucp-crypto.js";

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
  assert.equal(securityStatus.authenticatedIdentity, false);
});
