import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createSUCPStore } from "./store.mjs";

function verifyEncryptedSnapshot(filePath, encryptionKey) {
  if (!filePath || !fs.existsSync(filePath)) throw new Error("SUCP snapshot does not exist");
  createSUCPStore({ filePath, encryptionKey });
  const snapshot = JSON.parse(fs.readFileSync(filePath, "utf8"));
  if (snapshot.version !== 2 || snapshot.algorithm !== "aes-256-gcm") {
    throw new Error("Backup/restore requires an AES-256-GCM encrypted SUCP snapshot");
  }
}

function fsyncDirectory(directory) {
  const fd = fs.openSync(directory, "r");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function atomicCopyEncryptedSnapshot(sourcePath, destinationPath, encryptionKey, { overwrite = false } = {}) {
  const source = path.resolve(sourcePath || "");
  const destination = path.resolve(destinationPath || "");
  if (!sourcePath || !destinationPath) throw new TypeError("source and destination paths are required");
  if (source === destination) throw new Error("source and destination must be different paths");
  if (!fs.existsSync(source)) throw new Error("source SUCP snapshot does not exist");
  if (!overwrite && fs.existsSync(destination)) throw new Error("backup destination already exists");

  const directory = path.dirname(destination);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = `${destination}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`;
  try {
    fs.copyFileSync(source, temporary, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(temporary, 0o600);
    verifyEncryptedSnapshot(temporary, encryptionKey);
    const fd = fs.openSync(temporary, "r");
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(temporary, destination);
    fsyncDirectory(directory);
    return destination;
  } catch (error) {
    try { fs.unlinkSync(temporary); } catch {}
    throw error;
  }
}

/**
 * Create a separately stored, encrypted and cryptographically verified copy.
 * The key is never copied into the backup.
 */
export function backupSUCPMailbox({ sourcePath, backupPath, encryptionKey }) {
  // Copy the live atomic snapshot first; verification/pruning happens only on
  // the temporary copy so a backup never writes through the running server.
  return atomicCopyEncryptedSnapshot(sourcePath, backupPath, encryptionKey);
}

/**
 * Restore an encrypted snapshot atomically. Stop the LINK service first so no
 * process can write to the target while it is being replaced.
 */
export function restoreSUCPMailbox({ backupPath, targetPath, encryptionKey }) {
  if (targetPath && fs.existsSync(`${targetPath}.lock`)) {
    throw new Error("target SUCP mailbox is locked; stop the LINK service before restore");
  }
  // The temporary target is authenticated before the atomic replacement.
  return atomicCopyEncryptedSnapshot(backupPath, targetPath, encryptionKey, { overwrite: true });
}


/**
 * Create a timestamped verified backup and retain the newest keepCount files.
 * The destination directory should be a separate persistent volume and
 * replicated to an independent failure domain by the deployment.
 */
export function rotateSUCPBackups({ sourcePath, backupDir, encryptionKey, keepCount = 24, now = new Date() }) {
  if (!Number.isSafeInteger(keepCount) || keepCount < 1) throw new TypeError("keepCount must be a positive safe integer");
  if (!backupDir) throw new TypeError("backupDir is required");
  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  const timestamp = now.toISOString().replace(/:/g, "-").replace(".", "-");
  const backupPath = path.join(
    backupDir,
    `sucp-mailbox-${timestamp}-${randomBytes(4).toString("hex")}.json.enc`
  );
  backupSUCPMailbox({ sourcePath, backupPath, encryptionKey });
  const pattern = /^sucp-mailbox-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[a-f0-9]{8}\.json\.enc$/;
  const backups = fs.readdirSync(backupDir).filter(name => pattern.test(name)).sort();
  for (const stale of backups.slice(0, Math.max(0, backups.length - keepCount))) {
    fs.unlinkSync(path.join(backupDir, stale));
  }
  fsyncDirectory(backupDir);
  return backupPath;
}

function main() {
  const [command, first, second] = process.argv.slice(2);
  const encryptionKey = process.env.SUCP_STORE_KEY;
  if (!encryptionKey) throw new Error("SUCP_STORE_KEY is required");
  if (command === "backup" && first) {
    const result = backupSUCPMailbox({
      sourcePath: process.env.SUCP_STORE_PATH,
      backupPath: first,
      encryptionKey
    });
    process.stdout.write(`Encrypted SUCP backup verified: ${result}\n`);
    return;
  }
  if (command === "rotate") {
    const result = rotateSUCPBackups({
      sourcePath: process.env.SUCP_STORE_PATH,
      backupDir: process.env.SUCP_BACKUP_DIR,
      encryptionKey,
      keepCount: Number(process.env.SUCP_BACKUP_KEEP || 24)
    });
    process.stdout.write(`Encrypted SUCP backup generation verified: ${result}\n`);
    return;
  }
  if (command === "restore" && first) {
    const result = restoreSUCPMailbox({
      backupPath: first,
      targetPath: second || process.env.SUCP_STORE_PATH,
      encryptionKey
    });
    process.stdout.write(`Encrypted SUCP snapshot restored: ${result}\n`);
    return;
  }
  throw new Error("Usage: node server/sucp/snapshot-tools.mjs backup <backup-path> | rotate | restore <backup-path> [target-path]");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); }
  catch (error) {
    process.stderr.write(`SUCP snapshot operation failed: ${error.message}\n`);
    process.exitCode = 1;
  }
}
