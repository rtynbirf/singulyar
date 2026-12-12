# EHC-150 browser proof client

Serve this directory over HTTPS (or localhost for development) from a static host. Open `index.html`.

## Required provisioning (operator/platform responsibility)

The browser client intentionally has no enrollment token and cannot enroll devices. Before use:

1. Generate/provision an Ed25519 device key through the platform's trusted credential-vault integration.
2. Keep the private `CryptoKey` non-extractable and persist it in IndexedDB database `ehc-device-key-vault`, object store `keys`, with the exact `keyId` entered in the form as the record key.
3. Export only the corresponding public key in SPKI PEM form through the platform provisioning ceremony and enroll it at `POST /v1/device-credentials/enroll` using the operator-only bearer token. Never expose that token to this page.
4. Configure `EHC_ALLOWED_ORIGINS` on Identity Authority to the exact browser origin.
5. Supply the HTTPS Identity Authority URL and the exact EHCPlan digest, recipient, purpose, action and scopes.

The page requests a one-time challenge, displays the complete action context in a browser confirmation prompt, signs only after explicit acceptance, and submits the proof to `POST /v1/human-action/verify`. A declined prompt creates no proof. A failed request fails closed.

## What this page proves — and does not prove

A VALID receipt proves the authority accepted a signature from the enrolled device key over its challenge-bound action context. The browser confirmation prompt is a user gesture, but it is not cryptographic biometric/WebAuthn attestation and the service does not establish civil identity or independently attest physical presence.

This first browser slice does **not** call ConsentAuthority, does not execute TTS, and does not produce a TransportReceipt or end-to-end execution receipt. Therefore it is not the complete REAL DEVICE ACCEPTANCE TEST and does not close EHC-150. The next integration is a same-origin authenticated execution gateway that verifies the proof, writes durable ConsentAuthority state, and authorizes a browser-side TTS invocation without exposing server secrets.


## Consent-gated browser TTS execution gateway

The browser acceptance flow now uses two HTTPS services:

- Identity Authority: issues the one-time challenge and resolves the issuer-signed device credential.
- Execution Gateway: verifies the submitted HumanActionProof through the production IdentityProvider, records a durable ConsentAuthority grant bound to the exact speech-plan digest, checks that exact consent, and returns a short-lived per-execution permit.

Run the gateway with Node.js 22 or later:

```sh
node БИБЛИОТЕКИ/ehc/identity-authority/browser-client/gateway-server.mjs
```

A non-root container image is also provided. Build from the repository root with `docker build -f БИБЛИОТЕКИ/ehc/identity-authority/browser-client/gateway.Dockerfile -t ehc-execution-gateway .`; mount a persistent volume at `/data` and provide the required identity issuer/origin environment variables.

Required environment:
- `EHC_IDENTITY_AUTHORITY_URL`: HTTPS base URL of Identity Authority.
- `EHC_IDENTITY_ISSUER_KEY_ID`: pinned issuer key ID.
- `EHC_IDENTITY_ISSUER_PUBLIC_KEY_PEM`: pinned Ed25519 issuer public key.
- `EHC_IDENTITY_REPLAY_DIR`: durable path for proof nonce replay protection.
- `EHC_CONSENT_JOURNAL_PATH`: durable ConsentAuthority journal path.
- `EHC_EXECUTION_JOURNAL_PATH`: durable execution/receipt journal path.
- `EHC_EXECUTION_ALLOWED_ORIGINS`: comma-separated exact browser origins.
- `PORT`: optional HTTP port (default 8081); terminate TLS at the trusted platform ingress.

Use one gateway replica with persistent storage for replay, consent, and execution journals. Do not put the Identity Authority enrollment bearer token in this service or in browser code. Configure Identity Authority CORS separately for the exact browser origin.

The plan digest covers the complete canonical TTS plan including a unique request ID, actor/device, recipient, purpose, text, language, selected voice URI, scopes and speech parameters. The consent resource is `ehc-plan:<digest>`; it cannot authorize a different text, recipient, or request. The execution permit expires quickly and the journal is hash chained.

The browser invokes `speechSynthesis` only after receiving an AUTHORIZED response. It reports started/completed/cancelled/error events to the gateway. **Those reports are untrusted client telemetry, not cryptographic proof that sound reached a speaker or was heard.** The current evidence explicitly remains `humanPresence: NOT_ATTESTED` and `ttsExecution: CLIENT_REPORTED_ONLY`. EHC-150 is not closed until a real device run and independent evidence/acceptance protocol are completed.
