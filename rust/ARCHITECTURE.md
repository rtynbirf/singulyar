# Rust Core integration plan

## Compatibility rule

SUCP event framing is independent of transport. Relay and P2P carry the same
`EncryptedEvent`; transport changes must not create a new event identity or
reset sequence state.

## Staged integration

1. **Foundation:** event envelope, validation, replay and lifecycle primitives.
2. **Protocol parity:** document and fixture-test the existing JavaScript SUCP wire format;
   reject ambiguous JSON encodings and define canonical bytes before signatures.
3. **Cryptographic session:** implement identity verification, ephemeral authenticated
   key exchange, transcript binding, two-sided Finished confirmation, directional traffic
   keys, AEAD nonce construction and key epochs. Prefer established, reviewed crates and
   independent vectors; do not invent primitives.
4. **Durable journal (storage primitive implemented):** SQLite WAL with FULL synchronous
   commits; inbox/outbox; persistent event/replay uniqueness; idempotent ACKs; monotonic
   per-direction sequence reservations; unique session IDs and traffic-key fingerprints.
   A subprocess exit/reopen test verifies committed state survives process replacement.
5. **Durable runtime integration (remaining):** reserve sequence before encryption, persist
   ciphertext before network send, replay pending outbox after restart, and durably accept
   authenticated inbound events before applying plaintext. The current native peer has not
   yet been wired to this journal.
6. **LINK adapter:** signaling and relay adapter using the same event envelope.
7. **P2P adapter:** WebRTC DataChannel adapter; fallback and recovery preserve event IDs,
   sequence state and delivery receipts.
8. **Bindings:** WASM API and native/mobile FFI over the same core.
9. **Two-node harness:** two independent processes, local relay, fault injection,
   restart tests and event-ledger comparison.

## Key and nonce lifecycle

Traffic keys are not written to the journal. A process restart therefore requires a
fresh authenticated handshake, fresh session ID and fresh traffic keys; the old
session is not resumed. The journal stores a SHA-256 traffic-key fingerprint to reject
key reuse within that database. Sequence reservation is committed before the caller
uses the sequence to derive the v1 nonce; crashes may create gaps, never reuse.

## Security gates

No claim of production-ready E2EE, forward secrecy, replay resistance across restart,
or reliable exactly-once delivery until runtime integration and the corresponding
cryptographic and persistent integration tests pass. Storage unit tests do not prove
network interoperability or atomicity with an application's external side effects.
