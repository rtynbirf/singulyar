import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSUCPStore } from "../server/sucp/store.mjs";
import { backupSUCPMailbox, restoreSUCPMailbox, rotateSUCPBackups, rotateSUCPStoreKey } from "../server/sucp/snapshot-tools.mjs";

const envelope = {
  protocol: "sucp", version: 1,
  conversation_id: "conversation_persist_001",
  event_id: "event_persist_000000000001",
  sender_account: "account_identifier_0001",
  sender_device: "device_identifier_01",
  scope: { kind: "account", recipient_account: "account_identifier_0002" },
  event_type: "message", created_at: 1700000000000,
  content_type: "application/octet-stream",
  crypto: { suite: "test-aead-v1", nonce: "nonce-00000001" },
  ciphertext: "ONLY_OPAQUE_CIPHERTEXT"
};

test("SUCP mailbox survives store restart and preserves opaque ciphertext/cursor", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "singulyar-sucp-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, "mailbox.json");

  const first = createSUCPStore({ filePath });
  assert.equal(first.bindRoom(envelope.conversation_id, "FAMILY2026"), true);
  const published = first.publish(envelope);
  assert.equal(published.ok, true);
  assert.equal(published.cursor, 1);
  assert.ok(fs.existsSync(filePath));

  const restarted = createSUCPStore({ filePath });
  assert.equal(restarted.getRoom(envelope.conversation_id), "FAMILY2026");
  const events = restarted.sync(envelope.conversation_id, 0, 100);
  assert.equal(events.length, 1);
  assert.equal(events[0].cursor, 1);
  assert.equal(events[0].envelope.ciphertext, envelope.ciphertext);
  assert.equal(restarted.publish(envelope).duplicate, true);
});



test("SUCP mailbox replaces a logical message across fresh event/session attempts and remembers old attempts", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "singulyar-sucp-attempt-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, "mailbox.json");
  const first = {
    ...envelope,
    protocol: "sucp-session",
    session_id: "session_attempt_0001",
    epoch: 0,
    direction: "a2b",
    sequence: 4,
    nonce: "nonce-00000001",
    logical_message_id: envelope.event_id,
    ciphertext: "FIRST_SESSION_CIPHERTEXT"
  };
  const retry = {
    ...first,
    event_id: "event_retry_000000000001",
    session_id: "session_attempt_0002",
    sequence: 0,
    nonce: "nonce-00000002",
    ciphertext: "REENCRYPTED_SESSION_CIPHERTEXT"
  };
  const store = createSUCPStore({ filePath });
  assert.equal(store.publish(first).cursor, 1);
  const replaced = store.publish(retry);
  assert.deepEqual(replaced, { ok: true, duplicate: false, replaced: true, cursor: 2 });
  assert.equal(store.sync(envelope.conversation_id, 0, 100).length, 1);
  assert.equal(store.sync(envelope.conversation_id, 0, 100)[0].envelope.event_id, retry.event_id);
  assert.equal(store.sync(envelope.conversation_id, 0, 100)[0].envelope.ciphertext, retry.ciphertext);
  // A delayed replay of the superseded attempt is an idempotent duplicate,
  // never a reason to roll the mailbox back to an older session.
  assert.equal(store.publish(first).duplicate, true);
  assert.equal(store.publish(retry).duplicate, true);

  const restarted = createSUCPStore({ filePath });
  const recovered = restarted.sync(envelope.conversation_id, 1, 100);
  assert.equal(recovered.length, 1);
  assert.equal(recovered[0].cursor, 2);
  assert.equal(recovered[0].envelope.event_id, retry.event_id);
  assert.equal(restarted.publish(first).duplicate, true);
  assert.equal(restarted.publish(retry).duplicate, true);
});

test("SUCP mailbox rejects ciphertext changes that reuse the same session coordinates", () => {
  const store = createSUCPStore();
  const first = {
    ...envelope,
    protocol: "sucp-session",
    session_id: "session_attempt_0001",
    epoch: 0,
    direction: "a2b",
    sequence: 4,
    nonce: "nonce-00000001",
    logical_message_id: envelope.event_id,
    ciphertext: "FIRST_SESSION_CIPHERTEXT"
  };
  assert.equal(store.publish(first).ok, true);
  const conflict = store.publish({ ...first, ciphertext: "ALTERED_WITHOUT_NEW_NONCE" });
  assert.equal(conflict.ok, false);
  assert.match(conflict.error, /transport attempt collision|transport coordinates collision/);
  assert.equal(store.sync(envelope.conversation_id, 0, 100).length, 1);
  assert.equal(store.sync(envelope.conversation_id, 0, 100)[0].envelope.ciphertext, first.ciphertext);
});

