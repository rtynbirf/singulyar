# SUCP-enabled LINK deployment packaging

**Image definition:** `Dockerfile.sucp` (repository root)  
**Application:** `СВЯЗЬ/SINGULYAR-LINK-0.7.0`  
**Status:** packaging target; not a production approval.

The existing root `Dockerfile` still targets LINK 0.5.3. Do not use it to deploy the SUCP-enabled 0.7.0 package. Build the explicit image:

```sh
docker build -f Dockerfile.sucp -t singulyar-sucp:candidate .
```

Run it with a persistent host volume and the required store path:

```sh
docker run --detach --name singulyar-sucp \
  --restart unless-stopped \
  -p 127.0.0.1:8787:8787 \
  -e NODE_ENV=production \
  -e PORT=8787 \
  -e SUCP_STORE_PATH=/data/sucp/mailbox.json \
  -e SUCP_STORE_KEY="$SUCP_STORE_KEY" \
  -e SUCP_RETENTION_MS=2592000000 \
  -v /var/lib/singulyar-sucp:/data \
  singulyar-sucp:candidate
```

The application intentionally refuses to start in production mode when either `SUCP_STORE_PATH` or `SUCP_STORE_KEY` is absent. It also acquires an exclusive `<SUCP_STORE_PATH>.lock` file so two server processes cannot write the same mailbox concurrently. Graceful shutdown removes the lock. After SIGKILL or host failure, startup fails closed until an operator verifies that the old process is gone and removes the stale lock file. This is a single-host filesystem lock, not a distributed lock for multi-host shared storage. Generate a 32-byte key once (for example, `openssl rand -base64 32`), store it in the deployment secret manager, and inject it as `SUCP_STORE_KEY`; do not regenerate it on each deploy or existing snapshots become unreadable. The mailbox snapshot uses AES-256-GCM authenticated encryption and automatically migrates a legacy plaintext snapshot on first startup with the key configured. Keep an offline, access-controlled copy of the key and rehearse key recovery before accepting real data. The path must reside on a persistent volume, not the container writable layer. The default retention is 30 days (`SUCP_RETENTION_MS=2592000000`). The image exposes HTTP on port 8787; terminate HTTPS/WSS at a reverse proxy, keep the application port private to that proxy, and configure the proxy to forward WebSocket upgrades.

## Live TLS/WSS termination (WP03)

For direct TLS without a reverse proxy, provide a certificate and key as PEM file paths:

```sh
TLS_CERT=/etc/singulyar/tls/fullchain.pem \
TLS_KEY=/etc/singulyar/tls/privkey.pem \
node server/index.mjs
```

(or pass `{ tls: { cert, key } }` to `createApp` programmatically). The server then accepts HTTPS/WSS on the same port and the WebSocket upgrade path (`/ws`) works unchanged. Without these variables the historical plain HTTP server is created, so reverse-proxy deployments are untouched. This scheme does not replace validation tests: `tests/sucp-wss-tls.e2e.mjs` proves on live sockets that a valid certificate completes the handshake and that self-signed, expired and wrong-host certificates are refused — by the Node client and by the native peer alike.

## TURN credential lifecycle (WP03)

Configure TURN with a shared auth secret (coturn `use-auth-secret` REST scheme) instead of static credentials:

```sh
TURN_URL="turn:turn.example.test:3478?transport=udp" \
TURN_SECRET="$TURN_STATIC_AUTH_SECRET" \
TURN_CREDENTIAL_TTL_MS=300000 \
node server/index.mjs
```

`/config` then issues short-lived credentials on every request: the username is the absolute expiry timestamp in seconds and the credential is `base64(HMAC-SHA1(secret, username))` — the exact scheme coturn validates. Credentials rotate automatically when the window boundary is crossed (half the TTL), and the response carries `credentialExpiresAtMs`/`credentialTtlMs` plus a `turn` metadata block. Static `TURN_USER`/`TURN_PASS` remain supported for deployments without a shared secret. The native Rust peer derives the same credentials from `SUCP_TURN_SECRET` (+ `SUCP_TURN_TTL_MS`, `SUCP_TURN_NOW_MS` for a controlled clock) and refuses to install expired or out-of-policy credentials. The issuance scheme is pinned byte-identically across JS and Rust by a shared vector (`tests/turn-credentials.test.mjs` ↔ `sucp-core/src/turn.rs`). A real coturn deployment must be configured with the same static auth secret; rotation against a live coturn instance remains an operator acceptance step.

## Native peer transport gate (WP03)

