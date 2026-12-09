# SINGULYAR Rust Core

Shared transport-neutral SUCP primitives and the first Rust implementation of
the existing JavaScript `SUCP-SESSION-1` handshake profile.

## Implemented

- Ed25519 signatures and verification.
- P-256 ECDH, HKDF-SHA-256 and AES-256-GCM primitives.
- Verification of signed `SUCP-IDENTITY-1` key packages against an
  independently supplied, complete JS-compatible SHA-256 identity fingerprint.
- `SUCP-SESSION-1` offer/answer/finish/finish-ack handshake with matching
  JWK shapes, canonical transcript bytes, signature inputs, HKDF labels and
  HMAC confirmation messages.
- LINK signaling adapter for `payload.sucpHandshake` (`hello`, `answer`,
  `finish`, `finish-ack`).
- Relay/P2P transport switching and suspend/reconnect lifecycle without
  changing established session traffic keys.
- Shared JavaScript/Rust golden vectors for canonical transcript encoding, Ed25519 signatures,
  P-256 ECDH, identity fingerprint, SUCP session HKDF labels and confirmation HMACs.
- In-memory sliding replay window and bounded event-ID deduplication.

## Explicit non-claims and remaining work

This is **not a production-ready or fully audited E2EE implementation**.
There are not yet two independent Rust clients exchanging records over a live
LINK relay/WebRTC transport. Rust session-record serialization, AES-GCM
record integration, durable replay/inbox/outbox storage, restart recovery,
ratcheting/key updates, and native/WASM client packaging remain incomplete.
The browser's current session implementation is itself marked experimental;
this Rust implementation preserves its v1 profile rather than upgrading it.

The JS/Rust compatibility tests verify the shared cryptographic primitives
and transcript bytes. They do not substitute for a full mixed JS↔Rust
two-client end-to-end test or independent cryptographic review.

## Test

From this directory, with Rust installed:

```sh
cargo test --workspace
```

The CI workflow also runs the JavaScript WebCrypto compatibility vectors
against the same fixture used by the Rust tests.
