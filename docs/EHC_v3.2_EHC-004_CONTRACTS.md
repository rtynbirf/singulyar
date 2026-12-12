# EHC-004 — versioned contracts and API boundaries

**Status:** CONTRACT DRAFT v1.0; provider implementation and independent review pending.  
**Base:** PR #221 `SNG-COMM-PLAN/0.1`, `SNG-COMM-RECEIPT/0.1`, EHC-000 audit and ADR-EHC-001/002.  
**Compatibility rule:** do not replace the two existing SNG-COMM schemas. This package composes them and adds missing evidence contracts.

## 1. Contract inventory

| Requested contract | Canonical schema | Owner / source | What it proves | What it does not prove |
|---|---|---|---|---|
| AdapterTrustEvidence | [adapter-trust-evidence](../schemas/ehc/adapter-trust-evidence.schema.json) | Adapter OS trust provider | Verification result for a specific adapter manifest digest, publisher, certificate chain and revocation epoch | Registry membership or a self-asserted `verified` string is not cryptographic verification |
| CapabilitySnapshot | [capability-snapshot](../schemas/ehc/capability-snapshot.schema.json) | Existing AdapterRegistry/CapabilityModel | Versioned device/adapter capability claims with freshness and evidence references | Capability availability is not publisher trust or user permission |
| ConsentRecord | [consent-record](../schemas/ehc/consent-record.schema.json) | Separate durable consent authority (not ·53 by assumption) | Subject-, recipient-, purpose-, resource- and scope-bound grant/deny/revoke version | UI click, sender choice or cached boolean is not consent |
| HumanActionProof | [human-action-proof](../schemas/ehc/human-action-proof.schema.json) | Canonical identity/authenticator provider | One actor/device action bound to exact plan digest, recipient, purpose, scopes, nonce and expiry | Browser `isTrusted`, route object identity or sender consent is not proof |
| EHCPlan | [ehc-plan](../schemas/ehc/ehc-plan.schema.json) | EHC planner / PR #221 | Immutable composition of SNG message reference, existing route plan, capability/trust/consent references and selected route | A plan is not authorization, delivery or a bearer token |
| TransportReceipt | [transport-receipt](../schemas/ehc/transport-receipt.schema.json) | LINK/SUCP receiver and receipt verifier | Issuer-bound transport acceptance or recipient-device delivery evidence | Local execution, queueing, sender-side write or ACK without verified issuer does not mean delivered |
| FidelityReport | [fidelity-report](../schemas/ehc/fidelity-report.schema.json) | Semantic evaluator + reviewed corpus | Explicit assessment state, method/corpus provenance, losses and uncertainties | Empty loss list or model confidence does not prove semantic equivalence |
| DeletionReceipt | [deletion-receipt](../schemas/ehc/deletion-receipt.schema.json) | Provenance/deletion coordinator + stores | Per-target deletion/crypto-erasure outcome and unresolved provenance closure | A request accepted or one store deleted does not prove complete deletion |

The existing [SNG-COMM-PLAN/0.1](../schemas/sng-comm-plan-0.1.schema.json) and [SNG-COMM-RECEIPT/0.1](../schemas/sng-comm-receipt-0.1.schema.json) remain the canonical route enumeration and event-history contracts. EHCPlan composes the former; TransportReceipt is the verifiable transport proof referenced by the latter. No second message, adapter registry or transport protocol is introduced.

## 2. Canonicalization and plan binding

- `EHCPlan.planDigest` is `sha256:` + lowercase SHA-256 of RFC 8785 JCS canonical UTF-8 JSON for the EHCPlan object with the `planDigest` member omitted.
- The digest binds messageRef, sender, recipient, purpose, selected route, full routePlan, capability snapshot refs, adapter trust refs, consent refs, human-action reference, policy digest, creation and expiry.
- Changing any bound field requires a new plan ID and digest and a fresh human action proof.
- All timestamps are RFC 3339 date-time strings normalized to UTC with millisecond precision for emitted events. Consumers must reject invalid or expired timestamps; they must not silently repair them.
- Digests identify content, not authority. Signature/issuer verification remains a provider responsibility.

## 3. State and fail-closed semantics

### 3.1 Adapter trust

`verified` is accepted only when the configured trust provider validates the exact manifest digest, publisher identity, certificate chain, signature algorithm, expiry and current revocation epoch. `invalid`, `unknown`, `expired`, `revoked`, stale revocation data or provider timeout block execution. A CapabilitySnapshot may carry a null trustEvidenceRef to describe an unverified adapter; that route remains unavailable.

### 3.2 Consent

Consent version is monotonically increasing per consentId. A newer deny/revoke supersedes all older grants. Grant requires non-null grantedAt and null revokedAt; revoke requires revokedAt. Consent lookup is exact on subject, recipient, purpose, resource and scope. Wildcard semantics are not implicit in this contract. The authority must serialize revoke against execution and provide a durable audit event. Until that provider exists, cross-device side effects remain blocked.

### 3.3 Human action

Proof is one-use and short-lived. Verifier checks actor/device identity, exact plan digest, recipient, purpose, scopes, nonce uniqueness and expiry. A proof for one route/plan cannot authorize a modified plan. Browser gesture may initiate proof acquisition but is not itself the proof.

### 3.4 Plan lifecycle

`draft → presented → selected → authorized → executing → completed` with terminal alternatives `rejected`, `expired`, `invalidated`. The route status vocabulary remains the existing four values. `unavailable` is not executable; `outside_preferences` requires explicit choice and policy approval; `needs_consent` requires every required subject's active consent. Any changed capability revision, adapter digest, revocation epoch, policy digest, recipient, consent version or plan expiry invalidates authorization.

