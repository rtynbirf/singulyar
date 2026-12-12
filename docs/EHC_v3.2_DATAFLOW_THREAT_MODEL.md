# EHC-002 — data-flow inventory и threat model

Статус: DESIGN / threat validation pending. Baseline: main SHA fd5c110b768761b0353b04c84451d3ea19fb1f7a. См. EHC_v3.2_SEQUENCE_FLOWS.md и ADR-EHC-001…003.

Инвентаризация основана на проверенном коде и audit. Неизвестные deployment stores/processors не считаются существующими или защищёнными без проверки.

## 1. Data-flow inventory

| ID | Данные | Поток и подтверждённая граница | Чувствительность / обязательный контроль |
|---|---|---|---|
| DF-01 | Исходное сообщение | UI → SNG-MSG/1, БИБЛИОТЕКИ/ткань/сообщение.mjs | User content; message ID/digest/provenance, минимизация |
| DF-02 | Исходные media bytes | Capture/import → SNG-P2P/1 protocol + manifest | Может содержать sensitive data; object integrity не доказывает encryption |
| DF-03 | Производные представления | Source → OCR/transcript/translation/TTS/AAC/Braille adapters; Adapter OS core/basic/contracts | Наследуют sensitivity источника; provenance edge, declared loss, retention |
| DF-04 | Capability/health snapshots | Adapter OS → EHC planner | Утечки device/permission context; revision, freshness, least disclosure |
| DF-05 | Adapter manifests/trust | Publisher/registry → trust verifier | Production trust root/revocation не найден; signature, digest, expiry, epoch |
| DF-06 | Identity/device proofs | Gate 2/SUCP → EHC | PR #174 only; subject/device binding, no secret logging |
| DF-07 | Human-action proof | UI/authenticator → EHC | Production verifier не найден; one-use, plan digest, recipient, purpose, nonce, expiry |
| DF-08 | Consent/revocation | Subject → consent authority → EHC | Durable authority не найден; scoped record, monotonic version, race serialization |
| DF-09 | Plan/route metadata | Planner → UI/executor | PR #221 only; integrity, expiry, adapter/policy/capability digests |
| DF-10 | Send intent/outbox | Executor → LINK/SUCP mailbox | Durable mailbox partial/PR-only; stable event ID, idempotency, crash safety |
| DF-11 | Session keys/ciphertext/nonces | SUCP session → network/client | SUCP experimental; key lifecycle/recovery gaps; keys excluded from logs |
| DF-12 | Transport receipts | LINK/SUCP receiver → receipt verifier | E2E proof not integrated; issuer/session/recipient/event/freshness binding |
| DF-13 | Perceived/understood | Receiver UI/person → receipt verifier | Separate explicit evidence; never infer from ACK/read/open/ML |
| DF-14 | Audit/security events | Providers/EHC → audit store | Durable EHC audit store not confirmed; tamper evidence, minimization, retention |
| DF-15 | Provenance/deletion index | Processors/stores → deletion coordinator | Graph/coordinator not found; source-to-derived closure |
| DF-16 | Backups/caches/exports/external processors | Stores/vendors → deletion coordinator | Runtime inventory incomplete; unknown targets remain unresolved |

### Required metadata per persisted artifact

Stable artifact ID and digest; source IDs; transformation ID/version and adapter identity; subject/owner and purpose; creation/expiry/retention; storage/processor identifier and deployment boundary; encryption key reference (never raw key); consent/policy references; deletion state and receipt reference. Missing legacy metadata remains UNKNOWN, not guessed.

## 2. Trust boundaries

1. Human ↔ UI: gesture is not identity or another subject's consent.
2. UI ↔ planner: validate inputs; bind plan digest to message, recipient, adapters, transformations, policy/capability revisions and declared losses.
3. EHC ↔ Adapter OS: capability snapshot is an adapter claim, not publisher trust.
4. EHC ↔ identity: result bound to subject/device and freshness.
5. EHC ↔ consent: check subject + recipient + purpose + resource + scopes + expiry/revocation.
6. EHC ↔ LINK/SUCP: public versioned API only; no direct access to internal IndexedDB/Rust storage.
7. Receiver ↔ receipt verifier: authenticate evidence and bind event/message/session/recipient.
8. Processor ↔ provenance/deletion: every derived artifact registered; unknown processor means unresolved deletion obligation.

## 3. Threat model

Likelihood/impact are initial engineering judgments, not incident statistics. P0 blocks production cross-device execution.

