import fs from "node:fs";
import path from "node:path";
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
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


/**
 * Re-encrypt the live mailbox snapshot under a new at-rest key.
 * This is an offline maintenance operation: the same exclusive lock used by
 * the LINK writer is held throughout so the service cannot race the rewrite.
 * This does not rotate SUCP session/group keys or replace a KMS lifecycle.
 */
export function rotateSUCPStoreKey({ filePath, oldEncryptionKey, newEncryptionKey }) {
  if (!filePath) throw new TypeError("filePath is required");
  const source = path.resolve(filePath);
  if (!fs.existsSync(source)) throw new Error("SUCP snapshot does not exist");
  const decodeKey = (value, label) => {
    const key = Buffer.isBuffer(value) ? Buffer.from(value) : Buffer.from(String(value || ""), "base64");
    if (key.length !== 32) throw new TypeError(`${label} must decode to exactly 32 bytes`);
    return key;
  };
  const oldKey = decodeKey(oldEncryptionKey, "SUCP_STORE_OLD_KEY");
  const newKey = decodeKey(newEncryptionKey, "SUCP_STORE_NEW_KEY");
  if (oldKey.equals(newKey)) throw new Error("new SUCP store key must differ from the old key");

  const directory = path.dirname(source);
  const lockPath = `${source}.lock`;
  const token = randomUUID();
  let lockFd;
  try {
    lockFd = fs.openSync(lockPath, "wx", 0o600);
  } catch (error) {
    if (error.code === "EEXIST") throw new Error("SUCP mailbox is locked; stop LINK and verify no writer is active before key rotation");
    throw error;
  }

  let temporary;
  try {
    fs.writeFileSync(lockFd, JSON.stringify({
      pid: process.pid,
      hostname: process.env.HOSTNAME || "unknown",
      startedAt: new Date().toISOString(),
      token,
      operation: "key-rotation"
    }));
    fs.fsyncSync(lockFd);
    fsyncDirectory(directory);

    const raw = JSON.parse(fs.readFileSync(source, "utf8"));
    if (raw.version !== 2 || raw.algorithm !== "aes-256-gcm" ||
        typeof raw.nonce !== "string" || typeof raw.tag !== "string" || typeof raw.ciphertext !== "string") {
      throw new Error("SUCP key rotation requires an AES-256-GCM encrypted mailbox snapshot");
    }
    const aad = Buffer.from("singulyar-sucp-mailbox-v2", "utf8");
    let plaintext;
    try {
      const decipher = createDecipheriv("aes-256-gcm", oldKey, Buffer.from(raw.nonce, "base64"));
      decipher.setAAD(aad);
      decipher.setAuthTag(Buffer.from(raw.tag, "base64"));
      plaintext = Buffer.concat([
        decipher.update(Buffer.from(raw.ciphertext, "base64")),
        decipher.final()
      ]);
    } catch {
      throw new Error("Unable to authenticate SUCP snapshot with SUCP_STORE_OLD_KEY");
    }
    const snapshot = JSON.parse(plaintext.toString("utf8"));
    if (snapshot.version !== 1 || !Array.isArray(snapshot.conversations)) {
      throw new Error("Unsupported SUCP mailbox snapshot payload");
    }

    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", newKey, nonce);
    cipher.setAAD(aad);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const next = JSON.stringify({
      version: 2,
      algorithm: "aes-256-gcm",
      nonce: nonce.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
      ciphertext: ciphertext.toString("base64")
    });
    temporary = `${source}.${process.pid}.${randomBytes(8).toString("hex")}.rekey.tmp`;
    const fd = fs.openSync(temporary, "wx", 0o600);
    try { fs.writeFileSync(fd, next, "utf8"); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    fs.renameSync(temporary, source);
    temporary = undefined;
    fsyncDirectory(directory);
    return source;
  } finally {
    if (temporary) {
      try { fs.unlinkSync(temporary); } catch {}
    }
    try {
      const metadata = JSON.parse(fs.readFileSync(lockPath, "utf8"));
      if (metadata.token === token) {
        fs.unlinkSync(lockPath);
        fsyncDirectory(directory);
      }
    } finally {
      try { fs.closeSync(lockFd); } catch {}
    }
  }
}

function main() {
  const [command, first, second] = process.argv.slice(2);
  if (command === "rekey") {
    const result = rotateSUCPStoreKey({
      filePath: first || process.env.SUCP_STORE_PATH,
      oldEncryptionKey: process.env.SUCP_STORE_OLD_KEY,
      newEncryptionKey: process.env.SUCP_STORE_NEW_KEY
    });
    process.stdout.write(`Encrypted SUCP mailbox key rotated: ${result}\\n`);
    return;
  }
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
  throw new Error("Usage: node server/sucp/snapshot-tools.mjs backup <backup-path> | rotate | restore <backup-path> [target-path] | rekey [mailbox-path]");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); }
  catch (error) {
    process.stderr.write(`SUCP snapshot operation failed: ${error.message}\n`);
    process.exitCode = 1;
  }
}
