import { createHash, createPublicKey, verify, createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function canonicalJson(v) {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(canonicalJson).join(",") + "]";
  return "{" + Object.keys(v).sort().map(k => JSON.stringify(k) + ":" + canonicalJson(v[k])).join(",") + "}";
}
export function manifestDigest(m) {
  return "sha256:" + createHash("sha256").update(canonicalJson(m), "utf8").digest("hex");
}
function validSignature(payload, signature, key) {
  try {
    return key?.kty === "OKP" && key?.crv === "Ed25519" &&
      typeof signature === "string" &&
      verify(null, Buffer.from(canonicalJson(payload)), createPublicKey({ key, format: "jwk" }), Buffer.from(signature, "base64"));
  } catch { return false; }
}
export function verifyAccountDeviceManifest(m, root) {
  if (!m || m.schema !== "sucp-account-device-manifest" || m.version !== 1 ||
      typeof m.account_id !== "string" || !m.account_id ||
      !Number.isSafeInteger(m.manifest_version) || m.manifest_version < 1 ||
      !Number.isSafeInteger(m.issued_at) || m.issued_at < 0 ||
      !Array.isArray(m.devices) ||
      (m.manifest_version === 1 ? m.previous_manifest_hash !== null : typeof m.previous_manifest_hash !== "string")) {
    return { ok: false, error: "invalid manifest shape or chain pointer" };
  }
  const { signature, ...payload } = m;
  if (!validSignature(payload, signature, root)) return { ok: false, error: "invalid manifest signature" };
  const ids = new Set();
  for (const d of m.devices) {
    if (!d || typeof d.device_id !== "string" || !d.device_id || ids.has(d.device_id) ||
        !Number.isSafeInteger(d.created_at) || d.created_at < 0 ||
        (d.revoked_at != null && (!Number.isSafeInteger(d.revoked_at) || d.revoked_at < d.created_at))) {
      return { ok: false, error: "invalid device entry" };
    }
    ids.add(d.device_id);
    try {
      createPublicKey({ key: d.signing_public_key, format: "jwk" });
      if (d.signing_public_key.kty !== "OKP" || d.signing_public_key.crv !== "Ed25519") return { ok: false, error: "device key must be Ed25519" };
    } catch { return { ok: false, error: "invalid device public key" }; }
  }
  return { ok: true };
}
function validateTransition(previous, next) {
  if (next.manifest_version !== previous.manifest_version + 1) return "manifest version must increase by exactly one";
  if (next.issued_at <= previous.issued_at) return "manifest issued_at must increase";
  if (next.previous_manifest_hash !== manifestDigest(previous)) return "manifest history link mismatch";
  const old = new Map(previous.devices.map(d => [d.device_id, d]));
  for (const device of next.devices) {
    const prior = old.get(device.device_id);
    if (!prior) continue;
    if (canonicalJson(prior.signing_public_key) !== canonicalJson(device.signing_public_key) || prior.created_at !== device.created_at) {
      return "device identity/key is immutable";
    }
    if (prior.revoked_at != null && device.revoked_at !== prior.revoked_at) return "device revocation is irreversible";
    if (prior.revoked_at == null && device.revoked_at != null && device.revoked_at < next.issued_at) {
      return "revocation cannot be backdated before manifest issuance";
    }
    old.delete(device.device_id);
  }
  // Removing a device would erase its revocation and identity history.
  if (old.size) return "manifest update cannot remove historical devices";
  return null;
}
export function createDeviceManifestRegistry({
  trustedAccountRootKeys = {}, manifests = [], historyFilePath = null, encryptionKey = null,
  crashAt = null
} = {}) {
  const histories = new Map();
  const conflicts = new Map();
  const key = encryptionKey == null ? null : Buffer.from(encryptionKey, "base64");
  if (historyFilePath && (!key || key.length !== 32)) throw new TypeError("device manifest history requires a 32-byte encryption key");
  const aad = Buffer.from("singulyar-device-manifest-history-v1", "utf8");

  function validateAndApply(target, manifest) {
    const root = trustedAccountRootKeys[manifest?.account_id];
    if (!root) throw Error("missing pinned account root key");
    const checked = verifyAccountDeviceManifest(manifest, root);
    if (!checked.ok) throw Error(checked.error);
    const history = target.get(manifest.account_id) || [];
    if (!history.length && manifest.manifest_version !== 1) throw Error("manifest history must begin at version 1");
    if (history.length) {
      const transitionError = validateTransition(history[history.length - 1], manifest);
      if (transitionError) throw Error(transitionError);
    }
    history.push(structuredClone(manifest));
    target.set(manifest.account_id, history);
  }
  function persist(target) {
    if (!historyFilePath) return;
    const crashIfArmed = point => {
      const armFile = process.env.SUCP_MANIFEST_CRASH_ARM_FILE;
      if (crashAt === point && armFile && fs.existsSync(armFile)) {
        // Deliberate SIGKILL fault injection is armed only by an explicit test file.
        process.kill(process.pid, "SIGKILL");
      }
    };
    const directory = path.dirname(historyFilePath);
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const plaintext = JSON.stringify({ version: 2, histories: [...target.entries()], conflicts: [...conflicts.entries()] });
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(aad);
    const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const serialized = JSON.stringify({ version: 1, algorithm: "aes-256-gcm",
      nonce: nonce.toString("base64"), tag: cipher.getAuthTag().toString("base64"),
      ciphertext: ciphertext.toString("base64") });
    const tmp = historyFilePath + ".tmp";
    const fd = fs.openSync(tmp, "w", 0o600);
    try {
      crashIfArmed("before-write");
      const bytes = Buffer.from(serialized, "utf8");
      const split = Math.max(1, Math.floor(bytes.length / 2));
      fs.writeSync(fd, bytes, 0, split);
      crashIfArmed("during-write");
      fs.writeSync(fd, bytes, split, bytes.length - split);
      fs.fsyncSync(fd);
      crashIfArmed("after-file-fsync");
    } finally { fs.closeSync(fd); }
    crashIfArmed("before-rename");
    fs.renameSync(tmp, historyFilePath);
    crashIfArmed("after-rename");
    const dirFd = fs.openSync(directory, "r");
    try { fs.fsyncSync(dirFd); } finally { fs.closeSync(dirFd); }
  }
  if (historyFilePath && fs.existsSync(historyFilePath)) {
    const saved = JSON.parse(fs.readFileSync(historyFilePath, "utf8"));
    if (![1, 2].includes(saved.version) || saved.algorithm !== "aes-256-gcm") throw Error("unsupported device manifest history snapshot");
    let plaintext;
    try {
      const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(saved.nonce, "base64"));
      decipher.setAAD(aad);
      decipher.setAuthTag(Buffer.from(saved.tag, "base64"));
      plaintext = Buffer.concat([decipher.update(Buffer.from(saved.ciphertext, "base64")), decipher.final()]);
    } catch { throw Error("unable to authenticate/decrypt device manifest history"); }
    const decoded = JSON.parse(plaintext.toString("utf8"));
    if (![1, 2].includes(decoded.version) || !Array.isArray(decoded.histories)) throw Error("invalid device manifest history snapshot");
    if (decoded.version === 2 && Array.isArray(decoded.conflicts)) for (const [id, record] of decoded.conflicts) conflicts.set(id, record);
    for (const [account, history] of decoded.histories) {
      if (!Array.isArray(history)) throw Error("invalid account manifest history");
      for (const manifest of history) {
        if (manifest.account_id !== account) throw Error("manifest account/history mismatch");
        validateAndApply(histories, manifest);
      }
    }
  }
  for (const manifest of manifests) {
    const current = histories.get(manifest?.account_id) || [];
    if (current.some(saved => manifestDigest(saved) === manifestDigest(manifest))) continue;
    if (current.length && manifest.manifest_version <= current[current.length - 1].manifest_version) {
      throw Error("configured manifest conflicts with persisted history or attempts rollback");
    }
    const candidate = new Map([...histories].map(([account, history]) => [account, [...history]]));
    validateAndApply(candidate, manifest);
    persist(candidate);
    histories.clear();
    for (const [account, history] of candidate) histories.set(account, history);
  }
  function validateHistory(account, manifests) {
    const root = trustedAccountRootKeys[account];
    if (!root || !Array.isArray(manifests)) throw Error("missing trusted root or invalid history");
    const checked = [];
    for (const manifest of manifests) {
      if (manifest.account_id !== account) throw Error("manifest account/history mismatch");
      const signature = verifyAccountDeviceManifest(manifest, root);
      if (!signature.ok) throw Error(signature.error);
      if (checked.length) {
        const error = validateTransition(checked[checked.length - 1], manifest);
        if (error) throw Error(error);
      } else if (manifest.manifest_version !== 1) throw Error("manifest history must begin at version 1");
      checked.push(structuredClone(manifest));
    }
    return checked;
  }
  function assertNoUnresolvedConflict(account) {
    if ([...conflicts.values()].some(record => record.accountId === account && record.status === "UNRESOLVED")) {
      throw Error("device manifest account is frozen by an unresolved signed-history conflict: " + account);
    }
  }
  function recordConflict(record) {
    const normalized = { ...record, status: "UNRESOLVED" };
    const id = "sha256:" + createHash("sha256").update(canonicalJson(normalized)).digest("hex");
    if (conflicts.has(id)) return { id, duplicate: true };
    conflicts.set(id, structuredClone(normalized));
    try { persist(histories); } catch (error) { conflicts.delete(id); throw error; }
    return { id, duplicate: false };
  }
  return Object.freeze({
    validateHistory(account, manifests) { return validateHistory(account, manifests); },
    recordConflict(record) { return recordConflict(record); },
    importConflict(record) {
      if (!record || typeof record.accountId !== "string" || !Array.isArray(record.branches) || record.branches.length < 2) throw Error("invalid conflict evidence");
      const branches = record.branches.map(branch => {
        if (!branch || typeof branch.source !== "string" || !Array.isArray(branch.manifests)) throw Error("invalid conflict branch");
        const checked = validateHistory(record.accountId, branch.manifests);
        const historyHash = "sha256:" + createHash("sha256").update(canonicalJson(checked)).digest("hex");
        const headHash = checked.length ? manifestDigest(checked.at(-1)) : null;
        if (branch.historyHash !== historyHash || branch.headHash !== headHash) throw Error("conflict branch digest mismatch");
        return { source: branch.source, manifests: checked, historyHash, headHash };
      });
      if (new Set(branches.map(x => x.headHash)).size < 2) throw Error("conflict evidence must contain distinct signed histories");
      const common = Math.min(...branches.map(x => x.manifests.length));
      let prefix = 0;
      while (prefix < common && branches.every(x => manifestDigest(x.manifests[prefix]) === manifestDigest(branches[0].manifests[prefix]))) prefix++;
      if (prefix !== record.commonPrefixLength) throw Error("conflict common-prefix proof mismatch");
      return recordConflict({ accountId: record.accountId, reason: record.reason, commonPrefixLength: prefix, branches });
    },
    getConflicts(account) { return [...conflicts.entries()].filter(([, value]) => !account || value.accountId === account).map(([id, value]) => ({ id, ...structuredClone(value) })); },
    appendManifestBatch(account, manifests) {
      assertNoUnresolvedConflict(account);
      const checked = validateHistory(account, manifests);
      const current = histories.get(account) || [];
      for (let i = 0; i < Math.min(current.length, checked.length); i++) if (manifestDigest(current[i]) !== manifestDigest(checked[i])) throw Error("manifest history fork detected for " + account + " at version " + (i + 1));
      if (checked.length <= current.length) return { ok: true, applied: 0 };
      const candidate = new Map([...histories].map(([id, history]) => [id, [...history]]));
      candidate.set(account, [...current, ...checked.slice(current.length)]);
      persist(candidate); histories.clear(); for (const [id, history] of candidate) histories.set(id, history);
      return { ok: true, applied: checked.length - current.length };
    },
    appendManifest(manifest) {
      assertNoUnresolvedConflict(manifest?.account_id);
      const digest = manifestDigest(manifest);
      const current = histories.get(manifest?.account_id) || [];
      if (current.some(saved => manifestDigest(saved) === digest)) {
        return { ok: true, duplicate: true, accountId: manifest.account_id,
          manifestVersion: manifest.manifest_version, manifestHash: digest };
      }
      const candidate = new Map([...histories].map(([account, history]) => [account, [...history]]));
      validateAndApply(candidate, manifest);
      persist(candidate);
      histories.clear();
      for (const [account, history] of candidate) histories.set(account, history);
      return { ok: true, duplicate: false, accountId: manifest.account_id, manifestVersion: manifest.manifest_version,
        manifestHash: digest };
    },
    resolveTrustedDevice(account, device) {
      const history = histories.get(account);
      if (!history?.length) return null;
      const manifest = history[history.length - 1];
      const entry = manifest.devices.find(x => x.device_id === device);
      if (!entry) return null;
      if (entry.revoked_at != null) return { status: "revoked", manifestVersion: manifest.manifest_version };
      return { status: "active", signingPublicKey: entry.signing_public_key, manifestVersion: manifest.manifest_version, accountId: account, deviceId: device };
    },
    getHistory(account) { return (histories.get(account) || []).map(x => structuredClone(x)); },
    getAccountIds() { return [...new Set([...Object.keys(trustedAccountRootKeys), ...histories.keys()])].sort(); }
  });
}


