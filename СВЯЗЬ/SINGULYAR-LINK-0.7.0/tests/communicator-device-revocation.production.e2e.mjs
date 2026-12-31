import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { webcrypto, createHash } from "node:crypto";
import WebSocket from "ws";
import { createApp } from "../server/index.mjs";
import { canonicalJson, manifestDigest } from "../server/sucp/device-manifest.mjs";

const b64 = value => Buffer.from(value).toString("base64url");
const sha256 = value => createHash("sha256").update(Buffer.from(value)).digest("base64url");

async function makeIdentity() {
  const pair = await webcrypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const raw = await webcrypto.subtle.exportKey("raw", pair.publicKey);
  const jwk = await webcrypto.subtle.exportKey("jwk", pair.publicKey);
  const privateKey = await webcrypto.subtle.exportKey("pkcs8", pair.privateKey);
  return {
    pair: { publicKey: pair.publicKey, privateKey: await webcrypto.subtle.importKey("pkcs8", privateKey, { name: "Ed25519" }, false, ["sign"]) },
    raw: b64(raw), jwk, deviceId: "dev_" + sha256(raw)
  };
}

async function signManifest(root, accountId, version, issuedAt, devices, previous) {
  const payload = {
    schema: "sucp-account-device-manifest", version: 1, account_id: accountId,
    manifest_version: version, issued_at: issuedAt,
    previous_manifest_hash: previous ? manifestDigest(previous) : null,
    devices
  };
  const signature = b64(await webcrypto.subtle.sign("Ed25519", root.privateKey, new TextEncoder().encode(canonicalJson(payload))));
  return { ...payload, signature };
}

async function signedMessage(identity, logicalMessageId, text) {
  const unsigned = {
    protocol: "SINGULYAR-DEVICE-MESSAGE-1", logicalMessageId,
    deviceId: identity.deviceId, publicKey: identity.raw, text, kind: "text"
  };
  const signature = b64(await webcrypto.subtle.sign("Ed25519", identity.pair.privateKey, new TextEncoder().encode(JSON.stringify(unsigned))));
  return { ...unsigned, signature, queuedAt: Date.now() };
}

async function signedAck(identity, logicalMessageId, stage) {
  const unsigned = {
    protocol: "SINGULYAR-HUMAN-ACK-1", eventId: webcrypto.randomUUID(),
    logicalMessageId, stage, deviceId: identity.deviceId,
    publicKey: identity.raw, createdAt: Date.now()
  };
  const signature = b64(await webcrypto.subtle.sign("Ed25519", identity.pair.privateKey, new TextEncoder().encode(JSON.stringify(unsigned))));
  return { ...unsigned, signature };
}

function nextMessage(ws, predicate, timeout = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { ws.off("message", handler); reject(new Error("WebSocket message timeout")); }, timeout);
    function handler(raw) {
      let value; try { value = JSON.parse(raw.toString()); } catch { return; }
      if (!predicate(value)) return;
      clearTimeout(timer); ws.off("message", handler); resolve(value);
    }
    ws.on("message", handler);
  });
}

async function join(url, name) {
  const ws = new WebSocket(url);
  await once(ws, "open");
  const joined = nextMessage(ws, value => value.type === "joined");
  ws.send(JSON.stringify({ type: "join", room: "REVOKE01", name }));
  return { ws, joined: await joined };
}

