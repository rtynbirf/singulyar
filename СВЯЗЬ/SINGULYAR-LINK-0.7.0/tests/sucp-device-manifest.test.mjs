import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { createDeviceManifestRegistry, verifyAccountDeviceManifest, canonicalJson, manifestDigest } from "../server/sucp/device-manifest.mjs";
const pair = () => generateKeyPairSync("ed25519");
const jwk = key => key.export({ format: "jwk" });
const signed = (payload, key) => ({ ...payload, signature: sign(null, Buffer.from(canonicalJson(payload)), key).toString("base64") });
const first = (root, device) => signed({
  schema: "sucp-account-device-manifest", version: 1, account_id: "account_0000000001",
  manifest_version: 1, previous_manifest_hash: null, issued_at: 100,
  devices: [{ device_id: "device_00000001", signing_public_key: jwk(device.publicKey), created_at: 90, revoked_at: null }]
}, root.privateKey);
const next = (root, prior, patch = {}) => {
  const payload = { ...prior, ...patch, manifest_version: prior.manifest_version + 1,
    previous_manifest_hash: manifestDigest(prior), issued_at: prior.issued_at + 10 };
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
  assert.throws(() => createDeviceManifestRegistry({ trustedAccountRootKeys: { [v1.account_id]: jwk(root.publicKey) }, manifests: [v1, v1] }), /version/);
});
test("rejects missing pinned roots and unknown account/device", () => {
  const root = pair(), device = pair(), v1 = first(root, device);
  assert.throws(() => createDeviceManifestRegistry({ manifests: [v1] }), /pinned account root key/);
  const registry = createDeviceManifestRegistry({ trustedAccountRootKeys: { [v1.account_id]: jwk(root.publicKey) }, manifests: [v1] });
  assert.equal(registry.resolveTrustedDevice("account_attacker_0001", "device_00000001"), null);
  assert.equal(registry.resolveTrustedDevice(v1.account_id, "device_unknown_01"), null);
});
