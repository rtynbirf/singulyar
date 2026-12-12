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

Trust anchors and revocation signing keys remain operator-managed out-of-band secrets/configuration. This code supplies the concrete filesystem adapter, not production key provisioning or signed releases. The repository now contains an offline release utility (tools/ehc-adapter-release.mjs) that creates and installs signed artifacts, plus a global monotonic revocation-snapshot publisher. Its existence does not mean production keys or real adapter releases have been provisioned; the deployment must complete the operator key ceremony and issue a release for the exact deployed adapter build. A test fixture or mock verifier is not proof of a production trust chain.

A new `ИНСТРУМЕНТЫ/test_adapter_manifest_store.mjs` covers exact-byte digest, manifest-derived policy, identity/path traversal rejection, missing-artifact denial, and the asynchronous manifest-store → trust-provider → Adapter OS planning path. It is included in the EHC workflow.


## Offline signed-release pipeline and production composition root

The follow-up adds `tools/ehc-adapter-release.mjs`:

- `init <authority-dir> [root-key-id] [revocation-key-id]` generates independent Ed25519 root-signing and revocation-authority keypairs. Private keys are written with owner-only permissions; only public trust material is emitted separately.
- `issue <manifest.json> <authority-dir> <manifest-store-dir> [root-key-id]` creates a short-lived adapter signing keypair, signs a publisher certificate with the offline root, signs the exact manifest bytes with the adapter key, signs a revocation snapshot with the revocation authority, and installs the four files consumed by AdapterManifestStore.
- The ephemeral adapter private signing key is not written to the manifest store or retained by the tool. A later release uses a fresh key/certificate.
- The tool emits the computed exact-byte manifest digest. The manifest does not contain its own digest.

Example operator workflow (run in a protected release workstation, not in CI and not in the repository):

```bash
node tools/ehc-adapter-release.mjs init /secure/ehc-authority
node tools/ehc-adapter-release.mjs issue release-manifests/output.tts.json /secure/ehc-authority /srv/singulyar/adapter-manifests
```

The `init` command creates root and revocation private keys. Back them up under the organization's offline key-custody process; never commit them. Configure runtime with the generated `trust-anchors.json`, `revocation-public.pem`, the installed manifest directory, and durable state paths.

A production composition root is now available as `createEhcProductionSecurityRuntime()` in `БИБЛИОТЕКИ/ehc/providers/production-runtime.mjs`. It loads operator-managed trust anchors and revocation public key, constructs the manifest store and cryptographic trust verifier, constructs IdentityProvider from the deployment's canonical `identityResolveCredential`, and passes that verifier directly into the durable ConsentAuthority. `createEhcProductionCommunicationBridge({registry, ...securityOptions})` additionally binds these authorities to the actual live Adapter OS `AdapterRegistry` and returns the secured communication bridge. The canonical credential resolver is intentionally an explicit required dependency: this repository cannot manufacture real person/device identities or private signing keys.

A live browser adapter present in Adapter OS is `output.tts` (`БИБЛИОТЕКИ/adapter-os/adapters/basic.mjs`). A release manifest for it must be based on the deployed implementation/version and the actual supported language/capability contract; a sample test fixture is not a production release. The current browser prototype still uses its bundled local-trust demo wiring and is not silently switched to production trust: deployment must explicitly instantiate the composition root and pass its providers to `createCommunicationBridge`.

The release pipeline is executable and covered by tests that generate real Ed25519 keys, install a release bundle, verify the certificate chain and exact manifest signature, and reject post-release manifest tampering. Identity/consent integration tests also sign human-action proofs with an Ed25519 device key and exercise grant → authorized operation → subject-bound revoke. These are local integration tests using ephemeral test keys, not production identity enrollment or a production key ceremony.


### EHC-150 follow-up hardening and operational boundary

The release authority initializer is one-shot: it refuses to overwrite an existing authority directory, restricts the directory to owner access, and writes private keys with mode 0600. Adapter release installation is staged and atomically renamed into an immutable per-adapter directory; re-issuing into an existing adapter target is rejected rather than overwriting live trust material.

publishRevocationSnapshot() signs one root-level <manifest-store>/revocation-snapshot.json for all adapters. The manifest store prefers this global snapshot over the per-release bootstrap snapshot. The publisher requires a strictly increasing epoch relative to both the global snapshot and every installed per-adapter snapshot. The verifier persists the accepted epoch and snapshot digest and rejects rollback or same-epoch equivocation. Operational example:

```bash
node tools/ehc-adapter-release.mjs publish-revocations /secure/ehc-authority /srv/singulyar/adapter-manifests 2 adapter-key-to-revoke
```

This command must be run by the revocation authority custodian. The snapshot has a finite validity period; deployments must publish and distribute a fresh signed snapshot before expiry. Runtime fails closed when the snapshot is expired or invalid.

**Root-key custody limitation:** the initializer generates PEM Ed25519 keys and protects them with filesystem permissions, but it does not integrate an HSM, TPM, smartcard, split-key ceremony or encrypted key vault. Therefore this is an executable offline prototype release process, not proof of an audited production key-custody process. For production, provision the root and revocation keys using the organization's approved secure key ceremony and load only public keys into runtime. Do not treat generated test/development authority keys as production roots.

