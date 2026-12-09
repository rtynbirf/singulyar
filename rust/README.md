# SINGULYAR Rust Core

Shared transport-neutral SUCP primitives and the first native Rust peer for
the existing JavaScript `SUCP-SESSION-1` profile.

## Implemented

- Ed25519 signatures and verification; P-256 ECDH, HKDF-SHA-256 and AES-256-GCM.
- Verification of signed `SUCP-IDENTITY-1` packages against an independently
  supplied, complete JS-compatible SHA-256 identity fingerprint.
- `SUCP-SESSION-1` offer/answer/finish/finish-ack handshake with matching
  WebCrypto JWK metadata, canonical transcript bytes, signature inputs,
  HKDF labels and HMAC confirmations.
- LINK signaling adapter for `payload.sucpHandshake` (`hello`, `answer`,
  `finish`, `finish-ack`).
- JS-compatible encrypted session records: canonical AAD, AES-256-GCM,
  directional keys, sequence-derived nonce, and in-session replay rejection.
- Native `sucp-link-peer` integration peer. It joins the real LINK WebSocket
  relay, publishes a signed Rust identity package, verifies a pinned JS peer,
  completes the handshake, and exchanges encrypted records.
- Shared JavaScript/Rust golden vectors for canonical JSON, Ed25519, P-256
  ECDH, identity fingerprints, HKDF, confirmation HMACs and AES-GCM records.
- Relay event-ID idempotency and sync replay suppression are exercised by the
  mixed-runtime integration test.

## Verification

The CI pipeline runs `cargo test --workspace`, JS WebCrypto compatibility
vectors, and a Playwright integration test with one browser JS client and one
native Rust process connected to the same in-process LINK server/Relay. The
existing two-browser suite separately tests WebRTC DataChannel, Relay fallback
and browser reconnect delivery.

## Explicit non-claims and remaining work

This is **not a production-ready or fully audited E2EE implementation**.
The native Rust peer is currently an integration-test client, not a packaged
end-user application. The mixed-runtime test exercises LINK signaling and
encrypted records over Relay; it does not yet implement Rust WebRTC DataChannel.

Rust replay/event deduplication is currently in memory. Durable Rust inbox and
outbox transactions, crash/restart recovery, persistent sequence allocation,
ratcheting/key updates, key rotation, native/WASM client packaging, and an
independent cryptographic audit remain incomplete. The current JS session
profile has epoch 0 and no forward secrecy; the Rust implementation preserves
that v1 behavior rather than claiming stronger properties.
