# SUCP receipt ACK and logical outbox lifecycle

Status: implementation contract proposal; not production behavior.
Date: 2026-12-13
Applies to: `feat/sucp-human-receipts-v1` stacked on WP02 #202.
Observed head: `b63bc88211af26fda6dd78dd14ac65000c0d15d8`.
Observed CI run: [49100827550](https://github.com/rtynbirf/singulyar/actions/runs/49100827550).

## 1. Non-negotiable semantics

Human/message states remain exactly three independent facts:

- `SENT`: sender submitted the logical message to its transport.
- `RECEIVED`: recipient durably committed the message to Inbox and emitted a pinned-key-signed receipt.
- `UNDERSTOOD`: recipient explicitly acted on the human confirmation control and emitted a pinned-key-signed receipt.

`UNDERSTOOD` does not mean agreement, consent, correctness or approval. No transport ACK, retry, duplicate, restart or projection may synthesize it.

The existing SUCP implementation already signs `RECEIVED` and `UNDERSTOOD` using the pinned Ed25519 device identity. Do not introduce a second identity or signature scheme.

## 2. Two different logical outboxes

The implementation must distinguish:

1. **Message outbox** — carries a human-authored logical message. It can be retired only after the sender has verified and durably committed the recipient's signed `RECEIVED` fact bound to that logical message ID.
2. **Receipt outbox** — carries a signed human receipt (`RECEIVED` or `UNDERSTOOD`). It must not be retired merely because Relay/WebSocket/DataChannel accepted a local send call, or because ciphertext was published.

A message receipt and an acknowledgement of receipt transport are not interchangeable. The latter is protocol delivery bookkeeping and must never mutate the three human states.

## 3. Receipt transport ACK contract

Introduce a separate protocol record, not another human state:

`SUCP-RECEIPT-ACK/1`

Minimum canonical payload:

- protocol/version;
- conversation ID;
- stable receipt logical ID;
- SHA-256 digest of the canonical signed receipt bytes (payload + proof);
- receipt state being acknowledged (`RECEIVED` or `UNDERSTOOD`);
- sender device ID (the device that originally emitted the receipt);
- acknowledging device ID;
- canonical timestamp;
- unique ACK logical ID.

The acknowledging device signs this payload with its existing SUCP Ed25519 identity. Verification requires the pinned peer key, exact device direction, conversation, receipt ID, digest and state.

The receipt logical ID must be stable across retries and session replacement. Transport `event_id` is per envelope/attempt and may change when a fresh session encrypts the same logical receipt.

### Receiver order

1. Decrypt the receipt envelope under the active authenticated session.
2. Verify the signed receipt and all message/device/conversation bindings.
3. In one durable transaction, commit: receipt Inbox/replay marker, signed receipt evidence, monotonic message projection, and a pending ACK record.
4. Only after transaction completion, send the signed `SUCP-RECEIPT-ACK/1`.
5. On duplicate receipt logical ID, do not repeat the human action or regress state; re-emit the same logical ACK (or a newly signed idempotent ACK bound to the same receipt digest).

### Receipt sender order

1. Keep the signed receipt and logical ID in durable outbox before first send.
2. Relay/DataChannel send completion updates attempt metadata only.
3. Verify incoming ACK signature, direction, conversation, receipt ID, digest and state.
4. Durably commit ACK evidence.
5. Only then retire the matching receipt outbox item.

No ACK may retire a different receipt, a different state, or a message outbox item.

### ACK-of-ACK

Do not create an unbounded ACK-of-ACK chain. The receipt sender retransmits the same logical receipt until a valid ACK is durably accepted. The receiver's durable deduplication record lets it safely re-emit the ACK after duplicate delivery. ACK records are idempotent control evidence, not human state.

## 4. Outbox crash invariants

For every logical item, a crash must leave at least one durable recoverable representation:

- Before encryption: signed/plain logical item remains in outbox.
- After encryption, before publish: logical item and current envelope remain durable.
- During publish: item remains pending; send completion is not acceptance.
- After remote Inbox commit, before ACK delivery: sender still retains item and retries; receiver deduplicates and re-emits ACK.
- After ACK received, before local ACK commit: sender still retains item and retries.
- After local ACK commit, before deletion: replayed ACK is idempotent; deletion can be retried.
- After deletion: durable ACK evidence remains and explains retirement.

When re-encrypting for a fresh session, **write the new envelope record before deleting the old envelope key**. A crash between those writes may leave duplicate transport attempts for one logical ID; it must never leave no copy. Receiver deduplication is by stable logical ID and persistent Inbox, not transport event ID alone.

Transport submission metadata (`lastSentSessionId`, timestamps, retry counters) is not an ACK. A same-session timeout/loss must not permanently suppress retry. Retries reuse the same logical receipt and, where the session remains valid, must follow the defined replay-safe envelope policy; after a new session, generate fresh ciphertext and a fresh transport event ID.

## 5. Monotonic state projection

Signed facts are authoritative; UI/message state is a projection.

- `SENT < RECEIVED < UNDERSTOOD` is an allowed progression, not an instruction to manufacture missing facts.
- Concurrent stale writes must not downgrade a higher verified state.
- Persist the `SENT` projection before making the first transport call, or serialize send/receipt projection writes through one per-message durable transition path. A post-send stale `SENT` write must never overwrite a receipt accepted concurrently.
- A state projection alone is not proof. Tests must inspect the signed receipt/evidence record and its durable transaction.

## 6. Current CI facts at observed head

Run `49100827550` on `b63bc88211af26fda6dd78dd14ac65000c0d15d8`:

- Rust↔JS interruption jobs: six PASS.
- Container lifecycle: PASS.
- CodeQL, workflow security lint, protocol-verify, Rust SUCP Core and летопись-страж: PASS.
- Two-client Chromium: FAIL at `UNDERSTOOD proof is preserved`. Trace confirms Bob durably created the signed UNDERSTOOD receipt and committed local state, then enters `flushPendingReceipts`; the captured trace has no subsequent `transport:transmit-call` for UNDERSTOOD and Alice has no pending-understanding witness. The first missing transition is therefore **inside/after receipt flush and before transport submission**, but the exact thrown/blocked operation remains UNKNOWN. Instrument the flush loop and surface the caught error; do not infer a cryptographic failure.
- Two-client Firefox: FAIL at the RECEIVED state assertion. Diagnostic capture reports `receivedSnapshot=SENT`, while a subsequent fresh vault read reports `message.state=RECEIVED`; Bob's signed RECEIVED is durably in outbox and Relay is active. This is a read/write ordering or stale projection observation; exact writer race remains UNKNOWN.
- Two-client WebKit: same assertion point, with diagnostic capture `SENT` and subsequent vault read `RECEIVED`; Relay fallback is active. Keep WebKit independently classified.
- Full browser-process restart step: SKIPPED in all three browser jobs because the strict two-client gate failed. Abrupt process-death recovery is not yet verified.

## 7. Implementation order and gates

1. Add targeted error/transition instrumentation around every awaited operation in `flushPendingReceipts` and `flushPendingOutbox`; expose the first failed operation and preserve the original error.
2. Fix the Firefox/WebKit stale projection race by serializing all writes to a message state, including the initial SENT write in `sendText`. Assert one durable read plus the corresponding signed evidence.
3. Add unit tests for canonical ACK payload, Ed25519 verification, wrong receipt digest, wrong direction, wrong conversation, replay and idempotent duplicate ACK.
4. Add browser tests for receipt outbox retirement only after durable signed ACK. Include crashes at every boundary in section 4.
5. Run Chromium, Firefox and WebKit strict two-client gates; do not start restart jobs while this gate is red.
6. Run hard process termination and fresh process launch against the same persistent profiles; graceful context close alone is not an abrupt-crash test.
7. Only after all CI gates pass, move to two physical devices and record device/browser/OS versions and signed evidence hashes.

## 8. Verdict

- Ed25519 signatures for `RECEIVED` and `UNDERSTOOD`: implemented in existing SUCP; do not duplicate.
- Receipt ACK/retirement contract: specified here; **not implemented yet**.
- Exact UNDERSTOOD flush failure: **UNKNOWN**, first missing transition localized before transport submission.
- Firefox/WebKit projection race: **reproduced in CI**, exact concurrent writer still **UNKNOWN**.
- Cross-browser strict two-client gate: **FAIL**.
- Abrupt process restart: **NOT RUN**.
- Two independent OS processes: **NOT YET PROVEN**.
- Two physical devices: **NOT RUN**.

This document is a design/acceptance contract, not a claim of implementation or passing recovery.
