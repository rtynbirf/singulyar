import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";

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
    window.__relayEvents?.some(event => event.type === type && field.split(".").reduce((v,key) => v?.[key], event) === value),
    match, {timeout});
  return page.evaluate(({type,field,value}) => {
    const index = window.__relayEvents.findIndex(event => event.type === type && field.split(".").reduce((v,key) => v?.[key], event) === value);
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
  // IndexedDB is origin-scoped. Keep the same port across Relay restarts or
  // Chromium will correctly open a different database after recovery.
  const reservation = net.createServer();
  await new Promise((resolve, reject) => reservation.listen(0, "127.0.0.1", resolve).once("error", reject));
  const relayPort = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const waitForTcp = async (port, child) => {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) throw new Error(`Relay exited before listening: ${child.exitCode}`);
      const connected = await new Promise(resolve => {
        const socket = net.createConnection({ host: "127.0.0.1", port });
        socket.once("connect", () => { socket.destroy(); resolve(true); });
        socket.once("error", () => resolve(false));
      });
      if (connected) return;
      await delay(100);
    }
    throw new Error("Relay TCP readiness timeout");
  };
  const startRelay = async () => {
    const port = relayPort;
    const serverEntry = fileURLToPath(new URL("../server/index.mjs", import.meta.url));
    app = spawn(process.execPath, [serverEntry], {
      env: { ...process.env, NODE_ENV: "test", HOST: "127.0.0.1", PORT: String(port),
        REQUIRE_SIGNED_HUMAN_ACKS: "true", ROOM_EVIDENCE_LEDGER_PATH: journal },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let output = "";
    app.stdout.setEncoding("utf8"); app.stderr.setEncoding("utf8");
    app.stdout.on("data", chunk => { output += chunk; });
    app.stderr.on("data", chunk => { output += chunk; });
    await waitForTcp(port, app).catch(error => { throw new Error(error.message + "\\n" + output); });
    baseUrl = `http://127.0.0.1:${port}`;
  };
  const stopRelay = async () => {
    if (!app) return;
    const child = app;
    app = null;
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill("SIGKILL");
      await Promise.race([exited, delay(5000)]);
      if (child.exitCode === null && child.signalCode === null) throw new Error("Relay did not exit after SIGKILL");
    }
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
    await stopRelay();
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
  await stopRelay();
  await killProfile(a); a = null; await killProfile(b); b = null;

  // Relaunch the same two persistent profiles against a genuinely new Relay OS process.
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

  await waitBrowserEvent(pageB, "chat", "msg.id", created.logicalMessageId);
  const pendingAck = await pageB.evaluate(async ({ logicalMessageId }) => {
    const { CommunicatorDeviceStore } = await import("/communicator-device-store.js");
    const store = new CommunicatorDeviceStore(); await store.open();
    return store.signHumanAcknowledgement(logicalMessageId, "acknowledged");
  }, { logicalMessageId: created.logicalMessageId });

  // Crash again after the recipient has actually seen the message and signed its human ACK.
  await stopRelay();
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

  const remaining = await pageB.evaluate(async () => {
    const { CommunicatorDeviceStore } = await import("/communicator-device-store.js");
    const store = new CommunicatorDeviceStore(); await store.open();
    return store.pendingHumanAcknowledgements();
  });
  assert.equal(remaining.length, 0);

  // A second send with the same logical ID and exact envelope is idempotent.
  const duplicateReceipt = waitBrowserEvent(pageA, "message:relay-stored", "logicalMessageId", created.logicalMessageId);
  await sendBrowser(pageA, { type:"chat", logicalMessageId:message.logicalMessageId, text:message.text, kind:message.kind, deviceMessage:message });
  assert.equal((await duplicateReceipt).duplicate, true);

  const beforeRestart = fs.readFileSync(journal);
  const beforeDigest = crypto.createHash("sha256").update(beforeRestart).digest("hex");
  const parsed = beforeRestart.toString("utf8").trim().split(String.fromCharCode(10)).map(line => JSON.parse(line));
  assert.equal(parsed.filter(event => event.type === "chat" && event.payload?.id === created.logicalMessageId).length, 1);
  assert.equal(parsed.filter(event => event.type === "message-ack" && event.payload?.deviceEventId === pendingAck.eventId).length, 1);
  assert.equal(parsed.filter(event => event.type === 'message-ack' && event.payload?.deviceEventId === understood.eventId).length, 1);

  // SIGKILL the Relay OS process once more and compare the complete durable journal byte-for-byte.
  await stopRelay();
  await startRelay();
  const afterRestart = fs.readFileSync(journal);
  const afterDigest = crypto.createHash("sha256").update(afterRestart).digest("hex");
  assert.equal(afterDigest, beforeDigest);
  assert.deepEqual(afterRestart, beforeRestart);
});
