# EHC-150 — Adapter OS trust and consent integration

**Status:** executable integration slice submitted for CI; not a production deployment claim.  
**Stack:** EHC-140 PR #234 → EHC-130 PR #233 → EHC-110/120 PR #232 → EHC-004 PR #231.

## What was disconnected

The existing Adapter OS communication bridge accepted only a synchronous boolean `verifyAdapterTrust(adapter,id)`, while EHC-110 returns a structured cryptographic verification result. The route authorizer expected a legacy `consentStore.hasActiveConsent()`, while EHC-120 exposes durable `get()` and `authorizeAndRun()`. More importantly, checking consent and then invoking an external side effect without holding the consent lock left a revoke/execute race.

## Implemented

### 1. AdapterTrustProvider → Adapter OS

`createCommunicationBridge()` now optionally accepts:

- `adapterTrustProvider`: the EHC-110 provider exposing `verify()`.
- `resolveAdapterTrustEvidence(adapter,id)`: supplies the exact manifest bytes/digest, signature, certificate chain, signed revocation snapshot, version and publisher from the existing Adapter OS trust/manifest store.
- `resolveAdapterPolicy(adapter,id)`: returns route metadata parsed from that same signed manifest, including `manifestDigest`, languages, known losses, required consent declarations and optional edge metrics.

`refreshTrust()` verifies every supported communication adapter before a route is planned or executed. Only `status=verified` and `trusted=true` are accepted. Route policy is accepted only when its `manifestDigest` exactly matches the cryptographically verified manifest digest. Missing evidence, bad signatures, expired/revoked trust, resolver errors or policy/digest mismatch fail closed. Verified manifest digests are attached to route edges and rechecked at execution.

The legacy bundled-adapter boolean verifier remains supported for the existing prototype path. When EHC-110 is configured, its result is authoritative; the bridge does not fall back to bundled trust on a failed verification.

### 2. ConsentAuthority → Adapter OS route authorization

When `consentAuthority` is supplied, the bridge adapts EHC-120 `get()` to the route engine's `hasActiveConsent()` contract. The caller must provide an exact `consentResource` (normally the immutable SNG-MSG/1 message ID or an explicitly defined resource URI); absence is denial.

The bridge converts every route consent requirement into exact subject/recipient/purpose/resource/scope queries. Counterparty consent remains attached to the counterparty; sender action cannot override it.

### 3. Atomic revoke-versus-execute protection

EHC-120 now exports `authorizeAndRunMany(queries, sideEffect)`. It checks every required consent under one inter-process lock and holds that lock until the protected route executor returns. A concurrent revoke cannot commit between the final consent read and the guarded side effect. Existing `authorizeAndRun()` delegates to this operation.

Adapter OS `execute()` uses this guard whenever the route has consent requirements. It fails closed if the resource is missing or any required consent is absent/revoked/expired. Routes without consent requirements retain the existing executor path.

## Tests and CI

`ИНСТРУМЕНТЫ/test_ehc_150_adapter_os_integration.mjs` covers:
- cryptographic-trust result ingestion and fail-closed invalid trust;
- exact manifest-digest binding for policy metadata;
- durable counterparty consent permitting execution;
- revoked consent blocking later execution;
- a concurrent revoke waiting until the guarded side effect completes.

The existing EHC workflow now runs this test and syntax-checks the changed bridge and consent provider.

## Explicit integration boundary / not yet complete

This slice does not fabricate a production Adapter OS manifest store. The repository's current AdapterRegistry contract exposes `get/all/status`, not a canonical signed-manifest/certificate/revocation evidence API. Therefore `resolveAdapterTrustEvidence` and `resolveAdapterPolicy` are explicit injected adapters that must be bound to the existing signed manifest source; the policy resolver must parse the verified manifest bytes and return the exact digest. Until that existing source is wired, EHC-110 cannot be truthfully claimed to authenticate every live adapter in the deployed OS.

Likewise, `ConsentAuthority` must be constructed with `verifyHumanAction: identityProvider.verifyHumanAction` (or an equivalent canonical identity verifier); this PR does not create an alternate identity database. Grant/revoke still require a real signed HumanActionProof. The file-backed consent provider remains single-host/local-filesystem only, not multi-node HA or a WORM audit store.

This integration is still local Adapter OS representation/capture. It is not LINK/SUCP transport, second-device receipt verification, E2EE, provenance deletion or Fidelity Engine. No production-ready or standards-conformance claim is made.


## Durable manifest store binding (follow-up implementation)

A concrete read-only Adapter OS trust-material store now exists at `БИБЛИОТЕКИ/adapter-os/src/manifest-store.mjs` (`createAdapterManifestStore({directory})`). The bridge accepts it directly as `adapterManifestStore`; the previous callback injection remains available for tests and alternate deployments.

The operator-provisioned on-disk layout is:

```text
<manifest-store>/
  output.tts/
    manifest.json
    manifest.signature.json
    certificate-chain.json
    revocation-snapshot.json
  input.camera/
    manifest.json
    manifest.signature.json
    certificate-chain.json
    revocation-snapshot.json
```

The store is read-only. It does not create, sign, approve, or repair trust artifacts. It checks adapter ID/version/publisher binding, computes SHA-256 over the exact manifest bytes (the digest is external metadata, not a self-referential field inside the manifest), refuses path traversal and runtime adapter-ID mismatch, and fails closed if any trust artifact is absent. Route policy (languages, known losses, consent declarations and optional edge metrics) is parsed from that same manifest body and carries the exact digest passed to EHC-110 verification. Thus the bridge no longer requires a caller to invent a separate policy resolver when this store is configured.

Example wiring:

```js
import {createAdapterManifestStore} from './manifest-store.mjs';
import {createAdapterTrustProvider} from '../../ehc/providers/adapter-trust-provider.mjs';

const adapterManifestStore=createAdapterManifestStore({directory:process.env.EHC_ADAPTER_MANIFEST_DIR});
const adapterTrustProvider=createAdapterTrustProvider({
  trustAnchors: operatorConfiguredTrustAnchors,
  revocationPublicKey: operatorConfiguredRevocationKey,
  revocationStatePath: process.env.EHC_REVOCATION_STATE_PATH
});
const bridge=createCommunicationBridge({registry,adapterManifestStore,adapterTrustProvider,consentAuthority});
```

Trust anchors and revocation signing keys remain operator-managed out-of-band secrets/configuration. This code supplies the concrete filesystem adapter, not production key provisioning or signed releases. The prototype repository currently has no canonical release pipeline that populates this directory with real signed artifacts, so end-to-end live adapter trust remains blocked until such artifacts are provisioned and tested. A test fixture or mock verifier is not proof of a production trust chain.

A new `ИНСТРУМЕНТЫ/test_adapter_manifest_store.mjs` covers exact-byte digest, manifest-derived policy, identity/path traversal rejection, missing-artifact denial, and the asynchronous manifest-store → trust-provider → Adapter OS planning path. It is included in the EHC workflow.
