# EHC Identity Authority / 1.0

A minimal persistent, single-instance Ed25519 device-credential issuer and one-time human-action challenge service. No third-party runtime dependencies.

## Runtime contract

Required environment:
- `EHC_IDENTITY_ISSUER_KEY_ID`: stable issuer key identifier.
- `EHC_IDENTITY_ISSUER_PRIVATE_KEY_PEM`: Ed25519 PKCS#8 private key PEM, injected as a secret; never commit it.
- `EHC_ENROLLMENT_TOKEN`: at least 32 characters; admin-only device enrollment/revocation bearer secret.
- `EHC_DATA_DIR`: persistent volume mount (default `/data`).
- `PORT`: HTTP listen port (default 8080).

Deploy one replica with a persistent volume mounted at `/data`. This file-backed service is intentionally single-instance; do not horizontally scale it. Terminate TLS at the hosting platform. Back up the volume and keep issuer key backup offline under operator control.

## Endpoints

- `GET /health`: liveness metadata; no secrets.
- `POST /v1/device-credentials/enroll`: admin bearer; body `{actorId,deviceId,keyId,publicKeyPem}`; returns issuer-signed `{credential,signature}`.
- `POST /v1/device-credentials/resolve`: body `{actorId,deviceId}`; returns the signed credential envelope consumed by EHC's pinned-key resolver.
- `POST /v1/human-action/challenges`: body `{actorId,deviceId,action,planDigest,recipientId,purpose,scopes}`; returns a 120-second, one-time nonce bound to the exact action context.
- `POST /v1/human-action/challenges/consume`: body `{challengeId}`; atomically consumes and returns the challenge once.\n- `POST /v1/human-action/verify`: verifies the device signature against the enrolled key, consumes the exact matching challenge, and returns an issuer-signed verification receipt. A challenge or proof replay is rejected.\n- `POST /v1/device-credentials/revoke`: admin bearer; body `{actorId,deviceId}`; marks the credential revoked and returns a signed status.

The authority authenticates device-key enrollment only through an operator-held bootstrap bearer token. It does **not** prove a civil identity or independently attest a physical human. The enrollment operator must verify the person/device out-of-band. The browser's explicit user confirmation is a separate step. Production deployments requiring regulated identity or hardware-backed user-presence must integrate a suitable IdP/WebAuthn authenticator.

## Security boundary

- Ed25519 issuer signatures cover the complete canonical credential object.
- Private issuer key and enrollment token are environment secrets.
- Device records and challenges are written atomically with restrictive file permissions.
- Challenge IDs are single-use; the caller must consume and compare the exact challenge before accepting a proof.
- Use only HTTPS externally. Do not expose the enrollment token in browser code.
- One instance only: local file locking is not a distributed lock.
