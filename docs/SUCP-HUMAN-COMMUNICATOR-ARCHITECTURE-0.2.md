# SUCP 0.2 — Human Communicator: Security, Identity & Continuity Architecture

**Status:** implementation RFC / proposed contract.  
**Branch:** `architecture/sucp-human-communicator-0.2`  
**Baseline:** SUCP 0.1 architecture, Rust `sucp-core`, browser LINK 0.7.0 client, Relay store, human receipts and durable transport journal.  
**Normative language:** MUST / MUST NOT / SHOULD / MAY are requirements for implementations of this RFC, not claims about current implementation.

## 0. Decision

The product is a human communication device, not merely a message transport. It MUST preserve a verifiable chain from a human action to a recipient-side durable fact and, separately, to explicit human understanding or consent.

Adopt proven mechanisms where they fit; do not invent cryptography:
- 1:1 asynchronous E2EE: evaluate a maintained Signal-compatible PQXDH + Double Ratchet implementation/profile. Do not label the current static-per-session P-256 ECDH construction as a ratchet or as forward-secret across message history.
- Groups: use IETF MLS (RFC 9420) when group E2EE is implemented; do not create a proprietary group key tree.
- WebRTC: use DTLS-SRTP / DataChannel security and ICE/TURN for transport; transport encryption does not replace end-to-end message authentication.
- Key management: use NIST SP 800-57 lifecycle principles (generation, activation, storage, rotation, revocation, recovery, destruction).
- Updates: use TUF-style role separation, threshold/root rotation and rollback protection before automatic trusted updates are production-enabled.
- Verification: combine executable state-machine tests, property/fuzz tests, crash injection and model checking of the small critical state machines.
- Accessibility: treat WCAG 2.2 AA as the baseline for every human receipt and trust ceremony.

No algorithm migration is authorized by this document alone. Crypto profile changes require a separate reviewed ADR, test vectors, interoperability fixtures and migration plan.

## 1. Product invariants

1. **Human identity is not a device key.** An account identity authorizes devices; each device has its own signing identity and lifecycle.
2. **Relay is untrusted.** It may delay, replay, reorder, duplicate, omit or expose routing metadata. It cannot create recipient evidence or human state.
3. **Transport facts are not human facts.** Relay acceptance, DataChannel send completion, device receipt, understanding and consent are distinct.
4. **At-least-once transport, idempotent effects.** Never claim exactly-once network delivery. Exactly-once application effect is only valid at a named transactional boundary.
5. **Durability precedes acknowledgement.** A receiver sends an ACK only after the acknowledged fact and deduplication identity are durably committed.
6. **No state regression.** Delayed callbacks and replay cannot move a message projection backwards.
7. **No implicit understanding or consent.** Only an explicit user action can create an UNDERSTOOD or consent event; UNDERSTOOD is not agreement.
8. **Recovery preserves identity.** Retries may create new transport attempts/envelopes, but must preserve the logical event identity and evidence lineage.
9. **Fail closed on identity conflict.** Same identifier with different immutable content or coordinates is a conflict, not a duplicate.
10. **Unknown is a valid verdict.** Missing proof, unsupported suite, stale trust data or incomplete recovery MUST remain UNKNOWN/UNVERIFIED, never silently PASS.

## 2. Trust boundaries and actors

| Actor / boundary | Trust assumption | Required control |
|---|---|---|
| Human operator | Can make mistakes or be coerced | Clear state labels, confirmation, accessible controls, no dark patterns |
| Browser/native device | May crash; may be compromised | OS/browser key protection, CSP/XSS controls, device revoke, local backup policy |
| Peer device | Authenticated only after pinned identity verification | Signature + account/device binding + trust ceremony |
| Relay/signaling service | Untrusted for content and truth | Opaque ciphertext, server-side quotas, replay/dedup, minimal metadata |
| TURN/network | Untrusted transport | End-to-end authenticated payload; retry-safe event identity |
| Update distribution | May be compromised or rollback | Signed metadata, role separation, expiry/version monotonicity |
| Backup destination | May leak, corrupt or roll back | Client-side encryption, authenticated manifests, freshness/restore checks |

Threat coverage MUST include STRIDE (spoofing, tampering, repudiation, information disclosure, denial of service, elevation of privilege) and privacy threats: relationship inference, timing/size leakage, contact discovery, device graph exposure and backup correlation.

## 3. Identity and trust lifecycle

### 3.1 Identity hierarchy