The native Rust peer (`sucp-link-peer`) opens signaling through the core transport gate — full rustls certificate chain and hostname validation, bounded timeouts, and no way to disable validation:

- `SUCP_REQUIRE_WSS=1` — refuse `ws://` before any socket is opened;
- `SUCP_TLS_CA` — path to a PEM trust anchor appended to the platform roots (private deployments; validation is never weakened, only the anchor set is extended);
- `SUCP_CONNECT_TIMEOUT_MS` (default 10000) and `SUCP_HANDSHAKE_TIMEOUT_MS` (default 10000) — bounded TCP connect and TLS+WS handshake phases;
- `SUCP_RECONNECT_MAX_ATTEMPTS` (default 5), `SUCP_RECONNECT_BASE_MS` (500), `SUCP_RECONNECT_MAX_MS` (30000) — full-jitter exponential backoff for a lost signaling socket; the SUCP session survives in the durable journal and resumes via `sucp:sync` after rejoining. Exhaustion of the budget is emitted honestly (`reconnect_failed`) and exits non-zero.

The native peer still validates `validate_link_url` before connecting; the transport gate additionally proves, in unit tests (`sucp-core/src/signaling_transport.rs`), that a live handshake passes only with a valid, trusted, host-matching certificate.

Verification commands (WP03):

```sh
cargo test --workspace                     # TLS gate: valid/self-signed/expired/wrong-host/timeout; backoff; TURN lifecycle
npm test                                   # unit suite incl. tests/turn-credentials.test.mjs
node tests/sucp-wss-tls.e2e.mjs            # live WSS gate: Node client + native peer, 3 negative TLS cases
npm run test:e2e:sucp                      # two-browser P2P/relay, ICE restart, network handover
npm run test:e2e:sucp:rust                 # mixed runtime: browser JS client + native Rust peer
```

Create an encrypted, verified local snapshot copy while the service is running:

```sh
npm run sucp:backup -- /secure-backups/singulyar/mailbox-$(date -u +%Y%m%dT%H%M%SZ).json.enc
```

The backup tool validates the AES-256-GCM authentication tag before publishing the copy, writes through a temporary file, fsyncs it and atomically renames it. The backup contains no key; keep `SUCP_STORE_KEY` in a separate secret manager/offline recovery channel. Restore only after stopping the LINK service:

```sh
npm run sucp:restore -- /secure-backups/singulyar/mailbox-20261210T120000Z.json.enc /data/sucp/mailbox.json
```

Rotate the at-rest encryption key for the live mailbox snapshot (offline maintenance only). Stop LINK first; the command takes the same exclusive mailbox lock and refuses to proceed if another writer owns it. Supply the old and new 32-byte base64 keys through the deployment secret manager; do not put either key in shell history or logs:

```sh
SUCP_STORE_OLD_KEY="$OLD_KEY_FROM_SECRET_MANAGER" \
SUCP_STORE_NEW_KEY="$NEW_KEY_FROM_SECRET_MANAGER" \
npm run sucp:rekey
```

The operation authenticates/decrypts the existing AES-256-GCM snapshot, encrypts the unchanged mailbox payload under a fresh nonce and the new key, fsyncs a temporary file, and atomically replaces the snapshot. It refuses a wrong old key and leaves the original snapshot unchanged on failure. Verify startup with the new key before retiring the old secret. This rotates only the server mailbox-at-rest key; it does not rotate SUCP session/group keys, browser identity keys, TURN credentials or a KMS root key. Existing backup generations remain encrypted under the old key and must be retained with that key or regenerated after a verified restore/rekey.

## Scheduled encrypted backup rotation

The repository includes a systemd oneshot service and hourly persistent timer:
`deploy/systemd/singulyar-sucp-backup.service`,
`deploy/systemd/singulyar-sucp-backup.timer`, and an environment template.
The service runs as the dedicated `singulyar` account, uses a restrictive umask,
protects the host filesystem read-only except for the live store and backup mount,
and requires both storage mount paths before running.

Provision the service account and persistent mounts first (adapt mount
ownership to your deployment):
```sh
sudo useradd --system --no-create-home --shell /usr/sbin/nologin singulyar
sudo chown singulyar:singulyar /data/sucp /secure-backups/singulyar
sudo chmod 0750 /data/sucp /secure-backups/singulyar
```

Put the actual `SUCP_STORE_KEY` in your secret manager, then render the
environment file as root-owned and readable only by the service group (mode
0640, owner `root:singulyar`). Do not deploy the example placeholder key.
The live mailbox file and its lock must be accessible to the `singulyar`
service account. Install and enable the timer:

