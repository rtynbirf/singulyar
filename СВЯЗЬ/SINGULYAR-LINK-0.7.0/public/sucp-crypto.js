// SUCP experimental browser crypto adapter.
// Uses WebCrypto only. Static ECDH is an interoperability prototype, NOT Signal,
// does not provide forward secrecy, and requires out-of-band fingerprint verification.
const enc = new TextEncoder();
const dec = new TextDecoder();

function canonical(value) {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object") return "{" + Object.keys(value).sort().map(k => JSON.stringify(k) + ":" + canonical(value[k])).join(",") + "}";
  return JSON.stringify(value);
}
function b64(bytes) {
  let s = "";
  for (const x of new Uint8Array(bytes)) s += String.fromCharCode(x);
  return btoa(s);
}
function unb64(s) {
  const raw = atob(s);
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
function aadFor(meta) {
  return enc.encode(canonical({
    protocol: "sucp", version: 1,
    conversation_id: meta.conversation_id,
    event_id: meta.event_id,
    sender_account: meta.sender_account,
    sender_device: meta.sender_device,
    scope: meta.scope,
    event_type: meta.event_type,
    content_type: meta.content_type
  }));
}
async function importPeerPublic(jwk) {
  if (!jwk || jwk.kty !== "EC" || jwk.crv !== "P-256" || jwk.d) throw new Error("Expected public P-256 JWK");
  return crypto.subtle.importKey("jwk", jwk, { name: "ECDH", namedCurve: "P-256" }, false, []);
}
export async function createIdentity() {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  return {
    publicKey: await crypto.subtle.exportKey("jwk", pair.publicKey),
    privateKey: await crypto.subtle.exportKey("jwk", pair.privateKey)
  };
}
export async function fingerprint(publicJwk) {
  const clean = { crv: publicJwk.crv, kty: publicJwk.kty, x: publicJwk.x, y: publicJwk.y };
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(canonical(clean))))]
    .map(x => x.toString(16).padStart(2, "0")).join("").match(/.{1,4}/g).join(" ");
}
async function deriveAesKey(privateJwk, peerJwk, conversationId) {
  if (!privateJwk?.d) throw new Error("Private identity key is missing");
  const ownPrivate = await crypto.subtle.importKey("jwk", privateJwk, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const peerPublic = await importPeerPublic(peerJwk);
  const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: peerPublic }, ownPrivate, 256);
  const material = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({
    name: "HKDF", hash: "SHA-256",
    salt: enc.encode("SUCP/1/" + conversationId),
    info: enc.encode("singulyar-link/e2ee-prototype")
  }, material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
export async function encryptMessage({ privateKey, peerPublicKey, metadata, plaintext }) {
  const key = await deriveAesKey(privateKey, peerPublicKey, metadata.conversation_id);
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const bytes = typeof plaintext === "string" ? enc.encode(plaintext) : enc.encode(JSON.stringify(plaintext));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: aadFor(metadata), tagLength: 128 }, key, bytes);
  return {
    protocol: "sucp", version: 1, ...metadata,
    crypto: { suite: "ECDH-P256+HKDF-SHA256+AES-256-GCM/experimental", nonce: b64(nonce) },
    ciphertext: b64(ciphertext)
  };
}
export async function decryptMessage({ privateKey, peerPublicKey, envelope }) {
  if (envelope?.protocol !== "sucp" || envelope?.version !== 1) throw new Error("Unsupported SUCP envelope");
  if (envelope.crypto?.suite !== "ECDH-P256+HKDF-SHA256+AES-256-GCM/experimental") throw new Error("Unsupported crypto suite");
  const key = await deriveAesKey(privateKey, peerPublicKey, envelope.conversation_id);
  const plaintext = await crypto.subtle.decrypt({
    name: "AES-GCM", iv: unb64(envelope.crypto.nonce),
    additionalData: aadFor(envelope), tagLength: 128
  }, key, unb64(envelope.ciphertext));
  return dec.decode(plaintext);
}
export const securityStatus = Object.freeze({
  status: "experimental",
  forwardSecrecy: false,
  authenticatedIdentity: false,
  fingerprintVerificationRequired: true,
  note: "Prototype ECDH key agreement. Not Signal; verify fingerprints independently. Do not use for sensitive production communication."
});
