# EHC-110 / EHC-120 — production security providers

**Status:** implementation slice; review and deployment hardening required.  
**Stack:** based on EHC-004 PR #231; does not merge or replace Adapter OS, identity or transport.

## EHC-110 AdapterTrustProvider

`БИБЛИОТЕКИ/ehc/providers/adapter-trust-provider.mjs` implements:
- SHA-256 verification of the exact manifest bytes before signature validation.
- Ed25519 adapter manifest signature verification.
- Signed certificate-chain verification to operator-configured trust anchors.
- Publisher identity and adapter-ID binding.
- Certificate validity-window checks.
- Signed `EHC-REVOCATION/1.0` snapshots, expiry checks, monotonically persisted epoch and rollback/equivocation rejection.
- Fail-closed structured outcomes: verified / invalid / expired / revoked / unknown.

Trust anchors and revocation public key are injected from operator-controlled configuration; no private key or default trust root is shipped. The provider does not yet implement online OCSP/CRL fetching, key rotation UX, HSM/KMS integration, multi-region monotonic state replication, or certificate transparency.

## EHC-120 ConsentAuthority

`БИБЛИОТЕКИ/ehc/providers/consent-authority.mjs` implements:
- Durable append-only JSON event journal with SHA-256 hash chain.
- Exclusive inter-process lock and atomic temp-file rename for updates.
- Monotonic per-consent version and compare-and-swap revocation.
- Exact subject/recipient/purpose/resource/scope lookup; deny/revoke supersedes prior grants.
- Mandatory injected HumanActionVerifier for grant and revoke.
- `authorizeAndRun(query, sideEffect)` holds the same lock from final consent read through the protected callback, so a revoke cannot commit in the middle of that guarded operation.

**Deployment boundary:** this file-backed implementation assumes one host and a local filesystem with reliable exclusive-create and atomic-rename semantics. It is not a distributed database, network filesystem guarantee, tamper-proof WORM audit store, or HA multi-node authority. Production multi-node deployment requires a transactional database/serializable transaction or consensus-backed lock and independent audit export. Do not call `get()` and then execute an external side effect separately; route execution must use `authorizeAndRun()` or an equivalent transaction/lease protocol.

## Tests

`ИНСТРУМЕНТЫ/test_ehc_110_120_providers.mjs` exercises real Node.js Ed25519 key generation/signing, certificate verification, manifest tampering, revocation rollback, durable consent grant/revoke, CAS conflict, execution guard and journal tampering detection. No external crypto package is required (Node built-in `node:crypto`).

## Not yet implemented

- EHC-130 canonical identity integration and production HumanActionVerifier.
- Wiring AdapterTrustProvider into the live Adapter OS bridge (the current bridge still requires an injected verifier).
- Wiring ConsentAuthority into route authorization/execution.
- Distributed durable store and operational key management.
- Real LINK/SUCP transport, second-client receipts, provenance deletion and validated Fidelity Engine.

These modules are production-oriented provider implementations, but the complete EHC is not production-ready until the listed integration and deployment gates pass.
