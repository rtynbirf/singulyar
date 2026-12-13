# SUCP 0.1 — Interface and Durable State Contract

**Status:** implementation contract proposal; not a claim of completed behavior  
**Baseline inspected:** `rtynbirf/singulyar`, PR #244, head `3862e66f878a85f56fc67052cbf57acba66a1f66`  
**Scope:** message identity, transport attempts/events, durable inbox/outbox, ACK, human receipts, restart recovery, and acceptance tests.

## 1. Purpose and normative language

This document defines the boundary contracts between the SUCP browser client, Rust core, local durable store, P2P transport, Relay, receipt/witness layer, and UI projection.

The words **MUST**, **MUST NOT**, **SHOULD**, and **MAY** are normative.

This document distinguishes:
- a logical message (the durable intent to deliver one application message);
- an encrypted envelope / protocol event;
- a transport attempt;
- an authenticated transport frame and its ACK;
- a receiver's durable acceptance;
- a human receipt such as RECEIVED or UNDERSTOOD;
- consent, which is a separate human action and is never inferred.

The current code uses `event_id` as the stable logical inbox/outbox key in the Rust durable path. This contract therefore treats `event_id` as the current wire/storage name for the logical message identity. A future explicit `logical_message_id` field requires a versioned migration; it MUST NOT be silently introduced as an alias with different semantics.

## 2. System boundaries and ownership

| Component | Owns | MUST NOT claim |
|---|---|---|
| Human UI | User intent and display projection | Durable delivery or understanding based on local animation |
| Browser client | Browser identity access, envelope construction, IndexedDB persistence, transport orchestration | That a successful send call proves remote acceptance |
| Rust SUCP core | Session state, authenticated record processing, sequence/replay rules | Human understanding or consent |
| Durable store (SQLite / IndexedDB) | Atomic local records and recovery state | Remote delivery merely because a row exists |
| P2P / TURN | Frame transmission and channel write result | Durable receiver commit |
| Relay | Opaque routing/store-forward and transport publication deduplication | Plaintext understanding or human receipt |
| Receipt verifier | Signature, issuer, device, message binding, freshness/policy checks | Consent unless receipt type explicitly means consent |
| Witness/EHC | Evidence lineage and acceptance criteria | Truth of a human mental state beyond the explicit signed action |

The browser and Rust implementations MUST implement the same semantic state machine. Their storage engines may differ, but observable transitions and idempotency rules MUST match.

## 3. Identifier contract

### 3.1 Required identifiers

| Identifier | Meaning | Lifetime / uniqueness | Current implementation mapping |
|---|---|---|---|
| `event_id` | Stable identity of one logical application event/message | Stable across retries, reconnects, and re-encryption; unique in conversation scope (or globally if generated globally) | Rust inbox, logical_outbox, outbox use it |
| `attempt_id` | One encryption/transport attempt for a logical event | New for each attempt; never reused | Rust `outbox_attempts.attempt_id` |
| `transport_event_id` | One authenticated transport-frame identity, including session coordinates | Stable for replay of the exact frame; different for a new frame/sequence | Added by PR #244 |
| `session_id` | Negotiated cryptographic session | Unique per fresh session | Rust session/store |
| `epoch` | Key/session epoch | Monotonic within the defined identity/session scope | Envelope/store |
| `sequence` | Nonce/replay sequence within session + epoch + direction | Strictly non-repeating | Rust sequence reservation |
| `receipt_id` | One signed human/protocol receipt | Unique per receipt; stable across retransmission of that receipt | **Required contract; mapping needs verification** |
| `witness_id` | One durable evidence record at the recipient | Unique; idempotently addressable | **Required contract; mapping needs verification** |
| `ack_id` | Identity of an ACK protocol event, if ACK is independently journaled | Stable across ACK retransmission | **Not yet established in PR #244** |

### 3.2 Identity invariants

