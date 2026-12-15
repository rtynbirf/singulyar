import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { webcrypto } from "node:crypto";
import WebSocket from "ws";
import { createApp } from "../server/index.mjs";

const b64url = value => Buffer.from(value).toString("base64url");
async function signedAck(logicalMessageId, stage, pair, createdAt = Date.now()) {
  const raw = await webcrypto.subtle.exportKey("raw", pair.publicKey);
  const publicKey = b64url(raw);
  const deviceId = "dev_" + b64url(await webcrypto.subtle.digest("SHA-256", raw));
  const unsigned = { protocol:"SINGULYAR-HUMAN-ACK-1", eventId:webcrypto.randomUUID(), logicalMessageId, stage, deviceId, publicKey, createdAt };
  const signature = b64url(await webcrypto.subtle.sign("Ed25519", pair.privateKey, new TextEncoder().encode(JSON.stringify(unsigned))));
  return { ...unsigned, signature };
}
function nextMessage(ws, predicate, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { ws.off("message", onMessage); reject(new Error("WebSocket message timeout")); }, timeoutMs);
    function onMessage(raw) {
      let value; try { value = JSON.parse(raw.toString()); } catch { return; }
      if (!predicate(value)) return;
      clearTimeout(timer); ws.off("message", onMessage); resolve(value);
    }
    ws.on("message", onMessage);
  });
}
async function join(url, name) {
  const ws = new WebSocket(url);
  await once(ws, "open");
  const joined = nextMessage(ws, m => m.type === "joined");
  ws.send(JSON.stringify({ type: "join", room: "STAND01", name, needs: {} }));
  return { ws, joined: await joined };
}

test("two independent browser clients exchange a logical message and history survives Relay restart", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "communicator-device-"));
  const journal = path.join(dir, "room-evidence.jsonl");
  let app;
  const clients = [];
  t.after(async () => {
    for (const ws of clients) if (ws.readyState === WebSocket.OPEN) ws.close();
    if (app) await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const start = async () => {
    app = createApp({ env: { ...process.env, NODE_ENV: "test", REQUIRE_SIGNED_HUMAN_ACKS: "true", ROOM_EVIDENCE_LEDGER_PATH: journal } });
    const port = await app.listen(0, "127.0.0.1");
    return `ws://127.0.0.1:${port}/ws`;
  };
  let url = await start();
  const a = await join(url, "Alice"); clients.push(a.ws);
  const b = await join(url, "Bob"); clients.push(b.ws);
  await a.joined; await b.joined;
  const aReceived = nextMessage(a.ws, m => m.type === "chat");
  const bReceived = nextMessage(b.ws, m => m.type === "chat");
  const stored = nextMessage(a.ws, m => m.type === "message:relay-stored");
  a.ws.send(JSON.stringify({ type: "chat", logicalMessageId: "stand-message-0001", text: "Проверка связи" }));
  const [fromA, fromB, receipt] = await Promise.all([aReceived, bReceived, stored]);
  assert.equal(receipt.durable, true);
  assert.equal(receipt.logicalMessageId, "stand-message-0001");
  const duplicateReceipt = nextMessage(a.ws, m => m.type === "message:relay-stored");
  const noDuplicateChat = nextMessage(b.ws, m => m.type === "chat", 250).then(() => false, () => true);
  a.ws.send(JSON.stringify({ type: "chat", logicalMessageId: "stand-message-0001", text: "Проверка связи" }));
  const duplicate = await duplicateReceipt;
  assert.equal(duplicate.duplicate, true);
  assert.equal(await noDuplicateChat, true);
  const rejected = nextMessage(a.ws, m => m.type === "message:rejected");
  a.ws.send(JSON.stringify({ type: "chat", logicalMessageId: "stand-message-0001", text: "Другое содержимое" }));
  assert.equal((await rejected).reason, "logical-id-content-conflict");
  assert.equal(fromA.msg.id, "stand-message-0001");
  assert.equal(fromB.msg.id, "stand-message-0001");
  assert.equal(fromB.msg.text, "Проверка связи");

  const ackKey = await webcrypto.subtle.generateKey({name:"Ed25519"}, false, ["sign","verify"]);
  const ackProof = await signedAck("stand-message-0001","acknowledged",ackKey,Date.now() - 24 * 60 * 60_000);
  const ack = nextMessage(b.ws, m => m.type === "message:human-ack-recorded" && m.stage === "acknowledged");
  b.ws.send(JSON.stringify({ type: "message:human-ack", logicalMessageId: "stand-message-0001", stage: "acknowledged", deviceAcknowledgement: ackProof }));
  const ackEvent = await ack;
  assert.equal(ackEvent.actorSessionId, b.joined.id);
  const understood = nextMessage(b.ws, m => m.type === "message:human-ack-recorded" && m.stage === "understood");
  b.ws.send(JSON.stringify({ type: "message:human-ack", logicalMessageId: "stand-message-0001", stage: "understood", deviceAcknowledgement: await signedAck("stand-message-0001","understood",ackKey) }));
  const understoodEvent = await understood;
  assert.equal(understoodEvent.logicalMessageId, "stand-message-0001");
  const duplicateAck = nextMessage(b.ws, m => m.type === "message:human-ack-recorded" && m.stage === "acknowledged");
  b.ws.send(JSON.stringify({ type: "message:human-ack", logicalMessageId: "stand-message-0001", stage: "acknowledged", deviceAcknowledgement: ackProof }));
  assert.equal((await duplicateAck).duplicate, true);

  a.ws.close(); b.ws.close();
  await app.close(); app = null;
  url = await start();
  const recovered = await join(url, "Alice после перезапуска"); clients.push(recovered.ws);
  const joined = await recovered.joined;
  assert.equal(joined.history.length, 1);
  assert.equal(joined.history[0].id, "stand-message-0001");
  assert.equal(joined.history[0].text, "Проверка связи");
  assert.deepEqual(joined.messageAcks.map(item => item.stage), ["acknowledged", "understood"]);
  const crossSessionRetry = nextMessage(recovered.ws, m => m.type === "message:rejected");
  recovered.ws.send(JSON.stringify({ type: "chat", logicalMessageId: "stand-message-0001", text: "Проверка связи" }));
  assert.equal((await crossSessionRetry).reason, "logical-id-content-conflict");
  const verifyAgain = await join(url, "Bob после перезапуска");
  clients.push(verifyAgain.ws);
  assert.equal((await verifyAgain.joined).history.length, 1);
});
