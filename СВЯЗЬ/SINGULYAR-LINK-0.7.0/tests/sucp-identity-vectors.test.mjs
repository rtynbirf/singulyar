import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalize } from "../public/sucp-crypto.js";
import { deriveTransportEventId } from "../public/sucp-client.js";
import { createSUCPStore } from "../server/sucp/store.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(fs.readFileSync(path.resolve(here, "../../../protocol/vectors/sucp-identity-v1.json"), "utf8"));

test("Browser JS canonicalizer consumes shared SUCP identity vectors", () => {
  for (const vector of fixture.vectors) {
    const bytes = canonicalize(vector.input);
    assert.equal(bytes, vector.canonical_utf8, vector.id);
    assert.equal(createHash("sha256").update(bytes, "utf8").digest("hex"), vector.sha256, vector.id);
  }
});

test("Relay consumes the same identity vector, deduplicates exact retry and rejects sender rebinding", () => {
  const store = createSUCPStore();
  const identity = fixture.vectors[0].input;
  const envelope = {
    protocol: "sucp", version: 1,
    conversation_id: identity.conversation_id,
    event_id: identity.event_id,
    logical_message_id: identity.logical_message_id,
    sender_account: identity.sender_account,
    sender_device: identity.sender_device,
    event_type: identity.event_type,
    content_commitment: identity.content_commitment,
    scope: { kind: "account", recipient_account: "account_recipient_0001" },
    content_type: "application/octet-stream",
    crypto: { suite: "test-aead-v1", nonce: "nonce-00000001" },
    ciphertext: "opaque-ciphertext-for-vector"
  };
  const first = store.publish(envelope);
  assert.equal(first.ok, true);
  assert.equal(first.duplicate, false);
  const retry = store.publish(envelope);
  assert.equal(retry.ok, true);
  assert.equal(retry.duplicate, true);
  assert.equal(retry.cursor, first.cursor);
  const rebound = store.publish({ ...envelope, sender_account: "account_attacker_0001" });
  assert.equal(rebound.ok, false, "Relay must reject sender identity rebinding under the same event ID");
});

test("Browser JS transport-attempt IDs match shared cross-language known-answer vectors", async () => {
  for (const vector of fixture.transport_vectors) {
    assert.equal(await deriveTransportEventId(vector.input), vector.transport_event_id, vector.id);
  }
});
