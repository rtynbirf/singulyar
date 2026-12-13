# EHC v4.3 → SUCP/LINK integration audit

- Date: 2026-12-13
- Repository: `rtynbirf/singulyar`
- Audit input: `emergent-communicator-v4.3.zip`
- ZIP SHA-256: `5446d03448e64479b4b0013a0df0e24ddb8b1a3528ac423ee16ad4449f3c1b06`
- ZIP inventory: 17 files
- EHC release-gate evidence: attached `EHC_v4.3_verification_log.txt` reports 13/13 tests, 12/12 schemas and an Ed25519-signed conformance report PASS. This is the supplied report, not an independent rerun.
- Stack at audit time: WP02 #202 head `95462e745c8513538379913ebca223ece8d7c5bb`; child #242 head `455f167c75c77da00e455bb8bd9a3518b2c5e3e0`. #202 and #242 are Draft; #242 targets `work/wp02-crypto-security`. No merge or main change is part of this audit.

## Executive decision

**Reuse selected EHC behavioral ideas; do not transplant its crypto, transport, identity store, or Runner wholesale.** SUCP/LINK already owns the authenticated device identity, signed session handshake, transport and durable browser vault. A second EHC identity/transport stack would create competing sources of truth.

The most important correction from the current SUCP source and run logs: **the signed UNDERSTOOD receipt is already implemented.** `sucp-receipts.js` signs both `RECEIVED` and `UNDERSTOOD` payloads with the device Ed25519 identity; `queueReceipt()` stores the signed receipt in the vault before flush. The current CI trace shows the signed UNDERSTOOD record persisted at Bob and the proof subsequently present in Alice's `sng-pending-understanding:<messageId>` witness store. Therefore “add Ed25519 signing to UNDERSTOOD” is not the current blocker and must not be reimplemented.

The current blockers are queue/ACK semantics, test ordering and restart proof—not the absence of an Ed25519 signature.

## 1. EHC mechanism inventory and transfer decision

| EHC v4.3 mechanism | What the ZIP actually implements | Decision for SUCP/LINK |
|---|---|---|
| Device identity | Ed25519 signing seed + X25519 encryption seed; device ID is derived from Ed25519 public key | Reuse the *requirement* for stable device identity, not EHC key format or second identity registry. SUCP's pinned Ed25519/P-256 identity remains canonical. |
| Identity persistence | Raw private seeds serialized into a Scrypt (N=2^14, r=8, p=1) + AES-256-GCM encrypted snapshot | Do not copy raw-seed snapshot storage into browser. Keep non-extractable WebCrypto identity keys and the existing IndexedDB vault; test browser profile persistence and key continuity. |
| E2EE | Custom X25519 + HKDF-SHA256 + AES-256-GCM construction; source explicitly says it is not HPKE | Do not port. SUCP-SESSION-1 authenticated ephemeral P-256 ECDH + transcript-bound HKDF is the existing session protocol. |
| Peer trust | TOFU-pinned self-signed TLS certificate fingerprint | Do not add a parallel TLS trust layer. Reuse SUCP pinned device signing key and existing LINK transport security boundary. |
| Outbox | Device list is included in encrypted snapshots; TLS send receives a synchronous `first/duplicate/refused` response; the item is popped after any response, before interpreting status | Transfer the behavioral goal only: durable logical work survives failures. SUCP must retain a logical outbox item until a defined authenticated application-level ACK is durably accepted. A Relay/WebSocket send return is not that ACK. |
| Human confirmation | Explicit `confirm(packet_id)`; separate `understood` record and `understood` envelope | Preserve explicit human action and independent receipt. SUCP already has `confirmUnderstood()`; retain the signed logical receipt across session/transport changes. |
| Loop state | `awaiting` and `closed` dictionaries in snapshot | Reuse as a conceptual state model, but derive the SUCP state from signed receipt/evidence records, not an independently mutable counter. |
| Recovery | `Runner.restart()` calls graceful `stop()`, writes a final snapshot, restores it, and restarts a thread/server on the same Runner object | Not evidence of abrupt process-death recovery. Build a separate-process test that kills the process without stop/final snapshot and starts a fresh process against the same durable profile. |
| Runtime isolation | Runner heart/sweeper and TLS server use threads; adapter alone is a subprocess and explicitly a simulation | Do not claim two independent EHC devices/processes based on Runner. Use two OS processes with separate profiles for SUCP recovery tests. |
| Epoch rotation | Local group-secret epoch helper; no authenticated peer KEY_UPDATE protocol | Do not port. WP02 ADR-SUCP-002 correctly blocks network epoch rotation and requires fresh authenticated handshake after restart. |
| Speech adapter | Deterministic token/loss simulation; not real speech recognition or synthesis | Out of scope for the communicator identity/receipt integration. |

