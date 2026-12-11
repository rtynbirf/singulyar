/**
 * SUCP 0.1 — независимая JS-реализация wire-контракта (Gate 1).
 *
 * Контракт: envelope.schema.json + ARCHITECTURE.md §3C.
 * Строгая валидация (additionalProperties:false, fail-closed на неизвестные protocol/version/suite),
 * каноническая сериализация (JCS-совместимое подмножество RFC 8785), генераторы идентификаторов
 * (128+ бит), ack-монотонность, дедупликация event_id.
 *
 * Ноль зависимостей. Работает в Node (глобальный crypto) и в браузере (WebCrypto).
 * Длины строк — в UTF-16 кодовых единицах (ECMAScript .length).
 */

export const PROTOCOL = "sucp";
export const VERSION = 1;
export const EVENT_TYPES = new Set([
  "message", "attachment", "receipt", "key-package", "device-manifest", "call-control", "system",
]);
export const ACK_STAGES = ["queued", "relay_accepted", "device_delivered", "read"];
const ACK_RANK = Object.fromEntries(ACK_STAGES.map((s, i) => [s, i]));

export const MAX_CIPHERTEXT = 10 * 1024 * 1024;
const TOP_FIELDS = new Set([
  "protocol", "version", "conversation_id", "event_id", "sender_account", "sender_device",
  "scope", "event_type", "created_at", "expires_at", "content_type", "crypto", "ciphertext", "delivery",
]);
const CRYPTO_FIELDS = new Set(["suite", "nonce", "session_ref", "signature"]);
const SCOPE_FIELDS = new Set(["kind", "recipient_device", "recipient_account", "group_id", "epoch"]);
const DELIVERY_FIELDS = new Set(["client_sequence", "ack_stage"]);

const RE_ID = /^[A-Za-z0-9_-]+$/;

function str(v) {
  return typeof v === "string";
}

/** Целое по ECMAScript-семантике: 2.0 — целое, 2.5 — нет, boolean — нет. */
function intOrNone(v) {
  if (typeof v === "boolean") return null;
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return null;
    if (!Number.isInteger(v)) return null;
    if (Math.abs(v) >= 2 ** 53) return null;
    return v;
  }
  return null;
}

function reject(reason) {
  return { valid: false, reason };
}

function accept() {
  return { valid: true, reason: "OK" };
}

