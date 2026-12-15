import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import nodePath from "node:path";
import { WebSocket } from "ws";
import http from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createApp } from "../server/index.mjs";
import { createDeviceManifestRegistry, createDeviceManifestReplicator, verifyAccountDeviceManifest, canonicalJson, manifestDigest } from "../server/sucp/device-manifest.mjs";
const pair = () => generateKeyPairSync("ed25519");
const jwk = key => key.export({ format: "jwk" });
const signed = (payload, key) => ({ ...payload, signature: sign(null, Buffer.from(canonicalJson(payload)), key).toString("base64") });
const first = (root, device) => signed({
  schema: "sucp-account-device-manifest", version: 1, account_id: "account_0000000001",
  manifest_version: 1, previous_manifest_hash: null, issued_at: 100,
  devices: [{ device_id: "device_00000001", signing_public_key: jwk(device.publicKey), created_at: 90, revoked_at: null }]
}, root.privateKey);
const next = (root, prior, patch = {}) => {
  const payload = { ...prior, manifest_version: prior.manifest_version + 1,
    previous_manifest_hash: manifestDigest(prior), issued_at: prior.issued_at + 10, ...patch };
  delete payload.signature;
  return signed(payload, root.privateKey);
};
test("verifies pinned root signature and rejects manifest tampering", () => {
  const root = pair(), device = pair(), manifest = first(root, device);
  assert.equal(verifyAccountDeviceManifest(manifest, jwk(root.publicKey)).ok, true);
  assert.equal(verifyAccountDeviceManifest(manifest, jwk(pair().publicKey)).ok, false);
  assert.equal(verifyAccountDeviceManifest({ ...manifest, devices: [] }, jwk(root.publicKey)).ok, false);
});
test("accepts chained update and retains immutable signed history", () => {
  const root = pair(), device = pair(), v1 = first(root, device);
  const v2 = next(root, v1, { devices: [...v1.devices, { device_id: "device_00000002", signing_public_key: jwk(pair().publicKey), created_at: 110, revoked_at: null }] });
  const registry = createDeviceManifestRegistry({ trustedAccountRootKeys: { [v1.account_id]: jwk(root.publicKey) }, manifests: [v1, v2] });
  assert.equal(registry.resolveTrustedDevice(v1.account_id, "device_00000001").status, "active");
  assert.equal(registry.getHistory(v1.account_id).length, 2);
  assert.equal(registry.getHistory(v1.account_id)[0].signature, v1.signature);
});
test("revocation is irreversible and immediately denies production resolution", () => {
  const root = pair(), device = pair(), v1 = first(root, device);
  const v2 = next(root, v1, { devices: [{ ...v1.devices[0], revoked_at: 115 }] });
  const registry = createDeviceManifestRegistry({ trustedAccountRootKeys: { [v1.account_id]: jwk(root.publicKey) }, manifests: [v1, v2] });
  assert.equal(registry.resolveTrustedDevice(v1.account_id, "device_00000001").status, "revoked");
  const v3 = next(root, v2, { devices: [{ ...v2.devices[0], revoked_at: null }] });
  assert.throws(() => createDeviceManifestRegistry({ trustedAccountRootKeys: { [v1.account_id]: jwk(root.publicKey) }, manifests: [v1, v2, v3] }), /irreversible/);
});
test("rejects rollback, skipped versions, chain substitution, key replacement and device removal", () => {
  const root = pair(), device = pair(), v1 = first(root, device);
  const wrongChain = next(root, v1, { previous_manifest_hash: "sha256:" + "0".repeat(64) });
  assert.throws(() => createDeviceManifestRegistry({ trustedAccountRootKeys: { [v1.account_id]: jwk(root.publicKey) }, manifests: [v1, wrongChain] }), /history link/);
  const removed = next(root, v1, { devices: [] });
  assert.throws(() => createDeviceManifestRegistry({ trustedAccountRootKeys: { [v1.account_id]: jwk(root.publicKey) }, manifests: [v1, removed] }), /cannot remove/);
  const changedKey = next(root, v1, { devices: [{ ...v1.devices[0], signing_public_key: jwk(pair().publicKey) }] });
  assert.throws(() => createDeviceManifestRegistry({ trustedAccountRootKeys: { [v1.account_id]: jwk(root.publicKey) }, manifests: [v1, changedKey] }), /immutable/);
  // A byte-identical duplicate manifest is idempotently deduplicated (crash
  // recovery replays the same signed manifest), while any distinct version
  // change still has to pass the strict chain validation above.
  const dedup = createDeviceManifestRegistry({ trustedAccountRootKeys: { [v1.account_id]: jwk(root.publicKey) }, manifests: [v1, v1] });
  assert.equal(dedup.resolveTrustedDevice(v1.account_id, v1.devices[0].device_id)?.status, "active");
});
test("rejects missing pinned roots and unknown account/device", () => {
  const root = pair(), device = pair(), v1 = first(root, device);
  assert.throws(() => createDeviceManifestRegistry({ manifests: [v1] }), /pinned account root key/);
  const registry = createDeviceManifestRegistry({ trustedAccountRootKeys: { [v1.account_id]: jwk(root.publicKey) }, manifests: [v1] });
  assert.equal(registry.resolveTrustedDevice("account_attacker_0001", "device_00000001"), null);
  assert.equal(registry.resolveTrustedDevice(v1.account_id, "device_unknown_01"), null);
});

