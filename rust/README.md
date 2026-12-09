# SINGULYAR Rust Core

This workspace is the first shared, transport-neutral Rust foundation for SUCP.

## Current scope

- Validates URL-safe session and event identifiers.
- Defines a transport-independent encrypted-event envelope.
- Provides an in-memory sliding replay window.
- Provides bounded in-process event-id deduplication.
- Models session lifecycle and Relay/P2P transport switching.
- Includes unit tests for those primitives.

## Explicit non-claims

This is **not yet an E2EE implementation**. It does not implement identity signatures,
authenticated key exchange, HKDF, AEAD encryption/decryption, persistent replay state,
durable inbox/outbox, WebRTC, LINK signaling, or a native/WASM client. The event payload
is expected to already be ciphertext from a future audited session layer.

The replay window and deduplicator are in-memory only. Exactly-once delivery across
process restarts requires a transactional persistent store and idempotent event commit.

## Test

From this directory, with Rust installed:

```sh
cargo test --workspace
```

The workspace currently has no third-party dependencies.