| ID | Threat | L/I | Priority | Control/owner | Negative test |
|---|---|---|---|---|---|
| T-01 | Spoofed actor/device | M/Critical | P0 | Gate 2/SUCP identity | wrong key, subject or device, revoked device → reject |
| T-02 | Replay action/send/receipt | M/High | P0 | nonce, expiry, idempotency, sequence; EHC/SUCP | replay and altered payload with same key → reject |
| T-03 | Protocol/adapter downgrade | M/High | P0 | policy floor, explicit choice, capability digest | stale protocol cannot become READY |
| T-04 | Confused deputy: rights of A used for another recipient/purpose | M/Critical | P0 | plan-bound identity/action/consent | mutate recipient/purpose after confirmation → reject |
| T-05 | Stale capability / TOCTOU | H/High | P0 | revision/freshness recheck before side effect | change adapter health/permission after confirmation → abort |
| T-06 | Consent revoke race | M/Critical | P0 | durable authority + serialized linearization | race revoke against execute; no side effect after revoke commit |
| T-07 | Malicious/tampered adapter | M/Critical | P0 | signed manifest, digest, revocation; Adapter OS trust provider | tamper/wrong issuer/expired/revoked/rollback → fail closed |
| T-08 | Privacy leak through logs/telemetry/probes | M/High | P1 | minimization, redaction, opt-in telemetry | secret canary absent from logs/metrics/traces |
| T-09 | False delivery/perception/understanding | M/High | P0 | separate issuers and proof types | forged client ACK cannot produce delivered; ACK cannot produce perceived |
| T-10 | Deletion resurrection from cache/backup/retry | M/Critical | P0 | stop-processing, provenance closure, tombstone/crypto erase | delete → restart/restore/retry; access must remain blocked |
| T-11 | Hostile media parser/adapter output | M/High | P1 | sandbox, limits, content validation | oversized/malformed/decompression bomb rejected safely |
| T-12 | Session compromise/key substitution/rollback | M/Critical | P0 | canonical SUCP lifecycle and authenticated handshake | MITM, key substitution, old epoch/recovery rollback → reject |
| T-13 | Receipt reordering/causal forgery | M/High | P1 | causal parent, monotonic sequence, issuer verification | reordered event or unknown predecessor remains invalid |
| T-14 | Fidelity overclaim | H/High | P0 | NOT_ASSESSED default, reviewed corpus, explicit UNKNOWN | missing corpus/annotations never yields PASS |
| T-15 | Consent/identity/audit provider outage or stale state | M/Critical | P0 | fail closed, durable read-after-write, freshness | timeout/stale cache → no side effect |
| T-16 | Local BroadcastChannel mistaken for remote delivery | M/High | P0 | explicit transport scope; LINK/SUCP only | local channel cannot issue network-delivered receipt |

## 4. P0 production blockers

- Identity/device verifier and plan-bound human-action proof.
- Durable consent authority with tested revoke-vs-execute semantics.
- Adapter publisher trust root, manifest verification and revocation.
- LINK/SUCP security/key lifecycle review and durable mailbox/restart.
- Receiver-authenticated transport receipts; no inferred perception/understanding.
- Stop-processing, provenance graph and deletion coordinator for managed stores.
- Explicit policy for UNKNOWN Fidelity and declared semantic losses.

P1 before broad adapter ecosystem: sandboxing/resource limits; privacy-safe observability; causal event ordering/receipt rehydration; human-reviewed multilingual/accessibility corpus.

## 5. Evidence matrix

| Test family | Minimum negative/edge cases | Evidence |
|---|---|---|
| Identity | wrong subject/device/key, revoked, stale epoch | verifier report + fixtures |
| Human action | wrong plan/recipient, expired, replay | signed test vectors |
| Consent | scope mismatch, expiry, revoke race, timeout | transaction trace + race test |
| Adapter trust | tamper, wrong signer, rollback, revocation, stale snapshot | manifest fixtures |
| Transport | offline, duplicate, reordered, lost ACK, restart, two clients | exact-head E2E report |
| Receipts | forged issuer, stale proof, invalid causal predecessor | verifier fixtures |
| Fidelity | omitted/added/negated proposition, actor/quantity/time change, UNKNOWN | reviewed corpus report |
| Deletion | queued job, worker lease, cache, backup, unreachable processor, restore | per-target deletion receipts |
| Privacy | secret canary in logs/traces/errors | automated scan |

## 6. G0 review checklist

- [ ] Data-flow owners confirmed against code and deployment config.
- [ ] Storage/backup/cache/external processor inventory completed; unknowns assigned.
- [ ] Threats T-01…T-16 reviewed by implementer and security reviewer.
- [ ] Every P0 threat maps to a blocking control and negative test.
- [ ] Fail-closed has user-visible reason and recovery path.
- [ ] No credential, key, raw sensitive media or full message body in telemetry by default.
- [ ] Cross-device delivery is never inferred from local BroadcastChannel.
- [ ] G0 decisions recorded before EHC-004 contracts are frozen.

## 7. Limitations

No runtime deployment/storage inventory or penetration test was executed. Likelihood/impact ratings are qualitative judgments. Controls are requirements unless explicitly tied to confirmed code. This is not a security certification.

Вывод: data-flow inventory and threat model are drafted; G0 remains OPEN until owner/deployment review, threat review and EHC-004 contract freeze.
