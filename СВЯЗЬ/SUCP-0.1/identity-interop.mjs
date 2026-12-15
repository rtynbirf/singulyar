// Gate 2 — interop-хелпер: вызывается оркестратором run-identity-conformance.py.
// Режимы (argv[2] = mode, argv[3] = input JSON path, argv[4] = output JSON path):
//   verify-chain   {root_public, history, account_id}        → {ok, error}
//   verify-manifest {root_public, manifest}                  → {ok, error}
//   make-chain     {root_seed_hex, device_seeds_hex, times}  → {root_public, history}
//   sas            {root_a, digest_a, root_b, digest_b}      → {sas}
//   link-verify    {root_public, history, account_id}        → через LINK device-manifest.mjs
//                  + {manifest, manifest_digest_py}          → сверка manifestDigest

import { readFileSync, writeFileSync } from "node:fs";
import * as I from "./identity.mjs";

const [, , mode, inPath, outPath] = process.argv;
const input = JSON.parse(readFileSync(inPath, "utf8"));
let output;

switch (mode) {
  case "verify-chain": {
    const r = I.validateHistory(input.account_id, input.history, input.root_public);
    output = { ok: r.ok, error: r.ok ? null : r.error };
    break;
  }
  case "verify-manifest": {
    const r = I.verifyAccountDeviceManifest(input.manifest, input.root_public);
    output = { ok: r.ok, error: r.ok ? null : r.error };
    break;
  }
  case "make-chain": {
    const rootSeed = Buffer.from(input.root_seed_hex, "hex");
    const rootPublic = I.jwkFromSeed(rootSeed);
    const t0 = input.times[0];
    const v1 = I.signManifest({
      schema: I.MANIFEST_SCHEMA, version: 1, account_id: input.account_id,
      manifest_version: 1, issued_at: t0, previous_manifest_hash: null,
      devices: input.device_seeds_hex.map((s, i) =>
        I.createDeviceEntry("device-" + i, Buffer.from(s, "hex"), t0)),
    }, rootSeed);
    const t1 = input.times[1];
    const v2 = I.signManifest({
      schema: I.MANIFEST_SCHEMA, version: 1, account_id: input.account_id,
      manifest_version: 2, issued_at: t1,
      previous_manifest_hash: I.manifestDigest(v1),
      devices: input.device_seeds_hex.map((s, i) =>
        I.createDeviceEntry("device-" + i, Buffer.from(s, "hex"), t0))
        .concat([I.createDeviceEntry("device-added", Buffer.from(input.added_seed_hex, "hex"), t1)]),
    }, rootSeed);
    output = { root_public: rootPublic, history: [v1, v2],
      manifest_digests: [I.manifestDigest(v1), I.manifestDigest(v2)] };
    break;
  }
  case "sas": {
    output = { sas: I.sasForAccounts(input.root_a, input.digest_a, input.root_b, input.digest_b) };
    break;
  }
  case "link-verify": {
    const linkPath = input.link_module_path;
    const { verifyAccountDeviceManifest, manifestDigest, createDeviceManifestRegistry } = await import(linkPath);
    const sig = verifyAccountDeviceManifest(input.manifest, input.root_public);
    const digest = manifestDigest(input.manifest);
    const registry = createDeviceManifestRegistry({
      trustedAccountRootKeys: { [input.account_id]: input.root_public },
    });
    let applied = [];
    let replayResult = null;
    let staleKnownResult = null;
    let staleUnknownError = null;
    for (const m of input.history) {
      try { applied.push(registry.appendManifest(m)); } catch (e) { applied.push({ threw: String(e.message) }); }
    }
    try { replayResult = registry.appendManifest(input.history[input.history.length - 1]); }
    catch (e) { replayResult = { threw: String(e.message) }; }
    // точный повтор старого манифеста = idempotent duplicate (как replay в accept-слое)
    try { staleKnownResult = registry.appendManifest(input.history[0]); }
    catch (e) { staleKnownResult = { threw: String(e.message) }; }
    // свежий дайджест со старой версией — настоящий stale: обязан быть отказом
    if (input.stale_unknown_manifest) {
      try { registry.appendManifest(input.stale_unknown_manifest); }
      catch (e) { staleUnknownError = String(e.message); }
    }
    output = { link_signature_ok: sig.ok, link_signature_error: sig.ok ? null : sig.error,
      link_digest: digest, manifest_digest_py: input.manifest_digest_py,
      digest_equal: digest === input.manifest_digest_py, applied, replayResult,
      staleKnownResult, staleUnknownError };
    break;
  }
  default:
    throw new Error("unknown mode: " + mode);
}

writeFileSync(outPath, JSON.stringify(output));
console.log("interop mode=" + mode + " done");
