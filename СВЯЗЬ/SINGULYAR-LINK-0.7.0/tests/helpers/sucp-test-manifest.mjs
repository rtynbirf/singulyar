import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { canonicalJson, manifestDigest } from "../../server/sucp/device-manifest.mjs";

export function createTestAccount() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    accountId: "acct_" + randomBytes(15).toString("base64url"),
    rootPrivateKey: privateKey,
    rootPublicKey: publicKey.export({ format: "jwk" }),
    token: randomBytes(32).toString("base64url")
  };
}

export function signTestManifest({ accountId, rootPrivateKey, manifestVersion = 1, issuedAt = Date.now(), previousManifest = null, devices }) {
  const unsigned = {
    schema: "sucp-account-device-manifest",
    version: 1,
    account_id: accountId,
    manifest_version: manifestVersion,
    issued_at: issuedAt,
    previous_manifest_hash: previousManifest ? manifestDigest(previousManifest) : null,
    devices
  };
  return {
    ...unsigned,
    signature: sign(null, Buffer.from(canonicalJson(unsigned), "utf8"), rootPrivateKey).toString("base64")
  };
}

export async function appendTestManifest({ baseUrl, token, manifest }) {
  const response = await fetch(baseUrl + "/internal/sucp/device-manifests", {
    method: "POST",
    headers: {
      authorization: "Bearer " + token,
      "content-type": "application/json"
    },
    body: JSON.stringify(manifest)
  });
  const result = await response.json();
  if (!response.ok) throw new Error("Device Manifest append failed (" + response.status + "): " + JSON.stringify(result));
  return result;
}
