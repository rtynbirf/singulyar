import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { generateKeyPairSync, sign as signBytes } from "node:crypto";
import { createSUCPStore } from "../server/sucp/store.mjs";
import { backupSUCPMailbox, restoreSUCPMailbox, rotateSUCPBackups, rotateSUCPStoreKey } from "../server/sucp/snapshot-tools.mjs";

const proofFields = payload => Object.fromEntries(
  Object.entries(payload).filter(([key]) => key !== "protocol")
);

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


test("SUCP logical identity requires a trusted device key and deduplicates re-encrypted attempts", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "singulyar-sucp-logical-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, "mailbox.json");
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const signingPublicKey = publicKey.export({ format: "jwk" });
  const commitment = {
    protocol: "SUCP-IDENTITY-COMMITMENT-2",
    logical_message_id: "logical_message_0000000001",
    conversation_id: envelope.conversation_id,
    sender_account: envelope.sender_account,
    sender_device: envelope.sender_device,
    event_type: envelope.event_type,
    content_commitment: "sha256:" + "a".repeat(64),
    causal_parent_ids: []
  };
  const canonical = value => value === null || typeof value !== "object" ? JSON.stringify(value)
    : Array.isArray(value) ? "[" + value.map(canonical).join(",") + "]"
    : "{" + Object.keys(value).sort().map(k => JSON.stringify(k) + ":" + canonical(value[k])).join(",") + "}";
  const proofFor = payload => ({
    algorithm: "Ed25519", publicKey: signingPublicKey,
    signature: signBytes(null, Buffer.from(canonical(payload)), privateKey).toString("base64")
  });
  const trusted = (account, device) => account === envelope.sender_account && device === envelope.sender_device
    ? { status: "active", signingPublicKey, manifestVersion: 4 } : null;
  const store = createSUCPStore({ filePath, resolveTrustedDevice: trusted });
  // proofFields() excludes the commitment's protocol field so the logical
  // message stays a sucp v1 envelope carrying SUCP-IDENTITY-COMMITMENT-1 proof fields.
  const logical = { ...envelope, ...proofFields(commitment), identity_proof: proofFor(commitment) };
  assert.equal(store.publish({ ...logical, identity_proof: undefined }).ok, false);
  const first = store.publish(logical);
  assert.equal(first.ok, true);
  assert.equal(first.duplicate, false);

  const reencrypted = store.publish({
    ...logical, event_id: "event_persist_000000000002",
    ciphertext: "NEW_CIPHERTEXT",
    crypto: { suite: "test-aead-v1", nonce: "nonce-00000002" }
  });
  assert.equal(reencrypted.ok, true);
  assert.equal(reencrypted.logical_duplicate, true);
  assert.equal(reencrypted.reencrypted, true);
  assert.equal(reencrypted.cursor, first.cursor);
  assert.equal(store.sync(envelope.conversation_id).length, 1);
  const afterReencrypt = store.sync(envelope.conversation_id)[0];
  assert.equal(afterReencrypt.envelope.event_id, "event_persist_000000000002");
  assert.equal(afterReencrypt.envelope.ciphertext, "NEW_CIPHERTEXT");
  assert.equal(afterReencrypt.superseded_attempts.length, 1);
  assert.equal(afterReencrypt.superseded_attempts[0].event_id, logical.event_id);
  assert.match(afterReencrypt.superseded_attempts[0].ciphertext_sha256, /^[a-f0-9]{64}$/);
  // A delayed replay of the superseded attempt is an idempotent duplicate,
  // never a command to roll the mailbox back to stale ciphertext.
  const staleReplay = store.publish(logical);
  assert.equal(staleReplay.ok, true);
  assert.equal(staleReplay.duplicate, true);
  assert.equal(staleReplay.cursor, first.cursor);
  assert.equal(store.sync(envelope.conversation_id)[0].envelope.ciphertext, "NEW_CIPHERTEXT");

  const reboundPayload = { ...commitment, content_commitment: "sha256:" + "b".repeat(64) };
  const rebound = store.publish({
    ...logical, ...proofFields(reboundPayload), event_id: "event_persist_000000000003",
    identity_proof: proofFor(reboundPayload)
  });
  assert.equal(rebound.ok, false);
  assert.match(rebound.error, /identity conflict/);

  const revokedStore = createSUCPStore({ resolveTrustedDevice: () => ({ status: "revoked", signingPublicKey }) });
  assert.match(revokedStore.publish(logical).error, /not trusted or has been revoked/);

  const restarted = createSUCPStore({ filePath, resolveTrustedDevice: trusted });
  const replay = restarted.publish({
    ...logical, event_id: "event_persist_000000000004",
    ciphertext: "AFTER_RESTART_CIPHERTEXT",
    crypto: { suite: "test-aead-v1", nonce: "nonce-00000004" }
  });
  assert.equal(replay.ok, true);
  assert.equal(replay.logical_duplicate, true);
  assert.equal(restarted.sync(envelope.conversation_id).length, 1);
  const staleReplayAfterRestart = restarted.publish(logical);
  assert.equal(staleReplayAfterRestart.ok, true);
  assert.equal(staleReplayAfterRestart.duplicate, true);
  assert.equal(restarted.sync(envelope.conversation_id)[0].envelope.ciphertext, "AFTER_RESTART_CIPHERTEXT");
});