1. Re-encryption MUST preserve `event_id`.
2. Re-encryption MUST create a new `attempt_id` and a new session-specific transport frame.
3. A new frame MUST have a new sequence in its session/direction/epoch domain and therefore a distinct `transport_event_id`.
4. Replaying the exact same frame MUST reproduce the same `transport_event_id`.
5. An ACK MUST identify the exact transport frame it acknowledges. `event_id` alone is insufficient when multiple attempts exist.
6. A receiver MUST reject identifier collisions where the same identifier is presented with conflicting immutable coordinates or payload digest.
7. If a distinct public `logical_message_id` is introduced, define its relation to `event_id` in a versioned schema first. Until then, `event_id` is the canonical logical identity.

### 3.3 Canonical transport-event derivation

PR #244 derives a transport identifier from `event_id`, `session_id`, `epoch`, `direction`, and `sequence`. The implementation MUST specify the exact canonical byte encoding, including domain-separation bytes, UTF-8 normalization policy, integer encoding, field order, and digest truncation. It MUST have fixed test vectors shared by Rust and JavaScript.

Do not rely on language-specific string formatting as an implicit wire contract. The exact canonical encoding is **OPEN** until the test vectors are committed.

## 4. Message and transport interfaces

The following are semantic interfaces. Concrete Rust/JS function names may differ, but MUST preserve these preconditions and postconditions.

### 4.1 Create and queue logical message

`queue_logical(metadata, plaintext) -> event_id`

Preconditions:
- sender identity is available and authorized;
- the application has an explicit message creation action;
- metadata is schema-valid.

Atomic local effect:
- create one logical outbox row;
- persist protected plaintext (or an explicitly documented encrypted local representation);
- persist immutable metadata and content digest.

Postconditions:
- returned `event_id` identifies this logical message permanently;
- a crash after commit leaves the message discoverable as pending;
- a retry of the same creation request with the same idempotency key MUST return the same logical event, not create a duplicate.

### 4.2 Create transport attempt

`create_attempt(event_id, active_session) -> (attempt_id, envelope, transport_event_id)`

Preconditions:
- logical outbox row exists and is not retired;
- a fresh active session and sequence reservation exist.

Atomic local effect:
- reserve sequence durably before encryption;
- encrypt and authenticate the envelope;
- persist exact envelope bytes and attempt coordinates before network send;
- persist `attempt_id` and association to `event_id`.

Postconditions:
- retries of the same attempt send the exact persisted envelope;
- re-encryption creates a new attempt and fresh sequence, preserving `event_id`;
- a reserved-but-unused sequence is a safe gap; a sequence/nonce is never reused.

### 4.3 Send frame

`send_attempt(attempt_id) -> transport_write_result`

The transport adapter reports only local write/queue acceptance. It MUST NOT update logical delivery state to RECEIVED.

A successful DataChannel send means the local transport accepted the write; it does not prove that the remote application committed the frame.

### 4.4 Authenticate and accept at receiver

`accept_frame(envelope) -> {event_id, transport_event_id, accepted|duplicate, durable_commit}`

The receiver MUST:
1. validate schema and bounds;
2. validate session, sender/device binding, epoch, direction, and sequence;
3. authenticate/decrypt before exposing plaintext;
4. check logical inbox identity and immutable-content conflict;
5. atomically persist inbox acceptance, replay identity, transport event, and any local recoverable application effect;
6. only after transaction commit, make plaintext/effect available to application code;
7. return a durable acceptance result.

Duplicate semantics:
- exact replay of a previously accepted frame MUST NOT reapply the application effect;
- it MUST still be able to reproduce the appropriate ACK;
- if the logical inbox row exists but the transport-event row is missing, the receiver MUST validate whether the incoming frame is an authorized replay/new attempt and repair or reject the missing transport record explicitly. It MUST NOT silently return before recording the frame/ACK obligation.

### 4.5 ACK frame