## 2. Current SUCP source mapping

Current #242 source already provides:

- `createReceiptPayload()`: validates protocol, conversation, logical message, source/destination devices, state and canonical timestamp.
- `signReceipt()`: signs the canonical payload with the existing SUCP identity.
- `verifyReceipt()`: checks pinned peer signing key, local destination, conversation and logical message binding.
- `queueReceipt()`: writes the signed receipt under `pending-receipt:<peer>:<message>:<state>` before transmission.
- `flushPendingReceipts()`: moves signed logical receipt plus metadata into the durable `outbox:` before deleting the pending receipt.
- `flushPendingOutbox()`: re-encrypts logical receipts under a fresh session when the prior envelope belongs to another session.
- Receiver stores `RECEIVED` as the existing `delivered` witness. It stores `UNDERSTOOD` as signed pending evidence and does not fabricate a separate SNG `perceived` event.

This preserves the required semantic boundary: `SENT`, `RECEIVED`, `UNDERSTOOD` are distinct; `UNDERSTOOD` is not consent.

## 3. Exact current CI evidence and fault localization

Exact head: `455f167c75c77da00e455bb8bd9a3518b2c5e3e0`; run: [49041522672](https://github.com/rtynbirf/singulyar/actions/runs/49041522672).

- Rust↔JS interruption tests: all six jobs PASS.
- Container lifecycle: PASS.
- Protocol verification, Rust SUCP Core, CodeQL, security lint and летопись-страж: PASS.
- Chromium, Firefox and WebKit two-client gates: FAIL.
- Full browser-process restart step: SKIPPED in all three browser jobs because the preceding two-client step failed.

### Chromium

The trace shows Bob:
1. creates and durably stores signed UNDERSTOOD;
2. commits the local message projection as UNDERSTOOD;
3. starts `flushPendingReceipts()`;
4. invokes `transmitEnvelope()` for an event_type=receipt.

Alice's witness snapshot subsequently contains the signed UNDERSTOOD payload/proof under `sng-pending-understanding:<messageId>`. The test explicitly passes both “UNDERSTOOD proof is preserved” and “explicit recipient action produces a signed UNDERSTOOD receipt”.

The run then fails later at the P2P replay assertion: `sender retained the unacknowledged logical envelope across P2P loss`. This is not evidence that UNDERSTOOD signing or receipt persistence failed. The test must establish that the specific fallback message is still unacknowledged at the instant it inspects the outbox. If Bob has already durably accepted it and sent RECEIVED, deleting the sender's logical message outbox is correct; expecting it to remain is contradictory. Do not weaken the assertion: control/record the ACK boundary so the test actually injects process/transport loss before application ACK, or assert durable deduplication using the retained logical receipt/outbox appropriate to that state.

### Firefox

The failure is the RECEIVED assertion reading a stale snapshot. The diagnostic dump shows:
- captured `receivedSnapshot` = SENT;
- a later read of Alice's durable `message:<id>` = RECEIVED;
- Bob's signed RECEIVED receipt is durably queued in outbox;
- Relay is the active transport.

The assertion currently captures a value and then checks it after a separate asynchronous path; the two reads do not represent one atomic durable snapshot. Fix the test to wait for and assert one authoritative vault read at the same point, while retaining the signature/inbox-commit assertions. Do not infer receipt loss from the stale local variable.

### WebKit

The job fails in the strict two-client gate before the process-restart step. Keep its failure distinct; retrieve and classify its exact log on the next run rather than extrapolating Chromium/Firefox causes.

## 4. Queue and ACK contract required before production changes

The current SUCP outbox code has a risky ordering:

- `flushPendingOutbox()` calls `transmitEnvelope()` without awaiting an application-level acknowledgement.
- It immediately records `lastSentSessionId` and suppresses another send in that session.
- `transmitEnvelope()` returns after writing to Relay and optionally DataChannel; this proves local transport submission, not remote durable acceptance.
- A signed receipt handler deletes the original logical message outbox on verified RECEIVED/UNDERSTOOD. This is a legitimate retirement point only if the corresponding receipt and message binding have been durably committed atomically (or recoverably) at the sender.
- The receipt's own logical outbox needs its own acknowledgement/retirement rule; message ACK and receipt ACK are not interchangeable.

Required model:

1. Stable logical ID and signed receipt bytes are durable before any send attempt.
2. Each session attempt has a distinct transport event ID and fresh session ciphertext; the logical receipt ID/payload remains unchanged.
3. Transport submission only updates attempt metadata; it never retires the logical outbox item.
4. Receiver verifies signature and binding, commits receipt evidence and replay/inbox marker durably, then emits an authenticated ACK bound to the logical receipt ID.
5. Sender verifies and durably commits that ACK before retiring the receipt outbox item.
6. Replays are idempotent by logical ID; new event IDs do not create duplicate human actions.
7. Process death at every boundary leaves either a recoverable pending item or a durable accepted item—never a silent disappearance.
8. State projection is derived from accepted signed facts; no stale projection may overwrite a later state.

## 5. Next implementation sequence

1. Correct the Chromium P2P replay test's ACK timing and Firefox's stale snapshot read; inspect WebKit's distinct failure. These are test-ordering/observation corrections, not relaxation.
2. Specify receipt ACK semantics and logical receipt identity in an ADR/test vector before changing outbox retirement.
3. Implement an application-level signed ACK for the receipt outbox using existing SUCP identity/session contracts; no new identity, transport or crypto suite.
4. Add crash injection around: pending receipt commit, logical outbox commit, ciphertext generation, transport submit, remote Inbox/evidence commit, ACK submit, sender ACK commit and outbox retirement.
5. Test hard process termination and fresh process restart with the same browser profile/vault; never call graceful stop as the crash simulation.
6. Only after independent-process recovery is green, proceed to two physical devices.

## 6. Non-goals / prohibitions

- No wholesale EHC ZIP import.
- No second device identity registry or TLS transport.
- No EHC custom X25519/AES-GCM construction in SUCP.
- No unauthenticated epoch bump or old-session ciphertext replay.
- No synthetic `perceived` witness.
- No transition from UNDERSTOOD to consent.
- No removal/relaxation of cryptographic, replay, inbox durability or human-action assertions.
- No edits to WP02 files or parallel contributors' files as part of this audit-only commit.
- No merge, rebase or retarget of #202/#242; #242 remains Draft and stacked on #202.

## Verdict

- EHC v4.3 supplied release-gate report: **PASS (reported; not independently rerun)**.
- EHC mechanisms suitable for direct wholesale import: **NONE**.
- EHC behavioral patterns suitable for adaptation: explicit human door, logical pending work, visible open/closed loop, fail-closed restore.
- SUCP Ed25519 UNDERSTOOD signing: **IMPLEMENTED and evidenced in current source/logs**.
- Cross-browser two-client gate: **FAIL**.
- Abrupt process-death recovery: **UNKNOWN / NOT RUN**.
- Independent OS processes and physical devices: **NOT RUN**.

This document is an integration audit and next-step contract. It does not claim that EHC has been integrated or that the communicator has passed end-to-end recovery.