```text
Human / Account Identity
  └── Account signing root (offline or strongly protected)
       ├── Device A manifest entry
       │    ├── device signing key
       │    └── device session keys (ephemeral / rotating)
       ├── Device B manifest entry
       └── signed revocation / rotation events
```

- Account root authorizes device signing public keys through a signed, versioned device manifest.
- Each device key has `device_id`, algorithm/suite, created-at, status, manifest version and authorization proof.
- Session keys are never account identity and never survive beyond their defined session/epoch lifecycle.
- A Relay-provided key package is untrusted input. A valid self-signature proves possession, not that the key belongs to the intended human.
- First contact requires out-of-band fingerprint/SAS/QR comparison or an explicitly labelled unverified state.
- Device addition, key change, root rotation and revocation are visible, signed, versioned events.
- Lost-device recovery MUST NOT silently trust a replacement device.

### 3.2 Trust ceremony

The UI MUST show:
- human-readable contact/account label;
- device name and stable fingerprint/SAS;
- whether the key is pinned, independently verified, transparency-checked, changed, revoked or unknown;
- exact consequences of accepting a new key.

QR/SAS is a human comparison mechanism, not a cryptographic substitute. A key change MUST pause sensitive delivery or show an explicit policy-driven warning until resolved.

### 3.3 Key transparency (future gate)

Introduce a transparency interface only after the identity manifest is stable:
- append-only Merkle log of signed manifest heads;
- inclusion proof for a device/key event;
- consistency proof between observed tree heads;
- independent witnesses/gossip to detect split views.

A Merkle inclusion proof alone does not prevent a malicious log from showing different views. UI state must distinguish `not checked`, `verified`, `inconsistent` and `unavailable`. Do not claim transparency before independent gossip/witness checks exist.

## 4. Event identity and causality

Keep the existing three-level distinction and make it normative:

| Identifier | Meaning | Lifetime |
|---|---|---|
| `logical_event_id` / current `event_id` | One immutable logical fact (message or receipt) | Stable across retry, reconnect and re-encryption |
| `attempt_id` | One sender-side transmission attempt | New for each attempt |
| `transport_event_id` | One receiver-observed transport fact / coordinate binding | Stable for the exact transport coordinates; distinct across new sessions |
| `ack_id` | One logical ACK fact | Stable across retransmission of that ACK |

An ID MUST never be reused for different immutable content. A retry in a fresh session retains `event_id`, receives a new `attempt_id`, new session/epoch/sequence and a new `transport_event_id`.

Causal metadata is additive and versioned:
- `causal_parent_ids[]`: events that must precede this event;
- `reply_to`: logical event being answered;
- `supersedes`: prior event explicitly replaced by a correction;
- `sender_sequence`: monotonic per sender device and conversation;
- `created_at`: display/audit metadata only, never authoritative ordering.

Do not introduce vector clocks until multi-device concurrent authoring needs them. For multiple devices, define a per-device sequence plus explicit causal parents first; use a deterministic partial-order projection and preserve concurrent branches rather than inventing a total order.

## 5. Delivery and receipt state machine

### 5.1 Separate state machines

```text
LOGICAL MESSAGE
  CREATED -> OUTBOX_DURABLE -> ATTEMPTED -> RECEIVED_PROVEN

TRANSPORT ATTEMPT
  PREPARED -> SENT_TO_TRANSPORT -> REMOTE_ACK_OBSERVED
           -> ACK_DURABLE -> RETIRED

RECIPIENT EVIDENCE
  ENVELOPE_AUTHENTICATED -> INBOX_DURABLE -> RECEIPT_SIGNED
                         -> RECEIPT_OUTBOX_DURABLE -> RECEIPT_ACKED

HUMAN STATE (independent)
  no claim -> RECEIVED -> UNDERSTOOD
                         (explicit recipient action only)

CONSENT (separate event)
  no consent -> explicit, scoped consent / refusal / withdrawal
```

The display may project a concise state, but it MUST retain the evidence that supports it. A transport ACK can retire only the exact attempt/control item it authenticates; it cannot set RECEIVED or UNDERSTOOD.

### 5.2 Durable receiver transaction

For an incoming authenticated event, one SQLite/IndexedDB transaction MUST commit:
1. immutable logical inbox record;
2. replay/dedup identity and immutable-content digest;
3. transport-event row with exact coordinates;
4. any local application effect that can share this transaction;
5. pending ACK record.

Only after transaction completion may the receiver emit the transport ACK. If the external effect cannot share the transaction, use a durable effect/outbox record and an idempotency key; do not claim atomic exactly-once effects.