test("SUCP mailbox rejects nonce mutation even when transport coordinates and ciphertext are reused", () => {
  const store = createSUCPStore();
  const first = {
    ...envelope,
    protocol: "sucp-session",
    session_id: "session_attempt_0001",
    epoch: 0,
    direction: "a2b",
    sequence: 4,
    nonce: "nonce-00000001",
    logical_message_id: envelope.event_id,
    ciphertext: "UNCHANGED_CIPHERTEXT"
  };
  assert.equal(store.publish(first).ok, true);
  const conflict = store.publish({ ...first, nonce: "nonce-00000002" });
  assert.equal(conflict.ok, false);
  assert.match(conflict.error, /transport coordinates collision|transport attempt collision/);
  assert.equal(store.sync(envelope.conversation_id, 0, 100).length, 1);
  assert.equal(store.sync(envelope.conversation_id, 0, 100)[0].envelope.nonce, first.nonce);
});

test("SUCP mailbox rejects reuse of transport coordinates across logical messages", () => {
  const store = createSUCPStore();
  const first = {
    ...envelope,
    protocol: "sucp-session",
    session_id: "session_attempt_0001",
    epoch: 0,
    direction: "a2b",
    sequence: 4,
    nonce: "nonce-00000001",
    logical_message_id: envelope.event_id,
    ciphertext: "FIRST_SESSION_CIPHERTEXT"
  };
  assert.equal(store.publish(first).ok, true);
  const conflict = store.publish({
    ...first,
    event_id: "event_retry_000000000002",
    logical_message_id: "event_retry_000000000002",
    ciphertext: "DIFFERENT_LOGICAL_EVENT"
  });
  assert.equal(conflict.ok, false);
  assert.match(conflict.error, /transport coordinates collision/);
  assert.equal(store.sync(envelope.conversation_id, 0, 100).length, 1);
});

test("SUCP mailbox enforces global conversation, event and ciphertext quotas", () => {
  const store = createSUCPStore({
    maxPerConversation: 5, maxConversations: 1, maxTotalEvents: 2, maxTotalCiphertextBytes: 10
  });
  const base = { ...envelope, conversation_id: "conversation_quota_001", ciphertext: "123456" };
  assert.equal(store.publish({ ...base, event_id: "event_quota_000000000001" }).ok, true);
  const tooLarge = store.publish({ ...base, event_id: "event_quota_000000000002", ciphertext: "12345" });
  assert.match(tooLarge.error, /ciphertext quota/);
  assert.equal(store.publish({ ...base, event_id: "event_quota_000000000003", ciphertext: "1234" }).ok, true);
  const tooManyEvents = store.publish({ ...base, event_id: "event_quota_000000000004", ciphertext: "1" });
  assert.match(tooManyEvents.error, /event quota/);
  const tooManyConversations = store.publish({
    ...base, conversation_id: "conversation_quota_002", event_id: "event_quota_000000000005", ciphertext: "1"
  });
  assert.match(tooManyConversations.error, /conversation quota/);
});

test("SUCP rejected publish releases its newly-created room binding", () => {
  const store = createSUCPStore({ maxConversations: 2, maxTotalEvents: 1 });
  assert.equal(store.bindRoom(envelope.conversation_id, "ROOMA01"), true);
  assert.equal(store.publish(envelope).ok, true);

  const rejectedConversation = "conversation_quota_002";
  assert.equal(store.bindRoom(rejectedConversation, "ROOMB02"), true);
  const rejected = store.publish({ ...envelope, conversation_id: rejectedConversation, event_id: "event_quota_000000000002" });
  assert.match(rejected.error, /event quota/);
  assert.equal(store.unbindRoom(rejectedConversation, "ROOMB02"), true);
  assert.equal(store.getRoom(rejectedConversation), null);
  assert.equal(store.bindRoom("conversation_quota_003", "ROOMC03"), true);
});