test("SUCP logical identity proof rejects tampering of every signed binding and malformed SHA-256 commitments", t => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const signingPublicKey = publicKey.export({ format: "jwk" });
  const canonical = value => value === null || typeof value !== "object" ? JSON.stringify(value)
    : Array.isArray(value) ? "[" + value.map(canonical).join(",") + "]"
    : "{" + Object.keys(value).sort().map(k => JSON.stringify(k) + ":" + canonical(value[k])).join(",") + "}";
  const proofFor = payload => ({
    algorithm: "Ed25519", publicKey: signingPublicKey,
    signature: signBytes(null, Buffer.from(canonical(payload)), privateKey).toString("base64")
  });
  const payload = {
    protocol: "SUCP-IDENTITY-COMMITMENT-2",
    logical_message_id: "logical_message_proof_0001",
    conversation_id: envelope.conversation_id,
    sender_account: envelope.sender_account,
    sender_device: envelope.sender_device,
    event_type: "message",
    content_commitment: "sha256:" + "c".repeat(64),
    causal_parent_ids: []
  };
  const trusted = (account, device) => account === envelope.sender_account && device === envelope.sender_device
    ? { status: "active", signingPublicKey, manifestVersion: 7 } : null;
  const store = createSUCPStore({ resolveTrustedDevice: trusted });
  const valid = { ...envelope, ...proofFields(payload), identity_proof: proofFor(payload) };
  assert.equal(store.publish(valid).ok, true);

  const mutations = [
    ["logical_message_id", "logical_message_proof_0002"],
    ["conversation_id", "conversation_proof_other_001"],
    ["sender_account", "account_identifier_9999"],
    ["sender_device", "device_identifier_99"],
    ["event_type", "attachment"],
    ["content_commitment", "sha256:" + "d".repeat(64)],
    ["causal_parent_ids", ["logical_message_proof_9999"]]
  ];
  for (const [field, value] of mutations) {
    const changed = { ...valid, event_id: "event_proof_tamper_" + String(mutations.indexOf(mutations.find(x => x[0] === field))).padStart(3, "0"), [field]: value };
    const result = store.publish(changed);
    assert.equal(result.ok, false, field + " must remain bound to the Ed25519 proof");
    if (field === "sender_account" || field === "sender_device") {
      assert.match(result.error, /sender device is not trusted or has been revoked/);
    } else {
      assert.match(result.error, /invalid identity commitment signature/);
    }
  }

  const strippedCausalParents = { ...valid, event_id: "event_proof_stripped_parents_01" };
  delete strippedCausalParents.causal_parent_ids;
  const strippedResult = store.publish(strippedCausalParents);
  assert.equal(strippedResult.ok, false,
    "removing the v2 causal list must not downgrade its signature to a valid v1 proof");
  assert.match(strippedResult.error, /invalid identity commitment signature/);

  const duplicateParentsPayload = {
    ...payload,
    logical_message_id: "logical_message_proof_0004",
    causal_parent_ids: ["logical_parent_message_0001", "logical_parent_message_0001"]
  };
  const duplicateParents = {
    ...envelope,
    event_id: "event_proof_duplicate_parents_01",
    ...proofFields(duplicateParentsPayload),
    identity_proof: proofFor(duplicateParentsPayload)
  };
  const duplicateParentsResult = store.publish(duplicateParents);
  assert.equal(duplicateParentsResult.ok, false);
  assert.match(duplicateParentsResult.error, /invalid causal_parent_ids/);

  const badSignature = { ...valid, event_id: "event_proof_bad_signature_01",
    identity_proof: { ...valid.identity_proof, signature: Buffer.alloc(64).toString("base64") } };
  assert.equal(store.publish(badSignature).ok, false);
  assert.match(store.publish(badSignature).error, /invalid identity commitment signature/);

  const malformedPayload = { ...payload, logical_message_id: "logical_message_proof_0003", content_commitment: "sha256:not-a-digest" };
  const malformed = { ...envelope, event_id: "event_proof_bad_digest_01", ...proofFields(malformedPayload),
    identity_proof: proofFor(malformedPayload) };
  const malformedResult = store.publish(malformed);
  assert.equal(malformedResult.ok, false);
  assert.match(malformedResult.error, /invalid logical identity commitment/);
  assert.equal(store.sync(envelope.conversation_id).length, 1,
    "only the original verified logical message may enter the mailbox");
});