// Reconcile signed manifest histories with configured peers. A peer may only
// extend an identical local prefix; divergent histories fail closed.
export function createDeviceManifestReplicator({ registry, peers = [], token, fetchImpl = fetch }) {
  if (!registry || !Array.isArray(peers) || typeof token !== "string" || !token) {
    throw new TypeError("manifest replicator requires registry, peers and shared token");
  }
  let running = false;
  async function readPeerHistory(peer, accountId, headers) {
    const response = await fetchImpl(peer.href.replace(/\/$/, "") + "?account_id=" + encodeURIComponent(accountId), { headers });
    if (!response.ok) throw new Error("manifest peer export failed: HTTP " + response.status);
    const remote = await response.json();
    if (remote.account_id !== accountId || !Array.isArray(remote.manifests) ||
        remote.latest_version !== (remote.manifests.length ? remote.manifests.at(-1).manifest_version : null) ||
        remote.latest_hash !== (remote.manifests.length ? manifestDigest(remote.manifests.at(-1)) : null)) {
      throw new Error("manifest peer returned inconsistent history metadata");
    }
    for (let n = 1; n < remote.manifests.length; n++) {
      if (remote.manifests[n].manifest_version !== remote.manifests[n - 1].manifest_version + 1 ||
          remote.manifests[n].previous_manifest_hash !== manifestDigest(remote.manifests[n - 1])) {
        throw new Error("manifest peer returned a discontinuous history for " + accountId);
      }
    }
    return remote;
  }
  async function syncOnce() {
    if (running) return { skipped: true, reason: "sync already running" };
    running = true;
    const results = [];
    try {
      const accountIds = registry.getAccountIds();
      // Exchange durable conflict evidence before enforcing the local freeze.
      for (const peerValue of peers) {
        const peer = new URL(peerValue), conflictUrl = peer.href.endsWith("/device-manifests") ? peer.href.slice(0, -"/device-manifests".length) + "/manifest-conflicts" : peer.href + "/manifest-conflicts";
        const headers = { authorization: "Bearer " + token };
        for (const account of accountIds) {
          const response = await fetchImpl(conflictUrl + "?account_id=" + encodeURIComponent(account), { headers });
          if (!response.ok) throw new Error("peer conflict export failed: HTTP " + response.status);
          const remote = await response.json();
          if (remote.account_id !== account || !Array.isArray(remote.conflicts)) throw new Error("peer returned invalid conflict ledger; account=" + account + " body=" + JSON.stringify(remote).slice(0, 200));
          for (const conflict of remote.conflicts) registry.importConflict(conflict);
          for (const conflict of registry.getConflicts(account)) {
            const posted = await fetchImpl(conflictUrl, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(conflict) });
            if (!posted.ok) throw new Error("peer conflict import failed: HTTP " + posted.status);
            const ack = await posted.json();
            if (ack.ok !== true || ack.id !== conflict.id) throw new Error("peer acknowledged different conflict evidence");
          }
        }
      }
      for (const account of accountIds) {
        if (registry.getConflicts(account).some(conflict => conflict.status === "UNRESOLVED")) {
          return { ok: false, blocked: true, reason: "unresolved durable conflict", accountId: account };
        }
      }
      const snapshots = [];
      // Read and authenticate every peer before mutating any history.
      for (const value of peers) {
        const peer = new URL(value);
        if (peer.protocol !== "https:" && peer.hostname !== "127.0.0.1" && peer.hostname !== "localhost" && peer.hostname !== "::1") throw Error("manifest replication peers must use HTTPS");
        const headers = { authorization: "Bearer " + token }, accounts = new Map();
        for (const account of accountIds) {
          const remote = await readPeerHistory(peer, account, headers);
          accounts.set(account, registry.validateHistory(account, remote.manifests));
        }
        snapshots.push({ peer, headers, accounts });
      }
      for (const account of accountIds) {
        const local = registry.getHistory(account);
        const candidates = [{ source: "local", manifests: local }, ...snapshots.map(x => ({ source: x.peer.origin, manifests: x.accounts.get(account) || [] }))];
        // Pairwise fork detection prevents peer iteration order from choosing a winner.
        for (let i = 0; i < candidates.length; i++) for (let j = i + 1; j < candidates.length; j++) {
          const a = candidates[i], b = candidates[j], common = Math.min(a.manifests.length, b.manifests.length);
          let fork = -1;
          for (let n = 0; n < common; n++) if (manifestDigest(a.manifests[n]) !== manifestDigest(b.manifests[n])) { fork = n; break; }
          if (fork >= 0) {
            const branches = [a, b].map(x => {
              const manifests = x.manifests.map(m => structuredClone(m));
              const headHash = manifests.length ? manifestDigest(manifests.at(-1)) : null;
              return {
                // Stable branch identity is derived from signed history, never from
                // the observer's local/peer role; every Relay must hash the same proof.
                source: "signed-history:" + (headHash || "empty"),
                manifests,
                historyHash: "sha256:" + createHash("sha256").update(canonicalJson(manifests)).digest("hex"),
                headHash
              };
            }).sort((left, right) => left.headHash.localeCompare(right.headHash));
            const saved = registry.recordConflict({ accountId: account, reason: "DIVERGENT_SIGNED_MANIFEST_HISTORY", commonPrefixLength: fork, branches });
            throw Error("manifest history fork detected for " + account + "; durable conflict " + saved.id);
          }
        }
        const longest = candidates.reduce((best, x) => x.manifests.length > best.length ? x.manifests : best, local);
        if (longest.length > local.length) {
          const applied = registry.appendManifestBatch(account, longest);
          results.push({ accountId: account, direction: "pulled", count: applied.applied });
        }
        const canonical = registry.getHistory(account);
        for (const peer of snapshots) {
          const previous = peer.accounts.get(account) || [];
          for (const manifest of canonical.slice(previous.length)) {
            const response = await fetchImpl(peer.peer.href.replace(/\/$/, ""), { method: "POST",
              headers: { ...peer.headers, "content-type": "application/json" }, body: JSON.stringify(manifest) });
            if (!response.ok) throw Error("manifest peer import failed: HTTP " + response.status);
            const ack = await response.json();
            if (ack.ok !== true || ack.accountId !== account || ack.manifestVersion !== manifest.manifest_version || ack.manifestHash !== manifestDigest(manifest)) throw Error("manifest peer acknowledged a different update");
          }
          const readback = await readPeerHistory(peer.peer, account, peer.headers);
          registry.validateHistory(account, readback.manifests);
          if (canonicalJson(readback.manifests) !== canonicalJson(registry.getHistory(account))) throw Error("manifest replication read-back mismatch for " + account + " at " + peer.peer.origin);
          results.push({ accountId: account, peer: peer.peer.origin, direction: "verified", versions: readback.manifests.length });
        }
      }
      return { ok: true, results };
    } finally { running = false; }
  }
  return Object.freeze({ syncOnce });
}
