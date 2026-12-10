# SUCP 0.1 — implementation status

> **Current authoritative status — 2026-12-10.** Sections below this notice are historical development notes and may describe earlier states; do not use their old “not implemented” statements as current status.

- PR #175 is Draft and unmerged. Latest PR head is `712d992a139ecdc823ddf76736c392071e8a77e8`.
- Last fully green candidate: `2dcf61cf7bc53b535049e37959d50e6ac1f4778f`; [SUCP run #205](https://github.com/rtynbirf/singulyar/actions/runs/48571645130) passed 10/10 after rerunning only the first-attempt WebKit timeout, and [Rust Core run #179](https://github.com/rtynbirf/singulyar/actions/runs/48571645364) passed 39 tests plus JS compatibility vectors on the same SHA.
- Global mailbox quotas, rollback-safe eviction, 30-day default TTL pruning, AES-256-GCM snapshot encryption, production `SUCP_STORE_KEY` guard and verified encrypted local backup/restore passed on `2dcf61cf7bc53b535049e37959d50e6ac1f4778f`. The WebKit first attempt timed out while initializing Bob's LINK identity; the isolated job retry passed. The current PR head `712d992a139ecdc823ddf76736c392071e8a77e8` adds a 30-second WebKit identity wait and failure diagnostics; [SUCP run #206](https://github.com/rtynbirf/singulyar/actions/runs/48572788147) and [Rust Core run #180](https://github.com/rtynbirf/singulyar/actions/runs/48572788093) are pending on that latest head.
- Native Rust↔browser TURN-only P2P is proven; native↔browser direct ICE, ICE restart/handover, TURN credential rotation/expiry and live WSS certificate-validation matrix remain open.
- Chromium and Firefox have bidirectional browser P2P/DataChannel and synthetic audio/video evidence. WebKit only has authenticated Relay fallback evidence, not P2P.
- Browser identity private JWK migration to non-extractable WebCrypto CryptoKeys passed browser E2E; this is API-level non-exportability, not raw IndexedDB/profile encryption and not XSS protection.
- Native Rust WSS support compiles with rustls/WebPKI; a live WSS handshake and negative certificate tests are not yet proven.
- The legacy LINK chat/history and bridges are not made E2EE by SUCP. SUCP is a separate experimental encrypted session/envelope path. Product metadata still declares `forwardSecrecy: false`; no independent crypto audit, production ratchet/MLS group lifecycle, media E2EE/SFrame or SFU is accepted.
- Production score on the last fully green candidate is **30.0/100**, using the weighted criterion sheet in [SUCP production acceptance](../../docs/SUCP_PRODUCTION_ACCEPTANCE.md). Do not award points to later unverified changes.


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


## WebRTC transport slice (experimental; browser runtime not yet certified)

- `public/sucp-client.js` now negotiates RTCPeerConnection through the existing LINK `signal` message path.
- SUCP key packages carry the current LINK connection id so a peer can address SDP/ICE signaling.
- A deterministic device-id comparison chooses the offerer to reduce offer glare.
- An ordered `sucp-v1` DataChannel carries the same encrypted SUCP envelope; inbound packets pass through the existing decrypt/dedup receive path.
- If the DataChannel is not open or closes/fails, outgoing messages use the opaque SUCP Relay publish path. Connection status reflects P2P versus Relay.
- This implementation currently uses a public STUN server and depends on browser RTCPeerConnection. TURN is still read by server `/config` but is not yet fetched/applied by this browser client. Candidate buffering, ICE restart, authenticated signaling, TURN credential provisioning, and physical-device NAT tests remain to be done.
- P2P sends are not durably queued on the relay unless the sender chooses Relay; offline delivery therefore still requires a relay-published event.
- Static ECDH remains experimental and does not provide forward secrecy or replay-resistant ratcheting. Do not treat this as production-secure messaging.

CI for commit `ec36de0387a5893c7a025d29cd37b9253ae079a0` was observed in progress when this note was written; no passing result is claimed.


## WebRTC transport integration slice (experimental, not production-ready)

- LINK's existing `signal` message now has explicit SUCP WebRTC offer/answer/ICE coverage in `tests/hub.test.mjs`.
- SUCP browser client loads the server-provided ICE configuration from `/config`, including configured STUN/TURN entries.
- WebRTC offerer is selected deterministically by device identifier to reduce simultaneous-offer glare.
- ICE candidates arriving before remote description are queued and applied after offer/answer negotiation.
- Both initiator and responder monitor connection state; failed/disconnected/closed DataChannels fall back to relay.
- Messages are sent over an open DataChannel opportunistically AND published to the opaque Relay mailbox. This intentionally trades bandwidth for offline delivery/recovery; the same event_id is deduplicated at the relay and client.
- Client-side event dedup checks persistent IndexedDB before decrypting/rendering, and only marks events seen after successful handling, so an early P2P attempt cannot suppress a later relay retry.

### Remaining security and verification gates

- Key packages are currently unsigned public metadata. Manual fingerprint comparison is not equivalent to cryptographic proof-of-possession. A signed identity/key-package protocol and replay-resistant authenticated session establishment are still required.
- Current static ECDH prototype has no forward secrecy, ratchet, key rotation, or robust multi-device trust model.
- No real browser-to-browser DataChannel test has yet been reported. Server-side tests verify LINK signaling relay and envelope dedup only; they do not prove ICE connectivity or TURN traversal.
- Relay persistence requires `SUCP_STORE_PATH` on a persistent volume and still needs production retention, quotas, multi-process locking, backup and restore.
- Network interruption/reconnection, different NAT types, TURN-only connectivity and real-device interoperability remain unverified.


## Signed SUCP identity milestone (experimental)

- Device identity now includes an Ed25519 signing key pair in addition to the existing P-256 ECDH pair.
- Fingerprints bind both the ECDH public key and Ed25519 signing public key.
- Public key packages are signed over canonicalized payloads. Receivers verify the Ed25519 signature, require the embedded signing key to match the proof key, and recompute the fingerprint before accepting a peer.
- Identity records lacking signing keys are regenerated locally. This is a migration: previously pinned peers must exchange and compare the new fingerprints again.
- Added crypto tests for valid signatures, payload tampering and signing-key/fingerprint mismatch.

### Security boundary — do not overstate

- This authenticates possession of the advertised Ed25519 private key for a signed identity package; it does not yet authenticate the WebRTC offer/answer/ICE transcript or bind a negotiated DataChannel session to a fresh challenge.
- No complete replay-resistant challenge/response handshake, signed session transcript, key confirmation, ephemeral DH, forward secrecy, ratchet, revocation or key transparency exists yet.
- Existing ECDH message encryption remains a static-key experimental construction. It is not a reviewed protocol and must not be presented as production E2EE.
- A genuine browser-to-browser WebRTC DataChannel test with induced network loss has not been run. Existing LINK tests only verify server-side signaling forwarding; they cannot prove ICE/TURN connectivity or recovery.

### Validation status

- Ed25519 signature tests have been added to the normal SUCP crypto test file.
- GitHub Actions for commit `a8608898e21e` were still running when this note was written. No passing result is claimed until the run completes.


## Authenticated ciphertext envelopes (experimental)

- SUCP message ciphertext envelopes are now signed with the sender device's Ed25519 identity key.
- Receivers verify the signature against the previously fingerprint-verified peer signing key before attempting decryption.
- Signature coverage includes the full envelope (conversation/event IDs, sender identifiers, scope, event type, crypto metadata, nonce and ciphertext). Mutating ciphertext or routing metadata invalidates the signature.
- The local sync cursor is advanced only after a key package or message has passed its relevant validation/decryption path, avoiding cursor advancement on a failed message verification.
- Added tests for valid signatures, wrong signing key, ciphertext tampering and event metadata tampering.

### Explicit remaining boundary

- This is per-message sender authentication, not an authenticated session handshake. There is still no fresh challenge/response, transcript-bound ephemeral DH, key confirmation, replay window/sequence protocol, forward secrecy or ratchet.
- Static ECDH + HKDF + AES-GCM remains an experimental key agreement design. Do not treat this implementation as production-grade E2EE.
- A real browser-to-browser DataChannel test with induced packet loss/network disconnection has not yet been implemented or executed. LINK signaling unit tests are not evidence of successful ICE connectivity.
- GitHub Actions for commit `80c7ce5d79735e49c95074d633f2c5c116dd2433` were still running at the time of this update.


## Experimental authenticated ephemeral session primitive (not yet wired into live client)

- Added `createSessionOffer`, `acceptSessionOffer`, `finishSessionOffer` and `verifySessionConfirmation` to the browser WebCrypto adapter.
- Offer and answer use fresh P-256 ECDH ephemeral key pairs and fresh 32-byte nonces; offer and answer are authenticated with the already-pinned Ed25519 identity keys.
- Both sides derive independent AES-GCM and HMAC confirmation keys from ECDH output using HKDF-SHA-256, with the canonical offer/answer transcript hash as salt and protocol-specific context labels.
- Responder proves possession of the derived secret; initiator verifies it and returns its own key-confirmation MAC. Altered transcript, wrong identity key and invalid confirmation are rejected.
- Added node:test coverage for successful mutual confirmation, wrong trust key, altered answer and invalid confirmation.

### Integration and security status

- These primitives are currently crypto-module APIs and unit tests. They are NOT yet connected to LINK signaling, WebRTC setup, or the message encrypt/decrypt path. The live client still uses the previous static ECDH message encryption path.
- There is no session resumption protocol, persisted session state, explicit replay cache/expiry, key rotation schedule, ratchet, or recovery handshake yet. Fresh handshake nonces alone do not constitute a complete replay-protection policy.
- Forward secrecy is a property of the new ephemeral ECDH primitive only when the ephemeral private keys are discarded after session setup and all application messages actually use the derived session keys. The live client does not yet satisfy that integration condition.
- Browser-to-browser WebRTC with deterministic network interruption/recovery remains unimplemented/unverified.
- CI runs triggered by commit `521a4c6c7f17adca5caecd9b9a2672b7ed1b75c4` were observed in progress; the subsequent handshake-test commit requires its own completed run before claiming pass.
