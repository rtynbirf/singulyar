import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRoomEvidenceLedger } from "../server/evidence-ledger.mjs";

test("room evidence journal survives restart and deduplicates identical evidence", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "singulyar-evidence-"));
  const filePath = path.join(dir, "rooms.jsonl");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const message = { id: "logical-1", from: "human-A", name: "A", text: "hello", at: 100 };
  const evidence = { messageId: "logical-1", channel: "sms", recipientId: "+10000000000", status: "PROVIDER_DELIVERED", provider: "twilio" };

  let ledger = createRoomEvidenceLedger({ filePath });
  ledger.append("ROOM123", "chat", message);
  const first = ledger.append("ROOM123", "channel-evidence", evidence);
  const duplicate = ledger.append("ROOM123", "channel-evidence", evidence);
  assert.equal(first.eventId, duplicate.eventId);
  assert.equal(ledger.replay("ROOM123").length, 2);
  ledger.close();

  ledger = createRoomEvidenceLedger({ filePath });
  const restored = ledger.replay("ROOM123");
  assert.equal(restored.length, 2);
  assert.deepEqual(restored[0].payload, message);
  assert.deepEqual(restored[1].payload, evidence);
  assert.equal(restored[1].eventId, first.eventId);
  ledger.close();
});

test("room evidence journal fails closed on corruption in a complete record", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "singulyar-evidence-corrupt-"));
  const filePath = path.join(dir, "rooms.jsonl");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(filePath, '{"eventId":"broken"}\n', { mode: 0o600 });
  assert.throws(() => createRoomEvidenceLedger({ filePath }), /invalid record/);
});

test("room evidence journal ignores only a torn final line", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "singulyar-evidence-torn-"));
  const filePath = path.join(dir, "rooms.jsonl");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ledger = createRoomEvidenceLedger({ filePath });
  ledger.append("ROOM123", "chat", { id: "m1", text: "durable" });
  ledger.close();
  fs.appendFileSync(filePath, '{"eventId":"partial"');
  const recovered = createRoomEvidenceLedger({ filePath });
  assert.equal(recovered.replay("ROOM123").length, 1);
  recovered.append("ROOM123", "channel-evidence", { messageId: "m2", status: "PROVIDER_DELIVERED" });
  recovered.close();
  const afterAppend = createRoomEvidenceLedger({ filePath });
  assert.equal(afterAppend.replay("ROOM123").length, 2, "new append must not concatenate onto the torn tail");
  afterAppend.close();
});