### 5.3 ACK binding

An ACK MUST bind at least:
- protocol/version and ACK type;
- `ack_id`;
- `logical_event_id`;
- `attempt_id` when acknowledging a particular attempt;
- `transport_event_id` when acknowledging a transport fact;
- sender and receiver device identities;
- conversation/session/epoch/direction/sequence as applicable;
- digest of the canonical acknowledged bytes;
- signature by the acknowledging device.

Validation MUST check signature, direction, peer identity, conversation, IDs, digest and state. An ACK with missing or mismatched attempt binding MUST NOT retire an arbitrary outbox row.

Do not create infinite ACK-of-ACK chains. Retransmit the same logical ACK; receiver dedup makes replay safe.

## 6. Recovery contract

On startup, each device MUST reconcile durable state before accepting new user-visible send actions:

1. Open durable store; run schema migration transactionally.
2. Validate schema version, integrity and required indexes.
3. Load pending logical outbox items and pending receipt/ACK items.
4. Load unretired attempts and transport events.
5. Reconcile ACK records by exact IDs and digests; never infer an ACK from a send callback.
6. Requeue unresolved logical events with fresh cryptographic session material and new attempt/transport IDs where required.
7. Re-emit pending receiver ACKs only after verifying the original durable inbox/evidence row.
8. Rebuild UI projections from durable evidence; do not treat a stale in-memory snapshot as source of truth.
9. Record recovery outcome and unresolved conflicts; do not silently discard orphaned rows.

Crash matrix required at minimum:
- before outbox commit;
- after outbox commit / before send;
- after transport send / before sender metadata commit;
- after receiver authentication / before inbox commit;
- after inbox commit / before ACK send;
- after ACK send / before ACK-sent marker;
- after ACK received / before sender ACK commit;
- after sender ACK commit / before UI projection.

Expected behavior is at-least-once retransmission with idempotent durable effects. Every crash case must converge or remain explicitly pending/UNKNOWN; no false success.

## 7. Cryptographic evolution

Current compatibility baseline documents Ed25519 device signatures, ephemeral P-256 ECDH, HKDF-SHA-256 and AES-256-GCM in the JS/Rust session profile. It also documents epoch-0-only behavior and the absence of a reviewed production Double Ratchet/MLS profile. Therefore:
- keep current wire profile labelled experimental and do not claim forward secrecy for message history;
- evaluate a maintained Signal-compatible 1:1 implementation for PQXDH + Double Ratchet;
- evaluate MLS RFC 9420 for group sessions;
- use domain separation, transcript binding, nonce uniqueness, authenticated metadata and strict suite/version negotiation;
- never add an ad-hoc key-update or ratchet protocol in this RFC;
- crypto migration requires independent review, known-answer vectors, JS/Rust/native compatibility tests, downgrade tests and an explicit migration/rollback strategy.

## 8. Relay contract

Relay stores opaque envelopes and minimal routing metadata. It MUST:
- deduplicate by logical event identity within the correct conversation/sender scope;
- accept exact duplicate publication idempotently;
- reject same logical ID with different canonical immutable digest as conflict;
- retain cursor semantics without treating cursor as proof of receipt;
- enforce global and per-conversation event/byte quotas, rate limits and retention;
- authenticate publishers and bind device/account scope;
- avoid plaintext, human receipt interpretation and consent inference;
- expose operationally honest persistence/backup/restore status.

Relay acceptance means only `RELAY_ACCEPTED`. It is not device receipt.

## 9. Storage, backup, deletion and updates

- Web: IndexedDB is durable application storage, not a secure enclave. Non-extractable WebCrypto keys reduce ordinary API export but do not protect against XSS or raw profile theft.
- Native: use OS-backed keystore/keychain where available; never store raw private keys beside SQLite.
- SQLite: WAL + FULL synchronous is a local durability configuration, not a backup guarantee. Test filesystem/container volume behavior and restore.
- Backup: client-side encrypt; authenticate manifest; bind schema/protocol version; detect rollback/stale snapshots; test restore on a clean device. Never upload plaintext identity secrets.
- Deletion: distinguish local content deletion, access revocation, cryptographic erasure, retention expiry and evidence retention. Define legal retention policy before claiming user deletion is complete.
- Updates: adopt TUF-style signed metadata, separated roles, threshold root rotation, expiry and rollback protection before unattended production updates.

## 10. Verification strategy

Every requirement is expressed as:
`claim -> implementation location -> test -> evidence -> verdict`.

