import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRoomEvidenceLedger } from "../server/evidence-ledger.mjs";
import { createWebRTCCallLifecycle } from "../server/webrtc-call-lifecycle.mjs";

test("standalone WebRTC call has stable logical identity, idempotent terminal event and durable replay", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "singulyar-webrtc-call-"));
  const filePath = path.join(dir, "evidence.jsonl");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const live = [];
  let ledger = createRoomEvidenceLedger({ filePath });
  let calls = createWebRTCCallLifecycle({ ledger, hub: { broadcast: (_room, event) => live.push(event) } });
  const call = calls.start({ roomId: "ROOM123", initiatorId: "alice", recipientId: "bob", logicalCallId: "call-1", sessionId: "rtc-1" });
  assert.equal(call.logicalCallId, "call-1");
  assert.equal(calls.connected("call-1", "alice"), true);
  assert.equal(calls.connected("call-1", "alice"), false);
  assert.equal(calls.end("call-1", "alice", "local-close"), true);
  assert.equal(calls.end("call-1", "bob", "remote-close"), false);
  assert.deepEqual(live.map(x => x.evidence.status), ["CALL_STARTED", "MEDIA_CONNECTED", "CALL_ENDED"]);
  assert.ok(live.every(x => x.evidence.channel === "webrtc" && x.evidence.logicalCallId === "call-1"));
  assert.ok(!live.some(x => ["HUMAN_ACKNOWLEDGED", "HUMAN_UNDERSTOOD"].includes(x.evidence.status)));
  ledger.close();

  ledger = createRoomEvidenceLedger({ filePath });
  calls = createWebRTCCallLifecycle({ ledger, hub: { broadcast() {} } });
  const restored = calls.replay("ROOM123");
  assert.deepEqual(restored.map(x => x.status), ["CALL_STARTED", "MEDIA_CONNECTED", "CALL_ENDED"]);
  assert.ok(restored.every(x => x.logicalCallId === "call-1" && x.sessionId === "rtc-1"));
  ledger.close();
});


test("an active WebRTC call survives process restart and can be ended exactly once", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "singulyar-webrtc-active-"));
  const filePath = path.join(dir, "evidence.jsonl");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let ledger = createRoomEvidenceLedger({ filePath });
  let calls = createWebRTCCallLifecycle({ ledger, hub: { broadcast() {} } });
  calls.start({ roomId: "ROOM123", initiatorId: "alice", recipientId: "bob", logicalCallId: "call-restart", sessionId: "rtc-restart" });
  calls.connected("call-restart", "alice");
  ledger.close();

  ledger = createRoomEvidenceLedger({ filePath });
  calls = createWebRTCCallLifecycle({ ledger, hub: { broadcast() {} } });
  assert.equal(calls.active("ROOM123").length, 1);
  assert.equal(calls.active("ROOM123")[0].logicalCallId, "call-restart");
  const duplicate = calls.start({ roomId: "ROOM123", initiatorId: "alice", recipientId: "bob", logicalCallId: "call-restart", sessionId: "rtc-restart" });
  assert.equal(duplicate.duplicate, true);
  assert.equal(calls.end("call-restart", "bob", "remote-close"), true);
  assert.equal(calls.end("call-restart", "alice", "duplicate-close"), false);
  assert.deepEqual(calls.replay("ROOM123").map(event => event.status), ["CALL_STARTED", "MEDIA_CONNECTED", "CALL_ENDED"]);
  ledger.close();
});