### 3.5 Transport receipt

Only `transport_accepted` and `delivered` are transport events. Acceptance issuer role must be `transport`; delivery issuer role must be `recipient_device`. The proof must bind eventId, messageId, planDigest, recipientId and sessionRef. The receipt verifier, not the sender, decides whether evidence is valid, replayed, expired or unknown. Perceived/understood remain separate human evidence in SNG-COMM-RECEIPT/0.1 and cannot be inferred here.

### 3.6 Fidelity

Default status is `NOT_ASSESSED`. PASS/FAIL requires a validated method, human-reviewed corpus, assessor, timestamp and evidence reference. Missing method/corpus, unreviewed corpus or unsupported language means NOT_ASSESSED/INCONCLUSIVE, never PASS. Scores are deliberately absent from this v1 contract until a calibrated, independently reviewed methodology exists.

### 3.7 Deletion

`complete` is permitted only when provenance closure is complete, all known targets are deleted or crypto-erased, and completedAt is present. Any unreachable processor, unknown edge, immutable retained backup or pending target yields partial/pending/retained/unknown. Stop-processing and queue cancellation precede provenance traversal and deletion. The receipt records per-target outcomes; it must not claim global deletion beyond the declared storage scope.

## 4. API surface (provider-neutral)

These are interface contracts, not implementations. Provider adapters are injected; EHC must not open another database or implement a second trust/identity/transport stack.

- `AdapterTrustProvider.verify(adapterId, manifestDigest, snapshotRevision) → AdapterTrustEvidence`
- `CapabilityProvider.snapshot(subjectDeviceId) → CapabilitySnapshot`
- `ConsentAuthority.get(subjectId, recipientId, purpose, resource, scopes) → ConsentRecord[]`
- `ConsentAuthority.revoke(consentId, expectedVersion, actionProof) → ConsentRecord`
- `HumanActionVerifier.verify(proof, expectedPlanDigest, expectedActor, expectedRecipient) → VALID | INVALID | UNKNOWN | EXPIRED | REPLAYED`
- `EHCPlanner.createPlan(messageRef, routePlan, snapshots, evidenceRefs, policy) → EHCPlan`
- `Transport.send(messageRef, selectedRoute, planDigest, idempotencyKey) → accepted | rejected | unknown`
- `ReceiptVerifier.verify(TransportReceipt) → verified | invalid | unknown | expired | replayed`
- `FidelityEvaluator.assess(sourceRef, derivedRefs, method, corpus) → FidelityReport`
- `DeletionCoordinator.stopAndDelete(sourceArtifactId, scope, actionProof) → DeletionReceipt`

Every provider response must identify provider/version and return structured status. Timeout, stale cache, malformed schema, unsupported version and unavailable authority map to UNKNOWN and block side effects.

## 5. Error taxonomy

| Code | Meaning | Retry |
|---|---|---|
| `EHC_SCHEMA_INVALID` | malformed or unsupported contract version | no; fix input |
| `EHC_TRUST_UNKNOWN` / `EHC_TRUST_REVOKED` | trust proof missing, stale or revoked | after trust provider refresh/re-approval |
| `EHC_CAPABILITY_STALE` | snapshot expired or revision changed | refresh and re-plan |
| `EHC_CONSENT_REQUIRED` / `EHC_CONSENT_REVOKED` | scope absent or revoked | only after subject action |
| `EHC_ACTION_INVALID` / `EHC_ACTION_REPLAYED` | proof mismatch, expired or reused | obtain new human proof |
| `EHC_PLAN_INVALIDATED` | digest-bound input changed | create new plan and reconfirm |
| `EHC_TRANSPORT_UNKNOWN` | no verified transport outcome | retry same idempotency key under transport contract |
| `EHC_RECEIPT_INVALID` / `EHC_RECEIPT_REPLAYED` | invalid/replayed evidence | no state advancement |
| `EHC_FIDELITY_UNASSESSED` | no validated assessment | continue only with explicit declared-loss policy |
| `EHC_DELETE_INCOMPLETE` | unresolved targets or provenance edges | retain pending state and retry eligible targets |

## 6. Compatibility and rollout

1. Additive only: do not rename or silently change SNG-COMM-PLAN/0.1 or SNG-COMM-RECEIPT/0.1.
2. Unknown fields are rejected by these v1 schemas; new fields require a new minor/major schema ID and compatibility review.
3. Persisted contract records include protocol ID and schema version; consumers reject unknown major versions.
4. Existing PR #221 runtime WeakSet objects remain in-process capabilities, not durable signed tokens. Do not serialize/rehydrate them as trusted.
5. The schemas define data shape; they do not implement providers, cryptographic verification, durable storage, transactional revocation, transport or deletion.

## 7. EHC-004 acceptance criteria

- [ ] All eight requested contracts have versioned JSON Schema IDs.
- [ ] Existing SNG-COMM plan/receipt contracts are referenced, not forked.
- [ ] Fail-closed conditions are machine-readable where possible.
- [ ] PASS fidelity requires validated method + human-reviewed corpus + evidence.
- [ ] Complete deletion requires complete provenance closure and per-target deletion.
- [ ] Consent and human action remain separate proofs.
- [ ] Plan digest binds the exact execution context.
- [ ] Contract tests run in CI and read exact committed files.
- [ ] Provider implementation remains explicitly pending until integrated and tested.
