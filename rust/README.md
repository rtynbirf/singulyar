# SINGULYAR Rust Core

Shared transport-neutral SUCP primitives and the first native Rust peer for
the existing JavaScript `SUCP-SESSION-1` profile.

## Implemented

- Ed25519 signatures and verification; P-256 ECDH, HKDF-SHA-256 and AES-256-GCM.
- SUCP 0.1 wire conformance (`wire.rs`): schema-faithful envelope validation with the
  exact decisions/reasons of `СВЯЗЬ/SUCP-0.1/sucp.mjs`, JCS-subset canonical JSON
  (UTF-16 key order, ECMAScript integer formatting), panic-free raw-JSON decoding,
  id generators, ack ordering and content-bound deduplication. Byte-locked against
  the committed JS golden verdict and shared fuzz corpus; three-way conformance gate
  (Python + JS + Rust) via `СВЯЗЬ/SUCP-0.1/run-conformance.py --rust-bin`.
- Verification of signed `SUCP-IDENTITY-1` packages against an independently
  supplied, complete JS-compatible SHA-256 identity fingerprint.
- `SUCP-SESSION-1` offer/answer/finish/finish-ack handshake with matching
  WebCrypto JWK metadata, canonical transcript bytes, signature inputs,
  HKDF labels and HMAC confirmations.
- LINK signaling adapter for `payload.sucpHandshake` (`hello`, `answer`,
  `finish`, `finish-ack`).
- JS-compatible encrypted session records: canonical AAD, AES-256-GCM,
  directional keys, sequence-derived nonce, and in-session replay rejection.
- SQLite delivery journal in `store.rs`: FULL-synchronous WAL transactions,
  durable inbox/outbox, persistent replay identities, monotonic sequence
  reservation, idempotent ACKs, and unique session/key-fingerprint registration.
- A subprocess restart test that commits inbox/outbox and sequence state in one
  process, exits, then reopens the same database in another process.
- Native `sucp-link-peer` integration peer. It joins the real LINK WebSocket
  relay, publishes a signed Rust identity package, verifies a pinned JS peer,
  completes the handshake, and exchanges encrypted records.
- Shared JavaScript/Rust golden vectors for canonical JSON, Ed25519, P-256
  ECDH, identity fingerprints, HKDF, confirmation HMACs and AES-GCM records.

## Verification

The CI pipeline runs `cargo test --workspace`, JS WebCrypto compatibility
vectors, and a Playwright integration test with one browser JS client and one
native Rust process connected to the same in-process LINK server/Relay. The
existing two-browser suite separately tests WebRTC DataChannel, Relay fallback
and browser reconnect delivery.

## Explicit non-claims and remaining integration work

This is **not a production-ready or fully audited E2EE implementation**.
The native Rust peer is currently an integration-test client, not a packaged
end-user application. The mixed-runtime test exercises LINK signaling and
encrypted records over Relay; it does not yet implement Rust WebRTC DataChannel.

The SQLite journal is an available durable storage primitive; the current
`sucp-link-peer` still uses its in-memory `HashSet` and `LinkSession`
counters. Production send/receive paths must be wired to reserve sequence
numbers before encryption, persist ciphertext before network send, and commit
inbox/replay state before applying plaintext. Session keys are deliberately
not persisted: after a process restart the peer must establish a fresh
authenticated session with a fresh session ID and fresh traffic keys. The
journal rejects reuse of a session ID or traffic-key fingerprint in its
database; it does not implement key ratcheting or key rotation.

The current JS session profile has epoch 0 and no forward secrecy; the Rust
implementation preserves that v1 behavior rather than claiming stronger
properties. An independent cryptographic audit remains outstanding.
