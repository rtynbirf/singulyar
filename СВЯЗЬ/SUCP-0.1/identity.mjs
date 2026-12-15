// SUCP 0.1 Gate 2 — identity: независимая Node-реализация identity-контракта.
//
// Контракт (см. GATE-2.md): account/device ключи Ed25519, подписанный device
// manifest (schema "sucp-account-device-manifest" v1, совместим с живым LINK
// 0.7.0 server/sucp/device-manifest.mjs), SAS, QR-payload, accept-слой
// (replay / stale / fork / wrong signer / key substitution / revocation).
//
// Ed25519 — node:crypto (OpenSSL), канонический JSON — собственная реализация
// (JCS-совместимое подмножество RFC 8785). Ноль внешних зависимостей.

import {
  createHash, createPublicKey, createPrivateKey, sign as nodeSign, verify as nodeVerify,
  generateKeyPairSync, randomBytes,
} from "node:crypto";

export const MANIFEST_SCHEMA = "sucp-account-device-manifest";
export const MANIFEST_VERSION = 1;
export const SAS_DOMAIN = "sucp-sas-v1";

const DEVICE_ENTRY_FIELDS = new Set(["device_id", "created_at", "revoked_at", "signing_public_key"]);
const DEVICE_KEY_FIELDS = new Set(["kty", "crv", "x", "kid", "use"]);

// ---------------------------------------------------------------------------
// Каноническая сериализация (JCS-совместимое подмножество RFC 8785):
// ключи объектов сортируются по UTF-16 code units, массивы сохраняют порядок.
// ---------------------------------------------------------------------------

function esNumber(v) {
  if (Number.isInteger(v) && Math.abs(v) < 2 ** 53) return String(v);
  if (!Number.isFinite(v)) throw new Error("non-finite number is not allowed in canonical JSON");
  return JSON.stringify(v);
}

export function canonicalJson(v) {
  if (v === null) return "null";
  const t = typeof v;
  if (t === "boolean") return v ? "true" : "false";
  if (t === "number") return esNumber(v);
  if (t === "string") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(canonicalJson).join(",") + "]";
  if (t === "object") {
    const keys = Object.keys(v).sort((a, b) =>
      Buffer.from(a, "utf16le").compare(Buffer.from(b, "utf16le")));
    return "{" + keys.map(k => JSON.stringify(k) + ":" + canonicalJson(v[k])).join(",") + "}";
  }
  throw new Error("type is not allowed in canonical JSON: " + t);
}

export function sha256Hex(s) {
  return createHash("sha256").update(Buffer.from(s, "utf8")).digest("hex");
}

// ---------------------------------------------------------------------------
// Ed25519 (node:crypto / OpenSSL — эталон). Seed → PKCS8-DER (стандарт RFC 5958,
// algorithm id 1.3.101.112), публичный ключ выводит OpenSSL.
// ---------------------------------------------------------------------------

function b64uBytes(s) {
  return Buffer.from(s, "base64url");
}

function b64u(buf) {
  return Buffer.from(buf).toString("base64url");
}

const PKCS8_ED25519_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

function privateFromSeed(seed) {
  if (!(seed instanceof Buffer) || seed.length !== 32) throw new Error("Ed25519 seed must be 32 bytes");
  return createPrivateKey({ key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]), format: "der", type: "pkcs8" });
}

export function isEd25519PublicJwk(j) {
  if (!j || typeof j !== "object") return false;
  if (Object.keys(j).some(k => !DEVICE_KEY_FIELDS.has(k))) return false;
  return j.kty === "OKP" && j.crv === "Ed25519" && typeof j.x === "string" && b64uBytes(j.x).length === 32;
}

export function jwkPublicBytes(j) {
  return b64uBytes(j.x);
}

export function jwkFromSeed(seed, withPrivate = false) {
  const jwk = privateFromSeed(seed).export({ format: "jwk" });
  const out = { kty: jwk.kty, crv: jwk.crv, x: jwk.x };
  if (withPrivate) out.d = jwk.d;
  return out;
}

export function ed25519Sign(seed, msg) {
  return nodeSign(null, Buffer.from(msg), privateFromSeed(Buffer.from(seed)));
}

export function ed25519Verify(pubBytes, msg, signature) {
  if (!Buffer.isBuffer(pubBytes) || pubBytes.length !== 32) return false;
  if (!Buffer.isBuffer(signature) || signature.length !== 64) return false;
  try {
    const pk = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: b64u(pubBytes) }, format: "jwk" });
    return nodeVerify(null, Buffer.from(msg), pk, signature);
  } catch {
    return false;
  }
}

export function generateAccountKey() {
  const { privateKey } = generateKeyPairSync("ed25519");
  const jwk = privateKey.export({ format: "jwk" });
  return { seed: b64uBytes(jwk.d), public: { kty: "OKP", crv: "Ed25519", x: jwk.x } };
}

export function newSeed() {
  return randomBytes(32);
}

