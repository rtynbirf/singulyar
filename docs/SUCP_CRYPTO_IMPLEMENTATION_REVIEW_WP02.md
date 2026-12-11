# WP02 — SUCP cryptographic implementation review

- Review date: 2026-12-11
- Baseline: `e840bd3354320f2b2e0b1cee3e7b6ee8ac21d8ec`
- Review branch: `work/wp02-crypto-security`
- Scope: implementation review only; **not an independent cryptographic audit**.
- Status: EXPERIMENTAL / NOT AUDITED / NOT PRODUCTION APPROVED.

## Executive result

The live LINK browser client does use the authenticated ephemeral `SUCP-SESSION-1` path: signed offer, signed answer, transcript-bound HKDF, responder/initiator HMAC confirmation and FINISH_ACK. The old ADR-SUCP-001 context paragraph saying that the ephemeral handshake is not connected to the live send/receive path is stale and must not be used as the current implementation description.

However, traffic records are hard-coded to epoch 0. There is no authenticated epoch-control protocol, no fresh-DH key update, no PSK-DHE resumption and no durable session sequence reservation wired into the live browser or native peer. Those are blocking gaps, not cosmetic follow-ups.

## Evidence-based findings

| Area | Observed implementation | Result |
|---|---|---|
| Identity authentication | Ed25519 identity package signatures; peers are marked verified only after the displayed fingerprint is independently compared | Implemented; trust bootstrap remains user-mediated |
| Session key agreement | Fresh ephemeral P-256 ECDH in `createSessionOffer` / `acceptSessionOffer`; Rust `Session` mirrors the same profile | Implemented for the current 1:1 handshake |
| Transcript binding | Offer and answer signatures bind canonical transcript fields; HKDF salt is SHA-256(transcript); Finished MACs are role-labelled | Implemented; mutation tests exist |
| Key confirmation | Responder confirmation, initiator FINISH, responder FINISH_ACK; initiator exposes traffic keys only after ACK verification | Implemented in browser and Rust state machine |
| Direction separation | HKDF labels `A_TO_B` and `B_TO_A`; record direction is checked | Implemented |
| Nonce uniqueness | 96-bit nonce is SHA-256(session ID) prefix plus 32-bit sequence; sequence is allocated synchronously per session in JS and mutably in Rust | In-session uniqueness is tested; no durable sequence allocator in the live browser/native send path |
| Replay | JS session `rxSeen` plus IndexedDB replay identity; Rust in-memory `rx_seen`; durable store has replay/sequence tables | Partial: durable storage primitives exist, but native peer runtime is not wired to them |
| Invalid points/signatures | WebCrypto imports and Rust SEC1 parsing reject invalid points; Ed25519 signatures are verified against pinned identity | Negative coverage exists; extend malformed JWK and invalid-point corpus across runtimes |
| Downgrade | Live receive path rejects legacy static-ECDH message envelopes; only `SUCP-SESSION-1` handshake is accepted | Current downgrade boundary is fail-closed; retain explicit negative regression tests |
| Epoch transition | Record epoch is fixed at 0; `EpochKeySchedule::rotate` is a local HKDF step and accepts a caller-supplied counter | BLOCKER: no authenticated control, peer agreement, fresh DH or crash-safe transition |
| Key zeroization | Browser WebCrypto keys are non-extractable after import, but prior generation exported private JWKs transiently. Rust session retained secret arrays without an explicit Drop wipe | Fixed in this WP: new browser identity/ephemeral private keys are generated non-extractable from the start; Rust temporary ECDH material and session secret arrays are zeroized on scope/drop |
| Recovery | Browser vault persists inbox replay markers and outbox envelopes; Rust SQLite store exposes durable inbox/outbox and sequence reservation | BLOCKER: pending ciphertext is bound to the old session; no live re-encryption/requeue protocol after a process restart. Rust peer still uses in-memory counters/sets rather than the journal |

## Changes in this WP

1. Browser identity ECDH and Ed25519 private keys are now generated as non-extractable CryptoKeys. Only public JWKs are exported.
2. Browser ephemeral P-256 private keys are generated non-extractable and are never exported to JWK.
3. Tests assert private identity and ephemeral keys cannot be exported and public handshake JWKs contain no private scalar.
4. Rust `Session` now wipes identity seed, traffic keys, confirmation key and transcript on drop. Temporary ECDH scalar copies, shared secrets and derived key copies use `Zeroizing`.
5. Security status text now describes the live ephemeral session path and explicitly retains the no-ratchet/no-epoch/no-resumption limitations.

Browser runtimes do not promise deterministic physical memory zeroization for CryptoKey objects; dropping references is best effort and must not be described as guaranteed erasure.

## Blocking ADR: authenticated epoch and crash recovery

See [ADR-SUCP-002](../СВЯЗЬ/SUCP-0.1/ADR-SUCP-002-epoch-control-recovery-blocker.md).

Until its gates are implemented and tested:
- keep `epoch=0`;
- do not expose `EpochKeySchedule::rotate` as a network/session operation;
- do not resume old traffic keys after restart;
- establish a fresh authenticated handshake and fresh session ID after process restart;
- do not claim ratchet, post-compromise security, crash-safe session recovery or production E2EE.

## Required follow-up tests

- authenticated KEY_UPDATE with fresh ephemeral ECDH, transcript binding, two-sided confirmation and monotonic epoch;
- reject unauthenticated, stale, replayed, wrong-role and wrong-context epoch controls;
- old-epoch ciphertext accepted only within a narrowly specified transition window; new-epoch ciphertext rejected by old keys;
- crash at each point before/after durable sequence reservation, ciphertext persistence, send, receive commit and ACK;
- recover pending logical outbox entries under a new session without reusing old nonce/sequence or replaying old ciphertext;
- ensure duplicate event IDs produce one durable application effect;
- repeated CI runs and cross-browser tests before changing the status claim.

## Exact verification

- Code SHA tested: `4ff08e08cae954faf6add87f8e0523cbafdc1071`.
- `Rust SUCP Core`: PASS — cargo workspace tests, JS compatibility vectors and conformance gate.
- `SUCP two-client integration`: PASS — Chromium, Firefox, WebKit; native Rust ↔ browser JS; TURN-only ICE; all six crash-point/browser combinations.
- `CodeQL`: PASS.
- `Workflow security lint (zizmor)`: PASS.
- `protocol-verify`: PASS.
- `летопись-страж`: PASS.
- `dom-avtomat`: PASS.
- Chromium E2E also ran `node --test tests/sucp-crypto.test.mjs tests/sucp-store.test.mjs ...`; 0 test failures, including the non-extractable identity migration test.
- Exact runs:
  - [Rust SUCP Core](https://github.com/rtynbirf/singulyar/actions/runs/48732388580)
  - [SUCP two-client integration](https://github.com/rtynbirf/singulyar/actions/runs/48732388891)
  - [CodeQL](https://github.com/rtynbirf/singulyar/actions/runs/48732388588)
  - [Workflow security lint](https://github.com/rtynbirf/singulyar/actions/runs/48732388646)

These checks prove the listed CI scenarios only. The epoch/recovery blocker remains open by design; this report is not an independent audit or production approval.
