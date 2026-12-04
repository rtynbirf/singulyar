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

## Envelope fields

See `agent-message-0.1.schema.json`. Every message carries a schema version and trace ID. Permission names are declared, not inferred. Consent is referenced, never fabricated. Context is referenced rather than copied wholesale. Artifacts and evidence are references with stable identities.

## Safety and authority

1. Default-deny: unknown capability or permission cannot execute.
2. The executor cannot widen its own permissions.
3. Medium/high/critical actions require the existing consent/policy mechanism; this protocol does not create consent.
4. Executor and auditor identities must differ for PASS.
5. A PASS requires an audit reference; evidence-less SUCCESS is invalid.
6. Messages must not contain credentials, tokens, private keys or raw secrets.
7. Retry handling and idempotency belong to the concrete adapter; a repeated task ID must not repeat a side effect.
8. History is append-only at the evidence-ledger layer; corrections add a new event.

## What this implementation currently does

- Provides a pure JavaScript envelope validator.
- Validates core fields, lifecycle states, artifacts, evidence, explicit unknowns and independent PASS constraints.
- Has adversarial unit tests.

## What it does not do yet

- It does not discover or invoke agents.
- It does not grant GitHub permissions or run workflows.
- It does not implement a durable evidence ledger.
- It does not constitute end-to-end integration with polymat-hive.
- It does not claim that a GitHub Actions run succeeded merely because it was triggered.

## Verification

Run:

```bash
node --test ИНСТРУМЕНТЫ/test_agent_message.mjs
node --check js/agent-message.js
```

This draft is ready for review, not for automatic production activation.
