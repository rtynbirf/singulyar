// WP03: TURN credential lifecycle (coturn REST / use-auth-secret scheme).
// Unit tests: issuance, window cache, rotation, verification, expiry.
// The pinned vector proves JS and Rust issue byte-identical credentials.
import test from "node:test";
import assert from "node:assert/strict";
import { createTurnCredentialIssuer, TURN_TTL_MIN_MS, TURN_TTL_MAX_MS } from "../server/turn-credentials.mjs";

const SECRET = "wp03-turn-secret-vector-0123456789abcdef";
// Cross-language pinned vector: computed once with Node's crypto and asserted
// byte-identically in Rust (sucp-core/src/turn.rs). If either language drifts
// from the shared coturn REST scheme, these tests fail together.
const USERNAME = "1765300000";
const EXPECTED_CREDENTIAL = "3icmMQe20N2uF6nnzadPb9l3jOs=";

import crypto from "node:crypto";
const hmac = (secret, username) =>
  crypto.createHmac("sha1", secret).update(username).digest("base64");

test("issuer rejects empty, oversized secrets and out-of-policy TTLs", () => {
  assert.throws(() => createTurnCredentialIssuer({ secret: "" }));
  assert.throws(() => createTurnCredentialIssuer({ secret: "x".repeat(257) }));
  assert.throws(() => createTurnCredentialIssuer({ secret: SECRET, ttlMs: TURN_TTL_MIN_MS - 1 }));
  assert.throws(() => createTurnCredentialIssuer({ secret: SECRET, ttlMs: TURN_TTL_MAX_MS + 1 }));
  assert.throws(() => createTurnCredentialIssuer({ secret: SECRET, ttlMs: 300_000, windowRatio: 0 }));
});

test("issuance encodes expiry seconds in the username and signs with HMAC-SHA1", () => {
  let now = 1_765_300_000_000;
  const issuer = createTurnCredentialIssuer({ secret: SECRET, ttlMs: 300_000, clock: () => now });
  const creds = issuer.issue();
  assert.equal(creds.username, "1765300300");
  assert.equal(creds.expiresAtMs, 1_765_300_300_000);
  assert.equal(creds.credential, hmac(SECRET, creds.username));
});

test("pinned cross-language vector matches the Rust implementation", () => {
  assert.equal(hmac(SECRET, USERNAME), EXPECTED_CREDENTIAL);
  const issuer = createTurnCredentialIssuer({ secret: SECRET, ttlMs: 300_000, clock: () => 1_764_000_000_000 });
  // The frozen pair verifies end-to-end through the production verifier.
  assert.deepEqual(issuer.verify(USERNAME, EXPECTED_CREDENTIAL, 1_764_000_000_000),
    { ok: true, expiresAtMs: 1_765_300_000_000 });
  assert.equal(issuer.verify(USERNAME, EXPECTED_CREDENTIAL, 1_765_300_000_000).reason, "expired");
});

test("window cache reuses the credential and rotation produces a fresh pair", () => {
  let now = 1_765_300_000_000;
  const issuer = createTurnCredentialIssuer({ secret: SECRET, ttlMs: 300_000, clock: () => now, windowRatio: 0.5 });
  const first = issuer.issue();
  now += 10_000;
  assert.deepEqual(issuer.issue(), first, "same window returns the same credential");
  assert.ok(issuer.currentWindow(), "window is inspectable");
  // Cross the rotation boundary (windowRatio 0.5 -> 150s): new username+credential.
  now = 1_765_300_151_000;
  const second = issuer.issue();
  assert.notEqual(second.username, first.username, "window advanced");
  assert.notEqual(second.credential, first.credential, "signature rotated");
  assert.equal(second.username, "1765300451");
  // rotateNow() forces a new window: one second later the expiry second
  // advances, so the username and signature rotate together.
  issuer.rotateNow();
  now += 1_000;
  const third = issuer.issue();
  assert.notEqual(third.credential, second.credential, "forced rotation");
});

test("verification refuses tampered credentials, wrong secrets and malformed usernames", () => {
  const issuer = createTurnCredentialIssuer({ secret: SECRET, ttlMs: 300_000, clock: () => 1_765_300_000_000 });
  const creds = issuer.issue();
  assert.equal(issuer.verify(creds.username, creds.credential).ok, true, "live credential verifies");
  const tampered = "A" + creds.credential.slice(1);
  assert.equal(issuer.verify(creds.username, tampered).ok, false, "tampered credential refused");
  const wrongIssuer = createTurnCredentialIssuer({ secret: "another-secret", ttlMs: 300_000 });
  assert.equal(wrongIssuer.verify(creds.username, creds.credential).ok, false, "wrong secret refused");
  assert.equal(issuer.verify("not-a-number", creds.credential).ok, false, "malformed username refused");
  assert.equal(issuer.verify(creds.username, "not base64 !!").ok, false, "unparseable credential refused");
});

test("expired credentials are refused even with a valid signature", () => {
  let now = 1_765_300_000_000;
  const issuer = createTurnCredentialIssuer({ secret: SECRET, ttlMs: 60_000, clock: () => now });
  const creds = issuer.issue();
  now = creds.expiresAtMs;
  const verdict = issuer.verify(creds.username, creds.credential);
  assert.equal(verdict.ok, false);
  assert.equal(verdict.reason, "expired");
});