// ---------------------------------------------------------------------------
// Отпечатки
// ---------------------------------------------------------------------------

export function accountFingerprint(rootPubJwk) {
  if (!isEd25519PublicJwk(rootPubJwk)) throw new Error("root key must be a public Ed25519 JWK");
  const clean = { kty: rootPubJwk.kty, crv: rootPubJwk.crv, x: rootPubJwk.x };
  return "sha256:" + sha256Hex(canonicalJson(clean));
}

export function manifestDigest(manifest) {
  return "sha256:" + sha256Hex(canonicalJson(manifest));
}

// ---------------------------------------------------------------------------
// Device manifest: форма, подпись, верификация, цепочка
// ---------------------------------------------------------------------------

function intOrNull(v) {
  if (typeof v === "boolean") return null;
  if (typeof v === "bigint") return null;
  if (typeof v === "number" && Number.isSafeInteger(v)) return v;
  return null;
}

function bad(reason) {
  return { ok: false, error: reason };
}

export function verifyManifestShape(m) {
  if (!m || typeof m !== "object" || Array.isArray(m)) return bad("REJECT_NOT_OBJECT");
  const allowed = new Set(["schema", "version", "account_id", "manifest_version", "issued_at",
    "previous_manifest_hash", "devices", "signature"]);
  if (Object.keys(m).some(k => !allowed.has(k))) return bad("REJECT_UNKNOWN_FIELD");
  for (const k of ["schema", "account_id", "manifest_version", "issued_at", "previous_manifest_hash", "devices"]) {
    if (!(k in m)) return bad("REJECT_MISSING_REQUIRED");
  }
  if (m.schema !== MANIFEST_SCHEMA) return bad("REJECT_FAIL_CLOSED_SCHEMA");
  if (m.version !== MANIFEST_VERSION) return bad("REJECT_FAIL_CLOSED_VERSION");
  if (typeof m.account_id !== "string" || !m.account_id) return bad("REJECT_INVALID_ACCOUNT_ID");
  const mv = intOrNull(m.manifest_version);
  if (mv === null || mv < 1) return bad("REJECT_INVALID_MANIFEST_VERSION");
  const ia = intOrNull(m.issued_at);
  if (ia === null || ia < 0) return bad("REJECT_INVALID_ISSUED_AT");
  const pmh = m.previous_manifest_hash;
  if (mv === 1) {
    if (pmh !== null) return bad("REJECT_INVALID_CHAIN_POINTER");
  } else if (typeof pmh !== "string" || !pmh.startsWith("sha256:")) {
    return bad("REJECT_INVALID_CHAIN_POINTER");
  }
  if (!Array.isArray(m.devices)) return bad("REJECT_INVALID_DEVICES");
  const seen = new Set();
  for (const d of m.devices) {
    if (!d || typeof d !== "object" || Array.isArray(d)) return bad("REJECT_INVALID_DEVICE_ENTRY");
    if (Object.keys(d).length !== DEVICE_ENTRY_FIELDS.size ||
        Object.keys(d).some(k => !DEVICE_ENTRY_FIELDS.has(k))) return bad("REJECT_INVALID_DEVICE_ENTRY");
    if (typeof d.device_id !== "string" || !d.device_id) return bad("REJECT_INVALID_DEVICE_ENTRY");
    if (seen.has(d.device_id)) return bad("REJECT_DUPLICATE_DEVICE");
    seen.add(d.device_id);
    const ca = intOrNull(d.created_at);
    if (ca === null || ca < 0) return bad("REJECT_INVALID_DEVICE_ENTRY");
    if (d.revoked_at !== null && d.revoked_at !== undefined) {
      const ra = intOrNull(d.revoked_at);
      if (ra === null || ra < ca) return bad("REJECT_INVALID_REVOCATION");
    }
    if (!isEd25519PublicJwk(d.signing_public_key)) return bad("REJECT_INVALID_DEVICE_KEY");
  }
  return { ok: true };
}

export function verifyAccountDeviceManifest(m, rootPubJwk) {
  const shape = verifyManifestShape(m);
  if (!shape.ok) return shape;
  if (!isEd25519PublicJwk(rootPubJwk)) return bad("REJECT_INVALID_ROOT_KEY");
  if (typeof m.signature !== "string") return bad("REJECT_MISSING_SIGNATURE");
  const payload = { ...m };
  delete payload.signature;
  let ok = false;
  try {
    ok = ed25519Verify(jwkPublicBytes(rootPubJwk), Buffer.from(canonicalJson(payload), "utf8"), b64uBytes(m.signature));
  } catch {
    return bad("REJECT_BAD_SIGNATURE_ENCODING");
  }
  if (!ok) return bad("REJECT_INVALID_MANIFEST_SIGNATURE");
  return { ok: true };
}

