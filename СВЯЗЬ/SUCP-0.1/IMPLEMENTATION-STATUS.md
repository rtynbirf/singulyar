# SUCP 0.1 — implementation status

Updated: 2026-12-09

## Implemented in LINK 0.7.0

- server/sucp/store.mjs: strict envelope shape validation, bounded opaque-envelope storage, monotonically increasing per-conversation cursor, event-id deduplication and collision rejection.
- server/index.mjs: WebSocket events sucp:publish and sucp:sync; accepted events are relayed as sucp:event; server does not decode ciphertext or add SUCP envelopes to the legacy plaintext chat history.
- SUCP conversation IDs are bound to the LINK room where first published; sync and later publish from another room are rejected.
- WebSocket max frame is 512 KiB; SUCP ciphertext string is capped at 256 KiB.
- tests/hub.test.mjs: two independent WebSocket clients join the same room, one publishes an opaque envelope, the other receives it and syncs it; duplicate event IDs are idempotent; malformed empty ciphertext is rejected.
- package check script includes syntax validation of the SUCP relay module. The existing test script already runs hub.test.mjs.

## Protocol client wire shape

Publish: { type: sucp:publish, envelope: <validated SUCP envelope> }

Sync: { type: sucp:sync, conversation_id: <id>, after: <cursor>, limit: <1..100> }

## Explicitly NOT implemented / not to be claimed

This is the first opaque relay/store-and-forward slice, NOT a complete secure messaging protocol.

- No cryptographic encryption/decryption or key agreement is performed by LINK yet. The client must not send plaintext; client-side E2EE is the next gate.
- No account/device authentication, sender signature verification, device manifest, QR/SAS verification, revocation or key transparency yet. Current sender fields are untrusted claims.
- The room membership is currently the LINK room-code model, not cryptographic authorization. Any joined room member can receive the relayed ciphertext.
- Store is in-memory only; restart loses SUCP events. Durable encrypted persistence and retention/expiry are next.
- The suite string is descriptive metadata, not proof that the named cipher was used.
- Group MLS, Signal-compatible 1:1 sessions, attachment encryption, receipts and ratchet state are not implemented.
- No two-device, cross-network, Safari/iOS, Android or TURN integration run has yet been confirmed by this commit.

## Verification

A new CI run is triggered by each commit. Treat it as pending until the run for the exact latest main SHA completes successfully. The automated test proves two WebSocket clients against one local server process; it does not prove physical-device interoperability or internet/NAT traversal.

## Experimental client cryptography adapter added

- `LINK 0.7.0/public/sucp-crypto.js` implements browser WebCrypto P-256 ECDH, HKDF-SHA-256 and AES-256-GCM encrypt/decrypt, plus SHA-256 public-key fingerprint display.
- `tests/sucp-crypto.test.mjs` checks two independent generated identities derive compatible keys, decrypt the message and reject authenticated-metadata tampering.
- The package test and syntax-check scripts include this module.

**Security boundary:** this is a cryptographic interoperability spike, not production E2EE. It uses static ECDH and therefore has no forward secrecy; identity keys are not authenticated or persisted by this module; fingerprints require independent out-of-band verification; there is no replay protection, ratchet, signed prekey, key transparency, or device revocation. The adapter is not yet wired into the visible chat composer or message receive path. Do not send sensitive/real user messages through it or label LINK as end-to-end encrypted.


## Durable relay mailbox slice added (experimental)

- `server/sucp/store.mjs` now supports optional atomic JSON snapshot persistence via `SUCP_STORE_PATH`. Writes use a mode-0600 temporary file, fsync, then rename; stored records are opaque envelopes only.
- Conversation-to-LINK-room bindings are included in the snapshot and restored after a server restart.
- `server/index.mjs` accepts the configured store path and restores room binding checks from the durable store.
- `tests/sucp-store.test.mjs` verifies that ciphertext, cursor, deduplication and room binding survive constructing a fresh store instance from the same file.
- Configure `SUCP_STORE_PATH` to an absolute path on a persistent disk/volume. If unset, the store remains memory-only. The JSON snapshot is a prototype: no multi-process locking, retention/expiry, per-account quotas, encrypted-at-rest key management, backup/restore procedure, or production durability guarantee.

## Browser client corrections

- Client identity is stored in IndexedDB rather than localStorage.
- Peer fingerprint input is matched against discovered peer fingerprints; verified status is persisted locally.
- If a previously seen device advertises a different fingerprint, it is marked unverified and sending is blocked until manual re-verification.

## Current gates

- Two-WebSocket-node relay tests cover one server process. Store restart tests cover durable snapshot reload.
- WebRTC DataChannel, automatic P2P/relay failover, robust authenticated key packages, replay-resistant ratchet and physical-device/cross-network validation remain incomplete.