export function validateEnvelope(e) {
  if (e === null || typeof e !== "object" || Array.isArray(e)) return reject("REJECT_NOT_OBJECT");

  for (const k of Object.keys(e)) {
    if (!TOP_FIELDS.has(k)) return reject("REJECT_UNKNOWN_FIELD");
  }

  for (const k of ["protocol", "version", "conversation_id", "event_id", "sender_account",
    "sender_device", "scope", "event_type", "content_type", "crypto", "ciphertext"]) {
    if (!(k in e)) return reject("REJECT_MISSING_REQUIRED");
  }

  if (e.protocol !== PROTOCOL) return reject("REJECT_FAIL_CLOSED_PROTOCOL");
  const ver = intOrNone(e.version);
  if (ver !== VERSION) return reject("REJECT_FAIL_CLOSED_VERSION");

  const cid = e.conversation_id;
  if (!str(cid)) return reject("REJECT_TYPE");
  if (cid.length < 16 || cid.length > 128) return reject("REJECT_LIMIT");
  if (!RE_ID.test(cid)) return reject("REJECT_PATTERN");

  const eid = e.event_id;
  if (!str(eid)) return reject("REJECT_TYPE");
  if (eid.length < 22 || eid.length > 128) return reject("REJECT_LIMIT");
  if (!RE_ID.test(eid)) return reject("REJECT_PATTERN");

  const acc = e.sender_account;
  if (!str(acc)) return reject("REJECT_TYPE");
  if (acc.length < 16 || acc.length > 128) return reject("REJECT_LIMIT");
  const dev = e.sender_device;
  if (!str(dev)) return reject("REJECT_TYPE");
  if (dev.length < 8 || dev.length > 128) return reject("REJECT_LIMIT");

  const scope = e.scope;
  if (scope === null || typeof scope !== "object" || Array.isArray(scope)) return reject("REJECT_TYPE");
  const kind = scope.kind;
  // поля строго по варианту (additionalProperties:false в каждом oneOf-варианте схемы)
  const VARIANT_FIELDS = {
    device: ["kind", "recipient_device"],
    account: ["kind", "recipient_account"],
    group: ["kind", "group_id", "epoch"],
  };
  const allowed = VARIANT_FIELDS[kind];
  if (!allowed) return reject("REJECT_VALUE");
  for (const k of Object.keys(scope)) {
    if (!allowed.includes(k)) return reject("REJECT_UNKNOWN_FIELD");
  }
  if (kind === "device") {
    const rd = scope.recipient_device;
    if (!str(rd)) return reject("REJECT_VALUE");
    if (rd.length < 8 || rd.length > 128) return reject("REJECT_LIMIT");
  } else if (kind === "account") {
    const ra = scope.recipient_account;
    if (!str(ra)) return reject("REJECT_VALUE");
    if (ra.length < 16 || ra.length > 128) return reject("REJECT_LIMIT");
  } else if (kind === "group") {
    const gid = scope.group_id;
    if (!str(gid)) return reject("REJECT_VALUE");
    if (gid.length < 16 || gid.length > 128) return reject("REJECT_LIMIT");
    if (!("epoch" in scope) || scope.epoch === null) return reject("REJECT_VALUE");
    const epoch = intOrNone(scope.epoch);
    if (epoch === null) return reject("REJECT_TYPE");
    if (epoch < 0) return reject("REJECT_VALUE");
  } else {
    return reject("REJECT_VALUE");
  }

  const et = e.event_type;
  if (typeof et !== "string" || !EVENT_TYPES.has(et)) {
    return reject(typeof et === "string" ? "REJECT_VALUE" : "REJECT_TYPE");
  }

  for (const k of ["created_at", "expires_at"]) {
    if (k in e && e[k] !== null && e[k] !== undefined) {
      const n = intOrNone(e[k]);
      if (n === null) return reject("REJECT_TYPE");
      if (n < 0) return reject("REJECT_VALUE");
    }
  }

  const ct = e.content_type;
  if (!str(ct)) return reject("REJECT_TYPE");
  if (ct.length < 1 || ct.length > 128) return reject("REJECT_LIMIT");

  const crypto = e.crypto;
  if (crypto === null || typeof crypto !== "object" || Array.isArray(crypto)) return reject("REJECT_TYPE");
  for (const k of Object.keys(crypto)) {
    if (!CRYPTO_FIELDS.has(k)) return reject("REJECT_UNKNOWN_FIELD");
  }
  if (!("suite" in crypto)) return reject("REJECT_MISSING_REQUIRED");
  const suite = crypto.suite;
  if (!str(suite)) return reject("REJECT_TYPE");
  if (suite.length < 1 || suite.length > 128) return reject("REJECT_LIMIT");
  if (!("nonce" in crypto)) return reject("REJECT_MISSING_REQUIRED");
  const nonce = crypto.nonce;
  if (!str(nonce)) return reject("REJECT_TYPE");
  if (nonce.length < 8 || nonce.length > 256) return reject("REJECT_LIMIT");
  for (const k of ["session_ref", "signature"]) {
    if (k in crypto) {
      const v = crypto[k];
      const lim = k === "session_ref" ? 256 : 2048;
      if (!str(v)) return reject("REJECT_TYPE");
      if (v.length > lim) return reject("REJECT_LIMIT");
    }
  }

  const ci = e.ciphertext;
  if (!str(ci)) return reject("REJECT_TYPE");
  if (ci.length < 1 || ci.length > MAX_CIPHERTEXT) return reject("REJECT_LIMIT");

  if ("delivery" in e) {
    const delivery = e.delivery;
    if (delivery === null || typeof delivery !== "object" || Array.isArray(delivery)) return reject("REJECT_TYPE");
    for (const k of Object.keys(delivery)) {
      if (!DELIVERY_FIELDS.has(k)) return reject("REJECT_UNKNOWN_FIELD");
    }
    if ("client_sequence" in delivery) {
      const cs = intOrNone(delivery.client_sequence);
      if (cs === null) return reject("REJECT_TYPE");
      if (cs < 0) return reject("REJECT_VALUE");
    }
    if ("ack_stage" in delivery) {
      const st = delivery.ack_stage;
      if (typeof st === "string" && !ACK_STAGES.includes(st)) return reject("REJECT_VALUE");
      if (st !== null && st !== undefined && typeof st !== "string") return reject("REJECT_TYPE");
    }
  }

  return accept();
}