test("production rejects UNDERSTOOD from a device revoked while offline, after Relay restart", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "communicator-revocation-"));
  const storePath = path.join(dir, "sucp-mailbox.json");
  const journal = path.join(dir, "room-evidence.jsonl");
  const manifestPath = path.join(dir, "device-manifests.enc");
  const root = await webcrypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const rootJwk = await webcrypto.subtle.exportKey("jwk", root.publicKey);
  const alice = await makeIdentity(), bob = await makeIdentity();
  const accountId = "account-production-revocation-test";
  const createdAt = Date.now() - 10_000;
  const aliceEntry = { device_id: alice.deviceId, signing_public_key: alice.jwk, created_at: createdAt, revoked_at: null };
  const bobEntry = { device_id: bob.deviceId, signing_public_key: bob.jwk, created_at: createdAt, revoked_at: null };
  const v1 = await signManifest(root, accountId, 1, Date.now() - 2000, [aliceEntry, bobEntry], null);
  const revokeAt = Date.now() + 1000;
  const v2 = await signManifest(root, accountId, 2, revokeAt, [
    aliceEntry, { ...bobEntry, revoked_at: revokeAt }
  ], v1);
  const env = {
    ...process.env, NODE_ENV: "production",
    SUCP_STORE_PATH: storePath, SUCP_STORE_KEY: Buffer.alloc(32, 7).toString("base64"),
    ROOM_EVIDENCE_LEDGER_PATH: journal,
    SUCP_DEVICE_MANIFEST_HISTORY_PATH: manifestPath,
    SUCP_TRUSTED_ACCOUNT_ROOT_KEYS: JSON.stringify({ [accountId]: rootJwk }),
    SUCP_ACCOUNT_DEVICE_MANIFESTS: JSON.stringify([v1])
  };
  const sockets = [];
  let app;
  t.after(async () => {
    for (const ws of sockets) if (ws.readyState === WebSocket.OPEN) ws.close();
    if (app) await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const start = async currentEnv => {
    app = createApp({ env: currentEnv });
    const port = await app.listen(0, "127.0.0.1");
    return `ws://127.0.0.1:${port}/ws`;
  };
  let url = await start(env);
  const a = await join(url, "Alice"); sockets.push(a.ws);
  const b = await join(url, "Bob"); sockets.push(b.ws);
  const logicalMessageId = "production-revocation-message-001";
  const text = "Проверка отзыва устройства";
  const deviceMessage = await signedMessage(alice, logicalMessageId, text);
  const stored = nextMessage(a.ws, value => value.type === "message:relay-stored" && value.logicalMessageId === logicalMessageId);
  const received = nextMessage(b.ws, value => value.type === "chat" && value.msg.id === logicalMessageId);
  a.ws.send(JSON.stringify({ type: "chat", logicalMessageId, text, kind: "text", deviceMessage }));
  assert.equal((await stored).durable, true);
  await received;

  const ackProof = await signedAck(bob, logicalMessageId, "acknowledged");
  const ackRecorded = nextMessage(b.ws, value => value.type === "message:human-ack-recorded" && value.stage === "acknowledged");
  b.ws.send(JSON.stringify({ type: "message:human-ack", logicalMessageId, stage: "acknowledged", deviceAcknowledgement: ackProof }));
  assert.equal((await ackRecorded).actorDevice, bob.deviceId);

  a.ws.close(); b.ws.close();
  await app.close(); app = null;

  // New signed manifest revokes Bob while both clients are offline.
  const revokedEnv = { ...env, SUCP_ACCOUNT_DEVICE_MANIFESTS: JSON.stringify([v2]) };
  url = await start(revokedEnv);
  const recoveredBob = await join(url, "Bob after revocation"); sockets.push(recoveredBob.ws);
  assert.equal(recoveredBob.joined.history.length, 1);
  assert.deepEqual(recoveredBob.joined.messageAcks.map(item => item.stage), ["acknowledged"]);

  const rejectedUnderstood = nextMessage(recoveredBob.ws, value => value.type === "message:ack-rejected");
  recoveredBob.ws.send(JSON.stringify({
    type: "message:human-ack", logicalMessageId, stage: "understood",
    deviceAcknowledgement: await signedAck(bob, logicalMessageId, "understood")
  }));
  assert.equal((await rejectedUnderstood).reason, "invalid-acknowledgement-signature");

  const rejectedDuplicate = nextMessage(recoveredBob.ws, value => value.type === "message:ack-rejected");
  recoveredBob.ws.send(JSON.stringify({
    type: "message:human-ack", logicalMessageId, stage: "acknowledged",
    deviceAcknowledgement: ackProof
  }));
  assert.equal((await rejectedDuplicate).reason, "invalid-acknowledgement-signature");

  const verifyHistory = await join(url, "Independent history reader"); sockets.push(verifyHistory.ws);
  const recovered = await verifyHistory.joined;
  assert.equal(recovered.history[0].id, logicalMessageId);
  assert.deepEqual(recovered.messageAcks.map(item => item.stage), ["acknowledged"]);
});
