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
| Real external agent transport | polymat-hive issue/workflows | Triage workflow is wired in caller PR #16 to invoke receipt builder + EIR GitHub adapter; merge + live execution are still UNKNOWN |

## Bridge contract

agent_message_bridge.py accepts only ASSIGNED or RUNNING input, resolves the exact capability_id already registered in EIR, creates an EIR Intent, and invokes a scoped Runtime containing only that capability and adapter. The existing Policy, verifier and ledger are reused.

consent_ref is a reference only; it never grants consent. Medium/high tasks still wait for the existing live Policy decision. Critical is blocked because the current EIR risk schema has no critical tier. A runtime CONFIRMED result is returned as PARTIAL until a separate auditor verdict exists. Thus executor output cannot self-promote to protocol SUCCESS.

The bridge writes append-only acceptance/result events and stores references and permission claims, not payload values. The declared permission list must name the resolved operation, but it is never treated as a grant; actual authorization remains in EIR Policy. Duplicate task IDs are suppressed before a second effect can occur. The exact capability and adapter are scoped to one Runtime invocation, so there is no silent fallback to a different capability.

## Explicit gaps / UNKNOWN

- No verified polymat-hive transport handshake is implemented by this slice.
- No separate auditor agent is wired; SUCCESS is intentionally unreachable here.
- Consent references are not resolved by the bridge; the existing human/policy path remains authoritative.
- Browser Adapter OS and Python EIR have separate registries; no false claim that one registry automatically populates the other.
- No critical-risk execution path exists.\n- Exactly-once is not claimed: the current caller serializes by issue, but the GitHub Issues API does not provide an atomic idempotency-key transaction for independent concurrent callers.

## Verification

Run from БИБЛИОТЕКИ/рантайм-намерений:

    python -m unittest discover -s tests -v
    python scripts/check.py

The bridge tests are added to the existing unittest discovery set. The existing pull-request conformance workflow is extended to run this package's test suite; no new push workflow is introduced. CI output, not this ADR, determines pass/fail.

## Receipt integration with Polymat-Hive

A reusable composite action now lives at `.github/actions/agent-message-validate`. It consumes the existing triage workflow's `reply.json`, applies the same label allowlist/fallback as the caller, and creates a complete Agent Message v0.1 receipt bound to the source issue URL and exact Actions run URL. It pins the source action by commit SHA, introduces no new token or secret, and marks the result `PARTIAL` with `PENDING` verdict.

The caller-side change is proposed in `rtynbirf/polymat-hive#16`: after the existing Copilot / local GGUF / heuristic path, the workflow creates the receipt and includes it in the issue comment. This is a concrete workflow-result → protocol-envelope → issue-comment transport. It is not yet a verified live handshake: PR #16 has not been merged or executed against a test issue. It does not invoke EIR's external-effect runtime or an independent auditor.

The receipt builder has Node tests in `ИНСТРУМЕНТЫ/test_agent_message_action.mjs`; the existing PR gate runs both protocol/action tests and EIR bridge tests.

## EIR-managed GitHub issue effect

The integration now includes `GitHubIssueAdapter` and `.github/actions/eir-agent-message-dispatch`. The caller workflow constructs a validated PARTIAL/PENDING receipt, then submits a separate ASSIGNED publication intent through the existing `agent_message_bridge.dispatch` and EIR Runtime. The runtime has one explicitly registered low-risk capability, one adapter, and a Policy granting only `github.issue.triage`.

The adapter performs the existing issue-label/comment operation through the GitHub Issues API. It does not treat HTTP acceptance as proof: it reads the issue labels and comments back and requires exactly one comment marker plus the requested labels. A stable result fingerprint is bound to the task ID. Replays with the same result are idempotent across workflow runs; a changed result under the same task ID fails closed instead of creating a second comment. A timeout after comment creation is recovered by readback. An unavailable readback remains UNKNOWN; no blind retry follows.

The action writes the SQLite evidence ledger, exports JSONL and a checkpoint summary, and the caller uploads these with the receipt as a 30-day Actions artifact. The issue comment links to the workflow run. The caller integration is in `rtynbirf/polymat-hive#16`; it is still a draft and has not run on a live test issue.

Interpretation boundary: EIR `CONFIRMED` means the intended GitHub issue effect was independently observed by readback. It does not certify the truth of the model's triage. The Agent Message therefore remains `PARTIAL` with `PENDING` verdict until a separate auditor is wired. The comment search is bounded to 2,000 comments; exceeding that bound returns UNAVAILABLE and blocks replay rather than assuming absence.

## Reproducible integration bundle

The existing PR conformance workflow now fetches the exact Polymat-Hive caller commit, verifies that both composite actions and `upload-artifact` are pinned to the declared full SHAs, then runs `scripts/build_agent_message_bundle.py`. The builder creates a deterministic ZIP with the selected source, tests, caller workflow, README, manifest and `SHA256SUMS`; it reopens the ZIP and verifies every listed digest before uploading the artifact. This is a draft handoff package, not a live-deployment claim.
