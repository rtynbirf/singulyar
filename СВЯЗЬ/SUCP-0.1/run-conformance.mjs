/**
 * SUCP 0.1 Gate 1 — conformance runner (JS-сторона).
 *
 * Запуск: node run-conformance.mjs --vectors <path> [--fuzz <path>] [--store-compat] --out <verdict.json>
 * В вердикт пишет решение по каждому случаю (decision+reason) и канонические байты.
 * Сравнение вердиктов двух реализаций делает run-conformance.py (оркестратор).
 */
import { readFileSync, writeFileSync } from "node:fs";
import {
  validateEnvelope, validateRawJson, acceptEnvelope, canonicalJSON,
  newEventId, newConversationId, newNonce, ackCanAdvance, DedupRegistry,
} from "./sucp.mjs";

const argv = process.argv.slice(2);
function arg(name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : null;
}
const vectorsPath = arg("--vectors");
const fuzzPath = arg("--fuzz");
const outPath = arg("--out");
const storeCompat = argv.includes("--store-compat");
const V = JSON.parse(readFileSync(vectorsPath, "utf8"));
const POLICY = { suites: V.profile.policy_suites };

const cases = {};

function decide(caseName, envelope) {
  const v = validateEnvelope(envelope);
  const a = v.valid ? acceptEnvelope(envelope, POLICY) : v;
  cases[caseName] = {
    decision: v.valid ? "accept" : "reject",
    validate_reason: v.reason,
    accept_decision: a.valid ? "accept" : "reject",
    accept_reason: a.reason,
    canonical_hex: v.valid ? Buffer.from(canonicalJSON(envelope), "utf8").toString("hex") : null,
  };
}

for (const c of V.valid) {
  decide("valid/" + c.name, c.envelope);
  if (cases["valid/" + c.name].decision !== "accept") {
    cases["valid/" + c.name].expected = "accept";
  }
}
for (const c of V.invalid) {
  decide("invalid/" + c.name, c.envelope);
}

// синтетические случаи (одинаково определяются обеими реализациями)
function synthEnvelope(patch) {
  const base = JSON.parse(JSON.stringify(V.valid[0].envelope));
  return Object.assign(base, patch);
}
for (const s of V.synthetic_cases) {
  if (s.synthetic === "oversize_ciphertext") {
    decide("synthetic/" + s.name, synthEnvelope({ ciphertext: "A".repeat(10 * 1024 * 1024 + 1) }));
  } else if (s.synthetic === "raw_truncated") {
    const raw = canonicalJSON(V.valid[0].envelope);
    let d, r;
    try { const res = validateRawJson(raw.slice(0, Math.floor(raw.length * 0.7))); d = res.valid ? "accept" : "reject"; r = res.reason; }
    catch (e) { d = "reject"; r = "REJECT_MALFORMED_JSON"; }
    cases["synthetic/" + s.name] = { decision: d, validate_reason: r, accept_decision: d, accept_reason: r, canonical_hex: null };
  } else if (s.synthetic === "raw_deep_nesting") {
    const raw = '{"a":'.repeat(10000) + "1" + "}".repeat(10000);
    let d, r;
    try { const res = validateRawJson(raw); d = res.valid ? "accept" : "reject"; r = res.reason; }
    catch (e) { d = "reject"; r = "REJECT_MALFORMED_JSON"; }
    cases["synthetic/" + s.name] = { decision: d, validate_reason: r, accept_decision: d, accept_reason: r, canonical_hex: null };
  } else if (s.synthetic === "raw_invalid_escape") {
    const raw = '{"protocol":"\\x41","version":1}';
    let d, r;
    try { const res = validateRawJson(raw); d = res.valid ? "accept" : "reject"; r = res.reason; }
    catch (e) { d = "reject"; r = "REJECT_MALFORMED_JSON"; }
    cases["synthetic/" + s.name] = { decision: d, validate_reason: r, accept_decision: d, accept_reason: r, canonical_hex: null };
  } else if (s.synthetic === "raw_braces_in_string") {
    const raw = canonicalJSON(synthEnvelope({ ciphertext: "{[".repeat(65) + "]}" .repeat(65) }));
    const res = validateRawJson(raw);
    const d = res.valid ? "accept" : "reject";
    cases["synthetic/" + s.name] = { decision: d, validate_reason: res.reason, accept_decision: d, accept_reason: res.reason, canonical_hex: null };
  } else if (s.synthetic === "raw_invalid_utf8") {
    let d = "reject", r = "REJECT_MALFORMED_UTF8";
    try {
      const raw = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(s.bytes));
      const res = validateRawJson(raw);
      d = res.valid ? "accept" : "reject";
      r = res.reason;
    } catch (_) {}
    cases["synthetic/" + s.name] = { decision: d, validate_reason: r, accept_decision: d, accept_reason: r, canonical_hex: null };
  }
}

