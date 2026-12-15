import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import WebSocket from "ws";
import { createApp } from "../server/index.mjs";

const ROOT = new URL("../public/", import.meta.url);
const b64url = value => Buffer.from(value).toString("base64url");
async function launchProfile(profileDir) {
  const child = spawn(chromium.executablePath(), [
    "--headless=new", "--no-sandbox", "--disable-dev-shm-usage",
    "--remote-debugging-port=0", "--remote-allow-origins=*",
    `--user-data-dir=${profileDir}`, "about:blank"
  ], { stdio: ["ignore", "ignore", "pipe"] });
  let output = "";
  const endpoint = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Chromium DevTools endpoint timeout: " + output)), 15000);
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", chunk => {
      output += chunk;
      const match = output.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) { clearTimeout(timeout); resolve(match[1]); }
    });
    child.once("exit", code => { clearTimeout(timeout); reject(new Error("Chromium exited early: " + code + " " + output)); });
  });
  const browser = await chromium.connectOverCDP(endpoint);
  return { child, browser, context: browser.contexts()[0] };
}
async function killProfile(instance) {
  if (!instance) return;
  // Kill the actual Chromium OS process first; do not ask Playwright for graceful shutdown.
  if (instance.child.exitCode === null) {
    instance.child.kill("SIGKILL");
    await Promise.race([once(instance.child, "exit"), delay(5000)]);
  }
  try { await instance.browser.close(); } catch {}
}
async function waitForMessage(ws, predicate, timeout = 10000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { ws.off("message", onMessage); reject(new Error("WebSocket event timeout")); }, timeout);
    function onMessage(raw) {
      let event; try { event = JSON.parse(raw.toString()); } catch { return; }
      if (!predicate(event)) return;
      clearTimeout(timer); ws.off("message", onMessage); resolve(event);
    }
    ws.on("message", onMessage);
  });
}
async function connectRoom(url, name) {
  const ws = new WebSocket(url);
  await once(ws, "open");
  const joined = waitForMessage(ws, event => event.type === "joined");
  ws.send(JSON.stringify({ type: "join", room: "BROWSER01", name, needs: {} }));
  await joined;
  return ws;
}