export function signManifest(payload, rootSeed) {
  const probe = { ...payload, signature: "probe" };
  const shape = verifyManifestShape(probe);
  if (!shape.ok) throw new Error("payload violates manifest shape: " + shape.error);
  const real = { ...payload };
  delete real.signature;
  const sig = ed25519Sign(Buffer.from(rootSeed), Buffer.from(canonicalJson(real), "utf8"));
  return { ...real, signature: b64u(sig) };
}

export function validateTransition(previous, next) {
  if (next.manifest_version !== previous.manifest_version + 1) return bad("REJECT_VERSION_SKIP");
  if (next.issued_at <= previous.issued_at) return bad("REJECT_BACKDATED_MANIFEST");
  if (next.previous_manifest_hash !== manifestDigest(previous)) return bad("REJECT_CHAIN_MISMATCH");
  const prevById = new Map(previous.devices.map(d => [d.device_id, d]));
  for (const d of next.devices) {
    const prior = prevById.get(d.device_id);
    if (prior === undefined) continue;
    if (canonicalJson(prior.signing_public_key) !== canonicalJson(d.signing_public_key) ||
        prior.created_at !== d.created_at) return bad("REJECT_KEY_SUBSTITUTION");
    if (prior.revoked_at !== null && d.revoked_at !== prior.revoked_at) return bad("REJECT_REVOCATION_UNDONE");
    if (prior.revoked_at === null && d.revoked_at !== null && d.revoked_at < next.issued_at) {
      return bad("REJECT_BACKDATED_REVOCATION");
    }
  }
  const prevIds = new Set(previous.devices.map(d => d.device_id));
  const nextIds = new Set(next.devices.map(d => d.device_id));
  for (const id of prevIds) if (!nextIds.has(id)) return bad("REJECT_DEVICE_REMOVED");
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Accept-слой клиента: replay / stale / fork / revocation
// ---------------------------------------------------------------------------

export function acceptDeviceState(manifest, rootPubJwk, memory) {
  const checked = verifyAccountDeviceManifest(manifest, rootPubJwk);
  if (!checked.ok) return checked;
  const known = new Set((memory && memory.known_digests) || []);
  const digest = manifestDigest(manifest);
  if (known.has(digest)) return bad("REJECT_REPLAY");
  const head = memory && memory.head ? memory.head : null;
  if (head === null) {
    if (manifest.manifest_version !== 1) return bad("REJECT_STALE");
  } else {
    if (manifest.manifest_version < head.manifest_version) return bad("REJECT_STALE");
    if (manifest.manifest_version === head.manifest_version) return bad("REJECT_FORK");
    const chain = validateTransition(head, manifest);
    if (!chain.ok) return chain;
  }
  return { ok: true };
}

export function isDeviceRevoked(headManifest, deviceId) {
  const d = headManifest.devices.find(x => x.device_id === deviceId);
  return d ? d.revoked_at !== null : false;
}

export function validateHistory(accountId, manifests, rootPubJwk) {
  if (!Array.isArray(manifests) || manifests.length === 0) return bad("REJECT_EMPTY_HISTORY");
  for (let i = 0; i < manifests.length; i++) {
    const m = manifests[i];
    if (!m || typeof m !== "object" || m.account_id !== accountId) return bad("REJECT_ACCOUNT_MISMATCH");
    const checked = verifyAccountDeviceManifest(m, rootPubJwk);
    if (!checked.ok) return checked;
    if (i === 0) {
      if (m.manifest_version !== 1) return bad("REJECT_HISTORY_NOT_ROOTED");
    } else {
      const tr = validateTransition(manifests[i - 1], m);
      if (!tr.ok) return tr;
    }
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// SAS и QR
// ---------------------------------------------------------------------------

function pair(a, b) {
  return a <= b ? [a, b] : [b, a];
}

export function sasForAccounts(rootPubA, headDigestA, rootPubB, headDigestB) {
  const fpA = accountFingerprint(rootPubA);
  const fpB = accountFingerprint(rootPubB);
  const material = canonicalJson({
    v: SAS_DOMAIN,
    accounts: pair(fpA, fpB),
    manifests: pair(headDigestA, headDigestB),
  });
  const digest = createHash("sha256").update(Buffer.from(material, "utf8")).digest();
  const n = BigInt("0x" + digest.subarray(0, 8).toString("hex")) % 1000000000n;
  return String(n).padStart(9, "0");
}

export function qrPayload(accountId, manifestHash) {
  if (typeof accountId !== "string" || !accountId ||
      typeof manifestHash !== "string" || !manifestHash.startsWith("sha256:")) {
    throw new Error("qr_payload requires account_id and sha256 manifest hash");
  }
  return "sucp-identity-v1|" + accountId + "|" + manifestHash;
}

// ---------------------------------------------------------------------------
// Device entry generator
// ---------------------------------------------------------------------------

export function createDeviceEntry(deviceId, seed, createdAt) {
  return {
    device_id: deviceId,
    created_at: createdAt,
    revoked_at: null,
    signing_public_key: jwkFromSeed(Buffer.from(seed), false),
  };
}
