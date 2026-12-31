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

const b64 = value => Buffer.from(value).toString("base64");
const sha256 = value => createHash("sha256").update(value).digest("hex");

async function makeSigningIdentity() {
  const pair = await webcrypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const raw = await webcrypto.subtle.exportKey("raw", pair.publicKey);
  return {
    publicKey: await webcrypto.subtle.exportKey("jwk", pair.publicKey),
    privateKey: pair.privateKey,
    deviceId: "dev_" + createHash("sha256").update(Buffer.from(raw)).digest("base64url")
  };
}

async function signManifest(root, accountId, version, devices, previous, issuedAt = Date.now()) {
  const payload = {
    schema: "sucp-account-device-manifest",
    version: 1,
    account_id: accountId,
    manifest_version: version,
    issued_at: issuedAt,
    previous_manifest_hash: previous ? manifestDigest(previous) : null,
    devices
  };
  const signature = b64(await webcrypto.subtle.sign(
    "Ed25519", root.privateKey, new TextEncoder().encode(canonicalJson(payload))
  ));
  return { ...payload, signature };
}

function nextMessage(ws, predicate, timeout = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off("message", handler);
      reject(new Error("SUCP WebSocket response timeout"));
    }, timeout);
    function handler(raw) {
      let value;
      try { value = JSON.parse(raw.toString()); } catch { return; }
      if (!predicate(value)) return;
      clearTimeout(timer);
      ws.off("message", handler);
      resolve(value);
    }
    ws.on("message", handler);
  });
}

async function join(url) {
  const ws = new WebSocket(url);
  await once(ws, "open");
  const joined = nextMessage(ws, value => value.type === "joined");
  ws.send(JSON.stringify({ type: "join", room: "LIVE_REVOKE_01", name: "Live revocation device" }));
  await joined;
  return ws;
}