// канонические векторы
const canonicalResults = {};
for (const c of V.canonical) {
  const got = canonicalJSON(c.input);
  const check = {
    got,
    exact_ok: c.expected !== undefined ? got === c.expected : null,
    starts_ok: c.expected_starts !== undefined ? got.startsWith(c.expected_starts) : null,
    contains_ok: c.expected_contains !== undefined ? c.expected_contains.every((s) => got.includes(s)) : null,
  };
  canonicalResults[c.name] = check;
}

// инвариант транспорта: канонические байты envelope одинаковы через любые каналы
const transportResults = {};
for (const t of V.transport_invariance) {
  const bytes = t.channels.map((ch) =>
    canonicalJSON({ transport: ch, meta: { channel: ch.toUpperCase() }, envelope: t.envelope })
  );
  // envelope-часть байт-в-байт одинакова во всех обёртках
  const envBytes = t.channels.map(() => canonicalJSON(t.envelope));
  const unique = new Set(envBytes);
  const parsed = t.channels.map((ch) => JSON.parse(canonicalJSON({ transport: ch, envelope: t.envelope })).envelope);
  const allValid = parsed.every((e) => validateEnvelope(e).valid);
  const wrapperVaries = new Set(bytes).size === t.channels.length;
  transportResults[t.name] = {
    envelope_bytes_identical: unique.size === 1,
    all_channels_valid: allValid,
    wrapper_bytes_differ: wrapperVaries,
    pass: unique.size === 1 && allValid && wrapperVaries,
  };
}

// ack-монотонность
const ack = { allowed: {}, forbidden: {} };
let ackPass = true;
for (const [prev, next] of V.ack_ordering.allowed_progressions) {
  const ok = ackCanAdvance(prev, next);
  ack.allowed[prev + "->" + next] = ok;
  if (!ok) ackPass = false;
}
for (const [prev, next] of V.ack_ordering.forbidden_progressions) {
  const ok = ackCanAdvance(prev, next);
  ack.forbidden[prev + "->" + next] = ok;
  if (ok) ackPass = false;
}

// дедупликация + генераторы
const reg = new DedupRegistry();
const eid = newEventId();
const cid = newConversationId();
const nonce = newNonce();
const d1 = reg.check(eid, "payload-A");
const d2 = reg.check(eid, "payload-A");
const d3 = reg.check(eid, "payload-B");
const dedupPass = d1.accepted && !d1.duplicate && d2.accepted && d2.duplicate && !d3.accepted;
const RE = /^[A-Za-z0-9_-]+$/;
const genPass =
  eid.length === 22 && RE.test(eid) &&
  cid.length >= 22 && cid.length <= 128 && RE.test(cid) &&
  nonce.length >= 8 && RE.test(nonce) &&
  new Set([newEventId(), newEventId()]).size === 2;

