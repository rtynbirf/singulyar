# EHC-130 — canonical identity and human-action proof verification

**Status:** provider implementation slice; canonical identity authority integration remains an injected boundary.  
**Base:** EHC-110/120 PR #232.

## Implemented

`БИБЛИОТЕКИ/ehc/providers/identity-provider.mjs` exports `createIdentityProvider()` with two operations:

- `resolveActor(actorId, deviceId)`: resolves the actor/device tuple only through the injected canonical credential resolver; rejects missing, inactive or mismatched identities.
- `verifyHumanAction(proof, expected)`: verifies EHC-HUMAN-ACTION/1.0, required fields, UTC time window and maximum proof lifetime, actor/device/key binding, Ed25519 signature over canonical JSON, expected actor/recipient/purpose/action/planDigest/scopes, and one-time nonce consumption.

The verifier returns VALID / INVALID / UNKNOWN / EXPIRED / REPLAYED. Identity-provider outages fail closed as UNKNOWN. Nonce consumption uses exclusive file creation, so concurrent processes sharing the same local filesystem cannot successfully consume the same nonce twice.

The proof schema now requires an Ed25519 signature envelope (algorithm, keyId, value). The signature covers every proof member except the signature envelope itself. The proof still binds plan digest, recipient, purpose, scopes, actor and device.

## Trust boundary

This module does **not** create accounts, enroll devices, issue certificates, store private keys, or decide which identity authority is canonical. The injected `resolveCredential` must query the existing SINGULAR identity authority and return an active credential with the exact actorId/deviceId/keyId and publicKeyPem. Never implement this callback by trusting a public key supplied by the proof itself.

Nonce persistence here is single-host/local-filesystem. Multi-node deployment must move replay consumption into the same transactional/consensus-backed identity store used by the canonical authority.

## Tests

`ИНСТРУМЕНТЫ/test_ehc_130_identity_provider.mjs` uses real Node Ed25519 keys and covers valid signed proof, payload tampering, replay, identity mismatch, expired proof, plan-digest mismatch and identity-authority outage.

## Not yet complete

- Bind `resolveCredential` to the canonical identity service already used by SINGULAR (repository audit did not expose a documented production IdentityProvider interface in the EHC-004 branch).
- Bind the provider into ConsentAuthority and Adapter OS route authorization.
- Replace local nonce files with the canonical durable replay store for multi-device/multi-node deployment.
- Add independent device enrollment/revocation lifecycle and hardware-backed key support.