The ACK MUST bind at least:
- protocol/version;
- `event_id`;
- `transport_event_id`;
- `session_id` and relevant epoch/sequence coordinates, or a cryptographically authenticated reference to them;
- ACK type and authenticated sender identity.

Receiver ordering:
1. durable inbox + transport-event commit;
2. send ACK;
3. after transport write success, mark the ACK write as sent.

A crash between steps 1 and 2 leaves a pending ACK obligation. A crash between steps 2 and 3 may cause a duplicate ACK. Duplicate ACK delivery MUST be harmless.

**Important:** a DataChannel write success is not a remote ACK-of-ACK and does not prove that the sender received the ACK. The sender retires its transport attempt only after validating the received ACK and committing that result locally.

### 4.6 Sender ACK processing

`accept_ack(ack) -> committed|duplicate|rejected`

The sender MUST:
- authenticate the ACK and bind it to the expected peer/session;
- find the exact `transport_event_id` and verify its `event_id` association;
- commit ACK receipt and attempt retirement atomically;
- preserve the logical outbox item until the logical delivery policy is satisfied;
- treat an unknown or mismatched ACK as a protocol error, not as success.

When several attempts exist for one logical event, ACK for one attempt MUST NOT accidentally retire a different attempt. Logical retirement policy (for example, any authenticated receiver acceptance versus all attempts) MUST be explicit and tested.

## 5. Durable storage contract

### 5.1 Logical outbox

Minimum semantic fields:
- `event_id` primary key;
- immutable metadata;
- protected payload or reference to protected payload;
- creation time;
- logical state (`pending`, `accepted`/policy-defined, `retired`);
- content digest and schema version.

### 5.2 Outbox attempts

Minimum semantic fields:
- `attempt_id` primary key;
- `event_id` foreign key;
- `session_id`, `epoch`, `direction`, `sequence`;
- exact persisted envelope;
- attempt state and timestamps;
- optional transport route metadata.

### 5.3 Inbox

Minimum semantic fields:
- `event_id` primary key;
- sender/device identity;
- immutable content digest;
- authenticated envelope coordinates;
- durable commit time;
- application-effect state/reference.

### 5.4 Transport events

PR #244 adds:
- `transport_event_id` primary key;
- `event_id` foreign key to inbox;
- `session_id`, `epoch`, `direction`, `sequence`;
- `ack_state` (`pending` / `sent`);
- creation and ACK-write timestamps;
- uniqueness across the frame coordinates.

Required additional invariants:
- unique-constraint conflicts MUST be inspected for exact coordinate equality; `INSERT OR IGNORE` alone MUST NOT turn a conflicting row into a valid duplicate;
- the same `transport_event_id` with different `event_id` or coordinates MUST fail closed;
- ACK pending state represents an obligation to attempt transmission, not proof that the peer has not already received an ACK;
- ACK replay after crash is allowed and MUST be idempotent.

### 5.5 Transaction boundaries

For a newly accepted frame, the following MUST commit in one SQLite transaction:
- inbox row;
- replay/nonce identity;
- transport-event row in pending state;
- recoverable application effect, when that feature is enabled.

The network send MUST happen outside the SQLite transaction. Marking ACK as sent MUST happen only after the transport reports a successful local write.

Browser IndexedDB MUST implement the same atomicity boundary across its stores using one read-write transaction. No UI update may be treated as a substitute for transaction completion.

## 6. State machines

### 6.1 Logical message state

| From | To | Trigger | Durable condition |
|---|---|---|---|
| absent | `QUEUED` | User/application creates message | logical outbox commit |
| `QUEUED` | `ATTEMPTED` | Attempt persisted | attempt + exact envelope committed |
| `ATTEMPTED` | `QUEUED` | transient send failure/session loss | attempt retained or superseded; logical item remains |
| `ATTEMPTED` | `REMOTE_ACCEPTED` | Valid receiver ACK committed by sender | exact ACK/transport event matched and durable |
| `REMOTE_ACCEPTED` | `RETIRED` | Logical delivery policy satisfied | retirement transaction committed |

