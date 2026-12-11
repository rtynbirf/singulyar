# SUCP 0.1 — current implementation status

**Updated:** 2026-12-10  
**PR:** [#175](https://github.com/rtynbirf/singulyar/pull/175) — Draft, unmerged  
**Current PR head at this update:** `47882b31a03f534be053f490713f2e7e09b16b01`  
**Latest fully verified candidate:** `0d274f21d610bd551a32f2c192f281469fe17fcc`  
**Latest head CI:** SUCP run #182 is pending; do not treat changes after the verified candidate as accepted until exact-head workflows pass.

> This file replaces the historical implementation notes below. Those notes were written during earlier stages and contain statements that are no longer true (for example, that WebRTC DataChannel, authenticated identity packages, session handshake, TURN traversal and browser-to-browser tests were not implemented). Use this current status as the source of truth; older history remains in Git commits.

## Verified on candidate `0d274f21d610bd551a32f2c192f281469fe17fcc`

- [SUCP two-client integration run #179](https://github.com/rtynbirf/singulyar/actions/runs/48563740157): **9/9 jobs passed**.
- [Rust SUCP Core run](https://github.com/rtynbirf/singulyar/actions/runs/48563740177): **39 Rust tests passed**; JS/Rust compatibility vectors passed.
- Chromium and Firefox browser E2E exercise two independent clients, authenticated SUCP session, real DataChannel, bidirectional synthetic audio/video, P2P↔Relay failover and deduplication.
- WebKit E2E passes the authenticated Relay fallback. It does **not** prove WebKit P2P/DataChannel or bidirectional P2P video; workflow explicitly runs WebKit with P2P not required.
- Six native Rust↔browser JS TURN-only crash/restart cases passed: pre-send, post-send/pre-receive, post-receive/pre-ACK on Chromium and Firefox. Logs confirm relay↔relay ICE nomination, native Rust ICE Connected, actual encrypted DataChannel records in both directions, SIGKILL, durable inbox/outbox recovery, stable logical event_id, fresh ciphertext/session nonce and exactly-once application at the tested inbox boundary.
- Native Rust `sucp-link-peer` is wired to `WebRtcDataChannel`, exchanges SDP and trickled ICE over LINK signaling, and sends encrypted SUCP records over DataChannel. TURN-only native↔browser is proven; native↔browser direct-ICE and ICE lifecycle fault matrix remain open.
- Browser identity migration and key hardening pass Chromium, Firefox and WebKit: legacy private JWKs are migrated to non-extractable WebCrypto CryptoKeys; tests verify IndexedDB structured-clone persistence. This prevents ordinary WebCrypto API export but does not prove raw browser-profile/IndexedDB encryption or protect against same-origin XSS.
- Native tungstenite is built with rustls/WebPKI roots and a TLS-stream read-timeout path. Rust Core and SUCP integration compile/pass with this feature. A live WSS handshake plus expired, wrong-host and untrusted certificate rejection tests remain open.

## Current PR-head changes after the verified candidate

The PR head `47882b31a03f534be053f490713f2e7e09b16b01` adds:

- Production startup refuses `NODE_ENV=production` without `SUCP_STORE_PATH`, preventing silent memory-only relay operation.
- Production CSP permits WSS rather than plaintext WS and emits HSTS.
- Per-connection SUCP publish and sync operations are limited to 20 per 10 seconds.
- Tests cover the production persistence guard, WSS-only CSP/HSTS and SUCP publish/sync rate limits.

**These changes are pending exact-head CI** (SUCP run #182). They are not yet considered accepted.

## Implemented capabilities

### Protocol and identity
- Versioned SUCP envelope validation and strict bounds.
- Ed25519 device identity/key-package signatures and fingerprint binding.
- Signed/authenticated envelopes; tampering with ciphertext or routing metadata is rejected.
- P-256 ECDH, HKDF-SHA-256, AES-256-GCM and HMAC session confirmation.
- Live client uses authenticated session handshake and session-record encryption; ephemeral ECDH private keys are non-extractable in the browser implementation.
- Product security metadata still explicitly reports `forwardSecrecy: false`; there is no production-reviewed Double Ratchet/MLS profile, group epoch distribution or post-compromise recovery.

### Transport
- LINK WebSocket signaling and opaque Relay store-and-forward.
- Browser WebRTC offer/answer/ICE negotiation, ordered DataChannel and Relay fallback.
- Native Rust WebRTC DataChannel integration.
- Browser P2P confirmed in Chromium and Firefox; WebKit fallback only.
- Native↔browser TURN-only P2P and both-direction encrypted records confirmed.
- Native WSS TLS support compiles, but live WSS endpoint/certificate validation is not yet tested.

### Durability
- Native Rust SQLite WAL, durable inbox/outbox and replay ledger.
- Three SIGKILL boundaries per browser on TURN-only native↔browser path.
- Stable event_id across replay, fresh session nonce/ciphertext after restart, duplicate suppression.
- Exactly-once is proven only at the tested durable inbox/application boundary. External side effects require their own idempotency key or shared transaction.

### Relay
- Opaque ciphertext mailbox; relay does not decode SUCP payloads or append them to legacy plaintext chat history.
- Per-conversation cursor and event_id dedup/collision rejection.
- Optional JSON snapshot persistence via `SUCP_STORE_PATH`; production guard now requires the path.
- Per-connection SUCP publish/sync rate limits added on current PR head, pending CI.

## Production blockers — do not claim production-ready

1. **Relay persistence/operations:** JSON snapshot is not encrypted at application layer; durable-volume semantics, backup/restore, corruption recovery, multi-process locking, global byte/conversation quotas, TTL/retention and restore drills are not proven.
2. **Cryptographic security:** independent protocol/crypto audit is absent; security status says `forwardSecrecy:false`; legacy static-ECDH profile remains; no reviewed Double Ratchet/MLS group lifecycle, authenticated epoch distribution, revocation or key transparency.
3. **Browser storage/XSS:** non-extractable CryptoKeys block standard API export, not same-origin XSS or OS/profile extraction. CSP, Trusted Types, dependency review, script supply chain and local-data-at-rest protection need independent validation.
4. **Native WSS:** rustls support compiles, but no real certificate-validated WSS handshake or negative certificate tests yet. Public Node server is plain HTTP and depends on a correctly configured TLS proxy.
5. **Media:** synthetic 1:1 media tests pass in Chromium/Firefox, but real-device media matrix, media E2EE/SFrame, group SFU, group rekey and production congestion/capacity testing remain open.
6. **Compatibility:** WebKit P2P is not proven; iOS Safari, Android, native mobile clients, real camera/mic hardware, background/resume and network handover are not certified.
7. **Scale:** no load/soak test, concurrency model, latency/jitter/loss SLO, SFU capacity or overload/backpressure proof.
8. **Release/operations:** no signed production artifact/provenance, full SBOM/vulnerability gate, production SLO/alerts, incident runbooks or rehearsed rollback/key-compromise drills.

## Required release gates

- [ ] Exact candidate SHA passes Rust Core, browser matrix and all six TURN-only crash boundaries.
- [ ] Native↔browser direct ICE and live WSS certificate-validation matrix pass.
- [ ] Relay persistent volume, global quotas, retention, encrypted backup/restore and corruption recovery are proven.
- [ ] Independent cryptographic audit; forward secrecy/ratchet and group epoch/key lifecycle reviewed and implemented for the promised product scope.
- [ ] XSS/CSP/dependency and local storage threat review completed.
- [ ] Real-device browser/mobile matrix and constrained-network media tests pass.
- [ ] Media E2EE/SFU implemented if group calling is in product scope.
- [ ] Load/soak tests meet declared SLOs; observability and incident/rollback procedures are operational.
- [ ] SBOM, dependency scan, signed artifacts and provenance pass.
- [ ] No critical/high blockers; release owner signs acceptance.

**Status:** verified experimental P2P + TURN-capable prototype with crash-safe tested messaging paths. Not production-ready. PR #175 remains Draft and unmerged.

## WP01 — Rust wire conformance added (2026-12-11)

Branch `work/wp01-protocol-interoperability` (base `e840bd335432`, issue #185):

- `rust/crates/sucp-core/src/wire.rs` — schema-faithful SUCP 0.1 envelope validation mirroring
  `sucp.mjs` decisions, rejection reasons and check order; JCS-subset canonical JSON
  (UTF-16 key order, ECMAScript integer formatting, fail-closed beyond 2^53);
  `validate_raw_json` never panics (REJECT_MALFORMED_JSON); id generators, ack ordering
  and content-bound dedup registry.
- Before: the Rust framing check accepted 21 of 31 schema-invalid vectors (21/44 Gate-1
  decisions diverged from JS). After: 45/45 cases, 300-case committed fuzz corpus and
  canonical bytes are byte-identical across Python, JS and Rust
  (`run-conformance.py --rust-bin ...` → `GATE 1: PASS (TRI)`).
- `sucp-conformance` runner binary emits the same verdict shape as the JS runner; the
  orchestrator compares all three implementations. Golden JS verdict and fuzz corpus are
  committed (`gate1-js-verdict.json`,
  `test-fuzz-corpus.json`); cargo tests fail on any byte mismatch.
- `sucp.py` ack_stage error mapping aligned with ECMAScript semantics (non-string, non-null
  → REJECT_TYPE), locked by the new `ack_stage_wrong_type` vector.
