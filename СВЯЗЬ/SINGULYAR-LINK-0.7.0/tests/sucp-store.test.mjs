import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSUCPStore } from "../server/sucp/store.mjs";

const envelope = {
  protocol: "sucp", version: 1,
  conversation_id: "conversation_persist_001",
  event_id: "event_persist_000000000001",
  sender_account: "account_identifier_0001",
  sender_device: "device_identifier_01",
  scope: { kind: "account", recipient_account: "account_identifier_0002" },
  event_type: "message", created_at: 1700000000000,
  content_type: "application/octet-stream",
  crypto: { suite: "test-aead-v1", nonce: "nonce-00000001" },
  ciphertext: "ONLY_OPAQUE_CIPHERTEXT"
};

test("SUCP mailbox survives store restart and preserves opaque ciphertext/cursor", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "singulyar-sucp-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, "mailbox.json");

  const first = createSUCPStore({ filePath });
  assert.equal(first.bindRoom(envelope.conversation_id, "FAMILY2026"), true);
  const published = first.publish(envelope);
  assert.equal(published.ok, true);
  assert.equal(published.cursor, 1);
  assert.ok(fs.existsSync(filePath));

  const restarted = createSUCPStore({ filePath });
  assert.equal(restarted.getRoom(envelope.conversation_id), "FAMILY2026");
  const events = restarted.sync(envelope.conversation_id, 0, 100);
  assert.equal(events.length, 1);
  assert.equal(events[0].cursor, 1);
  assert.equal(events[0].envelope.ciphertext, envelope.ciphertext);
  assert.equal(restarted.publish(envelope).duplicate, true);
});