`SENT` is a transport/UI projection, not proof of receiver acceptance. If retained as a user-visible state, its definition must say exactly which local transport event it represents.

### 6.2 Transport event / ACK state

| From | To | Trigger | Durable condition |
|---|---|---|---|
| absent | `ACK_PENDING` | Receiver transaction commits | inbox + transport event committed |
| `ACK_PENDING` | `ACK_WRITE_SUCCEEDED` | local transport send succeeds | ACK state update committed |
| `ACK_WRITE_SUCCEEDED` | `ACK_PENDING` | recovery chooses safe replay or delivery uncertainty | explicit retry policy / attempt record |
| any known state | duplicate | same frame reappears | no duplicate application effect; ACK replay permitted |

The existing PR #244 schema calls these values `pending` and `sent`. Here `sent` means **local transport write succeeded**, not peer receipt.

### 6.3 Human receipt state

Human receipt is a separate state machine, never folded into transport ACK.

| Receipt | Meaning | Required evidence |
|---|---|---|
| `RECEIVED` | Recipient device authenticated and durably committed the referenced message | signed receipt bound to event and recipient device; witness commit at sender |
| `UNDERSTOOD` | A person explicitly performed the product-defined understanding action | signed human-action receipt with actor/device/message binding and witness commit |
| `CONSENTED` | Person explicitly consented to a specified proposition/action | separate explicit consent action and receipt; never inferred from UNDERSTOOD |

A protocol-level transport ACK MUST NOT be rendered as RECEIVED. RECEIVED MUST NOT be rendered as UNDERSTOOD. UNDERSTOOD MUST NOT be rendered as consent.

## 7. Restart and crash-recovery contract

On process start, before accepting new application work, each endpoint MUST:
1. open the durable store and validate schema/migration version;
2. restore device identity and required local journal keys through the configured secure key provider;
3. register/establish a fresh cryptographic session; old session traffic keys MUST NOT be reused unless the protocol explicitly supports safe resumption;
4. enumerate pending logical outbox items;
5. enumerate pending transport ACK obligations;
6. enumerate incomplete application effects;
7. rebuild UI state from durable records;
8. resume delivery using idempotent operations.

Pending ACK recovery MUST have an actual runtime path, not merely a SQL query:
- load pending ACK rows;
- reconstruct or retain the authenticated ACK frame from durable data;
- select a valid current transport/session strategy;
- send ACK or perform a protocol-defined acknowledgement replay;
- record the local write outcome;
- retry with bounded backoff and observable terminal errors.

If the ACK frame is session-bound and the original session no longer exists, the protocol MUST define how to acknowledge the old transport event in a fresh authenticated session. Reusing an old session nonce/key is forbidden. This design point is **OPEN** in the inspected PR #244 implementation.

### 7.1 Crash matrix

| Crash point | Required result after restart |
|---|---|
| before logical outbox commit | no message claimed as saved |
| after logical outbox commit, before attempt | same `event_id` remains pending |
| after attempt commit, before send | exact persisted attempt can be sent |
| during/after send, before receiver commit | retry is safe; no logical identity change |
| after receiver commit, before ACK send | pending ACK is discovered and sent/replayed |
| after ACK send, before local `sent` update | duplicate ACK is permitted |
| after sender receives ACK, before sender commit | sender can receive duplicate ACK and commit idempotently |
| after witness commit, before UI refresh | UI rebuilds from witness; no false negative snapshot |
| after UNDERSTOOD local commit, before transmission | same signed receipt remains pending and is retried |

## 8. Relay contract

Relay sees only opaque authenticated envelopes for the SUCP path.

Relay MUST:
- authenticate the publishing connection according to its authorization model;
- validate envelope framing and bounded metadata without decrypting content;
- persist or forward opaque frames according to configured durability guarantees;
- deduplicate exact transport publication retries;
- preserve the distinction between logical identity and transport attempt;
- return an ACK that identifies the accepted publication/frame;
- retain enough metadata to prevent duplicate publication after re-encryption or reconnect.

