import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { createApp } from "../server/index.mjs";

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
  // Subscribe before SIGKILL so a fast exit cannot be missed.
  if (instance.child.exitCode === null) {
    const exited = once(instance.child, "exit");
    instance.child.kill("SIGKILL");
    await Promise.race([exited, delay(5000)]);
  }
  try { await instance.browser.close(); } catch {}
}
async function connectBrowserRoom(page, name) {
  await page.evaluate(name => new Promise((resolve, reject) => {
    const ws = new WebSocket('ws://' + location.host + '/ws');
    window.__relayEvents = []; window.__relaySocket = ws;
    ws.addEventListener('message', event => { let value; try { value=JSON.parse(event.data); } catch { return; } window.__relayEvents.push(value); if(value.type==='joined') resolve(); });
    ws.addEventListener('open', () => ws.send(JSON.stringify({type:'join',room:'BROWSER01',name,needs:{}})));
    ws.addEventListener('error', () => reject(new Error('Browser WebSocket connection failed')));
    setTimeout(() => reject(new Error('Browser room join timeout')),10000);
  }), name);
}
async function sendBrowser(page, message) { await page.evaluate(value => window.__relaySocket.send(JSON.stringify(value)), message); }
async function waitBrowserEvent(page, type, field, value, timeout=10000) {
  const match = { type, field, value };
  await page.waitForFunction(({type,field,value}) =>
    window.__relayEvents?.some(event => event.type === type && event[field] === value),
    match, {timeout});
  return page.evaluate(({type,field,value}) => {
    const index = window.__relayEvents.findIndex(event => event.type === type && event[field] === value);
    return window.__relayEvents.splice(index,1)[0];
  }, match);
}

test("two real Chromium profiles survive SIGKILL with IndexedDB identity, message and human ACK outboxes", async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "singulyar-browser-crash-"));
  const profileA = path.join(temp, "profile-a");
  const profileB = path.join(temp, "profile-b");
  fs.mkdirSync(profileA); fs.mkdirSync(profileB);
  const journal = path.join(temp, "room-evidence.jsonl");
  let app, a, b, baseUrl;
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
    return { deviceId: identity.deviceId, publicKey: identity.publicKey };
  });
  assert.equal(recoveredA.deviceId, created.deviceId);
  assert.equal(recoveredA.publicKey, created.publicKey);
  assert.equal(recoveredA.pending.length, 1);
  assert.equal(recoveredA.pending[0].logicalMessageId, created.logicalMessageId);
  assert.equal(recoveredA.valid, true);
  assert.equal(recoveredB.deviceId, receiver.deviceId);
  assert.equal(recoveredB.publicKey, receiver.publicKey);

  // Replay the exact durable envelope after recovery; Relay must persist it once.
  await Promise.all([connectBrowserRoom(pageA, "Alice"), connectBrowserRoom(pageB, "Bob")]);
  const stored = waitBrowserEvent(pageA, "message:relay-stored", "logicalMessageId", created.logicalMessageId);
  const message = recoveredA.pending[0];
  await sendBrowser(pageA, { type:"chat", logicalMessageId:message.logicalMessageId, text:message.text, kind:message.kind, deviceMessage:message });
  const receipt = await stored;
  assert.equal(receipt.durable, true);
  assert.equal(receipt.duplicate, false);

  await waitBrowserEvent(pageB, "chat", "id", created.logicalMessageId);
  const pendingAck = await pageB.evaluate(async ({ logicalMessageId }) => {
    const { CommunicatorDeviceStore } = await import("/communicator-device-store.js");
    const store = new CommunicatorDeviceStore(); await store.open();
    return store.signHumanAcknowledgement(logicalMessageId, "acknowledged");
  }, { logicalMessageId: created.logicalMessageId });

  // Crash again after the recipient has actually seen the message and signed its human ACK.
  await app.close(); app = null;
  await killProfile(a); a = null; await killProfile(b); b = null;
  await startRelay();
  [pageA, pageB] = await openBrowserPair();
  const ackRecovery = await pageB.evaluate(async () => {
    const { CommunicatorDeviceStore } = await import("/communicator-device-store.js");
    const store = new CommunicatorDeviceStore(); const identity = await store.open();
    return { deviceId: identity.deviceId, pending: await store.pendingHumanAcknowledgements() };
  });
  assert.equal(ackRecovery.deviceId, receiver.deviceId);
  assert.equal(ackRecovery.pending.length, 1);
  assert.equal(ackRecovery.pending[0].eventId, pendingAck.eventId);
  await Promise.all([connectBrowserRoom(pageA, "Alice"), connectBrowserRoom(pageB, "Bob")]);
  const ackRecorded = waitBrowserEvent(pageB, "message:human-ack-recorded", "deviceEventId", pendingAck.eventId);
  await sendBrowser(pageB, { type:"message:human-ack", logicalMessageId:pendingAck.logicalMessageId, stage:pendingAck.stage, deviceAcknowledgement:pendingAck });
  const ackEvent = await ackRecorded;
  assert.equal(ackEvent.deviceSignature, pendingAck.signature);
  const understood = await pageB.evaluate(async logicalMessageId => {
    const { CommunicatorDeviceStore } = await import('/communicator-device-store.js');
    const store = new CommunicatorDeviceStore(); await store.open();
    return store.signHumanAcknowledgement(logicalMessageId, 'understood');
  }, created.logicalMessageId);
  const understoodRecorded = waitBrowserEvent(pageB, 'message:human-ack-recorded', 'deviceEventId', understood.eventId);
  await sendBrowser(pageB, { type:'message:human-ack', logicalMessageId:understood.logicalMessageId, stage:understood.stage, deviceAcknowledgement:understood });
  const understoodEvent = await understoodRecorded;
  assert.equal(understoodEvent.deviceSignature, understood.signature);
  await pageB.evaluate(async eventIds => {
    const { CommunicatorDeviceStore } = await import('/communicator-device-store.js');
    const store = new CommunicatorDeviceStore(); await store.open();
    for (const eventId of eventIds) await store.markHumanAcknowledgementStored(eventId);
  }, [pendingAck.eventId, understood.eventId]);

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
  const duplicateReceipt = waitBrowserEvent(pageA, event => event.type === "message:relay-stored" && event.logicalMessageId === created.logicalMessageId);
  await sendBrowser(pageA, { type:"chat", logicalMessageId:message.logicalMessageId, text:message.text, kind:message.kind, deviceMessage:message });
  assert.equal((await duplicateReceipt).duplicate, true);

  const beforeRestart = fs.readFileSync(journal);
  const beforeDigest = crypto.createHash("sha256").update(beforeRestart).digest("hex");
  const parsed = beforeRestart.toString("utf8").trim().split("\\n").map(line => JSON.parse(line));
  assert.equal(parsed.filter(event => event.type === "chat" && event.payload?.id === created.logicalMessageId).length, 1);
  assert.equal(parsed.filter(event => event.type === "message-ack" && event.payload?.deviceEventId === pendingAck.eventId).length, 1);
  assert.equal(parsed.filter(event => event.type === 'message-ack' && event.payload?.deviceEventId === understood.eventId).length, 1);

  // Restart Relay once more and compare the complete durable journal byte-for-byte.
  await app.close(); app = null;
  await startRelay();
  const afterRestart = fs.readFileSync(journal);
  const afterDigest = crypto.createHash("sha256").update(afterRestart).digest("hex");
  assert.equal(afterDigest, beforeDigest);
  assert.deepEqual(afterRestart, beforeRestart);
});
