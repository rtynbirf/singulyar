# SUCP human receipt integration — v1

**Status:** experimental implementation on `feat/sucp-human-receipts-v1`; not production approval.

This slice connects the existing SUCP encrypted session to three distinct message facts. It does not create another transport, identity store, or message envelope.

## State meanings

| State | Exact meaning | Evidence |
|---|---|---|
| `SENT` | The sender has committed the encrypted event to its local outbound queue and invoked the existing SUCP transport path. It does not mean the relay or recipient accepted it. | Local outbound journal entry and transport invocation. |
| `RECEIVED` | The recipient device authenticated and decrypted the SUCP record, then committed the message and replay identity to IndexedDB before creating a receipt. | Ed25519-signed receipt, encrypted back through the active SUCP session. |
| `UNDERSTOOD` | The recipient explicitly pressed “Я понял это сообщение”. The recipient device signs a receipt bound to that exact message and conversation. | Ed25519-signed human action receipt, encrypted through SUCP. |

No state is inferred from a timer, relay acceptance, opening a chat, a P2P ACK, or machine analysis. `UNDERSTOOD` does not mean agreement, consent, correctness, or approval.

## Receipt binding and EHC mapping

`SUCP-RECEIPT/1` payload binds:

- conversation ID;
- original message event ID;
- receiving device ID;
- sending device ID;
- state (`RECEIVED` or `UNDERSTOOD`);
- canonical ISO-8601 event time.

The recipient signs the canonical payload with its existing Ed25519 identity key. The sender verifies the signature against the independently pinned peer signing key, verifies device direction and conversation/message binding, and rejects state skips. A duplicate receipt is idempotent; a stale `RECEIVED` cannot downgrade `UNDERSTOOD`.

The adapter maps `RECEIVED` to the existing EHC witness event `delivered` with `device-receipt` evidence. `UNDERSTOOD` remains a valid signed SUCP fact, but is stored as pending witness evidence until the EHC chain has a separate explicit `perceived` event. The adapter deliberately refuses to synthesize `perceived` from `understood`. The existing `SNG-COMM-RECEIPT/0.1` state machine remains authoritative for the broader communication genealogy; the SUCP wire payload is not a second schema for that object.

## Persistence and retry

- The incoming message and replay identity use the existing atomic IndexedDB `acceptInbox` transaction.
- Receipt payloads are persisted in a pending-receipt queue before transport.
- Pending receipts are encrypted under the current authenticated SUCP session when that session is available; old session ciphertext is not relabelled or reused.
- The existing outbox record is retained for transport acknowledgement handling.

## Boundaries still open

- This slice is browser-client code on top of WP02's branch. It does not yet include the separate WP03 durable mailbox branch (#219), nor prove browser outbox recovery after process restart.
- Receipt delivery retry across a process restart, full browser-to-native receipt interoperability, and two-physical-device acceptance remain to be tested.
- The local “UNDERSTOOD” click is an explicit user gesture, but this slice does not provide platform user-presence attestation.
- No production security, independent cryptographic audit, or standards-conformance claim is made.

## Tests

`tests/sucp-receipts.test.mjs` covers Ed25519 signing, pinned-key verification, message/conversation binding, unsupported state rejection, and the distinction between `RECEIVED` and `UNDERSTOOD`.
