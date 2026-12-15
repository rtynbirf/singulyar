const DB_NAME = "singulyar-communicator-device-v1";
const STORE = "records";
const enc = new TextEncoder();
const b64url = bytes => {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/g, "");
};
const fromB64url = value => Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
const canonicalPayload = value => JSON.stringify({
  protocol: value.protocol,
  logicalMessageId: value.logicalMessageId,
  deviceId: value.deviceId,
  publicKey: value.publicKey,
  text: value.text,
  kind: value.kind
});

function transaction(db, mode, action) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode, mode === "readwrite" ? { durability: "strict" } : { durability: "default" });
    const store = tx.objectStore(STORE);
    let result;
    try { result = action(store); } catch (error) { reject(error); return; }
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error || new Error("Device store transaction failed"));
    tx.onabort = () => reject(tx.error || new Error("Device store transaction aborted"));
  });
}
function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("IndexedDB request failed"));
  });
}

export class CommunicatorDeviceStore {
  constructor({ indexedDBImpl = globalThis.indexedDB, cryptoImpl = globalThis.crypto } = {}) {
    this.indexedDB = indexedDBImpl;
    this.crypto = cryptoImpl;
    this.db = null;
    this.identity = null;
  }
  async open() {
    if (!this.indexedDB || !this.crypto?.subtle) throw new Error("Persistent device identity requires IndexedDB and WebCrypto");
    this.db = await new Promise((resolve, reject) => {
      const request = this.indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, { keyPath: "key" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("Cannot open device identity database"));
    });
    this.identity = globalThis.navigator?.locks?.request
      ? await globalThis.navigator.locks.request("singulyar-device-identity-v1", () => this.#loadOrCreateIdentity())
      : await this.#loadOrCreateIdentity();
    return this.identity;
  }
  async #loadOrCreateIdentity() {
    const existing = await requestResult(this.db.transaction(STORE, "readonly").objectStore(STORE).get("identity"));
    if (existing?.value?.privateKey && existing?.value?.publicKey && existing?.value?.deviceId) return existing.value;
    // Generate the keypair as non-extractable from the start. The public half
    // remains exportable by WebCrypto; private key bytes are never exported.
    const pair = await this.crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]);
    const publicRaw = await this.crypto.subtle.exportKey("raw", pair.publicKey);
    if (pair.privateKey.extractable) throw new Error("Device private key must be non-extractable");
    const deviceId = "dev_" + b64url(await this.crypto.subtle.digest("SHA-256", publicRaw));
    const value = { version: 1, deviceId, publicKey: b64url(publicRaw), privateKey: pair.privateKey, createdAt: Date.now() };
    await transaction(this.db, "readwrite", store => store.put({ key: "identity", value }));
    return value;
  }
  async enqueue(text, kind = "text") {
    if (!this.identity) throw new Error("Device identity is not initialized");
    const normalizedText = String(text).replace(/[\\u0000-\\u001f\\u007f]/g, " ").trim().slice(0, 2000);
    if (!normalizedText) throw new Error("Cannot queue an empty message");
    const logicalMessageId = this.crypto.randomUUID();
    const unsigned = {
      protocol: "SINGULYAR-DEVICE-MESSAGE-1",
      logicalMessageId,
      deviceId: this.identity.deviceId,
      publicKey: this.identity.publicKey,
      text: normalizedText,
      kind: kind === "speech" ? "speech" : "text"
    };
    const signature = b64url(await this.crypto.subtle.sign("Ed25519", this.identity.privateKey, enc.encode(canonicalPayload(unsigned))));
    const envelope = { ...unsigned, signature, queuedAt: Date.now() };
    // Commit locally before the caller is allowed to send anything over WebSocket.
    await transaction(this.db, "readwrite", store => store.put({ key: "outbox:" + logicalMessageId, value: envelope }));
    return envelope;
  }

  async signHumanAcknowledgement(logicalMessageId, stage) {
    if (!this.identity) throw new Error("Device identity is not initialized");
    if (typeof logicalMessageId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(logicalMessageId)) throw new Error("Invalid Logical Message ID");
    if (!["acknowledged", "understood"].includes(stage)) throw new Error("Invalid human acknowledgement stage");
    const unsigned = {
      protocol: "SINGULYAR-HUMAN-ACK-1",
      eventId: this.crypto.randomUUID(),
      logicalMessageId,
      stage,
      deviceId: this.identity.deviceId,
      publicKey: this.identity.publicKey,
      createdAt: Date.now()
    };
    const signature = b64url(await this.crypto.subtle.sign("Ed25519", this.identity.privateKey, enc.encode(JSON.stringify(unsigned))));
    const envelope = { ...unsigned, signature };
    await transaction(this.db, "readwrite", store => store.put({ key: "human-ack:" + envelope.eventId, value: envelope }));
    return envelope;
  }
  async pendingHumanAcknowledgements() {
    const all = await requestResult(this.db.transaction(STORE, "readonly").objectStore(STORE).getAll());
    return all.filter(record => record.key.startsWith("human-ack:")).map(record => record.value).sort((a,b) => a.createdAt-b.createdAt);
  }
  async markHumanAcknowledgementStored(eventId) {
    await transaction(this.db, "readwrite", store => store.delete("human-ack:" + eventId));
  }
  async pending() {
    const all = await requestResult(this.db.transaction(STORE, "readonly").objectStore(STORE).getAll());
    return all.filter(record => record.key.startsWith("outbox:")).map(record => record.value).sort((a,b) => a.queuedAt-b.queuedAt);
  }
  async markRelayStored(logicalMessageId) {
    await transaction(this.db, "readwrite", store => store.delete("outbox:" + logicalMessageId));
  }
  async close() { this.db?.close(); this.db = null; }
}

export async function verifyDeviceMessage(envelope, cryptoImpl = globalThis.crypto) {
  try {
    if (!envelope || envelope.protocol !== "SINGULYAR-DEVICE-MESSAGE-1" ||
        typeof envelope.logicalMessageId !== "string" || typeof envelope.deviceId !== "string" ||
        typeof envelope.publicKey !== "string" || typeof envelope.signature !== "string" ||
        typeof envelope.text !== "string" || !["text", "speech"].includes(envelope.kind)) return false;
    const raw = fromB64url(envelope.publicKey);
    const digest = await cryptoImpl.subtle.digest("SHA-256", raw);
    if ("dev_" + b64url(digest) !== envelope.deviceId) return false;
    const key = await cryptoImpl.subtle.importKey("raw", raw, { name: "Ed25519" }, false, ["verify"]);
    return cryptoImpl.subtle.verify("Ed25519", key, fromB64url(envelope.signature), enc.encode(canonicalPayload(envelope)));
  } catch { return false; }
}