test("SUCP v1 proofs remain replayable only for existing root messages; new messages require v2", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const signingPublicKey = publicKey.export({ format: "jwk" });
  const canonical = value => value === null || typeof value !== "object" ? JSON.stringify(value)
    : Array.isArray(value) ? "[" + value.map(canonical).join(",") + "]"
    : "{" + Object.keys(value).sort().map(k => JSON.stringify(k) + ":" + canonical(value[k])).join(",") + "}";
  const proofFor = payload => ({
    algorithm: "Ed25519", publicKey: signingPublicKey,
    signature: signBytes(null, Buffer.from(canonical(payload)), privateKey).toString("base64")
  });
  const trusted = (account, device) => account === envelope.sender_account && device === envelope.sender_device
    ? { status: "active", signingPublicKey, manifestVersion: 8 } : null;
  const store = createSUCPStore({ resolveTrustedDevice: trusted });
  const logicalId = "logical_legacy_root_0001";
  const contentCommitment = "sha256:" + "f".repeat(64);
  const v2Payload = {
    protocol: "SUCP-IDENTITY-COMMITMENT-2",
    logical_message_id: logicalId,
    conversation_id: envelope.conversation_id,
    sender_account: envelope.sender_account,
    sender_device: envelope.sender_device,
    event_type: "message",
    content_commitment: contentCommitment,
    causal_parent_ids: []
  };
  const v2Envelope = { ...envelope, ...proofFields(v2Payload), identity_proof: proofFor(v2Payload) };
  assert.equal(store.publish(v2Envelope).ok, true);

  const v1Payload = {
    protocol: "SUCP-IDENTITY-COMMITMENT-1",
    logical_message_id: logicalId,
    conversation_id: envelope.conversation_id,
    sender_account: envelope.sender_account,
    sender_device: envelope.sender_device,
    event_type: "message",
    content_commitment: contentCommitment
  };
  const legacyReplay = { ...v2Envelope, event_id: "event_legacy_replay_00000001",
    identity_proof: proofFor(v1Payload) };
  delete legacyReplay.causal_parent_ids;
  assert.equal(store.publish(legacyReplay).ok, true,
    "a legacy v1 proof may replay/re-encrypt an already durable root logical message");

  const newV1Payload = { ...v1Payload, logical_message_id: "logical_legacy_new_000001" };
  const legacyNewMessage = { ...envelope, event_id: "event_legacy_new_00000001",
    ...proofFields(newV1Payload), identity_proof: proofFor(newV1Payload) };
  assert.equal(store.publish(legacyNewMessage).ok, false,
    "a v1 proof without signed causal parents cannot introduce a new logical message");
  assert.match(store.publish(legacyNewMessage).error, /legacy identity proof cannot introduce/);
});

test("SUCP revalidates revocation before exact replay and re-encryption on an existing session", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "singulyar-sucp-revoked-replay-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, "mailbox.json");
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const signingPublicKey = publicKey.export({ format: "jwk" });
  let active = true;
  const canonical = value => value === null || typeof value !== "object" ? JSON.stringify(value)
    : Array.isArray(value) ? "[" + value.map(canonical).join(",") + "]"
    : "{" + Object.keys(value).sort().map(k => JSON.stringify(k) + ":" + canonical(value[k])).join(",") + "}";
  const payload = {
    protocol: "SUCP-IDENTITY-COMMITMENT-2",
    logical_message_id: "logical_revocation_replay_001",
    conversation_id: envelope.conversation_id,
    sender_account: envelope.sender_account,
    sender_device: envelope.sender_device,
    event_type: "message",
    content_commitment: "sha256:" + "e".repeat(64),
    causal_parent_ids: []
  };
  const signed = {
    ...envelope,
    ...proofFields(payload),
    identity_proof: {
      algorithm: "Ed25519",
      publicKey: signingPublicKey,
      signature: signBytes(null, Buffer.from(canonical(payload)), privateKey).toString("base64")
    }
  };
  const resolver = () => active
    ? { status: "active", signingPublicKey, manifestVersion: 1 }
    : { status: "revoked", signingPublicKey, manifestVersion: 2 };
  const store = createSUCPStore({ filePath, resolveTrustedDevice: resolver });

  assert.equal(store.publish(signed).ok, true, "active device may publish before revocation");
  active = false;

  const restoredStore = createSUCPStore({ filePath, resolveTrustedDevice: resolver });
  const replayAfterRecovery = restoredStore.publish(signed);
  assert.equal(replayAfterRecovery.ok, false, "a recovered Relay must apply the current revoked manifest to old durable events");
  assert.match(replayAfterRecovery.error, /not trusted or has been revoked/);

  const exactReplay = store.publish(signed);
  assert.equal(exactReplay.ok, false, "an exact event-id retry must not bypass current revocation");
  assert.match(exactReplay.error, /not trusted or has been revoked/);

  const reencryptedReplay = store.publish({
    ...signed,
    event_id: "event_revoked_reencrypt_0001",
    ciphertext: "NEW_CIPHERTEXT_AFTER_REVOCATION",
    crypto: { suite: "test-aead-v1", nonce: "nonce-revoked-0001" }
  });
  assert.equal(reencryptedReplay.ok, false, "a fresh transport attempt on the same logical message must be rejected");
  assert.match(reencryptedReplay.error, /not trusted or has been revoked/);
  assert.equal(store.sync(envelope.conversation_id).length, 1, "revoked retries must not append or replace history");
  assert.equal(store.sync(envelope.conversation_id)[0].envelope.event_id, signed.event_id);
});


