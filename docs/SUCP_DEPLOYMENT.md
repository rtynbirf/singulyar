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

The application intentionally refuses to start in production mode when either `SUCP_STORE_PATH` or `SUCP_STORE_KEY` is absent. It also acquires an exclusive `<SUCP_STORE_PATH>.lock` file so two server processes cannot write the same mailbox concurrently. Graceful shutdown removes the lock. After SIGKILL or host failure, startup fails closed until an operator verifies that the old process is gone and removes the stale lock file. This is a single-host filesystem lock, not a distributed lock for multi-host shared storage. Generate a 32-byte key once (for example, `openssl rand -base64 32`), store it in the deployment secret manager, and inject it as `SUCP_STORE_KEY`; do not regenerate it on each deploy or existing snapshots become unreadable. The mailbox snapshot uses AES-256-GCM authenticated encryption and automatically migrates a legacy plaintext snapshot on first startup with the key configured. Keep an offline, access-controlled copy of the key and rehearse key recovery before accepting real data. The path must reside on a persistent volume, not the container writable layer. The default retention is 30 days (`SUCP_RETENTION_MS=2592000000`). The image exposes HTTP on port 8787; terminate HTTPS/WSS at a reverse proxy, keep the application port private to that proxy, and configure the proxy to forward WebSocket upgrades. The native Rust LINK peer can enforce encrypted transport by setting `SUCP_REQUIRE_WSS=1`; with this flag, `sucp-link-peer` rejects `ws://` URLs before opening a socket. Leave it unset only for isolated local development. This scheme guard does not replace live certificate-chain/hostname validation tests; those remain an acceptance gate.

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

Configure TURN through `TURN_URL`, `TURN_USER`, and `TURN_PASS`. Keep credentials in the deployment secret manager; do not bake them into the image. Native client secrets such as identity seed and journal key are separate from server configuration.

The production dependency lock now pins `ws@8.23.2`, which is outside the affected range for CVE-2026-140009; CI runs `npm audit --omit=dev --audit-level=high` before building the production image. Keep the audit gate enabled on every dependency update. CI also generates and uploads a CycloneDX SBOM containing production dependencies as the `sucp-production-sbom` workflow artifact (30-day CI retention); archive the artifact with the corresponding release candidate.

## Known limitations

- Relay snapshots are encrypted with AES-256-GCM and production startup requires `SUCP_STORE_KEY`. An offline atomic mailbox-snapshot rekey command is available; it does not rotate protocol/session keys or replace managed KMS. Key loss means mailbox loss.
- A persistent volume is required. Global conversation/event/ciphertext quotas and TTL pruning are implemented. Production uses an exclusive single-writer lock file; graceful SIGTERM/SIGINT removes it, while an unclean crash requires manual stale-lock verification/removal. Verified encrypted local backup/restore and timestamped rotation are implemented; offsite replication, scheduled-job monitoring, corruption recovery, distributed multi-host locking, filesystem durability and disaster-recovery drills remain unvalidated.
- The production startup guard, WSS-only CSP, HSTS and SUCP publish/sync rate limits are in PR #175; exact-head CI must pass before these are treated as accepted.
- The image health check verifies only `/health`; it does not prove TURN, DataChannel, media or store durability.
- This packaging target is not a substitute for live TLS certificate tests, independent cryptographic audit, real-device tests, load tests or production operations review.
