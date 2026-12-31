import fs from "node:fs";
import { createHash, createPublicKey, verify as verifySignature } from "node:crypto";
import path from "node:path";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const ID = /^[A-Za-z0-9_-]{16,128}$/;
const EVENT_ID = /^[A-Za-z0-9_-]{22,128}$/; // 128+ бит по envelope.schema.json
const DEVICE = /^[A-Za-z0-9_-]{8,128}$/;
const MAX_CIPHERTEXT = 256 * 1024;

export function validateEnvelope(e) {
  if (!e || typeof e !== "object" || Array.isArray(e)) return "envelope must be an object";
  const isLegacyEnvelope = e.protocol === "sucp" && e.version === 1;
  const isSessionEnvelope = e.protocol === "sucp-session" && e.version === 1;
  if (!isLegacyEnvelope && !isSessionEnvelope) return "unsupported protocol version";
  if (!ID.test(e.conversation_id || "")) return "invalid conversation_id";
  if (!EVENT_ID.test(e.event_id || "")) return "invalid event_id (must carry 128+ bits, length >= 22)";
  if (!ID.test(e.sender_account || "") || !DEVICE.test(e.sender_device || "")) return "invalid sender identity";
  if (!["device", "account", "group"].includes(e.scope?.kind)) return "invalid recipient scope";
  if (e.scope.kind === "device" && !DEVICE.test(e.scope.recipient_device || "")) return "invalid recipient device";
  if (e.scope.kind === "account" && !ID.test(e.scope.recipient_account || "")) return "invalid recipient account";
  if (e.scope.kind === "group" && (!ID.test(e.scope.group_id || "") || !Number.isSafeInteger(e.scope.epoch) || e.scope.epoch < 0)) return "invalid group scope";
  if (!["message", "attachment", "receipt", "key-package", "device-manifest", "call-control", "system"].includes(e.event_type)) return "invalid event_type";
  if (typeof e.content_type !== "string" || !e.content_type.length || e.content_type.length > 128) return "invalid content_type";
  if (isLegacyEnvelope) {
    if (!e.crypto || typeof e.crypto.suite !== "string" || e.crypto.suite.length > 128) return "invalid crypto suite";
    if (typeof e.crypto.nonce !== "string" || e.crypto.nonce.length < 8 || e.crypto.nonce.length > 256) return "invalid nonce";
  } else {
    if (typeof e.session_id !== "string" || !ID.test(e.session_id)) return "invalid session_id";
    if (!Number.isSafeInteger(e.epoch) || e.epoch < 0) return "invalid session epoch";
    if (!["a2b", "b2a"].includes(e.direction)) return "invalid session direction";
    if (!Number.isSafeInteger(e.sequence) || e.sequence < 0 || e.sequence > 0xffffffff) return "invalid session sequence";
    if (typeof e.nonce !== "string" || e.nonce.length < 8 || e.nonce.length > 256) return "invalid session nonce";
  }
  if (typeof e.ciphertext !== "string" || !e.ciphertext.length || e.ciphertext.length > MAX_CIPHERTEXT) return "invalid ciphertext";
  if (e.created_at !== undefined && (!Number.isSafeInteger(e.created_at) || e.created_at < 0)) return "invalid created_at";
  return null;
}

/**
 * Opaque ciphertext mailbox with optional atomic disk persistence.
 * Persistence is opt-in via filePath; the default remains memory-only for tests.
 * Global event/conversation/ciphertext quotas are enforced. Retention, encryption
 * at rest, multi-process coordination and operational backup/restore remain
 * deployment responsibilities.
 */
