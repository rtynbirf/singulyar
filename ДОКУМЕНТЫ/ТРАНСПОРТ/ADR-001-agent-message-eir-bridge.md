# ADR-001 · Agent Message bridge into Emergent Intent Runtime

Status: implementation slice / review. Decision: reuse the existing EIR Runtime, Capability, Policy, PostconditionVerifier and EvidenceLedger. Do not create a second orchestrator, permission registry, verifier or ledger.

## Discovery against rumu

| Layer | Existing implementation | Finding |
|---|---|---|
| Intent contract | БИБЛИОТЕКИ/рантайм-намерений/schemas/intent.schema.json | Present: operation, payload, expected postcondition, risk, consent flag, hard constraints |
| Capability contract | БИБЛИОТЕКИ/рантайм-намерений/schemas/capability.schema.json | Present: capability_id, operation, adapter_id, risk ceiling, offline/local/idempotent |
| Execution | БИБЛИОТЕКИ/рантайм-намерений/src/singulyar_runtime.py | Present: policy check, capability filtering, adapter execution, postcondition verification |
| Recovery | same runtime | Present: PRESENT/ABSENT/UNAVAILABLE; no blind retry; idempotency |
| Evidence | БИБЛИОТЕКИ/рантайм-намерений/src/sqlite_ledger.py | Present: SQLite append events, hash-chain verification, external checkpoint caveat |
| Browser adapter registry/router | БИБЛИОТЕКИ/adapter-os/src/core.mjs | Present, separate browser-side adapter model; not the durable execution runtime |
| Agent message envelope | data/контракты.json candidate | Candidate identified; prior standalone validator did not bridge it to EIR |
| External actions | js/внешние-действия.js | Separate six-state user-device contract; left unchanged |
| Real external agent transport | polymat-hive issue/workflows | UNKNOWN until workflow inputs/outputs and a real dispatch/return are traced |

## Bridge contract

agent_message_bridge.py accepts only ASSIGNED or RUNNING input, resolves the exact capability_id already registered in EIR, creates an EIR Intent, and invokes a scoped Runtime containing only that capability and adapter. The existing Policy, verifier and ledger are reused.

consent_ref is a reference only; it never grants consent. Medium/high tasks still wait for the existing live Policy decision. Critical is blocked because the current EIR risk schema has no critical tier. A runtime CONFIRMED result is returned as PARTIAL until a separate auditor verdict exists. Thus executor output cannot self-promote to protocol SUCCESS.

The bridge writes append-only acceptance/result events and stores references and permission claims, not payload values. The declared permission list must name the resolved operation, but it is never treated as a grant; actual authorization remains in EIR Policy. Duplicate task IDs are suppressed before a second effect can occur. The exact capability and adapter are scoped to one Runtime invocation, so there is no silent fallback to a different capability.

## Explicit gaps / UNKNOWN

- No verified polymat-hive transport handshake is implemented by this slice.
- No separate auditor agent is wired; SUCCESS is intentionally unreachable here.
- Consent references are not resolved by the bridge; the existing human/policy path remains authoritative.
- Browser Adapter OS and Python EIR have separate registries; no false claim that one registry automatically populates the other.
- No critical-risk execution path exists.

## Verification

Run from БИБЛИОТЕКИ/рантайм-намерений:

    python -m unittest discover -s tests -v
    python scripts/check.py

The bridge tests are added to the existing unittest discovery set. The existing pull-request conformance workflow is extended to run this package's test suite; no new push workflow is introduced. CI output, not this ADR, determines pass/fail.