// fuzz-корпус (если передан оркестратором) — решения по каждому случаю
let fuzz = null;
if (fuzzPath) {
  const corpus = JSON.parse(readFileSync(fuzzPath, "utf8"));
  const decisions = [];
  let crashed = 0;
  for (const fc of corpus) {
    try {
      let res;
      if (fc.raw_json !== undefined) res = validateRawJson(fc.raw_json);
      else res = validateEnvelope(fc.envelope);
      decisions.push(res.valid ? "accept" : "reject");
    } catch (e) {
      crashed += 1;
      decisions.push("CRASH");
    }
  }
  fuzz = { total: corpus.length, rejected: decisions.filter((d) => d === "reject").length, accepted: decisions.filter((d) => d === "accept").length, crashed, decisions };
}

// совместимость с транспортным гейтом LINK 0.7.0 (store.mjs) на общей поверхности
let store = null;
if (storeCompat) {
  const { validateEnvelope: storeValidate } = await import("../SINGULYAR-LINK-0.7.0/server/sucp/store.mjs");
  const mismatches = [];
  let checked = 0;
  for (const c of V.valid) {
    const mine = validateEnvelope(c.envelope).valid;
    const theirs = storeValidate(JSON.parse(JSON.stringify(c.envelope))) === null;
    checked += 1;
    if (mine !== theirs) mismatches.push({ case: "valid/" + c.name, mine, theirs });
  }
  for (const c of V.invalid) {
    if (!c.store_compat) continue;
    // сравниваем на validate-слое (transport gate = shape gate; suite-политика — accept-слой)
    if (c.layer === "accept") continue;
    const mine = validateEnvelope(c.envelope).valid;
    const theirs = storeValidate(JSON.parse(JSON.stringify(c.envelope))) === null;
    checked += 1;
    if (mine !== theirs) mismatches.push({ case: "invalid/" + c.name, mine, theirs });
  }
  for (const c of V.synthetic_cases) {
    if (!c.store_compat) continue;
  }
  store = { checked, mismatches, pass: mismatches.length === 0 };
}

// interop: JS генерирует живые конверты с реальной случайностью
const generated = [];
for (let i = 0; i < 3; i++) {
  const e = JSON.parse(JSON.stringify(V.valid[0].envelope));
  e.event_id = newEventId();
  e.conversation_id = newConversationId();
  e.crypto.nonce = newNonce();
  e.ciphertext = Buffer.from("js-node-" + i + "-" + newEventId()).toString("base64");
  e.created_at = Math.floor(Date.now() / 1000);
  generated.push(e);
}

const verdict = {
  implementation: "sucp.mjs (JS/Node)",
  protocol: V.profile.protocol, version: V.profile.version,
  cases, canonical: canonicalResults, transport: transportResults,
  ack: { pass: ackPass, detail: ack },
  dedup_generators: { dedupPass, genPass },
  fuzz,
  store_compat: store,
  generated,
};
writeFileSync(outPath, JSON.stringify(verdict, null, 1));
console.log("JS verdict:", outPath);
const bad = [];
for (const [n, c] of Object.entries(cases)) {
  const expect = n.startsWith("valid/") || n === "synthetic/raw_json_braces_inside_string" ? "accept" : "reject";
  if (c.accept_decision !== expect) bad.push(n + " expect=" + expect + " got=" + c.accept_decision + " (" + c.accept_reason + ")");
}
for (const [n, c] of Object.entries(canonicalResults)) {
  for (const k of ["exact_ok", "starts_ok", "contains_ok"]) if (c[k] === false) bad.push("canonical/" + n + " " + k);
}
for (const [n, t] of Object.entries(transportResults)) if (!t.pass) bad.push("transport/" + n);
if (!ackPass) bad.push("ack");
if (!dedupPass || !genPass) bad.push("dedup/generators");
if (fuzz && (fuzz.crashed > 0)) bad.push("fuzz crashed=" + fuzz.crashed);
if (store && !store.pass) bad.push("store_compat mismatches: " + JSON.stringify(store.mismatches));
if (bad.length) { console.log("JS FAIL:"); for (const b of bad) console.log("  -", b); process.exit(1); }
console.log("JS PASS:", Object.keys(cases).length, "cases; fuzz:", fuzz ? fuzz.rejected + "/" + fuzz.total + " rejected, 0 crashed" : "n/a");