Required techniques:
- unit tests for state transitions and identity binding;
- property-based tests for idempotency, ordering, parsing and state monotonicity;
- fuzzing for envelope, ACK, canonicalization and migration parsers;
- shared JS/Rust golden vectors for every signed/hashed wire object;
- crash injection with real process termination (SIGKILL on supported CI OS);
- model checking (TLA+ or equivalent) for outbox/ACK/recovery state machines;
- browser matrix Chromium, Firefox, WebKit with capability claims stated separately;
- security review of XSS/CSP, storage, key lifecycle, relay abuse and update path;
- accessibility checks against WCAG 2.2 AA for trust and receipt UI.

A green test suite is evidence for its tested boundary only. It is not a cryptographic audit or production certification.

## 11. Implementation map in this repository

| Contract | Existing implementation anchor | Required next work |
|---|---|---|
| Logical event / attempts / transport facts | `rust/crates/sucp-core/src/store.rs` (`logical_outbox`, `outbox_attempts`, `transport_events`) | exact ACK-to-attempt binding and startup replay worker |
| Browser durable inbox/projection | `СВЯЗЬ/SINGULYAR-LINK-0.7.0/public/sucp-client.js` (`LocalVault`, `acceptInbox`, `advanceMessageState`) | bind receipt/ACK records into atomic transaction; test concurrent duplicate receipt |
| Relay mailbox | `СВЯЗЬ/SINGULYAR-LINK-0.7.0/server/sucp/store.mjs` | durable logical-ID digest index and collision tests across restart |
| Cross-language wire contract | `rust/SUCP_JS_COMPATIBILITY.md`, `tests/fixtures/sucp-js-v1.json` | add ACK and identity-manifest vectors |
| Human facts | `СВЯЗЬ/SUCP-0.1/SUCP-HUMAN-RECEIPTS-v1.md`, `SUCP-RECEIPT-ACK-AND-OUTBOX-LIFECYCLE.md` | make the receipt ACK lifecycle executable end-to-end |
| Recovery | `СВЯЗЬ/SINGULYAR-LINK-0.7.0/tests/sucp-process-restart.e2e.mjs`, `tests/sucp-rust-js.e2e.mjs` | cover every crash boundary in §6 on exact HEAD |
| Current product claims | `СВЯЗЬ/SUCP-0.1/IMPLEMENTATION-STATUS.md` | refresh only from exact-head CI and runtime evidence |

This RFC does not assert that every listed anchor is complete. It maps the contract to code and names the missing proof.

## 12. Acceptance gates

**Gate A — reliable event delivery**
- one logical event survives retries/re-encryption with stable logical ID;
- attempts are distinct and ACK binds exact attempt/transport fact;
- duplicate and conflicting identities are distinguished;
- receiver ACK is emitted only after durable commit;
- SIGKILL matrix converges without false state.

**Gate B — human evidence**
- RECEIVED and UNDERSTOOD are separate signed facts;
- UNDERSTOOD requires explicit recipient action;
- receipt ACK cannot synthesize or regress human state;
- sender verifies and durably stores the exact signed receipt.

**Gate C — trust and identity**
- device manifest is signed by account authority;
- first-contact verification is visible and usable;
- rotation/revocation is auditable and survives recovery;
- unverified/changed/revoked keys cannot appear as verified.

**Gate D — production security**
- reviewed 1:1 and group crypto profiles;
- independent crypto/security review;
- secure backup/restore and key lifecycle;
- Relay quotas, retention, durable-volume and multi-process behavior tested;
- signed rollback-resistant updates;
- WCAG 2.2 AA trust/receipt flow.

No overall "100%" status is allowed while any gate is open. Report each gate separately with exact commit, test run, evidence and UNKNOWN where evidence is absent.

## 13. Immediate implementation order

1. Complete PR #246 exact-inbox/transport identity changes and obtain exact-head CI.
2. Add pending ACK recovery API/worker with a deterministic restart test.
3. Bind ACK to exact `attempt_id` and verify digest/device/direction.
4. Add Rust↔JS ACK golden vectors and live interoperability test.
5. Add Relay logical-ID digest deduplication and restart/collision tests.
6. Complete human receipt return path to sender.
7. Only then begin identity-manifest/key-transparency implementation.
8. Run threat review and crypto-profile selection before changing session cryptography.

**Product definition:** a communicator is complete only when a human action can be represented as an authenticated logical event, transported through untrusted infrastructure, durably witnessed by the recipient, explicitly acknowledged at the human layer where applicable, and recovered with the same verifiable history after faults—without conflating delivery, understanding or consent.