test("two real Chromium profiles survive SIGKILL with IndexedDB identity, message and human ACK outboxes", async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "singulyar-browser-crash-"));
  const profileA = path.join(temp, "profile-a");
  const profileB = path.join(temp, "profile-b");
  fs.mkdirSync(profileA); fs.mkdirSync(profileB);
  const journal = path.join(temp, "room-evidence.jsonl");
  let app, a, b, wsA, wsB, baseUrl;
  const startRelay = async () => {
    app = createApp({ env: { ...process.env, NODE_ENV: "test", REQUIRE_SIGNED_HUMAN_ACKS: "true", ROOM_EVIDENCE_LEDGER_PATH: journal } });
    const port = await app.listen(0, "127.0.0.1");
    baseUrl = `http://127.0.0.1:${port}`;
  };
  const openBrowserPair = async () => {
    a = await launchProfile(profileA);
    b = await launchProfile(profileB);
    const pageA = await a.context.newPage();
    const pageB = await b.context.newPage();
    await Promise.all([pageA.goto(baseUrl), pageB.goto(baseUrl)]);
    return [pageA, pageB];
  };
  t.after(async () => {
    for (const ws of [wsA, wsB]) try { ws?.close(); } catch {}
    await killProfile(a); await killProfile(b);
    if (app) await app.close();
    fs.rmSync(temp, { recursive: true, force: true });
  });

  await startRelay();
  let [pageA, pageB] = await openBrowserPair();
  const created = await pageA.evaluate(async () => {
    const { CommunicatorDeviceStore } = await import("/communicator-device-store.js");
    const store = new CommunicatorDeviceStore(); const identity = await store.open();
    const message = await store.enqueue("Сообщение переживёт SIGKILL", "text");
    return { deviceId: identity.deviceId, publicKey: identity.publicKey, logicalMessageId: message.logicalMessageId };
  });
  const receiver = await pageB.evaluate(async () => {
    const { CommunicatorDeviceStore } = await import("/communicator-device-store.js");
    const store = new CommunicatorDeviceStore(); const identity = await store.open();
    return { deviceId: identity.deviceId, publicKey: identity.publicKey };
  });
  const pendingAck = await pageB.evaluate(async ({ logicalMessageId }) => {
    const { CommunicatorDeviceStore } = await import("/communicator-device-store.js");
    const store = new CommunicatorDeviceStore(); await store.open();
    return store.signHumanAcknowledgement(logicalMessageId, "acknowledged");
  }, { logicalMessageId: created.logicalMessageId });

  // Simulate a full outage: stop Relay and SIGKILL both independent Chromium processes.
  await app.close(); app = null;
  await killProfile(a); a = null; await killProfile(b); b = null;

  // Relaunch the same two persistent profiles against a fresh Relay process.
  await startRelay();
  [pageA, pageB] = await openBrowserPair();
  const recoveredA = await pageA.evaluate(async () => {
    const { CommunicatorDeviceStore, verifyDeviceMessage } = await import("/communicator-device-store.js");
    const store = new CommunicatorDeviceStore(); const identity = await store.open();
    const pending = await store.pending();
    return { deviceId: identity.deviceId, publicKey: identity.publicKey, pending, valid: await verifyDeviceMessage(pending[0]) };
  });
  const recoveredB = await pageB.evaluate(async () => {
    const { CommunicatorDeviceStore } = await import("/communicator-device-store.js");
    const store = new CommunicatorDeviceStore(); const identity = await store.open();
    return { deviceId: identity.deviceId, publicKey: identity.publicKey, pending: await store.pendingHumanAcknowledgements() };
  });
  assert.equal(recoveredA.deviceId, created.deviceId);
  assert.equal(recoveredA.publicKey, created.publicKey);
  assert.equal(recoveredA.pending.length, 1);
  assert.equal(recoveredA.pending[0].logicalMessageId, created.logicalMessageId);
  assert.equal(recoveredA.valid, true);
  assert.equal(recoveredB.deviceId, receiver.deviceId);
  assert.equal(recoveredB.publicKey, receiver.publicKey);
  assert.equal(recoveredB.pending.length, 1);
  assert.equal(recoveredB.pending[0].eventId, pendingAck.eventId);

  // Replay the exact durable envelope after recovery; Relay must persist it once.
  wsA = await connectRoom(`ws://127.0.0.1:${new URL(baseUrl).port}/ws`, "Alice");
  wsB = await connectRoom(`ws://127.0.0.1:${new URL(baseUrl).port}/ws`, "Bob");
  const stored = waitForMessage(wsA, event => event.type === "message:relay-stored" && event.logicalMessageId === created.logicalMessageId);
  const message = recoveredA.pending[0];
  wsA.send(JSON.stringify({ type: "chat", logicalMessageId: message.logicalMessageId, text: message.text, kind: message.kind, deviceMessage: message }));
  const receipt = await stored;
  assert.equal(receipt.durable, true);
  assert.equal(receipt.duplicate, false);

  const ackRecorded = waitForMessage(wsB, event => event.type === "message:human-ack-recorded" && event.deviceEventId === pendingAck.eventId);
  wsB.send(JSON.stringify({ type: "message:human-ack", logicalMessageId: pendingAck.logicalMessageId, stage: pendingAck.stage, deviceAcknowledgement: pendingAck }));
  const ackEvent = await ackRecorded;
  assert.equal(ackEvent.deviceSignature, pendingAck.signature);
  await pageB.evaluate(async eventId => {
    const { CommunicatorDeviceStore } = await import("/communicator-device-store.js");
    const store = new CommunicatorDeviceStore(); await store.open();
    await store.markHumanAcknowledgementStored(eventId);
  }, pendingAck.eventId);
  const remaining = await pageB.evaluate(async () => {
    const { CommunicatorDeviceStore } = await import("/communicator-device-store.js");
    const store = new CommunicatorDeviceStore(); await store.open();
    return store.pendingHumanAcknowledgements();
  });
  assert.equal(remaining.length, 0);

  // A second send with the same logical ID and exact envelope is idempotent.
  const duplicateReceipt = waitForMessage(wsA, event => event.type === "message:relay-stored" && event.logicalMessageId === created.logicalMessageId);
  wsA.send(JSON.stringify({ type: "chat", logicalMessageId: message.logicalMessageId, text: message.text, kind: message.kind, deviceMessage: message }));
  assert.equal((await duplicateReceipt).duplicate, true);
  assert.ok(fs.existsSync(journal));
});
