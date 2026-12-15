// Gate 2 — прогон identity-vectors.json на Node-реализации (identity.mjs).
// Выводит JSON-вердикт: { ok, cases: {id: {decision, reason}}, rfc, sas }.
//
// Запуск: node run-identity-conformance.mjs <вывод-вердикта.json>

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as I from "./identity.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const V = JSON.parse(readFileSync(here + "identity-vectors.json", "utf8"));

const cases = {};
let failures = 0;

function record(id, ok, expectedDecision, gotDecision, expectedReason, gotReason) {
  const pass = ok && expectedDecision === gotDecision && (expectedDecision === "accept" || expectedReason === gotReason);
  if (!pass) failures++;
  cases[id] = { decision: gotDecision, reason: gotReason, expected_decision: expectedDecision,
    expected_reason: expectedReason || null, pass };
}

// 1. RFC 8032 §7.1
let rfcOk = true;
for (const t of V.ed25519_rfc8032) {
  const seedBuf = Buffer.from(t.seed, "hex");
  const pubHex = Buffer.from(I.jwkFromSeed(seedBuf).x, "base64url").toString("hex");
  const sigHex = I.ed25519Sign(seedBuf, Buffer.from(t.message, "hex")).toString("hex");
  const verOk = I.ed25519Verify(Buffer.from(t.public, "hex"), Buffer.from(t.message, "hex"), Buffer.from(t.signature, "hex"));
  const ok = pubHex === t.public && sigHex === t.signature && verOk;
  if (!ok) rfcOk = false;
  cases[t.id] = { pass: ok, pub_ok: pubHex === t.public, sig_ok: sigHex === t.signature, verify_ok: verOk };
}

// 2. Канонический JSON
for (const c of V.canonical_cases) {
  let canon = null, err = null;
  try { canon = I.canonicalJson(c.input); } catch (e) { err = String(e.message); }
  const pass = canon === c.canonical_utf8 &&
    (canon === null ? false : I.sha256Hex(canon) === c.sha256);
  if (!pass) failures++;
  cases[c.id] = { pass, canonical_equal: canon === c.canonical_utf8,
    sha_equal: canon ? I.sha256Hex(canon) === c.sha256 : false, error: err };
}

// 3. Манифест-кейсы (форма + подпись)
for (const c of V.manifest_cases) {
  const r = I.verifyAccountDeviceManifest(c.manifest, c.root_public);
  record(c.id, true, c.decision, r.ok ? "accept" : "reject", c.reason, r.ok ? "OK" : r.error);
}

// 4. Цепочки
for (const c of V.chain_cases) {
  const r = I.validateHistory("acct-alpha", c.history, c.root_public);
  let revoked = null;
  if (r.ok) {
    const head = c.history[c.history.length - 1];
    if (c.revoked_device) revoked = I.isDeviceRevoked(head, c.revoked_device);
  }
  const pass = (c.decision === "accept") === r.ok &&
    (c.decision === "accept" ? (c.revoked_device ? revoked === true : true) : c.reason === r.error);
  if (!pass) failures++;
  cases[c.id] = { decision: r.ok ? "accept" : "reject", reason: r.ok ? "OK" : r.error,
    expected_decision: c.decision, expected_reason: c.reason || null, pass,
    revoked_confirmed: c.decision === "accept" && c.revoked_device ? revoked : undefined };
}

// 5. Accept-слой (replay/stale/fork/wrong signer)
for (const c of V.accept_cases) {
  const r = I.acceptDeviceState(c.manifest, c.root_public, c.memory);
  record(c.id, true, c.decision, r.ok ? "accept" : "reject", c.reason, r.ok ? "OK" : r.error);
}

// 6. SAS
let sasOk = true;
for (const c of V.sas_cases) {
  const got = I.sasForAccounts(c.root_a, c.digest_a, c.root_b, c.digest_b);
  const pass = got === c.expected;
  if (!pass) sasOk = false;
  cases[c.id] = { pass, got, expected: c.expected };
}

// 7. QR
let qrOk = true;
for (const c of V.qr_cases) {
  let got = null, err = null;
  try { got = I.qrPayload(c.account_id, c.manifest_hash); } catch (e) { err = String(e.message); }
  const pass = got === c.expected;
  if (!pass) qrOk = false;
  cases[c.id] = { pass, got, expected: c.expected, error: err };
}

const ok = failures === 0 && rfcOk && sasOk && qrOk;
const verdict = { ok, failures, rfc_ok: rfcOk, sas_ok: sasOk, qr_ok: qrOk, cases,
  impl: "identity.mjs (node:crypto/OpenSSL)" };
const outPath = process.argv[2] || here + "identity-verdict-mjs.json";
writeFileSync(outPath, JSON.stringify(verdict, null, 1));
console.log(`identity.mjs: cases=${Object.keys(cases).length} failures=${failures} rfc=${rfcOk} sas=${sasOk} qr=${qrOk} ok=${ok}`);
if (!ok) process.exit(1);
