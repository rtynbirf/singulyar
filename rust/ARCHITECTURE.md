# Rust Core integration plan

## Compatibility rule

SUCP event framing is independent of transport. Relay and P2P carry the same
`EncryptedEvent`; transport changes must not create a new event identity or
reset sequence state.

## Staged integration

1. **Foundation (this commit):** event envelope, validation, replay and lifecycle primitives.
2. **Protocol parity:** document and fixture-test the existing JavaScript SUCP wire format;
   reject ambiguous JSON encodings and define canonical bytes before signatures.
3. **Cryptographic session:** implement identity verification, ephemeral authenticated
   key exchange, transcript binding, two-sided Finished confirmation, directional traffic
   keys, AEAD nonce construction and key epochs. Prefer established, reviewed crates and
   independent vectors; do not invent primitives.
4. **Durable delivery:** transactional outbox/inbox, persistent replay state keyed by
   session/epoch/direction, acknowledgements and idempotent event application.
5. **LINK adapter:** signaling and relay adapter using the same event envelope.
6. **P2P adapter:** WebRTC DataChannel adapter; fallback and recovery preserve event IDs,
   sequence state and delivery receipts.
7. **Bindings:** WASM API and native/mobile FFI over the same core.
8. **Two-node harness:** two independent processes, local relay, fault injection,
   restart tests and event-ledger comparison.

## Security gates

No claim of E2EE, forward secrecy, replay resistance across restart, or reliable
exactly-once delivery until the corresponding cryptographic and persistent integration
tests pass. Unit tests for these foundation types do not prove network interoperability.
