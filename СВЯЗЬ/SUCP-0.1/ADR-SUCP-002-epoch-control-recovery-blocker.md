# ADR-SUCP-002 — Authenticated epoch control and crash-safe recovery

- Status: **BLOCKED — design required before implementation**
- Date: 2026-12-11
- Scope: SUCP 1:1 session epoch transitions, replay state and recovery
- Related: ADR-SUCP-001; WP02 issue #186; WP05 issue #189; WP06 issue #190
- Baseline: `e840bd3354320f2b2e0b1cee3e7b6ee8ac21d8ec`

## Current facts

The live browser client uses the ephemeral `SUCP-SESSION-1` handshake and encrypts application messages with `encryptSessionRecord`. The current session record format nevertheless hard-codes `epoch: 0`; both JS and Rust nonce construction uses a session-ID-derived 64-bit prefix and a 32-bit per-direction sequence.

The Rust `EpochKeySchedule` is only a local monotonic HKDF helper. Its `rotate(next_epoch)` method does not authenticate a control message, perform fresh ECDH, bind a transition transcript, obtain peer confirmation or persist transition state. It is not wired into `Session`.

The browser IndexedDB vault persists inbox/replay identities and outbox envelopes, but an outbox ciphertext is authenticated to its original session ID and traffic key. After a process restart, the old session is not restored and the old ciphertext cannot safely be sent under a fresh session. The current client does not yet implement a complete logical-message re-encryption/requeue protocol. The Rust SQLite journal has durable primitives, but the native peer still maintains in-memory sequence/replay state rather than using the journal in its live send/receive path.

## Decision

Do not pretend that the local epoch helper is a network key-update protocol. Do not increment the record epoch or derive a new epoch key without an authenticated, two-sided transition.

Until this ADR is superseded by an accepted implementation:
1. SUCP-SESSION-1 remains a single-session, epoch-0 experimental profile.
2. A process restart requires a fresh authenticated handshake, fresh session ID and fresh ephemeral traffic keys.
3. Old traffic keys and sequence counters must never be reconstructed from relay data or guessed from the outbox.
4. Old-session ciphertext must not be re-encrypted by changing headers or relabelled with a new session ID.
5. The app must report pending messages as pending/undelivered when safe recovery cannot be proven.
6. No claim of ratchet, post-compromise security, PSK-DHE resumption, crash-safe exactly-once delivery or production E2EE is permitted.

## Required design before implementation

A future ADR revision must define all of the following before code is written:

- A fixed, versioned KEY_UPDATE control message, including protocol/suite, conversation and device context, current and next epoch, fresh ephemeral public keys, nonces, transcript hash and role.
- Authentication with the current epoch update secret plus the pinned identity signature; no fallback to unauthenticated epoch numbers.
- Fresh ephemeral ECDH and domain-separated HKDF labels for next-epoch directional traffic keys, nonce bases, confirmation and next update secret.
- Two-sided confirmation and an explicit commit point; no peer may send new-epoch records before both sides have accepted the same transition transcript.
- Replay rules for KEY_UPDATE and ACK, including duplicate idempotency and stale epoch rejection.
- A bounded old-epoch receive window for in-flight records, with an explicit retirement condition.
- Crash ordering: persist transition intent and sequence reservation before use; persist the accepted transition before activating the new epoch; after ambiguous crash state, fail closed and perform a fresh full handshake.
- A logical outbox model: stable event ID and protected payload metadata survive session replacement; each network attempt gets a new session-bound ciphertext and nonce; ACK is idempotent on event ID.
- No persistence of raw traffic keys. Any resumption ticket must be a separate PSK-DHE design with single-use server-side ticket IDs and bounded expiry.

## Acceptance gates

1. JS/Rust byte-for-byte KEY_UPDATE and ACK vectors.
2. Invalid signature, invalid point, wrong role/context, wrong epoch, downgrade, replay and duplicate-control negatives.
3. ROT-02: new-epoch ciphertext cannot be decrypted by old traffic keys; old ciphertext cannot be accepted as new epoch.
4. Crash injection at every persistence/send/receive/ACK boundary; no nonce reuse, lost accepted inbox, duplicate effect or false delivered status.
5. Two independent clients across Relay and WebRTC DataChannel, including offline/online and reconnect loops.
6. Repeated CI without flaky failures; implementation review plus independent cryptographic review before any production security claim.

## Consequences

This ADR deliberately blocks epoch rotation and crash resumption until the wire and persistence semantics are specified. The existing epoch helper remains an internal derivation primitive only. The current prototype can continue to exchange epoch-0 messages within a fresh authenticated session, but cannot claim secure epoch rollover or crash-safe session recovery.