**Human identity limitation:** the production composition root requires identityResolveCredential from the deployment's canonical identity authority. This repository does not yet supply a live enrollment/credential backend, hardware-backed device key storage, biometric/user-presence attestation or an actual end-user confirmation UI. The CI identity/consent tests create ephemeral Ed25519 device keys and signed proofs in-process. They verify cryptographic proof validation and subject-bound consent/revocation logic; they are not a physical human action on a deployed device.

The consent revocation path now loads the exact consent record, requires a signed proof whose actor is that record's subject and whose recipient/action/consent ID match, then rechecks the record version and subject binding under the journal lock before committing the revocation.

The release pipeline tests cover the global revocation publisher, strict epoch progression, one-shot authority initialization, immutable release targets, tamper rejection, and the actual Adapter OS TTS adapter identity. In Node CI, the browser-dependent TTS adapter remains UNAVAILABLE; signed metadata is never allowed to promote it to READY.


### EHC-150 identity credential and client proof contracts

The production runtime now sets `requireIssuerVerified: true` on IdentityProvider. A production credential resolver must return only credentials whose issuer signature has been checked against a pinned Ed25519 identity-authority public key. `createSignedHttpIdentityCredentialResolver()` implements this contract over HTTPS:

- request: `{actorId, deviceId}`;
- response: `{credential, signature}`, where the signature covers canonical JSON of the complete credential;
- credential protocol: `EHC-DEVICE-CREDENTIAL/1.0`;
- required binding: exact actor ID, device ID, key ID, Ed25519 public key, active status, issued-at and expiry;
- redirect following is disabled, response size and request time are bounded, and invalid/expired signatures fail closed.

The identity authority must expose this response contract and protect its signing key. The repository does not provision that authority, enroll users/devices, or provide its operational database. Tests use an ephemeral issuer and a mock HTTPS response; this verifies the signature contract but is not a connection to a deployed identity service.

The client-side `createHumanActionProofClient()` is platform-portable and requires three injected capabilities: an authenticated one-time challenge provider, a real user-confirmation callback, and a device signer. It refuses to emit a proof if the human declines or if the challenge does not bind the exact actor, device, action, plan digest, recipient, purpose and scopes. `createWebCryptoEd25519Signer()` accepts only a non-extractable Ed25519 WebCrypto private key. The application/platform must still provision that key, establish user presence, and protect the challenge channel. The Node test signer exists only in test code.

**Not yet a real human/device attestation:** a JavaScript confirmation callback proves that the application asked for and received a positive response; it does not, by itself, prove biometric verification, OS user-presence attestation, hardware-backed key custody or resistance to a compromised browser. Those require a platform-specific credential ceremony and a deployed challenge service. A production deployment must not wire a plain boolean, browser event flag or mock callback as its HumanActionVerifier.


## Deployable Identity Authority and one-time challenges

A minimal Node 22 service now lives at `БИБЛИОТЕКИ/ehc/identity-authority/`. It has no third-party runtime dependencies and implements:
- operator-authorized device enrollment and revocation;
- issuer-signed Ed25519 device credentials compatible with `createSignedHttpIdentityCredentialResolver()`;
- signed credential resolution for exact actor/device pairs;
- 120-second human-action challenges bound to actor, device, action, EHCPlan digest, recipient, purpose and scopes;
- atomic one-time challenge consumption;
- persistent JSON records on a mounted volume, restrictive file permissions, atomic replacement and local lock files;
- exact CORS origin allowlisting via `EHC_ALLOWED_ORIGINS`.

Deployment requires a single service replica and persistent volume mounted at `/data`. Environment secrets are `EHC_IDENTITY_ISSUER_KEY_ID`, `EHC_IDENTITY_ISSUER_PRIVATE_KEY_PEM`, and `EHC_ENROLLMENT_TOKEN` (32+ characters); configure `EHC_ALLOWED_ORIGINS=https://rtynbirf.github.io` for the published Singulyar site. TLS must be terminated by the hosting platform. The service must not be horizontally scaled: its file locks are single-host only.

The production IdentityProvider now requires both `issuerVerified=true` credentials and a `verifyChallenge` callback. The signed HTTP challenge verifier consumes the server challenge and compares every signed proof field, nonce, expiry and scope before accepting HumanActionProof. The browser proof includes the server challenge ID in the signed payload.

Automated tests cover enrollment authorization, issuer signature verification, exact credential resolution, challenge issue/consume/replay denial, revocation and CORS allowlisting. These are service integration tests with ephemeral keys and a local process. They are **not** evidence of a deployed service, a real user/device enrollment, a hardware-backed key, or a physical user-presence ceremony.

### Deployment gate still open

The code is deployable, but this repository change does not provision the issuer key, enrollment secret, persistent volume, live HTTPS service, or real enrolled device. Do not set production status until those are configured and the public endpoint is independently verified. The enrollment bearer must remain server-side and must never be embedded in the browser app.