test("SUCP mailbox preserves two concurrent message-history branches from one causal parent", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "singulyar-sucp-message-branches-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, "mailbox.json");
  const identities = new Map();
  for (const device of ["device_branch_a", "device_branch_b"]) {
    const pair = generateKeyPairSync("ed25519");
    identities.set(device, { publicKey: pair.publicKey.export({ format: "jwk" }), privateKey: pair.privateKey });
  }
  const canonical = value => value === null || typeof value !== "object" ? JSON.stringify(value)
    : Array.isArray(value) ? "[" + value.map(canonical).join(",") + "]"
    : "{" + Object.keys(value).sort().map(k => JSON.stringify(k) + ":" + canonical(value[k])).join(",") + "}";
  const resolver = (account, device) => {
    const identity = identities.get(device);
    return account === envelope.sender_account && identity
      ? { status: "active", signingPublicKey: identity.publicKey, manifestVersion: 1 }
      : null;
  };
  const makeBranch = (device, logicalId, eventId, parentIds, digestChar) => {
    const identity = identities.get(device);
    const payload = {
      protocol: "SUCP-IDENTITY-COMMITMENT-2",
      logical_message_id: logicalId,
      conversation_id: envelope.conversation_id,
      sender_account: envelope.sender_account,
      sender_device: device,
      event_type: "message",
      content_commitment: "sha256:" + digestChar.repeat(64),
      causal_parent_ids: parentIds
    };
    return {
      ...envelope,
      ...proofFields(payload),
      event_id: eventId,
      sender_device: device,
      causal_parent_ids: parentIds,
      identity_proof: {
        algorithm: "Ed25519",
        publicKey: identity.publicKey,
        signature: signBytes(null, Buffer.from(canonical(payload)), identity.privateKey).toString("base64")
      }
    };
  };
  const parent = makeBranch("device_branch_a", "logical_parent_000001", "event_parent_000000000001", [], "a");
  const branchA = makeBranch("device_branch_a", "logical_branch_a_0001", "event_branch_a_0000000001", [parent.logical_message_id], "b");
  const branchB = makeBranch("device_branch_b", "logical_branch_b_0001", "event_branch_b_0000000001", [parent.logical_message_id], "c");
  const store = createSUCPStore({ filePath, resolveTrustedDevice: resolver });

  const orphan = store.publish(branchA);
  assert.equal(orphan.ok, false, "Relay must reject a signed causal parent that is not in this conversation history");
  assert.match(orphan.error, /causal parent not found/);

  assert.equal(store.publish(parent).ok, true);
  assert.equal(store.publish(branchA).ok, true);
  assert.equal(store.publish(branchB).ok, true);

  const history = store.sync(envelope.conversation_id);
  assert.deepEqual(history.map(item => item.envelope.logical_message_id), [
    parent.logical_message_id, branchA.logical_message_id, branchB.logical_message_id
  ]);
  assert.deepEqual(history[1].envelope.causal_parent_ids, [parent.logical_message_id]);
  assert.deepEqual(history[2].envelope.causal_parent_ids, [parent.logical_message_id]);
  assert.notEqual(history[1].envelope.content_commitment, history[2].envelope.content_commitment,
    "divergent branch contents must remain distinct rather than overwrite each other");

  const restored = createSUCPStore({ filePath, resolveTrustedDevice: resolver });
  const recovered = restored.sync(envelope.conversation_id);
  assert.deepEqual(recovered.map(item => item.envelope.logical_message_id), [
    parent.logical_message_id, branchA.logical_message_id, branchB.logical_message_id
  ], "both concurrent branches must survive Relay mailbox recovery");
  assert.deepEqual(recovered[1].envelope.causal_parent_ids, [parent.logical_message_id]);
  assert.deepEqual(recovered[2].envelope.causal_parent_ids, [parent.logical_message_id]);
});