test("SUCP failed durable write restores the evicted prior event", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "singulyar-sucp-rollback-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "mailbox");
  fs.mkdirSync(dir);
  const filePath = path.join(dir, "mailbox.json");
  const store = createSUCPStore({ filePath, maxPerConversation: 1 });
  assert.equal(store.publish(envelope).ok, true);

  const moved = path.join(root, "moved");
  fs.renameSync(dir, moved);
  fs.writeFileSync(dir, "not-a-directory");
  const failed = store.publish({ ...envelope, event_id: "event_persist_000000000002", ciphertext: "NEXT_CIPHERTEXT" });
  assert.equal(failed.ok, false);
  assert.equal(store.sync(envelope.conversation_id).length, 1);
  assert.equal(store.sync(envelope.conversation_id)[0].envelope.event_id, envelope.event_id);
  assert.equal(store.publish(envelope).duplicate, true);
});

test("SUCP mailbox expires retained events on restart and frees quota", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "singulyar-sucp-ttl-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, "mailbox.json");
  const first = createSUCPStore({ filePath, maxTotalEvents: 1 });
  assert.equal(first.publish(envelope).ok, true);

  const snapshot = JSON.parse(fs.readFileSync(filePath, "utf8"));
  snapshot.conversations[0][1][0].accepted_at = 1;
  fs.writeFileSync(filePath, JSON.stringify(snapshot));

  const restarted = createSUCPStore({ filePath, maxTotalEvents: 1, retentionMs: 1000 });
  assert.equal(restarted.sync(envelope.conversation_id).length, 0);
  assert.equal(restarted.publish(envelope).ok, true);
  const persisted = JSON.parse(fs.readFileSync(filePath, "utf8"));
  assert.equal(persisted.conversations[0][1].length, 1);
});

test("SUCP TTL pruning restores room binding when durable rewrite fails", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "singulyar-sucp-ttl-rollback-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "mailbox");
  fs.mkdirSync(dir);
  const filePath = path.join(dir, "mailbox.json");
  const store = createSUCPStore({ filePath, retentionMs: 1 });
  assert.equal(store.bindRoom(envelope.conversation_id, "ROOMA01"), true);
  assert.equal(store.publish(envelope).ok, true);
  await new Promise(resolve => setTimeout(resolve, 5));

  const moved = path.join(root, "moved");
  fs.renameSync(dir, moved);
  fs.writeFileSync(dir, "not-a-directory");
  assert.deepEqual(store.sync(envelope.conversation_id), []);
  assert.equal(store.getRoom(envelope.conversation_id), "ROOMA01");
  assert.match(store.persistError, /ENOTDIR|EEXIST/);

  fs.unlinkSync(dir);
  fs.renameSync(moved, dir);
  assert.deepEqual(store.sync(envelope.conversation_id), []);
  assert.equal(store.getRoom(envelope.conversation_id), null);
});

test("SUCP TTL removes stale room binding and releases conversation quota", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "singulyar-sucp-bound-ttl-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, "mailbox.json");
  const first = createSUCPStore({ filePath, maxConversations: 1, retentionMs: 1000 });
  assert.equal(first.bindRoom(envelope.conversation_id, "ROOMA01"), true);
  assert.equal(first.publish(envelope).ok, true);

  const snapshot = JSON.parse(fs.readFileSync(filePath, "utf8"));
  snapshot.conversations[0][1][0].accepted_at = 1;
  fs.writeFileSync(filePath, JSON.stringify(snapshot));

  const restarted = createSUCPStore({ filePath, maxConversations: 1, retentionMs: 1000 });
  assert.equal(restarted.getRoom(envelope.conversation_id), null);
  assert.equal(restarted.bindRoom("conversation_quota_002", "ROOMB02"), true);
  assert.equal(restarted.publish({ ...envelope, conversation_id: "conversation_quota_002" }).ok, true);
});

test("SUCP mailbox snapshot is AES-256-GCM encrypted and authenticated", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "singulyar-sucp-encrypted-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, "mailbox.json");
  const key = Buffer.alloc(32, 7).toString("base64");
  const first = createSUCPStore({ filePath, encryptionKey: key });
  assert.equal(first.publish(envelope).ok, true);

  const raw = fs.readFileSync(filePath, "utf8");
  assert.equal(JSON.parse(raw).version, 2);
  assert.match(raw, /aes-256-gcm/);
  assert.equal(raw.includes(envelope.ciphertext), false);

  const restarted = createSUCPStore({ filePath, encryptionKey: key });
  assert.equal(restarted.sync(envelope.conversation_id)[0].envelope.event_id, envelope.event_id);
  assert.throws(
    () => createSUCPStore({ filePath, encryptionKey: Buffer.alloc(32, 8).toString("base64") }),
    /authenticate\/decrypt/
  );
  assert.throws(() => createSUCPStore({ filePath }), /SUCP_STORE_KEY is required/);
});

