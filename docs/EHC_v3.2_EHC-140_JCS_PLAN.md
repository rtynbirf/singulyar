# EHC-140 — RFC 8785 JCS serialization and EHCPlan digest

**Status:** implementation slice submitted for CI; no production route-executor integration is claimed.  
**Base:** EHC-130 PR #233 → EHC-110/120 PR #232 → EHC-004 PR #231.

## Contract preserved

The canonical contract remains `EHC-PLAN/1.0` from `schemas/ehc/ehc-plan.schema.json`. The existing `routePlan` reference to `SNG-COMM-PLAN/0.1` is unchanged. The digest algorithm identifier remains `sha-256+jcs-rfc8785`.

## Implementation

`БИБЛИОТЕКИ/ehc/providers/ehc-plan.mjs` exports:

- `canonicalizeJCS(value)` — deterministic RFC 8785 canonical JSON serialization for I-JSON values. Object property names are sorted by UTF-16 code units; array order is preserved; ECMAScript number serialization is used; negative zero becomes zero. Non-finite numbers, undefined/functions/symbol values, lone surrogates, sparse arrays, accessors, symbol keys, cycles and non-plain objects are rejected rather than silently coerced.
- `digestEHCPlan(planWithoutDigest)` — SHA-256 over UTF-8 JCS bytes, returning `sha256:<lowercase hex>`. It rejects an already-present `planDigest`, unsupported protocol and unsupported digest algorithm.
- `createEHCPlan(planWithoutDigest)` — creates a new plan with the computed digest and freezes the returned top-level object.
- `verifyEHCPlan(plan)` — removes `planDigest`, recomputes the digest and compares it; returns structured VALID/INVALID. This detects any mutation to any digest-bound field, including recipient, purpose, route, consent refs, trust refs, policy and expiry.

Digest rule: `planDigest = "sha256:" + hex(SHA-256(UTF8(JCS(EHCPlan minus planDigest))))`.

## Test coverage

`ИНСТРУМЕНТЫ/test_ehc_140_jcs_plan.mjs` covers recursive key ordering, array order, number serialization, invalid I-JSON values, invalid Unicode, cycles, accessors, digest creation, digest verification, changed-field detection, unsupported algorithms and malformed/missing digests.

`ИНСТРУМЕНТЫ/test_ehc_vertical_slice.mjs` now uses the EHC-140 provider instead of its previous local ad-hoc canonicalizer for the EHCPlan digest, and asserts that a changed recipient invalidates the plan digest.

CI workflow includes the new test file and syntax-checks the provider.

## Security and scope notes

A digest is an integrity identifier, not a signature, identity proof, authorization decision or protection against an attacker who can rewrite both plan and digest. HumanActionProof and provider trust remain separate checks. `Object.freeze` is shallow; callers should treat plans as immutable values and verify the digest at every trust boundary. The canonicalizer is a focused implementation and must be checked against the complete RFC 8785 conformance corpus before making a standards-conformance claim. No such claim is made here.

The current vertical slice uses test fixtures. EHC-140 does not yet connect plan verification to the production Adapter OS executor or real LINK/SUCP transport; that belongs to EHC-150/160.
