# EHC-150 zero-cost local acceptance stack

This stack is self-hosted on one machine with Docker Compose. It creates no Railway project, cloud resource, paid service, or external account. It binds HTTPS ingress only to `127.0.0.1:443`. Identity, Gateway, and client traffic use an isolated internal Docker network; Caddy is dual-homed to that network and a dedicated bridge network so the loopback-only host port is reachable without exposing the application containers. The two stateful services each use a named persistent volume. It is a local integration environment, not public production hosting.

## Requirements

- Docker Engine with Compose plugin
- OpenSSL
- A browser on the same machine

## Standalone Identity Authority acceptance slice

Before bringing up Docker Compose, the Identity Authority can be exercised without Docker or npm dependencies:

```sh
node БИБЛИОТЕКИ/ehc/identity-authority/acceptance/local-identity-acceptance.mjs
```

This runner creates throwaway Ed25519 issuer/device keys and a temporary data directory, starts the actual Identity Authority server, checks enrollment authorization, signed credentials, challenge-bound proof verification, tamper/replay rejection, revocation, and persistence across process restarts. It prints one PASS line per assertion and a final JSON result. It tests Identity Authority only; it does not exercise browser confirmation, ConsentAuthority, Execution Gateway, or TTS, and it does not close EHC-150.

## 1. Create local-only issuer credentials

From this directory:

```sh
umask 077
openssl genpkey -algorithm Ed25519 -out issuer-private.pem
openssl pkey -in issuer-private.pem -pubout -out issuer-public.pem
openssl rand -hex 32 > enrollment-token.txt
cp .env.example .env
```

Edit `.env`: paste the complete PEM contents into the corresponding variables, preserving newlines as literal `\\n` sequences inside the quoted values; paste the token file contents into `EHC_ENROLLMENT_TOKEN`. Do not commit `.env`, private keys, or the token. These are disposable LOCAL TEST keys, not production trust anchors.

## 2. Start the stack

```sh
docker compose up --build -d
```

Caddy creates a local internal CA and certificates for `*.ehc.localhost`. Export its public root certificate from the container with `docker compose cp edge:/data/caddy/pki/authorities/local/root.crt ./caddy-local-root.crt`, then install/trust that certificate in the test machine/browser using the operating system's certificate trust UI. Do not disable browser certificate verification. The root private key remains inside the `caddy-data` volume; do not export it. Open `https://client.ehc.localhost`.

Health checks:

```sh
curl --cacert /path/to/caddy-local-root.crt https://identity.ehc.localhost/health
curl --cacert /path/to/caddy-local-root.crt https://gateway.ehc.localhost/health
```

## 3. Enroll a physical test device

Provision a fresh Ed25519 device key on the test device. Keep its private key non-extractable in the browser's IndexedDB key vault; export only its public SPKI PEM. From the host, use the local enrollment token to call the Identity Authority enrollment endpoint. The browser form's Identity endpoint is `https://identity.ehc.localhost`; the Gateway reaches the same Identity Authority over the private Docker network as `https://identity.ehc.internal`, routed through Caddy with its local root CA pinned via `NODE_EXTRA_CA_CERTS`. Its Gateway endpoint is `https://gateway.ehc.localhost`. Use the exact actor ID, device ID, key ID and recipient ID used during enrollment. The browser vault record is the non-extractable Ed25519 `CryptoKey` stored in IndexedDB database `ehc-device-key-vault`, object store `keys`, under the key ID. The operator enrollment request is `POST /v1/device-credentials/enroll` with JSON `{actorId,deviceId,keyId,publicKeyPem}` and `Authorization: Bearer <EHC_ENROLLMENT_TOKEN>`. Never copy the enrollment token into browser storage or client assets.

## 4. Acceptance and persistence checks

Run the browser's explicit user-confirmation flow and TTS. Then restart both stateful services without deleting volumes:

```sh
docker compose restart identity gateway
docker compose logs --tail=100 identity gateway
```

Verify the same device credential remains resolvable, replayed challenges/proofs are rejected, and consent/execution journal records remain present. Preserve the journal files and hashes as test evidence. Browser-reported TTS start/end is client telemetry only; it is not proof that sound was audible or understood. Human presence remains NOT_ATTESTED.

## 5. Stop and clean up

```sh
docker compose down
# Destructive: removes all local test identity, consent, replay and execution data
docker compose down -v
```

## Constraints

- No external spend or cloud dependency is required.
- This compose stack is for one-machine/local-browser acceptance. A second physical device on a LAN requires a trusted LAN DNS name and certificates trusted by that device; the current loopback-only ingress deliberately does not expose services to the LAN.
- Do not use the generated local issuer key for production. A future production deployment must use an operator-controlled hardware-backed or otherwise protected issuer key and documented rotation/revocation.
- Identity Authority and Gateway are single-instance because their current file-backed state is not a distributed database.
