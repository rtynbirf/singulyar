import { createHash, createPublicKey, verify } from "node:crypto";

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
export function createDeviceManifestRegistry({ trustedAccountRootKeys = {}, manifests = [] } = {}) {
  const histories = new Map();
  for (const manifest of manifests) {
    const root = trustedAccountRootKeys[manifest?.account_id];
    if (!root) throw Error("missing pinned account root key");
    const checked = verifyAccountDeviceManifest(manifest, root);
    if (!checked.ok) throw Error(checked.error);
    const history = histories.get(manifest.account_id) || [];
    if (!history.length && manifest.manifest_version !== 1) throw Error("manifest history must begin at version 1");
    if (history.length) {
      const transitionError = validateTransition(history[history.length - 1], manifest);
      if (transitionError) throw Error(transitionError);
    }
    history.push(structuredClone(manifest));
    histories.set(manifest.account_id, history);
  }
  return Object.freeze({
    resolveTrustedDevice(account, device) {
      const history = histories.get(account);
      if (!history?.length) return null;
      const manifest = history[history.length - 1];
      const entry = manifest.devices.find(x => x.device_id === device);
      if (!entry) return null;
      if (entry.revoked_at != null) return { status: "revoked", manifestVersion: manifest.manifest_version };
      return { status: "active", signingPublicKey: entry.signing_public_key, manifestVersion: manifest.manifest_version, accountId: account, deviceId: device };
    },
    getHistory(account) { return (histories.get(account) || []).map(x => structuredClone(x)); }
  });
}
