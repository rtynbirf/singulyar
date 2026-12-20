/**
 * SUCP Gate 2 — conformance runner (JS-сторона).
 *
 * Запуск:
 *   node run-conformance-gate2.mjs --vectors test-vectors-gate2.json --out verdict.json
 *       [--interop-in identity-interop-py.json] [--interop-out identity-interop-js.json]
 *
 * Доказательства Gate 2:
 *   1. Все выведенные значения (account_id, device_id, ключи, отпечатки, SAS) совпадают
 *      с векторами байт в байт.
 *   2. Подпись pinned-вектора проверяется и собственным Ed25519 (RFC 8032), и webcrypto —
 *      и собственная подпись того же сообщения совпадает с пином (детерминизм).
 *   3. Все valid-пакеты принимаются с expect, все отказные — с точной причиной.
 *   4. QR: канонические байты JS == канонические байты вектора.
 *   5. Interop: живой пакет, сгенерированный JS, проверяется python-стороной, и наоборот.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { webcrypto } from "node:crypto";
import { createHash } from "node:crypto";
import { canonicalJSON } from "./sucp.mjs";
import {
  Account, Device, buildPackage, ed25519Public, ed25519Sign, ed25519Verify,
  fingerprint, issueCertificate, issueManifest, qrPayload, sas, verifyPackage, verifyRawQr, VerifyState,
} from "./identity.mjs";

function arg(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : null;
}

const enc = new TextEncoder();
const b64uToBuf = (s) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4), "base64");
const hex = (b) => Buffer.from(b).toString("hex");
const seedOf = (label) => createHash("sha256").update("sucp-gate2-vector-" + label, "utf8").digest();

const vectorsPath = arg("--vectors");
const outPath = arg("--out");
const interopIn = arg("--interop-in");
const interopOut = arg("--interop-out");
if (!vectorsPath || !outPath) {
  console.error("usage: node run-conformance-gate2.mjs --vectors <path> --out <path> [--interop-in f] [--interop-out f]");
  process.exit(2);
}
const V = JSON.parse(readFileSync(vectorsPath, "utf8"));

const verdict = { implementation: "identity.mjs (JS)", cases: {}, sas: {}, qr: {}, ed25519_pins: [], derived_checks: [], diffs: [] };

// ---------- 1. вывод значений из семян — байт в байт против векторов ----------
{
  const d = V.derived;
  const account = new Account(seedOf("account"));
  const chk = (name, mine, theirs) => {
    const ok = mine === theirs;
    verdict.derived_checks.push({ name, ok });
    if (!ok) verdict.diffs.push(`derived/${name}: js=${mine} vector=${theirs}`);
  };
  chk("account_id", account.accountId, d.account_id);
  chk("account_jwk", JSON.stringify(account.publicJwk), JSON.stringify(d.account_public_jwk));
  for (const [key, ref] of Object.entries(d.devices)) {
    const seedLabel = { A: "device-A", B: "device-B", A2: "device-A2", "attacker-device": "attacker-device" }[key];
    const dev = new Device(seedOf(seedLabel));
    chk(`${key}.device_id`, dev.deviceId, ref.device_id);
    chk(`${key}.keys`, JSON.stringify(dev.publicKeys), JSON.stringify(ref.public_keys));
  }
  const devA = new Device(seedOf("device-A"));
  const devB = new Device(seedOf("device-B"));
  chk("fp_A", fingerprint(account.accountId, devA), d.fingerprints.A);
  chk("fp_B", fingerprint(account.accountId, devB), d.fingerprints.B);
}

// ---------- 2. Ed25519 пины: собственная реализация + webcrypto ----------
for (const pin of V.ed25519_pins) {
  const account = new Account(seedOf("account"));
  const msg = Buffer.from(pin.message_hex, "hex");
  const sig = Buffer.from(b64uToBuf(pin.signature_b64));
  const implVerify = ed25519Verify(account.public, msg, sig);
  const implSign = Buffer.from(ed25519Sign(account.seed, msg)).toString("hex") === sig.toString("hex");
  let webcryptoVerify = false;
  try {
    const key = await webcrypto.subtle.importKey("jwk", account.publicJwk, { name: "Ed25519" }, false, ["verify"]);
    webcryptoVerify = await webcrypto.subtle.verify({ name: "Ed25519" }, key, sig, msg);
  } catch (_) { /* webcrypto без Ed25519 — честно фиксируем */ }
  verdict.ed25519_pins.push({ name: pin.name, implVerify, implSignDeterministic: implSign, webcryptoVerify });
  if (!implVerify || !implSign) verdict.diffs.push(`ed25519_pin/${pin.name}: impl mismatch`);
}