/** Валидация + fail-closed политика 0.1 (известные suites). policy = { suites: [...] } */
export function acceptEnvelope(e, policy) {
  const r = validateEnvelope(e);
  if (!r.valid) return r;
  if (!policy.suites.includes(e.crypto.suite)) return reject("REJECT_FAIL_CLOSED_SUITE");
  return accept();
}

const MAX_JSON_DEPTH = 64;

function exceedsJsonDepth(raw) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{" || ch === "[") {
      depth += 1;
      if (depth > MAX_JSON_DEPTH) return true;
    } else if (ch === "}" || ch === "]") {
      depth = Math.max(0, depth - 1);
    }
  }
  return false;
}

/** Разбор сырого текста с общим лимитом глубины и fail-closed ошибкой. */
export function validateRawJson(raw) {
  if (typeof raw !== "string" || exceedsJsonDepth(raw)) return reject("REJECT_MALFORMED_JSON");
  let obj;
  try {
    obj = JSON.parse(raw);
  } catch (_) {
    return reject("REJECT_MALFORMED_JSON");
  }
  return validateEnvelope(obj);
}

// ---------- Каноническая сериализация (JCS-совместимое подмножество, RFC 8785) ----------

const ESCAPES = { 0x08: "\\b", 0x09: "\\t", 0x0a: "\\n", 0x0c: "\\f", 0x0d: "\\r" };

function escapeString(s) {
  let out = '"';
  for (const ch of s) {
    const c = ch.codePointAt(0);
    if (ch === '"') out += '\\"';
    else if (ch === "\\") out += "\\\\";
    else if (ESCAPES[c]) out += ESCAPES[c];
    else if (c < 0x20) out += "\\u" + c.toString(16).padStart(4, "0");
    else if (c >= 0xd800 && c <= 0xdfff) out += "\\u" + c.toString(16).padStart(4, "0");
    else out += ch;
  }
  return out + '"';
}

export function canonicalJSON(value) {
  if (value === null) return "null";
  const t = typeof value;
  if (t === "boolean") return value ? "true" : "false";
  if (t === "number") {
    const n = intOrNone(value);
    if (n === null) throw new Error("non-integer numbers are outside profile 0.1");
    return String(n);
  }
  if (t === "string") return escapeString(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJSON).join(",") + "]";
  if (t === "object") {
    // JCS: сортировка ключей по UTF-16 кодовым единицам — дефолтный sort() в ECMAScript именно таков
    const keys = Object.keys(value).sort();
    return "{" + keys.map((k) => escapeString(k) + ":" + canonicalJSON(value[k])).join(",") + "}";
  }
  throw new Error("unsupported type");
}

export function canonicalEnvelopeBytes(e) {
  return new TextEncoder().encode(canonicalJSON(e));
}

// ---------- Генераторы идентификаторов (128+ бит, base64url без padding) ----------

function randomBytes(n) {
  const b = new Uint8Array(n);
  globalThis.crypto.getRandomValues(b);
  return b;
}

function b64url(bytes) {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function newEventId() {
  return b64url(randomBytes(16));
}

export function newConversationId() {
  return b64url(randomBytes(32));
}

export function newNonce(nbytes = 16) {
  return b64url(randomBytes(nbytes));
}

// ---------- Ack-семантика и дедупликация ----------

export function ackCanAdvance(prev, next) {
  if (typeof next !== "string" || !(next in ACK_RANK)) return false;
  if (prev === null || prev === undefined) return true;
  if (typeof prev !== "string" || !(prev in ACK_RANK)) return false;
  return ACK_RANK[next] >= ACK_RANK[prev];
}

export class DedupRegistry {
  constructor() {
    this._seen = new Map();
  }

  /** Возвращает { accepted, duplicate }. Коллизия id с другим содержимым — не accepted. */
  check(eventId, ciphertext) {
    const prior = this._seen.get(eventId);
    if (prior !== undefined) {
      if (prior !== ciphertext) return { accepted: false, duplicate: false };
      return { accepted: true, duplicate: true };
    }
    this._seen.set(eventId, ciphertext);
    return { accepted: true, duplicate: false };
  }
}
