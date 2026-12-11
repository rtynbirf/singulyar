# LINK SUCP durability operations runbook

This runbook distinguishes implemented local mechanisms from deployment guarantees. Do not mark a production control complete until the corresponding drill has run against the deployed volumes.

## 1. Primary mailbox

Production LINK requires:

- `NODE_ENV=production`
- `SUCP_STORE_PATH` on a persistent volume (not the container filesystem)
- `SUCP_STORE_KEY` containing a Base64-encoded 32-byte key
- one active writer per mailbox file; the process lock deliberately rejects a second writer

The mailbox snapshot is AES-256-GCM encrypted and atomically replaced. The encryption key must be stored outside both the primary and backup volumes (secret manager/KMS); never put it in the backup directory or repository.

## 2. Automated backup generation

Mount a second persistent volume at a path distinct from `SUCP_STORE_PATH`, then configure:

- `SUCP_BACKUP_DIR=/mnt/sucp-backups`
- `SUCP_BACKUP_KEEP=168` (for hourly backups, seven days of local generations)
- `SUCP_STORE_KEY` from the same secret manager used by LINK

Run the existing command from the LINK service image:

```sh
npm run sucp:backup:rotate
```

Schedule it with the platform's cron/scheduled-job facility (recommended: hourly). The command creates a separately stored, authenticated AES-256-GCM snapshot, fsyncs it and its directory, and prunes old generations only after creating the new verified backup.

**Important:** a second mount on the same host or volume group is not an independent failure domain. Replicate completed backup files to a separately administered offsite/object-storage account with versioning/immutability and alert on missed runs. No cloud credentials or remote object-store adapter are currently configured in this repository; do not claim offsite backup until this is deployed and tested.

## 3. Restore after primary-volume loss

1. Stop LINK and confirm no writer process is active.
2. Provision a fresh persistent volume.
3. Fetch a backup from the independent failure domain.
4. Restore with the same externally held key:

```sh
npm run sucp:restore -- /mnt/sucp-backups/<verified-backup>.json.enc /mnt/sucp-primary/mailbox.json
```

5. Start LINK and verify mailbox health, conversation sync cursors, and a two-client message round trip.
6. Record the backup timestamp, restored snapshot identifier, operator, and observed recovery-point/recovery-time.

The restore tool authenticates the encrypted snapshot before atomic replacement and refuses to overwrite a mailbox with an active writer lock.

## 4. Required recurring drills

- Monthly: restore the newest backup to a clean volume and run the SUCP store + two-client E2E tests against it.
- Quarterly: simulate loss of the primary volume and restore only from the offsite copy.
- Alert on backup job failure, backup age exceeding the agreed RPO, low volume space, and restore verification failure.
- Keep at least one immutable backup generation outside the primary account/region.

## 5. Delivery acknowledgement and mailbox compaction

The client-side encrypted receipt currently means the recipient application committed the message locally. Server-side per-device acknowledgement and compaction are **not** complete. Do not delete a shared conversation event based on one device receipt: account/group scopes may have multiple recipient devices. A safe implementation needs a durable recipient-device membership/epoch snapshot, per-device receipt ledger, and an explicit policy for removed/offline devices before server-side compaction is enabled.

## 6. Production verification status

Repository unit tests exercise encrypted backup, authentication, key rotation, restore, and restoration after simulated primary-path loss. These are local filesystem tests. They do not prove a platform's persistent-volume semantics, independent offsite replication, or a real production restore. Those remain deployment drills.