export function createSUCPStore({
  maxPerConversation = 500,
  maxConversations = 10_000,
  maxTotalEvents = 10_000,
  maxTotalCiphertextBytes = 512 * 1024 * 1024,
  retentionMs = 30 * 24 * 60 * 60 * 1000,
  encryptionKey = null,
  filePath = null,
  resolveTrustedDevice = null,
  // Logical identity binding (SUCP-IDENTITY-COMMITMENT-1 + Device Manifest)
  // becomes mandatory when the deployment requires trusted devices. Without
  // the flag the store still verifies identity proofs when they are present
  // and a resolver is wired, and consumes protocol identity vectors in
  // legacy mode — the protocol contract must stay runnable standalone.
  requireTrustedDevices = false
} = {}) {
  for (const [name, value] of Object.entries({ maxPerConversation, maxConversations, maxTotalEvents, maxTotalCiphertextBytes, retentionMs })) {
    if (!Number.isSafeInteger(value) || value < 1) throw new TypeError(`${name} must be a positive safe integer`);
  }
  const key = encryptionKey == null ? null : (Buffer.isBuffer(encryptionKey) ? Buffer.from(encryptionKey) : Buffer.from(encryptionKey, "base64"));
  if (key && key.length !== 32) throw new TypeError("SUCP_STORE_KEY must decode to exactly 32 bytes");
  const snapshotAad = Buffer.from("singulyar-sucp-mailbox-v2", "utf8");
  let needsEncryptionMigration = false;

  const conversations = new Map();
  const ids = new Map();
  const bindings = new Map();
  const knownConversations = new Set();
  let totalEvents = 0;
  let totalCiphertextBytes = 0;
  let persistError = null;

  const itemBytes = item => Buffer.byteLength(item.envelope.ciphertext, "utf8");

  function identityFingerprint(envelope) {
    const fields = ["protocol", "conversation_id", "logical_message_id", "event_id",
      "sender_account", "sender_device", "event_type", "content_commitment"];
    if (!fields.every(key => typeof envelope[key] === "string" && envelope[key].length > 0)) return null;
    // v2 envelopes carry a causal chain; legacy v1 identity vectors do not.
    // A v2 chain must be strictly increasing and unique, but its absence must
    // not blind the fingerprint — legacy rebinding under the same event ID
    // still has to collide.
    let causalParentIds = envelope.causal_parent_ids;
    if (Object.prototype.hasOwnProperty.call(envelope, "causal_parent_ids")) {
      if (!Array.isArray(causalParentIds)
          || causalParentIds.some((id, index) => typeof id !== "string" || !ID.test(id)
            || (index > 0 && causalParentIds[index - 1] >= id))
          || new Set(causalParentIds).size !== causalParentIds.length) return null;
    } else {
      causalParentIds = null;
    }
    const identity = { ...Object.fromEntries(fields.map(key => [key, envelope[key]])),
      causal_parent_ids: causalParentIds };
    const canonical = canonicalJson(identity);
    return createHash("sha256").update(canonical, "utf8").digest("hex");
  }

  function indexItem(item) {
    ids.set(item.envelope.event_id, {
      conversation_id: item.envelope.conversation_id,
      ciphertext_sha256: createHash("sha256").update(item.envelope.ciphertext, "utf8").digest("hex"),
      identity_fingerprint: identityFingerprint(item.envelope),
      cursor: item.cursor
    });
    // Retain immutable idempotency aliases for superseded transport attempts.
    // Otherwise an old ciphertext replay after reconnect could roll the mailbox
    // backwards and replace the newest session ciphertext.
    for (const attempt of item.superseded_attempts || []) {
      if (!attempt.event_id || !attempt.ciphertext_sha256) continue;
      ids.set(attempt.event_id, {
        conversation_id: item.envelope.conversation_id,
        ciphertext_sha256: attempt.ciphertext_sha256,
        identity_fingerprint: attempt.identity_fingerprint || null,
        cursor: item.cursor,
        superseded: true
      });
    }
  }
  function canonicalJson(value) {
    if (value === null || typeof value !== "object") return JSON.stringify(value);
    if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
    return "{" + Object.keys(value).sort().map(k => JSON.stringify(k) + ":" + canonicalJson(value[k])).join(",") + "}";
  }

  // Protocol v2 is the only format allowed to introduce a new logical event.
  // Legacy v1 signatures are accepted solely to replay an existing root event;
  // they cannot create unsigned causal edges or introduce new history entries.
  function verifyLogicalIdentity(envelope) {
    const legacyProof = !Object.prototype.hasOwnProperty.call(envelope, "causal_parent_ids");
    if (!legacyProof && (!Array.isArray(envelope.causal_parent_ids)
        || envelope.causal_parent_ids.some((id, index) => typeof id !== "string" || !ID.test(id)
          || (index > 0 && envelope.causal_parent_ids[index - 1] >= id))
        || new Set(envelope.causal_parent_ids).size !== envelope.causal_parent_ids.length)) {
      return { error: "invalid causal_parent_ids" };
    }
    const payload = legacyProof
      ? { protocol: "SUCP-IDENTITY-COMMITMENT-1", logical_message_id: envelope.logical_message_id, conversation_id: envelope.conversation_id, sender_account: envelope.sender_account, sender_device: envelope.sender_device, event_type: envelope.event_type, content_commitment: envelope.content_commitment }
      : { protocol: "SUCP-IDENTITY-COMMITMENT-2", logical_message_id: envelope.logical_message_id, conversation_id: envelope.conversation_id, sender_account: envelope.sender_account, sender_device: envelope.sender_device, event_type: envelope.event_type, content_commitment: envelope.content_commitment, causal_parent_ids: envelope.causal_parent_ids };
    const proof = envelope.identity_proof;
    if (typeof resolveTrustedDevice !== "function") return { error: "trusted Device Manifest resolver is required for logical identity" };
    if (!proof || proof.algorithm !== "Ed25519" || !proof.publicKey || typeof proof.signature !== "string") return { error: "missing Ed25519 identity commitment proof" };
    let trusted;
    try { trusted = resolveTrustedDevice(envelope.sender_account, envelope.sender_device); } catch { return { error: "trusted Device Manifest lookup failed" }; }
    if (!trusted || trusted.status !== "active" || !trusted.signingPublicKey) return { error: "sender device is not trusted or has been revoked" };
    if (canonicalJson(trusted.signingPublicKey) !== canonicalJson(proof.publicKey)) return { error: "identity proof key does not match trusted Device Manifest" };
    try {
      const key = createPublicKey({ key: proof.publicKey, format: "jwk" });
      if (!verifySignature(null, Buffer.from(canonicalJson(payload)), key, Buffer.from(proof.signature, "base64"))) return { error: "invalid identity commitment signature" };
    } catch { return { error: "invalid identity commitment signature" }; }
    return { payload, legacy: legacyProof, trusted_device_manifest_version: trusted.manifestVersion ?? null };
  }
  function logicalIdentity(envelope) {
    if (typeof envelope.logical_message_id !== "string" ||
        !/^[A-Za-z0-9_-]{16,128}$/.test(envelope.logical_message_id) ||
        typeof envelope.content_commitment !== "string" ||
        !/^sha256:[a-f0-9]{64}$/.test(envelope.content_commitment)) return null;
    return {
      logical_message_id: envelope.logical_message_id,
      conversation_id: envelope.conversation_id,
      sender_account: envelope.sender_account,
      sender_device: envelope.sender_device,
      event_type: envelope.event_type,
      content_commitment: envelope.content_commitment,
      causal_parent_ids: Array.isArray(envelope.causal_parent_ids) ? envelope.causal_parent_ids : []
    };
  }

  function findLogicalDuplicate(envelope) {
    const incoming = logicalIdentity(envelope);
    if (!incoming) return { error: "invalid logical identity commitment" };
    for (const [conversationId, items] of conversations) {
      for (const item of items) {
        if (item.envelope.logical_message_id !== incoming.logical_message_id) continue;
        const prior = logicalIdentity(item.envelope);
        if (!prior || JSON.stringify(prior) !== JSON.stringify(incoming)) {
          return { error: "logical_message_id identity conflict" };
        }
        return { duplicate: true, cursor: item.cursor, conversation_id: conversationId };
      }
    }
    return null;
  }


  function persist() {
    if (!filePath) return;
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true });
    const snapshot = JSON.stringify({ version: 1, conversations: [...conversations.entries()], bindings: [...bindings.entries()] });
    let data = snapshot;
    if (key) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, nonce);
      cipher.setAAD(snapshotAad);
      const ciphertext = Buffer.concat([cipher.update(snapshot, "utf8"), cipher.final()]);
      data = JSON.stringify({
        version: 2,
        algorithm: "aes-256-gcm",
        nonce: nonce.toString("base64"),
        tag: cipher.getAuthTag().toString("base64"),
        ciphertext: ciphertext.toString("base64")
      });
    }
    const tmp = filePath + ".tmp";
    const fd = fs.openSync(tmp, "w", 0o600);
    try { fs.writeFileSync(fd, data, "utf8"); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    fs.renameSync(tmp, filePath);
    // Persist the directory entry where supported; the file itself was fsynced above.
    try {
      const dirFd = fs.openSync(dir, "r");
      try { fs.fsyncSync(dirFd); } finally { fs.closeSync(dirFd); }
    } catch { /* Some platforms do not permit fsync on directory handles. */ }
    persistError = null;
  }
  let needsRetentionRewrite = false;
  if (filePath && fs.existsSync(filePath)) {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
    let saved = raw;
    if (raw.version === 2) {
      if (!key) throw new Error("SUCP_STORE_KEY is required to open the encrypted mailbox snapshot");
      if (raw.algorithm !== "aes-256-gcm" || typeof raw.nonce !== "string" || typeof raw.tag !== "string" || typeof raw.ciphertext !== "string") {
        throw new Error("Invalid encrypted SUCP mailbox snapshot");
      }
      try {
        const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(raw.nonce, "base64"));
        decipher.setAAD(snapshotAad);
        decipher.setAuthTag(Buffer.from(raw.tag, "base64"));
        const plaintext = Buffer.concat([decipher.update(Buffer.from(raw.ciphertext, "base64")), decipher.final()]);
        saved = JSON.parse(plaintext.toString("utf8"));
      } catch {
        throw new Error("Unable to authenticate/decrypt SUCP mailbox snapshot");
      }
    } else if (raw.version === 1 && key) {
      needsEncryptionMigration = true;
    }
    if (saved.version !== 1 || !Array.isArray(saved.conversations)) throw new Error("Unsupported SUCP mailbox snapshot");
    for (const [conversationId, roomId] of saved.bindings || []) {
      if (ID.test(conversationId) && /^[A-Z0-9_-]{6,32}$/.test(roomId)) {
        if (!knownConversations.has(conversationId) && knownConversations.size >= maxConversations) throw new Error("SUCP mailbox snapshot exceeds conversation quota");
        bindings.set(conversationId, roomId);
        knownConversations.add(conversationId);
      }
    }
    for (const [conversationId, items] of saved.conversations) {
      if (!ID.test(conversationId) || !Array.isArray(items)) continue;
      const now = Date.now();
      const valid = items.filter(x =>
        x && Number.isSafeInteger(x.cursor) && !validateEnvelope(x.envelope) &&
        !(Number.isSafeInteger(x.accepted_at) && now - x.accepted_at >= retentionMs)
      ).slice(-maxPerConversation);
      if (valid.length !== items.length) needsRetentionRewrite = true;
      if (!valid.length) continue;
      if (!knownConversations.has(conversationId) && knownConversations.size >= maxConversations) throw new Error("SUCP mailbox snapshot exceeds conversation quota");
      const copied = valid.map(x => structuredClone(x));
      for (const item of copied) {
        const bytes = itemBytes(item);
        if (totalEvents + 1 > maxTotalEvents) throw new Error("SUCP mailbox snapshot exceeds event quota");
        if (totalCiphertextBytes + bytes > maxTotalCiphertextBytes) throw new Error("SUCP mailbox snapshot exceeds ciphertext quota");
        totalEvents += 1;
        totalCiphertextBytes += bytes;
        indexItem(item);
      }
      conversations.set(conversationId, copied);
      knownConversations.add(conversationId);
    }
    // A binding without retained events is stale: it must not consume the
    // global conversation quota or survive a retention sweep/restart.
    for (const conversationId of [...bindings.keys()]) {
      if (!conversations.has(conversationId)) {
        bindings.delete(conversationId);
        knownConversations.delete(conversationId);
        needsRetentionRewrite = true;
      }
    }
  }

  function pruneExpired(now = Date.now()) {
    const expired = [];
    for (const [conversationId, list] of conversations) {
      for (const item of list) {
        if (Number.isSafeInteger(item.accepted_at) && now - item.accepted_at >= retentionMs) {
          expired.push({ conversationId, item });
        }
      }
    }
    if (!expired.length) return true;

    const previous = {
      conversations: new Map([...conversations].map(([id, list]) => [id, [...list]])),
      ids: new Map(ids),
      knownConversations: new Set(knownConversations),
      bindings: new Map(bindings),
      totalEvents,
      totalCiphertextBytes
    };
    for (const { conversationId, item } of expired) {
      const list = conversations.get(conversationId) || [];
      const index = list.findIndex(x => x.envelope.event_id === item.envelope.event_id);
      if (index < 0) continue;
      list.splice(index, 1);
      ids.delete(item.envelope.event_id);
      totalEvents -= 1;
      totalCiphertextBytes -= itemBytes(item);
      if (!list.length) {
        conversations.delete(conversationId);
        bindings.delete(conversationId);
        knownConversations.delete(conversationId);
      }
    }
    try {
      persist();
      return true;
    } catch (error) {
      conversations.clear();
      for (const [id, list] of previous.conversations) conversations.set(id, list);
      ids.clear();
      for (const [id, value] of previous.ids) ids.set(id, value);
      knownConversations.clear();
      for (const id of previous.knownConversations) knownConversations.add(id);
      bindings.clear();
      for (const [id, roomId] of previous.bindings) bindings.set(id, roomId);
      totalEvents = previous.totalEvents;
      totalCiphertextBytes = previous.totalCiphertextBytes;
      persistError = error.message;
      return false;
    }
  }

  pruneExpired();
  if (needsEncryptionMigration || needsRetentionRewrite) persist();

  function bindRoom(conversationId, roomId) {
    if (!ID.test(conversationId || "") || !/^[A-Z0-9_-]{6,32}$/.test(roomId || "")) return false;
    const prior = bindings.get(conversationId);
    if (prior && prior !== roomId) return false;
    if (!prior) {
      if (!knownConversations.has(conversationId) && knownConversations.size >= maxConversations) return false;
      bindings.set(conversationId, roomId);
      try {
        persist();
        knownConversations.add(conversationId);
      } catch (e) {
        bindings.delete(conversationId);
        persistError = e.message;
        return false;
      }
    }
    return true;
  }

  function unbindRoom(conversationId, roomId) {
    if (!ID.test(conversationId || "") || bindings.get(conversationId) !== roomId || conversations.has(conversationId)) return false;
    bindings.delete(conversationId);
    knownConversations.delete(conversationId);
    try {
      persist();
      return true;
    } catch (error) {
      bindings.set(conversationId, roomId);
      knownConversations.add(conversationId);
      persistError = error.message;
      return false;
    }
  }

  function getRoom(conversationId) { return bindings.get(conversationId) || null; }

  function publish(envelope) {
    if (!pruneExpired()) return { ok: false, error: "durable mailbox retention write failed" };
    const error = validateEnvelope(envelope);
    if (error) return { ok: false, error };
    // Re-check the current Device Manifest before every logical publish,
    // including exact event-id retries and superseded transport attempts.
    // Idempotency must never become a way for a revoked device to keep using
    // an already-open WebSocket session.
    const hasLogicalId = envelope.logical_message_id !== undefined;
    // Logical identity binding is mandatory for trusted-device deployments
    // (requireTrustedDevices or a wired resolver). Without either, the store
    // still consumes protocol identity vectors in legacy mode — the shared
    // protocol contract must stay runnable standalone.
    if (hasLogicalId && (requireTrustedDevices || typeof resolveTrustedDevice === "function")) {
      const verified = verifyLogicalIdentity(envelope);
      if (verified.error) return { ok: false, error: verified.error };
      const history = conversations.get(envelope.conversation_id) || [];
      if (verified.legacy) {
        // v1 proofs did not bind causal parents. Keep them readable/replayable
        // only for an already durable logical message; all new messages require v2.
        if (!history.some(item => item.envelope.logical_message_id === envelope.logical_message_id)) {
          return { ok: false, error: "legacy identity proof cannot introduce a new logical message" };
        }
      } else {
        const availableParents = new Set(history.map(item => item.envelope.logical_message_id).filter(Boolean));
        const missingParents = envelope.causal_parent_ids.filter(parentId => !availableParents.has(parentId));
        if (missingParents.length) return { ok: false, error: "causal parent not found in conversation history: " + missingParents.join(",") };
      }
    }
    const prior = ids.get(envelope.event_id);
    if (prior) {
      const incomingIdentity = identityFingerprint(envelope);
      const incomingCiphertextHash = createHash("sha256").update(envelope.ciphertext, "utf8").digest("hex");
      if (prior.conversation_id !== envelope.conversation_id || prior.ciphertext_sha256 !== incomingCiphertextHash
          || (prior.identity_fingerprint && incomingIdentity && prior.identity_fingerprint !== incomingIdentity)) {
        return { ok: false, error: "event_id collision" };
      }
      return { ok: true, duplicate: true, cursor: prior.cursor };
    }
    // Logical identity binding is mandatory for trusted-device deployments
    // (requireTrustedDevices or a wired resolver); protocol identity vectors
    // stay consumable in legacy mode.
    if (hasLogicalId && (requireTrustedDevices || typeof resolveTrustedDevice === "function")) {
      const verified = verifyLogicalIdentity(envelope);
      if (verified.error) return { ok: false, error: verified.error };
      const logical = findLogicalDuplicate(envelope);
      if (logical?.error) return { ok: false, error: logical.error };
      if (logical?.duplicate) {
        if (logical.conversation_id !== envelope.conversation_id) return { ok: false, error: "logical_message_id conversation conflict" };
        // A logical message may be re-encrypted for a fresh SUCP session.
        // Keep one current mailbox ciphertext while retaining a verifiable
        // fingerprint of every superseded transport attempt.
        const list = conversations.get(logical.conversation_id) || [];
        const index = list.findIndex(item => item.cursor === logical.cursor);
        if (index < 0) return { ok: false, error: "logical duplicate index is inconsistent" };
        const prior = list[index];
        const byteDelta = Buffer.byteLength(envelope.ciphertext, "utf8") - itemBytes(prior);
        if (totalCiphertextBytes + byteDelta > maxTotalCiphertextBytes) {
          return { ok: false, error: "mailbox ciphertext quota exceeded" };
        }
        const superseded = Array.isArray(prior.superseded_attempts) ? prior.superseded_attempts.slice() : [];
        superseded.push({
          event_id: prior.envelope.event_id,
          ciphertext_sha256: createHash("sha256").update(prior.envelope.ciphertext, "utf8").digest("hex"),
          identity_fingerprint: identityFingerprint(prior.envelope),
          session_id: prior.envelope.session_id ?? null,
          epoch: prior.envelope.epoch ?? null,
          sequence: prior.envelope.sequence ?? null
        });
        const replacement = { ...prior, envelope: structuredClone(envelope), superseded_attempts: superseded };
        list[index] = replacement;
        indexItem(replacement);
        try { persist(); }
        catch (e) {
          list[index] = prior;
          ids.delete(envelope.event_id);
          indexItem(prior);
          persistError = e.message;
          return { ok: false, error: "durable mailbox re-encryption update failed" };
        }
        totalCiphertextBytes += Buffer.byteLength(envelope.ciphertext, "utf8") - itemBytes(prior);
        return { ok: true, duplicate: true, logical_duplicate: true, reencrypted: true, cursor: logical.cursor };
      }
    }
    const conversationId = envelope.conversation_id;
    const isNewConversation = !knownConversations.has(conversationId);
    if (isNewConversation && knownConversations.size >= maxConversations) {
      return { ok: false, error: "mailbox conversation quota exceeded" };
    }
    const list = conversations.get(conversationId) || [];
    const evicted = list.length >= maxPerConversation ? list[0] : null;
    const nextTotalEvents = totalEvents + (evicted ? 0 : 1);
    const nextCiphertextBytes = totalCiphertextBytes - (evicted ? itemBytes(evicted) : 0) + Buffer.byteLength(envelope.ciphertext, "utf8");
    if (nextTotalEvents > maxTotalEvents) return { ok: false, error: "mailbox event quota exceeded" };
    if (nextCiphertextBytes > maxTotalCiphertextBytes) return { ok: false, error: "mailbox ciphertext quota exceeded" };

    const item = { cursor: list.length ? list[list.length - 1].cursor + 1 : 1, envelope: structuredClone(envelope), accepted_at: Date.now() };
    if (evicted) {
      list.shift();
      ids.delete(evicted.envelope.event_id);
    }
    list.push(item);
    conversations.set(conversationId, list);
    indexItem(item);
    try { persist(); }
    catch (e) {
      list.pop();
      ids.delete(envelope.event_id);
      if (evicted) {
        list.unshift(evicted);
        indexItem(evicted);
      }
      if (!list.length) conversations.delete(conversationId);
      persistError = e.message;
      return { ok: false, error: "durable mailbox write failed" };
    }
    totalEvents = nextTotalEvents;
    totalCiphertextBytes = nextCiphertextBytes;
    knownConversations.add(conversationId);
    return { ok: true, duplicate: false, cursor: item.cursor };
  }

  function sync(conversationId, after = 0, limit = 100) {
    if (!pruneExpired()) return [];
    if (!ID.test(conversationId || "")) return [];
    const safeAfter = Number.isSafeInteger(after) && after >= 0 ? after : 0;
    const safeLimit = Number.isSafeInteger(limit) ? Math.min(100, Math.max(1, limit)) : 100;
    return (conversations.get(conversationId) || [])
      .filter(x => x.cursor > safeAfter)
      .slice(0, safeLimit)
      .map(x => structuredClone(x));
  }

  return { publish, sync, bindRoom, unbindRoom, getRoom, validateEnvelope, get persistError() { return persistError; } };
}
