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
