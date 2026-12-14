import fs from "node:fs";
import path from "node:path";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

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
  if (e.logical_message_id !== undefined && !EVENT_ID.test(e.logical_message_id)) return "invalid logical_message_id";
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
  filePath = null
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
  const logicalIds = new Map();
  const transportCoordinates = new Map();
  const bindings = new Map();
  const knownConversations = new Set();
  let totalEvents = 0;
  let totalCiphertextBytes = 0;
  let persistError = null;

  const itemBytes = item => Buffer.byteLength(item.envelope.ciphertext, "utf8");

  const logicalIdOf = envelope => envelope.logical_message_id || envelope.event_id;
  function canonicalEnvelope(value) {
    if (Array.isArray(value)) return value.map(canonicalEnvelope);
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalEnvelope(value[key])]));
    }
    return value;
  }
  function attemptRecord(envelope) {
    const logicalMessageId = logicalIdOf(envelope);
    // Bind every signed/transport field, not ciphertext alone. In particular,
    // a nonce mutation must not masquerade as a byte-identical retry.
    const fingerprint = createHash("sha256")
      .update(JSON.stringify(canonicalEnvelope(envelope)), "utf8")
      .digest("hex");
    const sessionAttempt = envelope.protocol === "sucp-session";
    const key = sessionAttempt
      ? ["session",envelope.session_id,envelope.epoch,envelope.direction,envelope.sequence].join(":")
      : ["legacy",envelope.event_id].join(":");
    return {
      key,
      logical_message_id: logicalMessageId,
      event_id: envelope.event_id,
      session_id: sessionAttempt ? envelope.session_id : null,
      epoch: sessionAttempt ? envelope.epoch : null,
      direction: sessionAttempt ? envelope.direction : null,
      sequence: sessionAttempt ? envelope.sequence : null,
      fingerprint
    };
  }
  function indexItem(item) {
    const envelope = item.envelope;
    const logicalMessageId = logicalIdOf(envelope);
    const previousLogical = logicalIds.get(logicalMessageId);
    const incomingAttempts = item.attempts || [attemptRecord(envelope)];
    const attempts = new Map();
    for (const attempt of [...(previousLogical?.attempts || []), ...incomingAttempts]) {
      const priorAttempt = attempts.get(attempt.key);
      if (priorAttempt && (
        priorAttempt.event_id !== attempt.event_id ||
        priorAttempt.logical_message_id !== attempt.logical_message_id ||
        priorAttempt.fingerprint !== attempt.fingerprint
      )) throw new Error("SUCP mailbox snapshot contains a transport-attempt identity conflict");
      attempts.set(attempt.key, attempt);
    }
    item.attempts = [...attempts.values()];
    const previousEvent = ids.get(envelope.event_id);
    if (previousEvent && (
      previousEvent.logical_message_id !== logicalMessageId ||
      previousEvent.ciphertext !== envelope.ciphertext ||
      previousEvent.session_id !== (envelope.session_id ?? null) ||
      previousEvent.epoch !== (envelope.epoch ?? null) ||
      previousEvent.direction !== (envelope.direction ?? null) ||
      previousEvent.sequence !== (envelope.sequence ?? null)
    )) throw new Error("SUCP mailbox snapshot reuses an event_id for a different envelope attempt");
    const indexed = {
      event_id: envelope.event_id,
      conversation_id: envelope.conversation_id,
      ciphertext: envelope.ciphertext,
      cursor: item.cursor,
      logical_message_id: logicalMessageId,
      protocol: envelope.protocol,
      version: envelope.version,
      sender_account: envelope.sender_account,
      sender_device: envelope.sender_device,
      scope: JSON.stringify(envelope.scope),
      event_type: envelope.event_type,
      content_type: envelope.content_type,
      created_at: envelope.created_at ?? null,
      session_id: envelope.session_id ?? null,
      epoch: envelope.epoch ?? null,
      direction: envelope.direction ?? null,
      sequence: envelope.sequence ?? null,
      attempts: item.attempts
    };
    ids.set(envelope.event_id, indexed);
    for (const attempt of item.attempts) {
      if (!attempt.session_id) continue;
      const owner = transportCoordinates.get(attempt.key);
      if (owner && (
        owner.logical_message_id !== attempt.logical_message_id ||
        owner.event_id !== attempt.event_id ||
        owner.fingerprint !== attempt.fingerprint
      )) throw new Error("SUCP mailbox snapshot reuses transport coordinates");
      transportCoordinates.set(attempt.key, attempt);
    }
    if (!previousLogical || item.cursor >= previousLogical.cursor) logicalIds.set(logicalMessageId, indexed);
  }
  function unindexItem(item) {
    const envelope = item.envelope;
    const logicalMessageId = logicalIdOf(envelope);
    const indexed = ids.get(envelope.event_id);
    if (indexed?.logical_message_id === logicalMessageId) ids.delete(envelope.event_id);
    if (logicalIds.get(logicalMessageId)?.event_id === envelope.event_id) logicalIds.delete(logicalMessageId);
    for (const attempt of item.attempts || [attemptRecord(envelope)]) {
      if (!attempt.session_id) continue;
      const owner = transportCoordinates.get(attempt.key);
      if (owner?.event_id === attempt.event_id && owner?.logical_message_id === attempt.logical_message_id) {
        transportCoordinates.delete(attempt.key);
      }
    }
  }
  function rebuildIndexes() {
    ids.clear();
    logicalIds.clear();
    transportCoordinates.clear();
    for (const list of conversations.values()) {
      for (const item of list) indexItem(item);
    }
  }
  function sameLogicalIdentity(prior, envelope) {
    return prior.logical_message_id === logicalIdOf(envelope)
      && prior.conversation_id === envelope.conversation_id
      && prior.protocol === envelope.protocol
      && prior.version === envelope.version
      && prior.sender_account === envelope.sender_account
      && prior.sender_device === envelope.sender_device
      && prior.scope === JSON.stringify(envelope.scope)
      && prior.event_type === envelope.event_type
      && prior.content_type === envelope.content_type
      && prior.created_at === (envelope.created_at ?? null);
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
      logicalIds: new Map(logicalIds),
      transportCoordinates: new Map(transportCoordinates),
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
      unindexItem(item);
      totalEvents -= 1;
      totalCiphertextBytes -= itemBytes(item);
      if (!list.length) {
        conversations.delete(conversationId);
        bindings.delete(conversationId);
        knownConversations.delete(conversationId);
      }
    }
    // Rebuild after retention because an older duplicate logical row may
    // outlive the latest row. The surviving cursor becomes the logical index.
    rebuildIndexes();
    try {
      persist();
      return true;
    } catch (error) {
      conversations.clear();
      for (const [id, list] of previous.conversations) conversations.set(id, list);
      ids.clear();
      for (const [id, value] of previous.ids) ids.set(id, value);
      logicalIds.clear();
      for (const [id, value] of previous.logicalIds) logicalIds.set(id, value);
      transportCoordinates.clear();
      for (const [id, value] of previous.transportCoordinates) transportCoordinates.set(id, value);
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
    const logicalMessageId = logicalIdOf(envelope);
    const attempt = attemptRecord(envelope);
    const priorByEvent = ids.get(envelope.event_id);
    if (priorByEvent && priorByEvent.logical_message_id !== logicalMessageId) {
      return { ok: false, error: "event_id collision" };
    }
    if (envelope.protocol === "sucp-session") {
      const coordinateOwner = transportCoordinates.get(attempt.key);
      if (coordinateOwner && (
        coordinateOwner.logical_message_id !== logicalMessageId ||
        coordinateOwner.event_id !== envelope.event_id ||
        coordinateOwner.fingerprint !== attempt.fingerprint
      )) return { ok: false, error: "transport coordinates collision" };
    }

    const prior = logicalIds.get(logicalMessageId);
    if (prior) {
      if (!sameLogicalIdentity(prior, envelope)) {
        return { ok: false, error: "logical_message_id collision" };
      }
      const knownAttempt = prior.attempts.find(item => item.key === attempt.key);
      if (knownAttempt) {
        if (knownAttempt.event_id === envelope.event_id && knownAttempt.fingerprint === attempt.fingerprint) {
          return { ok: true, duplicate: true, cursor: prior.cursor };
        }
        return { ok: false, error: "transport attempt collision" };
      }
      if (prior.attempts.some(item => item.event_id === envelope.event_id) || priorByEvent) {
        return { ok: false, error: "event_id collision" };
      }
      if (envelope.protocol !== "sucp-session") {
        return { ok: false, error: "logical_message_id collision" };
      }

      const conversationId = envelope.conversation_id;
      const list = conversations.get(conversationId) || [];
      const priorItems = list.filter(item => logicalIdOf(item.envelope) === logicalMessageId);
      if (!priorItems.length) return { ok: false, error: "mailbox logical identity index inconsistent" };
      const priorBytes = priorItems.reduce((sum, item) => sum + itemBytes(item), 0);
      const nextTotalEvents = totalEvents - priorItems.length + 1;
      const nextCiphertextBytes = totalCiphertextBytes - priorBytes + Buffer.byteLength(envelope.ciphertext, "utf8");
      if (nextTotalEvents > maxTotalEvents) return { ok: false, error: "mailbox event quota exceeded" };
      if (nextCiphertextBytes > maxTotalCiphertextBytes) return { ok: false, error: "mailbox ciphertext quota exceeded" };

      const maxCursor = list.reduce((max, item) => Math.max(max, item.cursor), 0);
      const item = {
        cursor: maxCursor + 1,
        envelope: structuredClone(envelope),
        accepted_at: Date.now(),
        attempts: [...prior.attempts, attempt]
      };
      const nextList = list.filter(existing => logicalIdOf(existing.envelope) !== logicalMessageId);
      nextList.push(item);
      for (const previousItem of priorItems) unindexItem(previousItem);
      conversations.set(conversationId, nextList);
      indexItem(item);
      try { persist(); }
      catch (e) {
        unindexItem(item);
        conversations.set(conversationId, list);
        for (const previousItem of priorItems) indexItem(previousItem);
        persistError = e.message;
        return { ok: false, error: "durable mailbox write failed" };
      }
      totalEvents = nextTotalEvents;
      totalCiphertextBytes = nextCiphertextBytes;
      return { ok: true, duplicate: false, replaced: true, cursor: item.cursor };
    }

    if (priorByEvent) return { ok: false, error: "event_id collision" };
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

    const item = {
      cursor: list.length ? list[list.length - 1].cursor + 1 : 1,
      envelope: structuredClone(envelope),
      accepted_at: Date.now(),
      attempts: [attempt]
    };
    if (evicted) {
      list.shift();
      unindexItem(evicted);
    }
    list.push(item);
    conversations.set(conversationId, list);
    indexItem(item);
    try { persist(); }
    catch (e) {
      list.pop();
      unindexItem(item);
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
      .map(x => ({ cursor: x.cursor, envelope: structuredClone(x.envelope), accepted_at: x.accepted_at }));
  }

  return { publish, sync, bindRoom, unbindRoom, getRoom, validateEnvelope, get persistError() { return persistError; } };
}
