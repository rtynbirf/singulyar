import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalJson, manifestDigest, verifyAccountDeviceManifest } from "../server/sucp/device-manifest.mjs";
import { createSUCPStore } from "../server/sucp/store.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = path.resolve(HERE, "..");
const SERVER = path.join(PACKAGE_ROOT, "server/index.mjs");
const accountId = "account_three_process_01";
const token = "three-process-replication-test-token";
const encryptionKey = Buffer.alloc(32, 0x37).toString("base64");
const keyPair = () => generateKeyPairSync("ed25519");
const jwk = key => key.export({ format: "jwk" });
const signed = (payload, key) => ({
  ...payload,
  signature: sign(null, Buffer.from(canonicalJson(payload)), key).toString("base64")
});
const makeV1 = (root, device) => signed({
  schema: "sucp-account-device-manifest",
  version: 1,
  account_id: accountId,
  manifest_version: 1,
  previous_manifest_hash: null,
  issued_at: 100,
  devices: [{
    device_id: "device_three_process_01",
    signing_public_key: jwk(device.publicKey),
    created_at: 90,
    revoked_at: null
  }]
}, root.privateKey);
const makeNext = (root, prior, patch = {}) => {
  const payload = {
    ...prior,
    manifest_version: prior.manifest_version + 1,
    previous_manifest_hash: manifestDigest(prior),
    issued_at: prior.issued_at + 10,
    ...patch
  };
  delete payload.signature;
  return signed(payload, root.privateKey);
};

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function createTcpGate(targetPort) {
  let enabled = false;
  const sockets = new Set();
  const server = net.createServer(client => {
    sockets.add(client);
    client.once("close", () => sockets.delete(client));
    if (!enabled) { client.destroy(); return; }
    const upstream = net.connect(targetPort, "127.0.0.1");
    sockets.add(upstream);
    upstream.once("close", () => sockets.delete(upstream));
    client.pipe(upstream);
    upstream.pipe(client);
    client.once("error", () => upstream.destroy());
    upstream.once("error", () => client.destroy());
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    port: server.address().port,
    setEnabled(value) { enabled = value; },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise(resolve => server.close(resolve));
    }
  };
}

function launchRelay({ id, port, directory, rootPublicKey, initialManifest, peers, extraEnv = {} }) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const env = {
    ...process.env,
    NODE_ENV: "production",
    HOST: "127.0.0.1",
    PORT: String(port),
    SUCP_STORE_PATH: path.join(directory, "mailbox.json"),
    SUCP_STORE_KEY: encryptionKey,
    SUCP_TRUSTED_ACCOUNT_ROOT_KEYS: JSON.stringify({ [accountId]: rootPublicKey }),
    SUCP_ACCOUNT_DEVICE_MANIFESTS: JSON.stringify([initialManifest]),
    SUCP_MANIFEST_REPLICATION_TOKEN: token,
    SUCP_MANIFEST_REPLICATION_PEERS: JSON.stringify(peers),
    SUCP_MANIFEST_REPLICATION_INTERVAL_MS: "150",
    ...extraEnv
  };
  const child = spawn(process.execPath, [SERVER], {
    cwd: PACKAGE_ROOT,
    env,
    stdio: ["ignore", "pipe", "pipe"]
  });
  let output = "";
  child.stdout.on("data", chunk => { output += chunk.toString(); });
  child.stderr.on("data", chunk => { output += chunk.toString(); });
  child.outputText = () => output;
  child.baseUrl = `http://127.0.0.1:${port}`;
  child.relayId = id;
  child.directory = directory;
  child.relayEnv = env;
  return child;
}

async function waitForHealth(child, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`${child.relayId} exited before health check: ${child.outputText()}`);
    }
    try {
      const response = await fetch(child.baseUrl + "/health");
      if (response.ok && (await response.json()).status === "ok") return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  throw new Error(`${child.relayId} did not become healthy: ${child.outputText()}`);
}


