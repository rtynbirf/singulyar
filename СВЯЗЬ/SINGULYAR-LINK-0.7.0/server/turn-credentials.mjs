// WP03: TURN credential lifecycle (coturn REST / use-auth-secret scheme).
// The JS signaling server and the Rust sucp-core implement byte-identical
// issuance from the same secret and time window; a shared pinned vector in
// `tests/turn-credentials.test.mjs` (and the mirrored Rust test) proves it.
import crypto from "node:crypto";

export const TURN_TTL_MIN_MS = 5_000;
export const TURN_TTL_MAX_MS = 24 * 60 * 60 * 1_000;

/**
 * Build a TURN credential issuer bound to one static auth secret.
 *
 * The issuer caches the current credential window so repeated /config
 * requests inside one window reuse the same short-lived credential; when the
 * clock crosses the window boundary the next issue() call rotates username
 * and credential together. coturn's REST scheme expects the username to be
 * the absolute expiry timestamp in seconds and the credential to be
 * base64(HMAC-SHA1(secret, username)).
 */
export function createTurnCredentialIssuer({
  secret,
  ttlMs = 300_000,
  clock = () => Date.now(),
  windowRatio = 0.5,
} = {}) {
  if (typeof secret !== "string" || secret.trim().length === 0) {
    throw new Error("TURN secret must be a non-empty string");
  }
  if (secret.length > 256) {
    throw new Error("TURN secret exceeds 256 bytes");
  }
  if (!Number.isFinite(ttlMs) || ttlMs < TURN_TTL_MIN_MS || ttlMs > TURN_TTL_MAX_MS) {
    throw new Error(`TURN credential TTL must be within ${TURN_TTL_MIN_MS}..${TURN_TTL_MAX_MS} ms`);
  }
  if (!Number.isFinite(windowRatio) || windowRatio <= 0 || windowRatio > 1) {
    throw new Error("TURN window ratio must be within (0..1]");
  }

  let cached = null;

  const sign = username =>
    crypto.createHmac("sha1", secret).update(username).digest("base64");

  return {
    /** TTL applied to every issued credential (ms). */
    ttlMs,
    /**
     * Issue the credential valid for the current window. Rotates when the
     * cached window no longer covers the current instant.
     */
    issue() {
      const now = clock();
      if (cached && now >= cached.validFromMs && now < cached.rotatesAtMs) {
        return { ...cached.creds };
      }
      const expiresAtMs = Math.floor((now + ttlMs) / 1_000) * 1_000;
      const username = String(expiresAtMs / 1_000);
      const credential = sign(username);
      cached = {
        validFromMs: now,
        rotatesAtMs: now + Math.floor(ttlMs * windowRatio),
        creds: { username, credential, issuedAtMs: now, expiresAtMs, ttlMs },
      };
      return { ...cached.creds };
    },
    /**
     * Verify a credential triple the way coturn does: recompute the HMAC
     * (constant-time compare) and check the encoded expiry against now.
     */
    verify(username, credential, now = clock()) {
      if (typeof username !== "string" || !/^\d+$/.test(username)) {
        return { ok: false, reason: "malformed username" };
      }
      const expected = sign(username);
      const given = Buffer.from(String(credential ?? ""), "base64");
      const expectedBuf = Buffer.from(expected, "base64");
      if (given.length !== expectedBuf.length || !crypto.timingSafeEqual(given, expectedBuf)) {
        return { ok: false, reason: "credential mismatch" };
      }
      const expiresAtMs = Number(username) * 1_000;
      if (now >= expiresAtMs) {
        return { ok: false, reason: "expired", expiresAtMs };
      }
      return { ok: true, expiresAtMs };
    },
    /** Drop the cached window so the very next issue() rotates. */
    rotateNow() {
      cached = null;
    },
    /** Test/diagnostics view of the cached window. */
    currentWindow() {
      return cached
        ? { validFromMs: cached.validFromMs, rotatesAtMs: cached.rotatesAtMs, ...cached.creds }
        : null;
    },
  };
}