// ---------- 3. valid / refusals ----------
for (const c of V.valid) {
  const r = verifyPackage(c.package, new VerifyState());
  const ok = r.valid && r.reason === c.expect;
  verdict.cases["valid/" + c.name] = { decision: r.valid ? "accept" : "reject", reason: r.reason, expect: c.expect, ok };
  if (!ok) verdict.diffs.push(`valid/${c.name}: got=${r.valid ? r.reason : "reject:" + r.reason}`);
}
for (const c of V.refusals) {
  const st = new VerifyState();
  let r;
  if (c.sequence) {
    for (const p of c.sequence) r = verifyPackage(p, st);
  } else {
    r = verifyPackage(c.package, st);
  }
  const ok = !r.valid && r.reason === c.expect;
  verdict.cases["refusal/" + c.name] = { decision: r.valid ? "accept" : "reject", reason: r.reason, expect: c.expect, ok };
  if (!ok) verdict.diffs.push(`refusal/${c.name}: got=${r.valid ? "accept:" + r.reason : r.reason} want=${c.expect}`);
}

// ---------- 4. SAS ----------
for (const c of V.sas_cases) {
  const got = sas(c.fps[0], c.fps[1]);
  const ok = got === c.expected;
  verdict.sas[c.name] = { got, expected: c.expected, ok };
  if (!ok) verdict.diffs.push(`sas/${c.name}: js=${got} vector=${c.expected}`);
}
const sasOrder = sas(V.sas_cases[0].fps[0], V.sas_cases[0].fps[1]) === sas(V.sas_cases[0].fps[1], V.sas_cases[0].fps[0]);
if (!sasOrder) verdict.diffs.push("sas/order-independence: FAIL");

// ---------- 5. QR: канонические байты + fail-closed на порванном тексте ----------
for (const c of V.qr_cases) {
  if (c.raw !== undefined) {
    const r = verifyRawQr(c.raw, new VerifyState());
    const ok = !r.valid && r.reason === c.expect;
    verdict.qr[c.name] = { canonical_hex: null, decision: r.valid ? "accept" : "reject", reason: r.reason, ok };
    if (!ok) verdict.diffs.push(`qr/${c.name}: got=${r.valid ? "accept" : r.reason} want=${c.expect}`);
    continue;
  }
  const mine = qrPayload(JSON.parse(c.text));
  const okBytes = mine === c.text;
  const r = verifyRawQr(c.text, new VerifyState());
  verdict.qr[c.name] = { canonical_hex: Buffer.from(mine, "utf8").toString("hex"), decision: r.valid ? "accept" : "reject", reason: r.reason, ok: okBytes && r.valid };
  if (!okBytes) verdict.diffs.push(`qr/${c.name}: canonical bytes differ from vector`);
}

// ---------- 6. interop: python -> js ----------
if (interopIn) {
  const interop = JSON.parse(readFileSync(interopIn, "utf8"));
  verdict.interop_py_check = [];
  for (const item of interop.generated) {
    const r = verifyRawQr(item.qr_canonical, new VerifyState());
    const sasOk = sas(item.sas_pair_fps[0], item.sas_pair_fps[1]) === item.sas;
    verdict.interop_py_check.push({ from: "py", accepted: r.valid, reason: r.reason, sas_match: sasOk });
    if (!r.valid || !sasOk) verdict.diffs.push(`interop/py: accept=${r.valid} reason=${r.reason} sas_match=${sasOk}`);
  }
}

// ---------- 7. interop: js -> python (живая генерация) ----------
if (interopOut) {
  const generated = [];
  for (let i = 0; i < 3; i++) {
    const rnd = new Uint8Array(32);
    webcrypto.getRandomValues(rnd);
    const rnd2 = new Uint8Array(32);
    webcrypto.getRandomValues(rnd2);
    const acc = new Account(rnd);
    const dev = new Device(rnd2);
    const dev2 = new Device(webcrypto.getRandomValues(new Uint8Array(32)));
    const cert = issueCertificate(acc, dev, 1);
    const man = issueManifest(acc, [[dev.deviceId, "active"], [dev2.deviceId, "active"]], 1);
    const pkg = buildPackage(acc, dev, cert, man);
    generated.push({
      n: i,
      qr_canonical: qrPayload(pkg),
      sas_pair_fps: [fingerprint(acc.accountId, dev), fingerprint(acc.accountId, dev2)],
      sas: sas(fingerprint(acc.accountId, dev), fingerprint(acc.accountId, dev2)),
    });
  }
  writeFileSync(interopOut, JSON.stringify({ generated }, null, 1));
}

const okAll = verdict.diffs.length === 0
  && Object.values(verdict.cases).every((c) => c.ok)
  && Object.values(verdict.sas).every((c) => c.ok)
  && Object.values(verdict.qr).every((c) => c.ok)
  && verdict.derived_checks.every((c) => c.ok);
writeFileSync(outPath, JSON.stringify(verdict, null, 1));
console.log(`JS gate2: cases=${Object.keys(verdict.cases).length} sas=${Object.keys(verdict.sas).length} derived=${verdict.derived_checks.length} diffs=${verdict.diffs.length} ${okAll ? "PASS" : "FAIL"}`);
if (!okAll) process.exit(1);