test("SUCP revocation invalidates an already-open WebSocket, retries, new sessions and Relay recovery", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sucp-live-session-revocation-"));
  const storePath = path.join(dir, "mailbox.json");
  const manifestPath = path.join(dir, "device-manifests.enc");
  const root = await webcrypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const rootJwk = await webcrypto.subtle.exportKey("jwk", root.publicKey);
  const identity = await makeSigningIdentity();
  const accountId = "account_live_revocation_001";
  const createdAt = Date.now() - 10_000;
  const entry = {
    device_id: identity.deviceId,
    signing_public_key: identity.publicKey,
    created_at: createdAt,
    revoked_at: null
  };
  // issued_at has millisecond resolution and the registry enforces strict
  // monotonic growth; signing v1 and v2 back-to-back collides within one
  // millisecond. Give the history an explicit strictly increasing ladder and
  // keep revoked_at >= v2.issued_at (backdated revocation is rejected).
  const manifestBase = Date.now();
  const v1 = await signManifest(root, accountId, 1, [entry], null, manifestBase - 2000);
  const revokeAt = manifestBase;
  const v2 = await signManifest(root, accountId, 2, [{ ...entry, revoked_at: revokeAt }], v1, manifestBase);
  const token = "test-manifest-replication-token";
  const env = {
    ...process.env,
    NODE_ENV: "production",
    SUCP_STORE_PATH: storePath,
    SUCP_STORE_KEY: Buffer.alloc(32, 0x5a).toString("base64"),
    SUCP_DEVICE_MANIFEST_HISTORY_PATH: manifestPath,
    SUCP_TRUSTED_ACCOUNT_ROOT_KEYS: JSON.stringify({ [accountId]: rootJwk }),
    SUCP_ACCOUNT_DEVICE_MANIFESTS: JSON.stringify([v1]),
    SUCP_MANIFEST_REPLICATION_TOKEN: token
  };
  let app = null;
  let url = null;
  const sockets = [];
  t.after(async () => {
    for (const ws of sockets) {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.terminate();
    }
    if (app) await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const start = async currentEnv => {
    app = createApp({ env: currentEnv });
    const port = await app.listen(0, "127.0.0.1");
    url = `ws://127.0.0.1:${port}/ws`;
    return `http://127.0.0.1:${port}`;
  };
  const baseUrl = await start(env);
  const live = await join(url);
  sockets.push(live);

  const plaintext = "SUCP live session revocation proof";
  const logicalId = "logical_live_revocation_0001";
  const contentCommitment = "sha256:" + sha256(plaintext);
  const proofPayload = {
    protocol: "SUCP-IDENTITY-COMMITMENT-2",
    logical_message_id: logicalId,
    conversation_id: "conversation_live_revocation_001",
    sender_account: accountId,
    sender_device: identity.deviceId,
    event_type: "message",
    content_commitment: contentCommitment,
    causal_parent_ids: []
  };
  const signature = b64(await webcrypto.subtle.sign(
    "Ed25519", identity.privateKey, new TextEncoder().encode(canonicalJson(proofPayload))
  ));
  const envelope = {
    protocol: "sucp",
    version: 1,
    conversation_id: proofPayload.conversation_id,
    event_id: "event_live_revocation_attempt_0001",
    logical_message_id: logicalId,
    sender_account: accountId,
    sender_device: identity.deviceId,
    scope: { kind: "account", recipient_account: "account_live_recipient_001" },
    event_type: "message",
    content_type: "text/plain; charset=utf-8",
    created_at: Date.now(),
    crypto: { suite: "test-aead-v1", nonce: "nonce-live-0001" },
    ciphertext: "OPAQUE_INITIAL_CIPHERTEXT",
    content_commitment: contentCommitment,
    causal_parent_ids: [],
    identity_proof: { algorithm: "Ed25519", publicKey: identity.publicKey, signature }
  };
  const accepted = nextMessage(live, value => value.type === "sucp:accepted" && value.event_id === envelope.event_id);
  live.send(JSON.stringify({ type: "sucp:publish", envelope }));
  assert.equal((await accepted).duplicate, false, "active device can publish before revocation");

  const manifestResponse = await fetch(`${baseUrl}/internal/sucp/device-manifests`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(v2)
  });
  assert.equal(manifestResponse.status, 200, await manifestResponse.text());

  const expectRevoked = async (socket, candidate, label) => {
    const rejected = nextMessage(socket, value => value.type === "sucp:error" && value.event_id === candidate.event_id);
    socket.send(JSON.stringify({ type: "sucp:publish", envelope: candidate }));
    const response = await rejected;
    assert.match(response.error, /not trusted or has been revoked/, label);
  };

  await expectRevoked(live, envelope, "exact retry on the still-open WebSocket must fail after revocation");
  await expectRevoked(live, {
    ...envelope,
    event_id: "event_live_revocation_attempt_0002",
    crypto: { suite: "test-aead-v1", nonce: "nonce-live-0002" },
    ciphertext: "OPAQUE_REENCRYPTED_CIPHERTEXT"
  }, "fresh transport attempt for the same logical message must fail after revocation");
  const newLogicalPayload = { ...proofPayload, logical_message_id: "logical_live_revocation_0002" };
  const newLogicalSignature = b64(await webcrypto.subtle.sign(
    "Ed25519", identity.privateKey, new TextEncoder().encode(canonicalJson(newLogicalPayload))
  ));
  await expectRevoked(live, {
    ...envelope,
    event_id: "event_live_revocation_attempt_0003",
    logical_message_id: newLogicalPayload.logical_message_id,
    content_commitment: newLogicalPayload.content_commitment,
    identity_proof: { algorithm: "Ed25519", publicKey: identity.publicKey, signature: newLogicalSignature },
    crypto: { suite: "test-aead-v1", nonce: "nonce-live-0003" },
    ciphertext: "OPAQUE_NEW_LOGICAL_CIPHERTEXT"
  }, "revoked key must not introduce a new logical message");

  const liveClosed = once(live, "close");
  live.close();
  await liveClosed;
  const newSession = await join(url);
  sockets.push(newSession);
  await expectRevoked(newSession, envelope, "a new WebSocket session must not revive the revoked device");

  const newSessionClosed = once(newSession, "close");
  newSession.close();
  await newSessionClosed;
  await app.close();
  app = null;

  const recoveredBaseUrl = await start({ ...env, SUCP_ACCOUNT_DEVICE_MANIFESTS: JSON.stringify([v2]) });
  const recoveredSession = await join(url);
  sockets.push(recoveredSession);
  await expectRevoked(recoveredSession, envelope, "Relay recovery must restore revocation before accepting old retries");

  const historyResponse = await fetch(`${recoveredBaseUrl}/health`);
  assert.equal(historyResponse.status, 200);
  assert.equal(fs.existsSync(storePath), true, "durable mailbox remains present after Relay recovery");
});