test("manifest persistence survives SIGKILL at all five atomic-write boundaries", {
  timeout: 90000
}, async t => {
  const root = keyPair(), device = keyPair(), v1 = makeV1(root, device);
  const v2 = makeNext(root, v1, { devices: [...v1.devices, {
    device_id: "device_after_crash", signing_public_key: jwk(keyPair().publicKey),
    created_at: 110, revoked_at: null
  }] });
  const rootPublicKey = jwk(root.publicKey);
  const stages = ["before-write", "during-write", "after-file-fsync", "before-rename", "after-rename"];
  for (const stage of stages) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "sucp-manifest-crash-" + stage + "-"));
    const port = await freePort();
    const armFile = path.join(directory, "ARM-CRASH");
    let child;
    try {
      child = launchRelay({
        id: "crash-" + stage, port, directory, rootPublicKey, initialManifest: v1, peers: [],
        extraEnv: { SUCP_MANIFEST_CRASH_AT: stage, SUCP_MANIFEST_CRASH_ARM_FILE: armFile }
      });
      await waitForHealth(child);
      fs.writeFileSync(armFile, "armed", { mode: 0o600 });
      const exitPromise = once(child, "exit");
      try { await publish(child, v2); } catch { /* SIGKILL closes the in-flight HTTP request */ }
      const [, signal] = await exitPromise;
      assert.equal(signal, "SIGKILL", stage + " must terminate the actual Relay process");
      const recovered = launchRelay({
        id: "recovered-" + stage, port, directory, rootPublicKey, initialManifest: v1, peers: []
      });
      child = recovered;
      await waitForHealth(recovered);
      const history = await getHistory(recovered);
      const committed = stage === "after-rename";
      assert.equal(history.length, committed ? 2 : 1, stage + " must recover the atomic old-or-new snapshot");
      assert.equal(manifestDigest(history.at(-1)), manifestDigest(committed ? v2 : v1),
        stage + " must never recover a torn or ambiguous manifest history");
    } finally {
      await stopRelay(child).catch(() => {});
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }
});