Relay MUST NOT treat ciphertext equality as logical identity: re-encryption changes ciphertext. Conversely, Relay MUST NOT collapse two different logical messages merely because their payloads happen to match.

Required server-side keys:
- publication/frame idempotency key: `transport_event_id` (or a separately specified relay publication ID);
- logical deduplication key: `(conversation_id, event_id)`, only if the product policy says one logical event may be published once per conversation;
- attempt identity: `attempt_id` where supplied and authenticated.

The server-side logical index and its atomicity across workers/processes are **OPEN** until inspected and tested. A client-side SQLite uniqueness constraint does not provide Relay deduplication.

## 9. Browser ↔ Rust interface contract

Both implementations MUST share test vectors for:
- canonical envelope serialization and signature input;
- transport-event ID derivation;
- identifier validation and conflict behavior;
- session/direction/epoch/sequence interpretation;
- ACK binding and verification;
- duplicate-frame behavior;
- receipt signature and actor/device binding.

Rust and browser adapters MUST expose equivalent semantic outcomes:
- accepted-new;
- accepted-duplicate;
- rejected-authentication;
- rejected-identity-conflict;
- rejected-sequence/replay;
- durable-store-failure;
- ACK-pending;
- ACK-write-succeeded;
- ACK-received-and-committed.

No implementation may translate an unknown/error result into success for UI convenience.

## 10. Observability and evidence record

Every transition MUST emit a structured record with:
- `trace_id`;
- `event_id`;
- `attempt_id` when applicable;
- `transport_event_id` when applicable;
- `receipt_id` / `witness_id` when applicable;
- endpoint/device pseudonymous identifier;
- stage and previous/new state;
- wall-clock timestamp and monotonic elapsed time where available;
- operation result;
- durable transaction result;
- error class/code on failure.

Do not log plaintext, private keys, session traffic keys, or sensitive human content. Correlation IDs are not secrets, but logs must avoid exposing personal identifiers.

## 11. Acceptance test matrix

A release candidate is not accepted until the following are automated and pass on the same recorded HEAD.

| ID | Test | Required assertion |
|---|---|---|
| ID-01 | Stable logical identity | same `event_id` across reconnect/re-encryption |
| ID-02 | New attempt identity | each new encryption attempt has new `attempt_id` |
| ID-03 | Transport frame identity | stable for exact replay; distinct for new session/sequence |
| ID-04 | Cross-language vectors | Rust and JS derive identical canonical IDs/signatures |
| STORE-01 | Atomic receiver commit | inbox, replay identity, transport event, effect commit together |
| STORE-02 | Duplicate frame | no second application effect; ACK obligation remains satisfiable |
| STORE-03 | Conflicting duplicate | same ID with different coordinates/content fails closed |
| ACK-01 | ACK exact binding | ACK for one transport event cannot retire another attempt |
| ACK-02 | Crash before ACK send | pending ACK reappears and is transmitted after restart |
| ACK-03 | Crash after send before mark | duplicate ACK is harmless |
| ACK-04 | Sender crash before ACK commit | duplicate inbound ACK completes retirement once |
| RELAY-01 | Same publication retry | no duplicate relay record |
| RELAY-02 | Re-encryption | same logical event, new attempt/frame, no duplicate logical publication |
| BROWSER-01 | Chromium | full message + receipt + restart scenario |
| BROWSER-02 | Firefox | same contract and assertions |
| BROWSER-03 | WebKit | same contract and assertions; snapshot derives from durable state |
| HUMAN-01 | RECEIVED | signed receipt verified and witness committed at sender |
| HUMAN-02 | UNDERSTOOD | explicit signed action survives restart and reaches sender witness |
| HUMAN-03 | Consent separation | UNDERSTOOD never changes consent state |
| PROCESS-01 | Two independent processes | separate stores/identities; real cross-process exchange |
| DEVICE-01 | Two physical devices | real network exchange, interruption, recovery, evidence export |

