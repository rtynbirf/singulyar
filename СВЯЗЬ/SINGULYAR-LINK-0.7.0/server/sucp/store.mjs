import crypto from "node:crypto";

const ID = /^[A-Za-z0-9_-]{16,128}$/;
const DEVICE = /^[A-Za-z0-9_-]{8,128}$/;
const MAX_CIPHERTEXT = 256 * 1024;

export function validateEnvelope(e) {
  if (!e || typeof e !== "object" || Array.isArray(e)) return "envelope must be an object";
  if (e.protocol !== "sucp" || e.version !== 1) return "unsupported protocol version";
  if (!ID.test(e.conversation_id || "") || !ID.test(e.event_id || "")) return "invalid conversation_id/event_id";
  if (!ID.test(e.sender_account || "") || !DEVICE.test(e.sender_device || "")) return "invalid sender identity";
  if (!["device", "account", "group"].includes(e.scope?.kind)) return "invalid recipient scope";
  if (e.scope.kind === "device" && !DEVICE.test(e.scope.recipient_device || "")) return "invalid recipient device";
  if (e.scope.kind === "account" && !ID.test(e.scope.recipient_account || "")) return "invalid recipient account";
  if (e.scope.kind === "group" && (!ID.test(e.scope.group_id || "") || !Number.isSafeInteger(e.scope.epoch) || e.scope.epoch < 0)) return "invalid group scope";
  if (!["message", "attachment", "receipt", "key-package", "device-manifest", "call-control", "system"].includes(e.event_type)) return "invalid event_type";
  if (typeof e.content_type !== "string" || !e.content_type.length || e.content_type.length > 128) return "invalid content_type";
  if (!e.crypto || typeof e.crypto.suite !== "string" || e.crypto.suite.length > 128) return "invalid crypto suite";
  if (typeof e.crypto.nonce !== "string" || e.crypto.nonce.length < 8 || e.crypto.nonce.length > 256) return "invalid nonce";
  if (typeof e.ciphertext !== "string" || !e.ciphertext.length || e.ciphertext.length > MAX_CIPHERTEXT) return "invalid ciphertext";
  if (e.created_at !== undefined && (!Number.isSafeInteger(e.created_at) || e.created_at < 0)) return "invalid created_at";
  return null;
}

/**
 * Prototype relay store: stores opaque envelopes only.
 * Production persistence, authenticated sender signatures and key directory
 * are intentionally separate gates and are NOT implied by this in-memory store.
 */
export function createSUCPStore({ maxPerConversation = 500 } = {}) {
  const conversations = new Map();
  const ids = new Map();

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
    ids.set(envelope.event_id, { conversation_id: envelope.conversation_id, ciphertext: envelope.ciphertext, cursor: item.cursor });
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

  return { publish, sync, validateEnvelope };
}