test("mailbox writer lock rejects a live second Relay and recovers after SIGKILL", {
  timeout: 30000
}, async () => {
  const root = keyPair(), device = keyPair(), v1 = makeV1(root, device);
  const rootPublicKey = jwk(root.publicKey);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "sucp-mailbox-lock-recovery-"));
  const firstPort = await freePort(), secondPort = await freePort(), recoveredPort = await freePort();
  const mailboxPath = path.join(directory, "mailbox.json");
  const conversationId = "conversation_lock_recovery_01";
  const roomId = "LOCKREC01";
  const seededEnvelope = {
    protocol: "sucp", version: 1,
    conversation_id: conversationId,
    event_id: "event_lock_recovery_00000001",
    sender_account: accountId,
    sender_device: "device_three_process_01",
    scope: { kind: "account", recipient_account: "account_recipient_0001" },
    event_type: "message", created_at: 1700000000000,
    content_type: "application/octet-stream",
    crypto: { suite: "test-aead-v1", nonce: "nonce-lock-recovery-01" },
    ciphertext: "OPAQUE_LOCK_RECOVERY_CIPHERTEXT"
  };
  const commitment = {
    protocol: "SUCP-IDENTITY-COMMITMENT-2",
    logical_message_id: "logical_lock_recovery_00000001",
    conversation_id: conversationId,
    sender_account: accountId,
    sender_device: "device_three_process_01",
    event_type: "message",
    content_commitment: "sha256:" + createHash("sha256").update(seededEnvelope.ciphertext).digest("hex"),
    causal_parent_ids: []
  };
  Object.assign(seededEnvelope, Object.fromEntries(
    Object.entries(commitment).filter(([key]) => key !== "protocol")
  ));
  seededEnvelope.identity_proof = {
    algorithm: "Ed25519",
    publicKey: jwk(device.publicKey),
    signature: sign(null, Buffer.from(canonicalJson(commitment)), device.privateKey).toString("base64")
  };
  const seed = createSUCPStore({ filePath: mailboxPath, encryptionKey,
    resolveTrustedDevice: (account, deviceId) => account === accountId && deviceId === "device_three_process_01"
      ? { status: "active", signingPublicKey: jwk(device.publicKey), manifestVersion: 1 } : null
  });
  assert.equal(seed.bindRoom(conversationId, roomId), true);
  assert.equal(seed.publish(seededEnvelope).ok, true, "seed one real SUCP event before starting Relay");
  const seededHistory = seed.sync(conversationId);
  const historyDigest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  const expectedHistoryDigest = historyDigest(seededHistory);
  let first, second, recovered;
  try {
    first = launchRelay({
      id: "lock-owner", port: firstPort, directory, rootPublicKey, initialManifest: v1, peers: []
    });
    await waitForHealth(first);

    second = launchRelay({
      id: "lock-contender", port: secondPort, directory, rootPublicKey, initialManifest: v1, peers: []
    });
    const [secondCode, secondSignal] = await once(second, "exit");
    assert.equal(secondSignal, null, "live-lock contender must exit normally");
    assert.notEqual(secondCode, 0, "live-lock contender must be rejected");
    assert.match(second.outputText(), /live or unverifiable writer lock/,
      "second Relay must fail closed while the first writer is alive");

    const firstExit = once(first, "exit");
    first.kill("SIGKILL");
    const [, firstSignal] = await firstExit;
    assert.equal(firstSignal, "SIGKILL", "lock owner must be killed, not gracefully closed");

    recovered = launchRelay({
      id: "lock-recovered", port: recoveredPort, directory, rootPublicKey, initialManifest: v1, peers: []
    });
    await waitForHealth(recovered);
    assert.deepEqual(await getHistory(recovered), [v1],
      "recovered Relay must open the same durable manifest history after stale-lock reclamation");

    const encryptedSnapshot = fs.readFileSync(mailboxPath, "utf8");
    assert.equal(encryptedSnapshot.includes(seededEnvelope.event_id), false,
      "SUCP mailbox snapshot must not expose Event ID in plaintext");
    const reopenedMailbox = createSUCPStore({ filePath: mailboxPath, encryptionKey });
    assert.equal(reopenedMailbox.getRoom(conversationId), roomId,
      "recovered mailbox must retain its durable conversation-to-room binding");
    const recoveredEvents = reopenedMailbox.sync(conversationId, 0, 100);
    assert.equal(recoveredEvents.length, 1, "SIGKILL recovery must retain exactly one SUCP event");
    assert.equal(recoveredEvents[0].envelope.event_id, seededEnvelope.event_id);
    assert.equal(recoveredEvents[0].envelope.ciphertext, seededEnvelope.ciphertext);
    assert.equal(recoveredEvents[0].cursor, seededHistory[0].cursor);
    assert.equal(historyDigest(recoveredEvents), expectedHistoryDigest,
      "canonical recovered SUCP history must have the same SHA-256 digest");
    const replay = reopenedMailbox.publish(seededEnvelope);
    assert.equal(replay.ok, true);
    assert.equal(replay.duplicate, true, "replay after process recovery must preserve Event ID idempotency");
    assert.equal(reopenedMailbox.sync(conversationId).length, 1,
      "replay after recovery must not append a second logical event");
  } finally {
    await stopRelay(first).catch(() => {});
    await stopRelay(second).catch(() => {});
    await stopRelay(recovered).catch(() => {});
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

async function getHistory(child) {
  const response = await fetch(child.baseUrl + "/internal/sucp/device-manifests?account_id=" + encodeURIComponent(accountId), {
    headers: { authorization: "Bearer " + token }
  });
  assert.equal(response.status, 200, `${child.relayId} history endpoint must be available`);
  const body = await response.json();
  assert.equal(body.account_id, accountId);
  assert.equal(body.latest_version, body.manifests.at(-1)?.manifest_version ?? null);
  assert.equal(body.latest_hash, body.manifests.length ? manifestDigest(body.manifests.at(-1)) : null);
  return body.manifests;
}

async function publish(child, manifest) {
  const response = await fetch(child.baseUrl + "/internal/sucp/device-manifests", {
    method: "POST",
    headers: {
      authorization: "Bearer " + token,
      "content-type": "application/json"
    },
    body: JSON.stringify(manifest)
  });
  const body = await response.json();
  assert.equal(response.status, 200, `${child.relayId} rejected signed manifest: ${JSON.stringify(body)}`);
  return body;
}

async function waitForHistories(children, expected, timeoutMs = 15000) {
  const expectedHash = manifestDigest(expected.at(-1));
  const deadline = Date.now() + timeoutMs;
  let last = [];
  while (Date.now() < deadline) {
    last = await Promise.all(children.map(async child => {
      try { return await getHistory(child); } catch { return null; }
    }));
    if (last.every(history => history && canonicalJson(history) === canonicalJson(expected))) return last;
    await new Promise(resolve => setTimeout(resolve, 75));
  }
  throw new Error("Relay histories did not converge to " + expectedHash + ": " + JSON.stringify(last));
}

async function stopRelay(child, signal = "SIGTERM") {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exitPromise = once(child, "exit");
  child.kill(signal);
  await exitPromise;
}

test("three independent Relay processes replicate signed full history and recover it from separate durable stores", {
  timeout: 90000
}, async t => {
  const root = keyPair();
  const device = keyPair();
  const v1 = makeV1(root, device);
  const rootPublicKey = jwk(root.publicKey);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "sucp-three-relay-processes-"));
  const ports = await Promise.all([freePort(), freePort(), freePort()]);
  assert.equal(new Set(ports).size, 3, "each Relay must bind a distinct TCP port");
  const peers = ports.map((port, index) => ports
    .filter((_, peerIndex) => peerIndex !== index)
    .map(peerPort => `http://127.0.0.1:${peerPort}/internal/sucp/device-manifests`));
  const children = [];
  const start = async index => {
    const child = launchRelay({
      id: ["relay-a", "relay-b", "relay-c"][index],
      port: ports[index],
      directory: path.join(directory, ["relay-a", "relay-b", "relay-c"][index]),
      rootPublicKey,
      initialManifest: v1,
      peers: peers[index]
    });
    children[index] = child;
    await waitForHealth(child);
    return child;
  };

  try {
    await Promise.all([start(0), start(1), start(2)]);
    const initial = await Promise.all(children.map(getHistory));
    for (const history of initial) assert.deepEqual(history, [v1]);

    const v2 = makeNext(root, v1, {
      devices: [...v1.devices, {
        device_id: "device_three_process_02",
        signing_public_key: jwk(keyPair().publicKey),
        created_at: 110,
        revoked_at: null
      }]
    });
    await publish(children[0], v2);
    await waitForHistories(children, [v1, v2]);

    const v3 = makeNext(root, v2, {
      devices: v2.devices.map(deviceEntry => deviceEntry.device_id === "device_three_process_01"
        ? { ...deviceEntry, revoked_at: 125 }
        : deviceEntry)
    });
    await publish(children[1], v3);
    const expected = [v1, v2, v3];
    await waitForHistories(children, expected);

    // Kill one actual Relay process, not an in-memory Registry, then recover its
    // encrypted history from that Relay's own persistent directory.
    const killed = children[2];
    const exitPromise = once(killed, "exit");
    killed.kill("SIGKILL");
    const [, signal] = await exitPromise;
    assert.equal(signal, "SIGKILL");
    const historyPath = path.join(killed.directory, "mailbox.json.device-manifests");
    assert.equal(fs.existsSync(historyPath), true, "Relay C must have its own durable manifest history");
    const encryptedBytes = fs.readFileSync(historyPath, "utf8");
    assert.equal(encryptedBytes.includes("device_three_process_01"), false, "manifest history must remain encrypted at rest");

    const recovered = launchRelay({
      id: "relay-c-restarted",
      port: ports[2],
      directory: killed.directory,
      rootPublicKey,
      initialManifest: v1,
      peers: peers[2]
    });
    children[2] = recovered;
    await waitForHealth(recovered);
    await waitForHistories(children, expected);

    const histories = await Promise.all(children.map(getHistory));
    assert.equal(new Set(histories.map(history => canonicalJson(history))).size, 1,
      "all three restarted/live Relay processes must expose byte-equivalent canonical full histories");
    assert.equal(new Set(histories.map(history => manifestDigest(history.at(-1)))).size, 1,
      "all Relay processes must agree on the final signed manifest digest");
    assert.equal(histories.every(history => history.length === 3), true,
      "each Relay must retain the complete three-version history");
  } finally {
    await Promise.all(children.map(child => stopRelay(child).catch(() => {})));
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

async function getConflicts(child) {
  const response = await fetch(child.baseUrl + "/internal/sucp/manifest-conflicts?account_id=" + encodeURIComponent(accountId), {
    headers: { authorization: "Bearer " + token }
  });
  assert.equal(response.status, 200, child.relayId + " conflict endpoint must be available");
  const body = await response.json();
  assert.equal(body.account_id, accountId);
  return body.conflicts;
}
function conflictBranch(source, manifests) {
  return {
    source,
    manifests,
    historyHash: "sha256:" + createHash("sha256").update(canonicalJson(manifests)).digest("hex"),
    headHash: manifestDigest(manifests.at(-1))
  };
}
test("three independent Relay processes durably exchange signed conflict evidence after a partition", {
  timeout: 90000
}, async t => {
  const root = keyPair(), device = keyPair(), v1 = makeV1(root, device);
  const rootPublicKey = jwk(root.publicKey);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "sucp-three-relay-conflict-"));
  const ports = await Promise.all([freePort(), freePort(), freePort()]);
  assert.equal(new Set(ports).size, 3);
  // One independently switchable TCP gate per directed Relay link. Closing all
  // gates creates a real transport partition while all three processes stay up.
  const gates = await Promise.all(ports.map((_, source) =>
    Promise.all(ports.map((target, destination) => source === destination
      ? Promise.resolve(null) : createTcpGate(target)))));
  const peers = gates.map(row => row.filter(Boolean)
    .map(gate => "http://127.0.0.1:" + gate.port + "/internal/sucp/device-manifests"));
  const children = [];
  const start = async index => {
    const child = launchRelay({
      id: ["relay-a", "relay-b", "relay-c"][index], port: ports[index],
      directory: path.join(directory, ["relay-a", "relay-b", "relay-c"][index]),
      rootPublicKey, initialManifest: v1, peers: peers[index]
    });
    children[index] = child;
    await waitForHealth(child);
    return child;
  };
  const waitForConflictEverywhere = async expectedId => {
    const deadline = Date.now() + 15000;
    let snapshot = [];
    while (Date.now() < deadline) {
      snapshot = await Promise.all(children.map(async child => {
        try { return await getConflicts(child); } catch { return null; }
      }));
      if (snapshot.every(items => items && items.some(item => item.id === expectedId))) return snapshot;
      await new Promise(resolve => setTimeout(resolve, 75));
    }
    throw new Error("conflict evidence did not reach all Relay processes: " + JSON.stringify(snapshot));
  };
  try {
    await Promise.all([start(0), start(1), start(2)]);
    await Promise.all(children.map(getHistory));
    const branchA = [v1, makeNext(root, v1, { devices: [...v1.devices, {
      device_id: "branch_a_device", signing_public_key: jwk(keyPair().publicKey), created_at: 110, revoked_at: null
    }] })];
    const branchB = [v1, makeNext(root, v1, { devices: [...v1.devices, {
      device_id: "branch_b_device", signing_public_key: jwk(keyPair().publicKey), created_at: 111, revoked_at: null
    }] })];
    assert.notEqual(manifestDigest(branchA[1]), manifestDigest(branchB[1]));
    // Each isolated Relay durably accepts its own independently signed branch.
    await publish(children[0], branchA[1]);
    await publish(children[1], branchB[1]);
    assert.deepEqual(await getHistory(children[0]), branchA);
    assert.deepEqual(await getHistory(children[1]), branchB);
    assert.deepEqual(await getHistory(children[2]), [v1]);

    // Restore the TCP links in place: no Relay restart and no peer-list rewrite.
    // The same three live processes now exchange the signed branch evidence.
    for (const row of gates) for (const gate of row) gate?.setEnabled(true);
    let ledgers = [];
    const conflictDeadline = Date.now() + 15000;
    while (Date.now() < conflictDeadline) {
      ledgers = await Promise.all(children.map(async child => {
        try { return await getConflicts(child); } catch { return null; }
      }));
      const firstId = ledgers[0]?.find(item => item.status === "UNRESOLVED")?.id;
      if (firstId && ledgers.every(items => items?.some(item => item.id === firstId))) break;
      await new Promise(resolve => setTimeout(resolve, 75));
    }
    const conflictId = ledgers[0]?.find(item => item.status === "UNRESOLVED")?.id;
    assert.ok(conflictId, "replication must create a durable conflict from divergent signed histories");
    for (const ledger of ledgers) {
      const record = ledger.find(item => item.id === conflictId);
      assert.equal(record.status, "UNRESOLVED");
      assert.equal(record.commonPrefixLength, 1);
      assert.deepEqual(record.branches.map(x => x.headHash).sort(), [manifestDigest(branchA[1]), manifestDigest(branchB[1])].sort());
    }
    for (const child of children) {
      const blocked = await fetch(child.baseUrl + "/internal/sucp/device-manifests", {
        method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body: JSON.stringify(makeNext(root, v1, { devices: [...v1.devices, {
          device_id: "blocked_update", signing_public_key: jwk(keyPair().publicKey), created_at: 120, revoked_at: null
        }] }))
      });
      assert.equal(blocked.status, 403, child.relayId + " must fail closed on unresolved conflict");
    }
    const killed = children[2];
    const exitPromise = once(killed, "exit");
    killed.kill("SIGKILL");
    const [, signal] = await exitPromise;
    assert.equal(signal, "SIGKILL");
    const durablePath = path.join(killed.directory, "mailbox.json.device-manifests");
    assert.equal(fs.existsSync(durablePath), true);
    assert.equal(fs.readFileSync(durablePath, "utf8").includes("DIVERGENT_SIGNED_MANIFEST_HISTORY"), false);
    const recovered = launchRelay({
      id: "relay-c-restarted", port: ports[2], directory: killed.directory,
      rootPublicKey, initialManifest: v1, peers: peers[2]
    });
    children[2] = recovered;
    await waitForHealth(recovered);
    const recoveredLedgers = await waitForConflictEverywhere(conflictId);
    assert.equal(new Set(recoveredLedgers.map(items => canonicalJson(items))).size, 1,
      "all three durable conflict ledgers must be byte-equivalent after restart");
    const recoveredHistories = await Promise.all(children.map(getHistory));
    assert.deepEqual(recoveredHistories[0], branchA, "Relay A must retain its own complete signed branch");
    assert.deepEqual(recoveredHistories[1], branchB, "Relay B must retain its own complete signed branch");
    assert.deepEqual(recoveredHistories[2], [v1], "Relay C must not invent a winning branch");
    const sharedEvidence = recoveredLedgers[0].find(item => item.id === conflictId);
    assert.deepEqual(sharedEvidence.branches.map(branch => branch.manifests).sort((a, b) =>
      manifestDigest(a.at(-1)).localeCompare(manifestDigest(b.at(-1)))),
      [branchA, branchB].sort((a, b) => manifestDigest(a.at(-1)).localeCompare(manifestDigest(b.at(-1)))),
      "every durable conflict ledger must retain both full signed histories, not only their head hashes");

    // Verify every persisted copy cryptographically after recovery. Equal JSON
    // and matching hashes alone do not prove that the branch signatures remain valid.
    for (const ledger of recoveredLedgers) {
      const recoveredEvidence = ledger.find(item => item.id === conflictId);
      for (const branch of recoveredEvidence.branches) {
        assert.equal(branch.historyHash,
          "sha256:" + createHash("sha256").update(canonicalJson(branch.manifests)).digest("hex"));
        assert.equal(branch.headHash, manifestDigest(branch.manifests.at(-1)));
        for (let index = 0; index < branch.manifests.length; index++) {
          const manifest = branch.manifests[index];
          assert.equal(verifyAccountDeviceManifest(manifest, rootPublicKey).ok, true,
            "recovered conflict branch manifest signature must verify on every Relay");
          if (index > 0) {
            assert.equal(manifest.previous_manifest_hash, manifestDigest(branch.manifests[index - 1]),
              "recovered signed branch must preserve its complete hash chain");
          }
        }
      }
    }

    // Restart A and B as well: each Relay must reconstruct its own complete
    // conflict ledger from disk, not merely receive it while another process lives.
    for (const index of [0, 1]) {
      const previous = children[index];
      const exitPromise = once(previous, "exit");
      previous.kill("SIGKILL");
      const [, restartSignal] = await exitPromise;
      assert.equal(restartSignal, "SIGKILL", previous.relayId + " must actually stop before restart");
      const restarted = launchRelay({
        id: "relay-" + ["a","b","c"][index] + "-restarted",
        port: ports[index],
        directory: previous.directory,
        rootPublicKey,
        initialManifest: v1,
        peers: peers[index]
      });
      children[index] = restarted;
      await waitForHealth(restarted);
    }

    // Let the scheduled replicators execute multiple post-restart cycles.
    const repeatedLedgers = await waitForConflictEverywhere(conflictId);
    await new Promise(resolve => setTimeout(resolve, 600));
    const afterRepeatedSync = await Promise.all(children.map(getConflicts));
    assert.equal(new Set(afterRepeatedSync.map(items => canonicalJson(items))).size, 1,
      "repeated sync cycles must preserve identical complete conflict ledgers");

    // Explicitly replay the already-known full evidence to every Relay.
    // The deterministic ID must be acknowledged as a duplicate, not appended
    // as a second logical conflict or rewritten into a different proof.
    const replayEvidence = afterRepeatedSync[0].find(item => item.id === conflictId);
    for (const child of children) {
      const response = await fetch(child.baseUrl + "/internal/sucp/manifest-conflicts", {
        method: "POST",
        headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body: JSON.stringify(replayEvidence)
      });
      assert.equal(response.status, 200, child.relayId + " must accept an exact conflict-evidence replay");
      const ack = await response.json();
      assert.equal(ack.ok, true);
      assert.equal(ack.id, conflictId);
      assert.equal(ack.duplicate, true, child.relayId + " must identify replayed evidence as duplicate");
    }
    const finalLedgers = await Promise.all(children.map(getConflicts));
    assert.equal(new Set(finalLedgers.map(items => canonicalJson(items))).size, 1,
      "duplicate evidence replay must not change any Relay's full Conflict Ledger");
    assert.equal(finalLedgers.every(items => items.length === 1 && items[0].id === conflictId), true,
      "each Relay must retain exactly one logical conflict record after duplicate replay");
    const finalHistories = await Promise.all(children.map(getHistory));
    assert.deepEqual(finalHistories[0], branchA);
    assert.deepEqual(finalHistories[1], branchB);
    assert.deepEqual(finalHistories[2], [v1]);
  } finally {
    await Promise.all(children.map(child => stopRelay(child).catch(() => {})));
    await Promise.all(gates.flat().filter(Boolean).map(gate => gate.close().catch(() => {})));
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