For every test, retain: HEAD SHA, runtime/browser versions, test ID, trace ID, relevant IDs, timestamps, transaction outcomes, logs, and final verdict. A green unrelated CI job does not substitute for a failed end-to-end test.

## 12. Inspection findings at PR #244 baseline

These are source-level findings from the PR #244 diff and files at head `3862e66f878a85f56fc67052cbf57acba66a1f66`; they are not claims about later commits.

1. `event_id` is currently the durable logical key in `logical_outbox`, `outbox_attempts`, and `inbox`. The separate public `logical_message_id` named in earlier architecture sketches is not present in the inspected Rust schema.
2. PR #244 creates `transport_events` and exposes `pending_transport_acks()`, but the inspected P2P receive path sends the ACK immediately after `decrypt_once()`. No startup/reconnect worker that drains pending ACK rows and resends them was found in the inspected PR diff. A query method is not a recovery mechanism.
3. In `DurableLinkSession::decrypt_once`, the early `inbox_contains(event_id)` return occurs before transport-event creation. Therefore, an already-existing inbox row can return `None` without creating a missing transport-event row or restoring its pending ACK obligation. This is a concrete path that needs a regression test and an explicit repair/reject policy.
4. The `transport_events` insert uses `INSERT OR IGNORE`. The caller currently does not distinguish an exact idempotent duplicate from a uniqueness conflict involving different immutable coordinates. Conflict rows must be read back and compared.
5. The PR #244 test proves that a pending row survives closing and reopening SQLite and that the state can be marked sent. It does not prove that an ACK is actually retransmitted over P2P after SIGKILL.
6. The PR description itself flags compatibility of `unixepoch('subsec')` with the bundled SQLite version. Keep this as an explicit runtime compatibility test or use a portable timestamp source.
7. The ACK in the inspected P2P path carries `event_id` and `transport_event_id`; sender-side validation/retirement of the exact attempt must be verified separately. A receiver-side send and journal update do not prove sender-side ACK commit.

These findings are prioritized implementation work, not permission to bypass the existing PR scope.

## 13. Implementation order

1. Fix duplicate-inbox handling so every authenticated transport frame has a consistent transport-event/ACK outcome.
2. Add immutable-coordinate conflict checks for transport-event ID and unique-coordinate collisions.
3. Implement a restart/reconnect ACK recovery worker with an explicit fresh-session strategy.
4. Add sender-side ACK validation and exact attempt retirement.
5. Add cross-language canonical ID test vectors.
6. Add Relay logical deduplication and multi-process atomicity tests.
7. Add browser parity tests for IndexedDB transaction boundaries and UI snapshot reconstruction.
8. Close RECEIVED and UNDERSTOOD witness delivery end-to-end.
9. Only then run the full browser/Rust/process/device acceptance matrix.

## 14. Explicit non-goals

This contract does not claim production readiness, forward secrecy, MLS/Double Ratchet, media E2EE, group calling, secure backup/key recovery, or a completed physical-device matrix. Those require separate specifications and acceptance evidence.

It also does not equate protocol ACK, RECEIVED, UNDERSTOOD, or CONSENTED.

## 15. Release gate

The communicator is not declared complete until:
- all mandatory acceptance tests pass on one identified HEAD;
- browser and Rust implementations agree on the same identity and state semantics;
- pending obligations survive process termination and are actually replayed;
- Relay deduplication is proven under retries and re-encryption;
- two independent processes and two physical devices complete the human cycle;
- evidence records are reproducible and no status is inferred from a UI snapshot alone.

**Core invariant:** `SAVED ≠ SENT ≠ TRANSPORT_ACKED ≠ RECEIVED ≠ UNDERSTOOD ≠ CONSENTED`.