test("SUCP mailbox migrates a legacy plaintext snapshot when an encryption key is configured", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "singulyar-sucp-migrate-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, "mailbox.json");
  const first = createSUCPStore({ filePath });
  assert.equal(first.publish(envelope).ok, true);

  const key = Buffer.alloc(32, 9).toString("base64");
  createSUCPStore({ filePath, encryptionKey: key });
  const migrated = JSON.parse(fs.readFileSync(filePath, "utf8"));
  assert.equal(migrated.version, 2);
  assert.equal(JSON.stringify(migrated).includes(envelope.ciphertext), false);
});

test("SUCP mailbox key rotation is atomic, exclusive and preserves the mailbox", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "singulyar-sucp-rekey-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, "mailbox.json");
  const oldKey = Buffer.alloc(32, 21).toString("base64");
  const newKey = Buffer.alloc(32, 22).toString("base64");
  const source = createSUCPStore({ filePath, encryptionKey: oldKey });
  assert.equal(source.publish(envelope).ok, true);
  const before = fs.readFileSync(filePath, "utf8");

  fs.writeFileSync(`${filePath}.lock`, JSON.stringify({ pid: 123 }));
  assert.throws(
    () => rotateSUCPStoreKey({ filePath, oldEncryptionKey: oldKey, newEncryptionKey: newKey }),
    /mailbox is locked/
  );
  assert.equal(fs.readFileSync(filePath, "utf8"), before);
  fs.unlinkSync(`${filePath}.lock`);

  assert.throws(
    () => rotateSUCPStoreKey({ filePath, oldEncryptionKey: Buffer.alloc(32, 23).toString("base64"), newEncryptionKey: newKey }),
    /authenticate SUCP snapshot/
  );
  assert.equal(fs.readFileSync(filePath, "utf8"), before);

  assert.equal(rotateSUCPStoreKey({ filePath, oldEncryptionKey: oldKey, newEncryptionKey: newKey }), filePath);
  assert.equal(fs.existsSync(`${filePath}.lock`), false);
  assert.throws(() => createSUCPStore({ filePath, encryptionKey: oldKey }), /authenticate\/decrypt/);
  const rotated = createSUCPStore({ filePath, encryptionKey: newKey });
  assert.equal(rotated.sync(envelope.conversation_id).length, 1);
  assert.equal(rotated.sync(envelope.conversation_id)[0].envelope.event_id, envelope.event_id);
});

test("SUCP backup rotation keeps the newest verified encrypted generations", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "singulyar-sucp-rotate-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const key = Buffer.alloc(32, 15).toString("base64");
  const sourcePath = path.join(dir, "live", "mailbox.json");
  const backupDir = path.join(dir, "backups");
  const source = createSUCPStore({ filePath: sourcePath, encryptionKey: key });
  assert.equal(source.publish(envelope).ok, true);

  const first = rotateSUCPBackups({ sourcePath, backupDir, encryptionKey: key, keepCount: 2, now: new Date("2026-12-10T01:00:00.000Z") });
  const second = rotateSUCPBackups({ sourcePath, backupDir, encryptionKey: key, keepCount: 2, now: new Date("2026-12-10T02:00:00.000Z") });
  const third = rotateSUCPBackups({ sourcePath, backupDir, encryptionKey: key, keepCount: 2, now: new Date("2026-12-10T03:00:00.000Z") });
  const files = fs.readdirSync(backupDir).sort();
  assert.equal(files.length, 2);
  assert.equal(files.includes(path.basename(first)), false);
  assert.equal(files.includes(path.basename(second)), true);
  assert.equal(files.includes(path.basename(third)), true);
  for (const file of files) {
    const restored = createSUCPStore({ filePath: path.join(backupDir, file), encryptionKey: key });
    assert.equal(restored.sync(envelope.conversation_id).length, 1);
  }
});

