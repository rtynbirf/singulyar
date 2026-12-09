import fs from "node:fs";
import path from "node:path";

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
 * This is not a production queue until quotas, retention, authentication and
 * operational backup/restore are configured by the deployment.
 */
export function createSUCPStore({ maxPerConversation = 500, filePath = null } = {}) {
  const conversations = new Map();
  const ids = new Map();
  const bindings = new Map();
  let persistError = null;

  function indexItem(item) {
    ids.set(item.envelope.event_id, {
      conversation_id: item.envelope.conversation_id,
      ciphertext: item.envelope.ciphertext,
      cursor: item.cursor
    });
  }
  function persist() {
    if (!filePath) return;
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true });
    const data = JSON.stringify({ version: 1, conversations: [...conversations.entries()], bindings: [...bindings.entries()] });
    const tmp = filePath + ".tmp";
    const fd = fs.openSync(tmp, "w", 0o600);
    try { fs.writeFileSync(fd, data, "utf8"); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    fs.renameSync(tmp, filePath);
    persistError = null;
  }
  if (filePath && fs.existsSync(filePath)) {
    const saved = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (saved.version !== 1 || !Array.isArray(saved.conversations)) throw new Error("Unsupported SUCP mailbox snapshot");
    for (const [conversationId, roomId] of saved.bindings || []) { if (ID.test(conversationId) && /^[A-Z0-9_-]{6,32}$/.test(roomId)) bindings.set(conversationId, roomId); }
    for (const [conversationId, items] of saved.conversations) {
      if (!ID.test(conversationId) || !Array.isArray(items)) continue;
      const valid = items.filter(x => x && Number.isSafeInteger(x.cursor) && !validateEnvelope(x.envelope)).slice(-maxPerConversation);
      conversations.set(conversationId, valid.map(x => structuredClone(x)));
      for (const item of valid) indexItem(item);
    }
  }

  function bindRoom(conversationId, roomId) {
    if (!ID.test(conversationId || "") || !/^[A-Z0-9_-]{6,32}$/.test(roomId || "")) return false;
    const prior = bindings.get(conversationId);
    if (prior && prior !== roomId) return false;
    if (!prior) { bindings.set(conversationId, roomId); try { persist(); } catch (e) { bindings.delete(conversationId); persistError = e.message; return false; } }
    return true;
  }

  function getRoom(conversationId) { return bindings.get(conversationId) || null; }

  function publish(envelope) {
    const error = validateEnvelope(envelope);
    if (error) return { ok: false, error };
    const prior = ids.get(envelope.event_id);
    if (prior) {
      if (prior.conversation_id !== envelope.conversation_id || prior.ciphertext !== envelope.ciphertext) {
        return { ok: false, error: "event_id collision" };
      }
      return { ok: true, duplicate: true, cursor: prior.cursor };
    }
    const list = conversations.get(envelope.conversation_id) || [];
    const item = { cursor: list.length ? list[list.length - 1].cursor + 1 : 1, envelope: structuredClone(envelope), accepted_at: Date.now() };
    list.push(item);
    while (list.length > maxPerConversation) {
      const removed = list.shift();
      ids.delete(removed.envelope.event_id);
    }
    conversations.set(envelope.conversation_id, list);
    indexItem(item);
    try { persist(); }
    catch (e) {
      list.pop();
      ids.delete(envelope.event_id);
      if (!list.length) conversations.delete(envelope.conversation_id);
      persistError = e.message;
      return { ok: false, error: "durable mailbox write failed" };
    }
    return { ok: true, duplicate: false, cursor: item.cursor };
  }

  function sync(conversationId, after = 0, limit = 100) {
    if (!ID.test(conversationId || "")) return [];
    const safeAfter = Number.isSafeInteger(after) && after >= 0 ? after : 0;
    const safeLimit = Number.isSafeInteger(limit) ? Math.min(100, Math.max(1, limit)) : 100;
    return (conversations.get(conversationId) || [])
      .filter(x => x.cursor > safeAfter)
      .slice(0, safeLimit)
      .map(x => structuredClone(x));
  }

  return { publish, sync, bindRoom, getRoom, validateEnvelope, get persistError() { return persistError; } };
}
