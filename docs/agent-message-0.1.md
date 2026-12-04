# Agent Message Protocol v0.1

**Status:** implementation draft; not yet a production integration.  
**Canonical relation:** extends the existing intent/result envelope and evidence contract; does not replace the six external-action states in `js/контракты.js` or `js/внешние-действия.js`.

## Purpose in plain language

A person states what they want. Singulyar finds an existing permitted capability. An agent receives a bounded task and returns a draft, evidence, limitations and unknowns. A different auditor may challenge the result. The person retains the decision.

## Lifecycle

`ASSIGNED → RUNNING → PARTIAL | SUCCESS | FAILED | BLOCKED | NOT_FOUND | UNVERIFIED | UNKNOWN`

- `NOT_FOUND` means a bounded search was performed and its evidence is attached; it does not prove universal absence.
- `UNVERIFIED` means a claim or capability exists but has not passed the required check.
- `BLOCKED` means policy, consent or permissions prevent execution.
- `PARTIAL` means useful work exists but acceptance conditions are not all met.
- `SUCCESS` requires artifacts, evidence and an independent `PASS`.
- `UNKNOWN` is a valid outcome, not a failure to be hidden.

The protocol lifecycle is separate from the existing six external-action states (not ready, ready, live, denied, expired, revoked).

## Envelope fields and permission rules

See `agent-message-0.1.schema.json`. Every message carries a schema version and trace ID. Permission names must be explicit: wildcard permissions such as `*` and `scope:*` are rejected by both the JavaScript validator and JSON Schema. An empty permission list grants no action.

Consent is referenced, never fabricated. Medium, high and critical risk require a non-empty reference to an existing consent/policy decision. A reference is evidence of linkage, not proof that the consent is authentic or still valid; the adapter/policy gate must resolve and verify it before execution.

Context is referenced rather than copied wholesale. Artifacts and evidence are references with stable identities.

## Safety and authority

1. Default-deny: unknown capability or permission cannot execute.
2. The executor cannot widen its own permissions.
3. Medium/high/critical actions require the existing consent/policy mechanism; this protocol does not create consent.
4. Executor and auditor identities must differ for PASS (checked by the JS validator; JSON Schema alone cannot enforce cross-field identity inequality).
5. A PASS requires an audit reference; evidence-less SUCCESS is invalid.
6. Messages must not contain credentials, tokens, private keys or raw secrets.
7. Retry handling and idempotency belong to the concrete adapter; a repeated task ID must not repeat a side effect.
8. History is append-only at the evidence-ledger layer; corrections add a new event.

## What this implementation currently does

- Provides a pure JavaScript envelope validator that checks every canonical required field.\n- Provides a reusable composite action that turns the existing Polymat-Hive triage output into a provenance-bound PARTIAL receipt.\n- Provides an EIR-backed GitHub Issues adapter that publishes labels/comments through the existing Policy, Runtime, verifier and SQLite evidence ledger.
- Rejects wildcard permissions and requires a consent reference for elevated risk classes.
- Validates core fields, lifecycle states, artifacts, evidence, explicit unknowns and independent PASS constraints.
- Has adversarial unit tests.

## What it does not do yet

- It does not discover or invoke agents.
- It does not grant GitHub permissions or run workflows.
- It does not implement a durable evidence ledger.
- It does not yet prove a live end-to-end integration with polymat-hive; caller PR #16 is pending merge and a real test-issue run.\n- EIR CONFIRMED verifies the GitHub side effect by readback, not semantic truth; the Agent Message remains PARTIAL/PENDING until independent audit.
- It does not resolve consent references or enforce actual adapter permissions; the existing policy gate must do that.
- It does not claim that a GitHub Actions run succeeded merely because it was triggered.

## Verification

Run:

```bash
node --test ИНСТРУМЕНТЫ/test_agent_message.mjs ИНСТРУМЕНТЫ/test_agent_message_action.mjs\npython3 -m unittest discover -s БИБЛИОТЕКИ/рантайм-намерений/tests -v
node --check js/agent-message.js
```

This draft is ready for review, not for automatic production activation.