test("encrypted SUCP restore refuses to replace a mailbox held by a live writer", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "singulyar-sucp-restore-lock-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const key = Buffer.alloc(32, 13).toString("base64");
  const sourcePath = path.join(dir, "source.json");
  const backupPath = path.join(dir, "backup.json.enc");
  const targetPath = path.join(dir, "target.json");
  assert.equal(createSUCPStore({ filePath: sourcePath, encryptionKey: key }).publish(envelope).ok, true);
  backupSUCPMailbox({ sourcePath, backupPath, encryptionKey: key });
  const target = createSUCPStore({ filePath: targetPath, encryptionKey: key });
  const targetEnvelope = {
    ...envelope,
    conversation_id: "conversation_restore_003",
    event_id: "event_restore_000000000003",
    ciphertext: "KEEP_EXISTING_TARGET"
  };
  assert.equal(target.publish(targetEnvelope).ok, true);
  const before = fs.readFileSync(targetPath, "utf8");
  fs.writeFileSync(`${targetPath}.lock`, JSON.stringify({ pid: 123 }));
  assert.throws(
    () => restoreSUCPMailbox({ backupPath, targetPath, encryptionKey: key }),
    /target SUCP mailbox is locked/
  );
  assert.equal(fs.readFileSync(targetPath, "utf8"), before);
});

test("encrypted SUCP mailbox backup and restore are verified and atomic", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "singulyar-sucp-backup-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const key = Buffer.alloc(32, 11).toString("base64");
  const sourcePath = path.join(dir, "live", "mailbox.json");
  const backupPath = path.join(dir, "offsite", "mailbox-001.json.enc");
  const targetPath = path.join(dir, "restore", "mailbox.json");

  const source = createSUCPStore({ filePath: sourcePath, encryptionKey: key });
  assert.equal(source.publish(envelope).ok, true);
  assert.equal(backupSUCPMailbox({ sourcePath, backupPath, encryptionKey: key }), backupPath);
  const backupText = fs.readFileSync(backupPath, "utf8");
  assert.equal(JSON.parse(backupText).version, 2);
  assert.equal(backupText.includes(envelope.ciphertext), false);
  assert.throws(() => backupSUCPMailbox({ sourcePath, backupPath, encryptionKey: key }), /already exists/);

  const other = createSUCPStore({ filePath: targetPath, encryptionKey: key });
  const otherEnvelope = {
    ...envelope,
    conversation_id: "conversation_restore_002",
    event_id: "event_restore_000000000001",
    ciphertext: "RESTORE_TARGET_ONLY"
  };
  assert.equal(other.publish(otherEnvelope).ok, true);

  assert.equal(restoreSUCPMailbox({ backupPath, targetPath, encryptionKey: key }), targetPath);
  const restored = createSUCPStore({ filePath: targetPath, encryptionKey: key });
  assert.equal(restored.sync(envelope.conversation_id).length, 1);
  assert.equal(restored.sync(envelope.conversation_id)[0].envelope.event_id, envelope.event_id);
  assert.equal(restored.sync(otherEnvelope.conversation_id).length, 0);

  const before = fs.readFileSync(targetPath, "utf8");
  assert.throws(
    () => restoreSUCPMailbox({ backupPath, targetPath, encryptionKey: Buffer.alloc(32, 12).toString("base64") }),
    /authenticate\/decrypt/
  );
  assert.equal(fs.readFileSync(targetPath, "utf8"), before);
});

test("SUCP session envelope is accepted by the relay mailbox", () => {
  const store = createSUCPStore();
  const sessionEnvelope = {
    protocol: "sucp-session", version: 1,
    conversation_id: "conversation_persist_001",
    event_id: "event_session_000000000001",
    sender_account: "account_identifier_0001",
    sender_device: "device_identifier_01",
    scope: { kind: "group", group_id: "conversation_persist_001", epoch: 0 },
    event_type: "message", created_at: 1700000000001,
    content_type: "text/plain; charset=utf-8",
    session_id: "session_identifier_001",
    epoch: 0, direction: "a2b", sequence: 0,
    nonce: "AAAAAAAAAAAAAAAA",
    ciphertext: "OPAQUE_AES_GCM_CIPHERTEXT"
  };
  assert.equal(store.validateEnvelope(sessionEnvelope), null);
  assert.equal(store.publish(sessionEnvelope).ok, true);
  assert.equal(store.sync(sessionEnvelope.conversation_id)[0].envelope.event_id, sessionEnvelope.event_id);
});