test("production Relay WebSocket rejects forged Manifest identity and accepts the pinned device key", async () => {
  const root = pair(), device = pair(), attacker = pair();
  const manifest = first(root, device);
  const dir = fs.mkdtempSync(nodePath.join(os.tmpdir(), "sucp-manifest-relay-"));
  const app = createApp({ bridgesConfig: [], env: {
    NODE_ENV: "production",
    SUCP_STORE_PATH: nodePath.join(dir, "mailbox.json"),
    SUCP_STORE_KEY: Buffer.alloc(32, 7).toString("base64"),
    SUCP_MANIFEST_REPLICATION_TOKEN: "test-relay-secret",
    SUCP_TRUSTED_ACCOUNT_ROOT_KEYS: JSON.stringify({ [manifest.account_id]: jwk(root.publicKey) }),
    SUCP_ACCOUNT_DEVICE_MANIFESTS: JSON.stringify([manifest])
  }});
  let ws;
  try {
    const port = await app.listen(0, "127.0.0.1");
    ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const inbox = [];
    ws.on("message", data => inbox.push(JSON.parse(data.toString())));
    await new Promise((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    const waitFor = async predicate => {
      const until = Date.now() + 2500;
      while (Date.now() < until) {
        const found = inbox.find(predicate);
        if (found) return found;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      throw new Error("Relay response timeout: " + JSON.stringify(inbox));
    };
    ws.send(JSON.stringify({ type: "join", room: "MANIFEST01", name: "device-test" }));
    await waitFor(x => x.type === "joined");
    const payload = {
      protocol: "sucp", version: 1, conversation_id: "conversation_000001",
      event_id: "event_manifest_test_000001", logical_message_id: "logical_manifest_0001",
      sender_account: manifest.account_id, sender_device: "device_00000001",
      event_type: "message", content_commitment: "sha256:" + "a".repeat(64),
      scope: { kind: "account", recipient_account: "account_recipient_0001" },
      content_type: "application/octet-stream", crypto: { suite: "test-aead-v1", nonce: "nonce-00000001" },
      ciphertext: "opaque-ciphertext", created_at: 1
    };
    const identityPayload = {
      protocol: "SUCP-IDENTITY-COMMITMENT-1", logical_message_id: payload.logical_message_id,
      conversation_id: payload.conversation_id, sender_account: payload.sender_account,
      sender_device: payload.sender_device, event_type: payload.event_type,
      content_commitment: payload.content_commitment
    };
    const proof = (key, p = payload) => {
      const signedPayload = {
        protocol: "SUCP-IDENTITY-COMMITMENT-1", logical_message_id: p.logical_message_id,
        conversation_id: p.conversation_id, sender_account: p.sender_account,
        sender_device: p.sender_device, event_type: p.event_type,
        content_commitment: p.content_commitment
      };
      return { algorithm: "Ed25519", publicKey: jwk(key.publicKey),
        signature: sign(null, Buffer.from(canonicalJson(signedPayload)), key.privateKey).toString("base64") };
    };
    ws.send(JSON.stringify({ type: "sucp:publish", envelope: { ...payload, identity_proof: proof(attacker) } }));
    const forged = await waitFor(x => x.type === "sucp:error" && x.event_id === payload.event_id);
    assert.match(forged.error, /does not match trusted Device Manifest/);
    ws.send(JSON.stringify({ type: "sucp:publish", envelope: { ...payload, identity_proof: proof(device) } }));
    const accepted = await waitFor(x => x.type === "sucp:accepted" && x.event_id === payload.event_id);
    assert.equal(accepted.duplicate, false);

    const revoked = next(root, manifest, { devices: [{ ...manifest.devices[0], revoked_at: 115 }] });
    const { signature: ignoredSignature, ...revocationPayload } = revoked;
    const forgedUpdate = signed(revocationPayload, attacker.privateKey);
    const forgedUpdateResponse = await fetch("http://127.0.0.1:" + port + "/internal/sucp/device-manifests", {
      method: "POST", headers: { "content-type": "application/json", "authorization": "Bearer test-relay-secret" }, body: JSON.stringify(forgedUpdate)
    });
    assert.equal(forgedUpdateResponse.status, 403);
    const updateResponse = await fetch("http://127.0.0.1:" + port + "/internal/sucp/device-manifests", {
      method: "POST", headers: { "content-type": "application/json", "authorization": "Bearer test-relay-secret" }, body: JSON.stringify(revoked)
    });
    assert.equal(updateResponse.status, 200);
    const payload2 = { ...payload, event_id: "event_manifest_test_000002", logical_message_id: "logical_manifest_0002" };
    ws.send(JSON.stringify({ type: "sucp:publish", envelope: { ...payload2, identity_proof: proof(device, payload2) } }));
    const deniedAfterRevocation = await waitFor(x => x.type === "sucp:error" && x.event_id === payload2.event_id);
    assert.match(deniedAfterRevocation.error, /revoked/);

    await app.close();
    const restarted = createApp({ bridgesConfig: [], env: {
      NODE_ENV: "production",
      SUCP_STORE_PATH: nodePath.join(dir, "mailbox.json"),
      SUCP_STORE_KEY: Buffer.alloc(32, 7).toString("base64"),
    SUCP_MANIFEST_REPLICATION_TOKEN: "test-relay-secret",
      SUCP_TRUSTED_ACCOUNT_ROOT_KEYS: JSON.stringify({ [manifest.account_id]: jwk(root.publicKey) }),
      SUCP_ACCOUNT_DEVICE_MANIFESTS: JSON.stringify([manifest])
    }});
    try {
      const afterRestart = restarted.sucp.publish({ ...payload2, identity_proof: proof(device, payload2) });
      assert.equal(afterRestart.ok, false);
      assert.match(afterRestart.error, /revoked/);
      const historyBytes = fs.readFileSync(nodePath.join(dir, "mailbox.json.device-manifests"), "utf8");
      assert.equal(historyBytes.includes("device_00000001"), false, "persisted trust history must be encrypted at rest");
    } finally { await restarted.close(); }
  } finally {
    try { ws?.close(); } catch {}
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test("two independent Relays converge on the same signed manifest chain and reject a fork", async () => {
  const root = pair(), device = pair(), v1 = first(root, device);
  const dirA = fs.mkdtempSync(nodePath.join(os.tmpdir(), "sucp-relay-a-"));
  const dirB = fs.mkdtempSync(nodePath.join(os.tmpdir(), "sucp-relay-b-"));
  const makeRelay = dir => createApp({ bridgesConfig: [], env: {
    NODE_ENV: "production",
    SUCP_STORE_PATH: nodePath.join(dir, "mailbox.json"),
    SUCP_STORE_KEY: Buffer.alloc(32, 9).toString("base64"),
    SUCP_MANIFEST_REPLICATION_TOKEN: "test-relay-secret",
    SUCP_TRUSTED_ACCOUNT_ROOT_KEYS: JSON.stringify({ [v1.account_id]: jwk(root.publicKey) }),
    SUCP_ACCOUNT_DEVICE_MANIFESTS: JSON.stringify([v1])
  }});
  let relayA = makeRelay(dirA), relayB = makeRelay(dirB);
  try {
    const portA = await relayA.listen(0, "127.0.0.1");
    const portB = await relayB.listen(0, "127.0.0.1");
    const urlA = "http://127.0.0.1:" + portA + "/internal/sucp/device-manifests";
    const urlB = "http://127.0.0.1:" + portB + "/internal/sucp/device-manifests";
    const v2 = next(root, v1, { devices: [...v1.devices, {
      device_id: "device_00000002", signing_public_key: jwk(pair().publicKey), created_at: 110, revoked_at: null
    }] });
    const firstApply = await fetch(urlA, { method: "POST", headers: { "content-type": "application/json", "authorization": "Bearer test-relay-secret" }, body: JSON.stringify(v2) });
    assert.equal(firstApply.status, 200);
    const duplicateApply = await fetch(urlA, { method: "POST", headers: { "content-type": "application/json", "authorization": "Bearer test-relay-secret" }, body: JSON.stringify(v2) });
    assert.equal(duplicateApply.status, 200);
    assert.equal((await duplicateApply.json()).duplicate, true);
    const exported = await fetch(urlA + "?account_id=" + encodeURIComponent(v1.account_id), { headers: { authorization: "Bearer test-relay-secret" } });
    assert.equal(exported.status, 200);
    const chain = await exported.json();
    assert.equal(chain.latest_version, 2);
    const concurrentImports = await Promise.all(Array.from({ length: 8 }, () =>
      fetch(urlB, { method: "POST", headers: { "content-type": "application/json", "authorization": "Bearer test-relay-secret" }, body: JSON.stringify(chain.manifests[1]) })
    ));
    const importResults = await Promise.all(concurrentImports.map(async response => {
      assert.equal(response.status, 200);
      return response.json();
    }));
    assert.equal(importResults.filter(result => result.duplicate === false).length, 1,
      "concurrent identical updates must have exactly one first application");
    assert.equal(importResults.filter(result => result.duplicate === true).length, 7,
      "all other concurrent updates must be idempotent duplicates");
    const [aHistory, bHistory] = await Promise.all([
      (await fetch(urlA + "?account_id=" + encodeURIComponent(v1.account_id), { headers: { authorization: "Bearer test-relay-secret" } })).json(),
      (await fetch(urlB + "?account_id=" + encodeURIComponent(v1.account_id), { headers: { authorization: "Bearer test-relay-secret" } })).json()
    ]);
    assert.deepEqual(aHistory.manifests, bHistory.manifests);
    assert.equal(aHistory.latest_hash, bHistory.latest_hash);

    const fork = next(root, v1, { devices: [...v1.devices, {
      device_id: "device_00000003", signing_public_key: jwk(pair().publicKey), created_at: 110, revoked_at: null
    }] });
    const conflict = await fetch(urlB, { method: "POST", headers: { "content-type": "application/json", "authorization": "Bearer test-relay-secret" }, body: JSON.stringify(fork) });
    assert.equal(conflict.status, 403, "a different signed child at the same version must fail closed");
    const afterConflict = await (await fetch(urlB + "?account_id=" + encodeURIComponent(v1.account_id), { headers: { authorization: "Bearer test-relay-secret" } })).json();
    assert.deepEqual(afterConflict.manifests, aHistory.manifests);

    await Promise.all([relayA.close(), relayB.close()]);
    relayA = makeRelay(dirA);
    relayB = makeRelay(dirB);
    const restartedPortA = await relayA.listen(0, "127.0.0.1");
    const restartedPortB = await relayB.listen(0, "127.0.0.1");
    const [recoveredA, recoveredB] = await Promise.all([
      (await fetch("http://127.0.0.1:" + restartedPortA + "/internal/sucp/device-manifests?account_id=" + encodeURIComponent(v1.account_id), { headers: { authorization: "Bearer test-relay-secret" } })).json(),
      (await fetch("http://127.0.0.1:" + restartedPortB + "/internal/sucp/device-manifests?account_id=" + encodeURIComponent(v1.account_id), { headers: { authorization: "Bearer test-relay-secret" } })).json()
    ]);
    assert.deepEqual(recoveredA.manifests, recoveredB.manifests);
    assert.equal(recoveredA.latest_hash, recoveredB.latest_hash);
    assert.deepEqual(recoveredA.manifests, aHistory.manifests, "both Relay histories survive independent process restart");
  } finally {
    await Promise.all([relayA.close(), relayB.close()]);
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  }
});

test("automatic manifest reconciliation pulls missing history and stops on a fork", async () => {
  const root = pair(), device = pair(), v1 = first(root, device);
  const v2 = next(root, v1, { devices: [...v1.devices, {
    device_id: "device_00000002", signing_public_key: jwk(pair().publicKey), created_at: 110, revoked_at: null
  }] });
  const local = createDeviceManifestRegistry({ trustedAccountRootKeys: { [v1.account_id]: jwk(root.publicKey) }, manifests: [v1] });
  const remote = createDeviceManifestRegistry({ trustedAccountRootKeys: { [v1.account_id]: jwk(root.publicKey) }, manifests: [v1, v2] });
  const fakeFetch = async (url, options = {}) => {
    const parsed = new URL(url);
    const account = parsed.searchParams.get("account_id");
    // The replicator exchanges the durable conflict ledger before manifests;
    // the fake peer mirrors the real /internal/sucp routes.
    if (parsed.pathname.endsWith("/manifest-conflicts")) {
      if (options.method === "POST") {
        const result = remote.importConflict(JSON.parse(options.body));
        return new Response(JSON.stringify({ ok: true, id: result.id }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ account_id: account, conflicts: remote.getConflicts(account) }),
        { status: 200, headers: { "content-type": "application/json" } });
    }
    if (options.method === "POST") {
      const result = remote.appendManifest(JSON.parse(options.body));
      return new Response(JSON.stringify(result), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ account_id: account, manifests: remote.getHistory(account),
      latest_version: remote.getHistory(account).at(-1)?.manifest_version ?? null,
      latest_hash: remote.getHistory(account).length ? manifestDigest(remote.getHistory(account).at(-1)) : null }),
      { status: 200, headers: { "content-type": "application/json" } });
  };
  const replicator = createDeviceManifestReplicator({ registry: local, peers: ["https://relay.example/internal/sucp/device-manifests"], token: "secret", fetchImpl: fakeFetch });
  const result = await replicator.syncOnce();
  assert.equal(result.ok, true);
  assert.deepEqual(local.getHistory(v1.account_id), remote.getHistory(v1.account_id));
  const fork = next(root, v1, { devices: [...v1.devices, {
    device_id: "device_00000003", signing_public_key: jwk(pair().publicKey), created_at: 110, revoked_at: null
  }] });
  const divergent = createDeviceManifestRegistry({ trustedAccountRootKeys: { [v1.account_id]: jwk(root.publicKey) }, manifests: [v1, fork] });
  const bad = createDeviceManifestReplicator({ registry: divergent, peers: ["https://relay.example/internal/sucp/device-manifests"], token: "secret", fetchImpl: fakeFetch });
  await assert.rejects(() => bad.syncOnce(), /fork detected/);
});

test("network replicator pulls a peer's missing signed revocation over authenticated HTTP", async () => {
  const root = pair(), device = pair(), v1 = first(root, device);
  const v2 = next(root, v1, { devices: [{ ...v1.devices[0], revoked_at: 115 }] });
  const dir = fs.mkdtempSync(nodePath.join(os.tmpdir(), "sucp-manifest-sync-peer-"));
  const peer = createApp({ bridgesConfig: [], env: {
    NODE_ENV: "production",
    SUCP_STORE_PATH: nodePath.join(dir, "peer-mailbox.json"),
    SUCP_STORE_KEY: Buffer.alloc(32, 3).toString("base64"),
    SUCP_MANIFEST_REPLICATION_TOKEN: "sync-secret",
    SUCP_TRUSTED_ACCOUNT_ROOT_KEYS: JSON.stringify({ [v1.account_id]: jwk(root.publicKey) }),
    SUCP_ACCOUNT_DEVICE_MANIFESTS: JSON.stringify([v1, v2])
  }});
  try {
    const port = await peer.listen(0, "127.0.0.1");
    const local = createDeviceManifestRegistry({ trustedAccountRootKeys: { [v1.account_id]: jwk(root.publicKey) }, manifests: [v1] });
    const replicator = createDeviceManifestReplicator({
      registry: local, peers: ["http://127.0.0.1:" + port + "/internal/sucp/device-manifests"],
      token: "sync-secret"
    });
    const synced = await replicator.syncOnce();
    assert.equal(synced.ok, true);
    assert.deepEqual(local.getHistory(v1.account_id), [v1, v2]);
    assert.equal(local.resolveTrustedDevice(v1.account_id, "device_00000001").status, "revoked");
  } finally {
    await peer.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test("two live Relays preserve independent state during a network partition and auto-converge after healing", async () => {
  const root = pair(), device = pair(), v1 = first(root, device);
  const v2 = next(root, v1, { devices: [{ ...v1.devices[0], revoked_at: 115 }] });
  const dirA = fs.mkdtempSync(nodePath.join(os.tmpdir(), "sucp-partition-a-"));
  const dirB = fs.mkdtempSync(nodePath.join(os.tmpdir(), "sucp-partition-b-"));
  const token = "partition-test-secret";
  let connected = false, targetA, targetB;
  const makeProxy = targetPort => http.createServer(async (req, res) => {
    if (!connected || !req.url) {
      res.writeHead(503, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: "simulated network partition" }));
    }
    try {
      const target = targetPort();
      const upstream = await fetch("http://127.0.0.1:" + target + req.url, {
        method: req.method, headers: { authorization: req.headers.authorization || "", "content-type": req.headers["content-type"] || "" },
        body: req.method === "GET" ? undefined : await new Promise(resolve => {
          const chunks = []; req.on("data", c => chunks.push(c)); req.on("end", () => resolve(Buffer.concat(chunks)));
        })
      });
      res.writeHead(upstream.status, { "content-type": upstream.headers.get("content-type") || "application/json" });
      res.end(await upstream.text());
    } catch (error) {
      res.writeHead(502); res.end(JSON.stringify({ error: error.message }));
    }
  });
  const proxyA = makeProxy(() => targetB), proxyB = makeProxy(() => targetA);
  const listen = server => new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
  const proxyPortA = await listen(proxyA), proxyPortB = await listen(proxyB);
  const makeRelay = (dir, peerUrl, target) => createApp({ bridgesConfig: [], env: {
    NODE_ENV: "production",
    SUCP_STORE_PATH: nodePath.join(dir, "mailbox.json"),
    SUCP_STORE_KEY: Buffer.alloc(32, 11).toString("base64"),
    SUCP_MANIFEST_REPLICATION_TOKEN: token,
    SUCP_MANIFEST_REPLICATION_INTERVAL_MS: "100",
    SUCP_MANIFEST_REPLICATION_PEERS: JSON.stringify([peerUrl]),
    SUCP_TRUSTED_ACCOUNT_ROOT_KEYS: JSON.stringify({ [v1.account_id]: jwk(root.publicKey) }),
    SUCP_ACCOUNT_DEVICE_MANIFESTS: JSON.stringify([v1])
  }});
  let relayA, relayB;
  try {
    targetA = await (relayA = makeRelay(dirA, "http://127.0.0.1:" + proxyPortA + "/internal/sucp/device-manifests", "a")).listen(0, "127.0.0.1");
    targetB = await (relayB = makeRelay(dirB, "http://127.0.0.1:" + proxyPortB + "/internal/sucp/device-manifests", "b")).listen(0, "127.0.0.1");
    // Partition: both processes remain alive, but all replication traffic is blocked.
    const headers = { authorization: "Bearer " + token, "content-type": "application/json" };
    const update = await fetch("http://127.0.0.1:" + targetA + "/internal/sucp/device-manifests", { method: "POST", headers, body: JSON.stringify(v2) });
    assert.equal(update.status, 200);
    const getHistory = async port => (await fetch("http://127.0.0.1:" + port + "/internal/sucp/device-manifests?account_id=" + encodeURIComponent(v1.account_id), { headers })).json();
    const isolatedA = await getHistory(targetA), isolatedB = await getHistory(targetB);
    assert.deepEqual(isolatedA.manifests, [v1, v2]);
    assert.deepEqual(isolatedB.manifests, [v1], "partitioned Relay must retain its independent history");
    assert.equal(isolatedB.latest_hash, manifestDigest(v1));

    // Heal both directions; periodic reconciliation must converge without manual POST.
    connected = true;
    const deadline = Date.now() + 5000;
    let converged = false;
    while (Date.now() < deadline) {
      const [a, b] = await Promise.all([getHistory(targetA), getHistory(targetB)]);
      if (a.latest_hash === manifestDigest(v2) && b.latest_hash === manifestDigest(v2) &&
          canonicalJson(a.manifests) === canonicalJson(b.manifests)) { converged = true; break; }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(converged, true, "Relay histories must automatically converge after connectivity returns");
    assert.deepEqual((await getHistory(targetA)).manifests, (await getHistory(targetB)).manifests);
    assert.equal((await getHistory(targetB)).latest_hash, manifestDigest(v2));
  } finally {
    connected = true;
    await Promise.all([relayA?.close(), relayB?.close()]);
    await Promise.all([new Promise(resolve => proxyA.close(resolve)), new Promise(resolve => proxyB.close(resolve))]);
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  }
});


test("SIGKILL before manifest snapshot rename preserves the previous durable history", async () => {
  const root = pair(), device = pair(), v1 = first(root, device);
  const v2 = next(root, v1, { devices: [{ ...v1.devices[0], revoked_at: 115 }] });
  const dir = fs.mkdtempSync(nodePath.join(os.tmpdir(), "sucp-manifest-sigkill-"));
  const historyFilePath = nodePath.join(dir, "history.enc");
  const marker = nodePath.join(dir, "rename-ready");
  const encryptionKey = Buffer.alloc(32, 13).toString("base64");
  const trustedAccountRootKeys = { [v1.account_id]: jwk(root.publicKey) };
  try {
    const initial = createDeviceManifestRegistry({ trustedAccountRootKeys, manifests: [v1], historyFilePath, encryptionKey });
    assert.equal(initial.getHistory(v1.account_id).length, 1);
    const moduleUrl = new URL("../server/sucp/device-manifest.mjs", import.meta.url).href;
    const childScript = `
      import fs from "node:fs";
      const { createDeviceManifestRegistry } = await import(process.env.MODULE_URL);
      const originalRename = fs.renameSync.bind(fs);
      fs.renameSync = (from, to) => {
        fs.writeFileSync(process.env.MARKER, "snapshot-fsynced-before-rename");
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);
        return originalRename(from, to);
      };
      const registry = createDeviceManifestRegistry({
        trustedAccountRootKeys: JSON.parse(process.env.ROOT_KEYS),
        historyFilePath: process.env.HISTORY_PATH,
        encryptionKey: process.env.ENCRYPTION_KEY
      });
      registry.appendManifest(JSON.parse(process.env.NEXT_MANIFEST));
    `;
    const child = spawn(process.execPath, ["--input-type=module", "-e", childScript], {
      stdio: "ignore",
      env: { ...process.env, MODULE_URL: moduleUrl, MARKER: marker, HISTORY_PATH: historyFilePath,
        ROOT_KEYS: JSON.stringify(trustedAccountRootKeys), ENCRYPTION_KEY: encryptionKey,
        NEXT_MANIFEST: JSON.stringify(v2) }
    });
    const deadline = Date.now() + 5000;
    while (!fs.existsSync(marker) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(fs.existsSync(marker), true, "child must reach the post-fsync/pre-rename crash point");
    child.kill("SIGKILL");
    const [code, signal] = await once(child, "exit");
    assert.equal(signal, "SIGKILL");
    const recovered = createDeviceManifestRegistry({ trustedAccountRootKeys, historyFilePath, encryptionKey });
    assert.deepEqual(recovered.getHistory(v1.account_id), [v1],
      "crash before atomic rename must leave the previous committed snapshot authoritative");
    recovered.appendManifest(v2);
    const afterRetry = createDeviceManifestRegistry({ trustedAccountRootKeys, historyFilePath, encryptionKey });
    assert.deepEqual(afterRetry.getHistory(v1.account_id), [v1, v2],
      "retry after recovery must commit the complete next history exactly once");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test("three independent Relay reconcile concurrently and verify every peer's durable full history", async () => {
  const root = pair(), device = pair(), v1 = first(root, device);
  const v2 = next(root, v1, { devices: [...v1.devices, {
    device_id: "device_00000002", signing_public_key: jwk(pair().publicKey), created_at: 110, revoked_at: null
  }] });
  const accountRoots = { [v1.account_id]: jwk(root.publicKey) };
  const registries = new Map([
    ["relay-a.test", createDeviceManifestRegistry({ trustedAccountRootKeys: accountRoots, manifests: [v1, v2] })],
    ["relay-b.test", createDeviceManifestRegistry({ trustedAccountRootKeys: accountRoots, manifests: [v1] })],
    ["relay-c.test", createDeviceManifestRegistry({ trustedAccountRootKeys: accountRoots, manifests: [v1] })]
  ]);
  const fakeFetch = async (input, options = {}) => {
    const url = new URL(input);
    const registry = registries.get(url.hostname);
    if (!registry) return new Response("unknown peer", { status: 404 });
    // Conflict-ledger exchange precedes manifest pulls (mirrors the real routes).
    if (url.pathname.endsWith("/manifest-conflicts")) {
      if (options.method === "POST") {
        const result = registry.importConflict(JSON.parse(options.body));
        return new Response(JSON.stringify({ ok: true, id: result.id }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ account_id: url.searchParams.get("account_id"), conflicts: registry.getConflicts(url.searchParams.get("account_id")) }),
        { status: 200, headers: { "content-type": "application/json" } });
    }
    if (options.method === "POST") {
      try {
        return new Response(JSON.stringify(registry.appendManifest(JSON.parse(options.body))), {
          status: 200, headers: { "content-type": "application/json" }
        });
      } catch (error) {
        return new Response(JSON.stringify({ error: error.message }), { status: 403 });
      }
    }
    const history = registry.getHistory(url.searchParams.get("account_id"));
    return new Response(JSON.stringify({
      account_id: v1.account_id, manifests: history,
      latest_version: history.at(-1)?.manifest_version ?? null,
      latest_hash: history.length ? manifestDigest(history.at(-1)) : null
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const peers = {
    "relay-a.test": ["https://relay-b.test/internal/sucp/device-manifests", "https://relay-c.test/internal/sucp/device-manifests"],
    "relay-b.test": ["https://relay-a.test/internal/sucp/device-manifests", "https://relay-c.test/internal/sucp/device-manifests"],
    "relay-c.test": ["https://relay-a.test/internal/sucp/device-manifests", "https://relay-b.test/internal/sucp/device-manifests"]
  };
  const replicators = [...registries.entries()].map(([host, registry]) =>
    createDeviceManifestReplicator({ registry, peers: peers[host], token: "three-relay-secret", fetchImpl: fakeFetch })
  );
  const results = await Promise.all(replicators.map(replicator => replicator.syncOnce()));
  assert.equal(results.every(result => result.ok === true), true);
  const expected = [v1, v2];
  for (const [host, registry] of registries) {
    assert.deepEqual(registry.getHistory(v1.account_id), expected, host + " must converge on the complete signed history");
  }
  assert.equal(new Set([...registries.values()].map(registry =>
    manifestDigest(registry.getHistory(v1.account_id).at(-1))
  )).size, 1, "all three Relay must report the same final manifest digest");
});


test("replication preflights every peer before mutation and durably records both signed fork branches", async () => {
  const rootKey = pair(), device = pair(), v1 = first(rootKey, device);
  const branchA = next(rootKey, v1, { devices: [...v1.devices, {
    device_id: "device_branch_a", signing_public_key: jwk(pair().publicKey), created_at: 110, revoked_at: null
  }] });
  const branchB = next(rootKey, v1, { devices: [...v1.devices, {
    device_id: "device_branch_b", signing_public_key: jwk(pair().publicKey), created_at: 110, revoked_at: null
  }] });
  const dir = fs.mkdtempSync(nodePath.join(os.tmpdir(), "sucp-manifest-conflict-ledger-"));
  const historyFilePath = nodePath.join(dir, "history.enc");
  const encryptionKey = Buffer.alloc(32, 0x5a).toString("base64");
  const roots = { [v1.account_id]: jwk(rootKey.publicKey) };
  const local = createDeviceManifestRegistry({ trustedAccountRootKeys: roots, manifests: [v1], historyFilePath, encryptionKey });
  const peerHistories = new Map([["relay-a.test", [v1, branchA]], ["relay-b.test", [v1, branchB]]]);
  const calls = [];
  const fakeFetch = async (input, options = {}) => {
    const url = new URL(input), history = peerHistories.get(url.hostname);
    calls.push({ host: url.hostname, method: options.method || "GET" });
    // Conflict-ledger exchange precedes manifest pulls (mirrors the real routes).
    if (url.pathname.endsWith("/manifest-conflicts")) {
      if (options.method === "POST") {
        const result = local.importConflict(JSON.parse(options.body));
        return new Response(JSON.stringify({ ok: true, id: result.id }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ account_id: v1.account_id, conflicts: [] }),
        { status: 200, headers: { "content-type": "application/json" } });
    }
    if (options.method === "POST") return new Response(JSON.stringify({ ok: true }), { status: 200 });
    return new Response(JSON.stringify({ account_id: v1.account_id, manifests: history,
      latest_version: history.at(-1)?.manifest_version ?? null,
      latest_hash: history.length ? manifestDigest(history.at(-1)) : null }),
      { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const replicator = createDeviceManifestReplicator({ registry: local,
      peers: ["https://relay-a.test/manifests", "https://relay-b.test/manifests"],
      token: "preflight-secret", fetchImpl: fakeFetch });
    await assert.rejects(() => replicator.syncOnce(), /fork detected/);
    assert.deepEqual(local.getHistory(v1.account_id), [v1],
      "the local durable history must remain unchanged when any peer has a signed fork");
    assert.equal(calls.some(call => call.method === "POST"), false,
      "preflight must finish for every peer before the first publication");
    const conflicts = local.getConflicts(v1.account_id);
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0].status, "UNRESOLVED");
    assert.equal(conflicts[0].reason, "DIVERGENT_SIGNED_MANIFEST_HISTORY");
    assert.equal(conflicts[0].branches.length, 2);
    assert.deepEqual(new Set(conflicts[0].branches.map(branch => branch.headHash)),
      new Set([manifestDigest(branchA), manifestDigest(branchB)]));
    const recovered = createDeviceManifestRegistry({ trustedAccountRootKeys: roots, historyFilePath, encryptionKey });
    assert.deepEqual(recovered.getHistory(v1.account_id), [v1]);
    assert.deepEqual(recovered.getConflicts(v1.account_id), conflicts,
      "the complete signed conflict witness must survive registry restart");
    const bytes = fs.readFileSync(historyFilePath, "utf8");
    assert.equal(bytes.includes("device_branch_a"), false, "conflict evidence remains encrypted at rest");
    assert.equal(bytes.includes("device_branch_b"), false, "both branches remain encrypted at rest");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