```sh
sudo install -D -o root -g root -m 0644 deploy/systemd/singulyar-sucp-backup.service /etc/systemd/system/singulyar-sucp-backup.service
sudo install -D -o root -g root -m 0644 deploy/systemd/singulyar-sucp-backup.timer /etc/systemd/system/singulyar-sucp-backup.timer
sudo install -d -o root -g singulyar -m 0750 /etc/singulyar
# Render /etc/singulyar/sucp-backup.env from the secret manager (mode 0640, root:singulyar).
sudo systemctl daemon-reload
sudo systemctl enable --now singulyar-sucp-backup.timer
systemctl list-timers singulyar-sucp-backup.timer
systemctl status singulyar-sucp-backup.timer
```

Check the oneshot result with
`systemctl status singulyar-sucp-backup.service` and
`journalctl -u singulyar-sucp-backup.service`. A failed run is recorded by
systemd but this unit does not itself deliver alerts. Configure monitoring for
failed/missed timer executions and replicate the backup directory to an
independent failure domain. A local timer is not offsite replication and this
unit is not a substitute for scheduled restore drills.

Generate and rotate timestamped local backups (default retention: 24 newest generations):

```sh
SUCP_BACKUP_DIR=/secure-backups/singulyar SUCP_BACKUP_KEEP=24 npm run sucp:backup:rotate
```

Run that command from a scheduler (for example, hourly cron). The rotation tool verifies each encrypted snapshot and prunes only older files matching its own backup naming scheme. Mount `SUCP_BACKUP_DIR` on a separate persistent volume and replicate it to an independent failure domain; local rotation alone is not offsite backup.

Restore validates the backup with the supplied key before atomically replacing the target and refuses to run while the target mailbox writer lock exists. Stop the LINK service first. This is a local filesystem backup/restore primitive, not offsite replication, scheduled backup, retention policy for backup generations, KMS key rotation or a rehearsed disaster-recovery service. Replicate the encrypted backup to an independent failure domain and test recovery before production use.

Configure TURN through `TURN_URL` plus either `TURN_SECRET` (preferred; short-lived coturn REST credentials as described above) or `TURN_USER`/`TURN_PASS` (legacy static). Keep the secret in the deployment secret manager; do not bake it into the image. Native client secrets such as identity seed and journal key are separate from server configuration.

The production dependency lock now pins `ws@8.23.2`, which is outside the affected range for CVE-2026-140009; CI runs `npm audit --omit=dev --audit-level=high` before building the production image. Keep the audit gate enabled on every dependency update. CI also generates and uploads a CycloneDX SBOM containing production dependencies as the `sucp-production-sbom` workflow artifact (30-day CI retention); archive the artifact with the corresponding release candidate.

## Known limitations

- Relay snapshots are encrypted with AES-256-GCM and production startup requires `SUCP_STORE_KEY`. An offline atomic mailbox-snapshot rekey command is available; it does not rotate protocol/session keys or replace managed KMS. Key loss means mailbox loss.
- A persistent volume is required. Global conversation/event/ciphertext quotas and TTL pruning are implemented. Production uses an exclusive single-writer lock file; graceful SIGTERM/SIGINT removes it, while an unclean crash requires manual stale-lock verification/removal. Verified encrypted local backup/restore and timestamped rotation are implemented; offsite replication, scheduled-job monitoring, corruption recovery, distributed multi-host locking, filesystem durability and disaster-recovery drills remain unvalidated.
- The production startup guard, WSS-only CSP, HSTS and SUCP publish/sync rate limits are in PR #175; exact-head CI must pass before these are treated as accepted.
- The image health check verifies only `/health`; it does not prove TURN, DataChannel, media or store durability.
- WP03 boundaries stated honestly: ICE restart and network handover are proven on the Chromium browser path (`test:e2e:sucp`) with real candidate pairs from `getStats()`; webrtc-rs 0.11 offers no `restart_ice`, so the native peer recovers transport loss by re-establishing the connection with backoff and resuming the session (session-layer reconnect is tested). TURN credential rotation is proven by the shared JS/Rust vector and the expiry/rotation unit tests; rotation against a live coturn instance with the same `use-auth-secret` remains an operator acceptance step. The committed TLS fixtures in `tests/fixtures/wp03-tls/` are non-secret localhost/other.host test identities, not deployment credentials.
- This packaging target is not a substitute for live TLS certificate tests, independent cryptographic audit, real-device tests, load tests or production operations review. The live TLS certificate tests now exist (`tests/sucp-wss-tls.e2e.mjs`); independent audit, real-device and load tests remain outstanding.
