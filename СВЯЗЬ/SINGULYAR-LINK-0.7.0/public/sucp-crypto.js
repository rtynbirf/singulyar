// SUCP experimental browser crypto adapter.
// The live client uses the signed ephemeral SUCP-SESSION-1 handshake. Legacy
// static-ECDH helpers remain for compatibility tests only; no ratchet/resumption
// is implemented, and the profile is not production-approved.
const enc = new TextEncoder();
const dec = new TextDecoder();

// SUCP canonical JSON profile: RFC 8785-compatible JSON data model.
// Reject values that JSON.stringify would silently omit or coerce.
function canonical(value, stack = new Set()) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("SUCP canonical JSON rejects non-finite numbers");
    return JSON.stringify(value); // ECMAScript number serialization; -0 canonicalizes to 0.
  }
  if (typeof value !== "object") throw new TypeError("SUCP canonical JSON accepts JSON values only");
  if (stack.has(value)) throw new TypeError("SUCP canonical JSON rejects cyclic values");
  stack.add(value);
  try {
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        if (!(i in value)) throw new TypeError("SUCP canonical JSON rejects sparse arrays");
      }
      return "[" + value.map(v => canonical(v, stack)).join(",") + "]";
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) throw new TypeError("SUCP canonical JSON accepts plain objects only");
    const keys = Object.keys(value).sort(); // UTF-16 code-unit ordering, as required by JCS.
    return "{" + keys.map(k => JSON.stringify(k) + ":" + canonical(value[k], stack)).join(",") + "}";
  } finally { stack.delete(value); }
}
export function canonicalize(value) { return canonical(value); }
export function canonicalBytes(value) { return enc.encode(canonical(value)); }
function b64(bytes) {
  let s = "";
  for (const x of new Uint8Array(bytes)) s += String.fromCharCode(x);
  return btoa(s);
}
function unb64(s) {
  const raw = atob(s);
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}

const isCryptoKey = value => value && typeof value === "object"
  && ["private", "public", "secret"].includes(value.type)
  && typeof value.extractable === "boolean"
  && value.algorithm && Array.isArray(value.usages);

async function nonExtractablePrivateKey(value, algorithm, usages) {
  if (isCryptoKey(value)) {
    if (value.type !== "private" || value.algorithm.name !== algorithm.name) {
      throw new Error("Unexpected private CryptoKey type");
    }
    if (!value.extractable) return value;
    value = await crypto.subtle.exportKey("jwk", value);
  }
  if (!value || typeof value.d !== "string") throw new Error("Private key material is unavailable");
  return crypto.subtle.importKey("jwk", value, algorithm, false, usages);
}

// Migrate legacy extractable JWKs at load time. IndexedDB stores only
// non-extractable CryptoKey handles after this conversion.
export async function protectIdentity(identity) {
  if (!identity?.publicKey || !identity?.signingPublicKey
      || !identity?.privateKey || !identity?.signingPrivateKey) {
    throw new Error("Incomplete SUCP identity");
  }
  const [privateKey, signingPrivateKey] = await Promise.all([
    nonExtractablePrivateKey(identity.privateKey, { name: "ECDH", namedCurve: "P-256" }, ["deriveBits"]),
    nonExtractablePrivateKey(identity.signingPrivateKey, { name: "Ed25519" }, ["sign"])
  ]);
  return { ...identity, privateKey, signingPrivateKey };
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
  // Generate private CryptoKeys as non-extractable from the start. Only public
  // JWKs cross the wire or enter the identity record; no private JWK is created.
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const signing = await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]);
  return {
    publicKey: await crypto.subtle.exportKey("jwk", pair.publicKey),
    privateKey: pair.privateKey,
    signingPublicKey: await crypto.subtle.exportKey("jwk", signing.publicKey),
    signingPrivateKey: signing.privateKey
  };
}
export async function signIdentity(identity, payload) {
  if (!identity?.signingPrivateKey || !identity?.signingPublicKey) throw new Error("Identity signing key unavailable");
  const key = await nonExtractablePrivateKey(identity.signingPrivateKey, { name: "Ed25519" }, ["sign"]);
  const signature = await crypto.subtle.sign("Ed25519", key, enc.encode(canonical(payload)));
  return { algorithm: "Ed25519", publicKey: identity.signingPublicKey, signature: b64(signature) };
}
export async function verifyIdentitySignature(payload, proof) {
  try {
    if (proof?.algorithm !== "Ed25519" || !proof.publicKey || !proof.signature) return false;
    const jwk = proof.publicKey;
    if (jwk.kty !== "OKP" || jwk.crv !== "Ed25519" || jwk.d) return false;
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify("Ed25519", key, unb64(proof.signature), enc.encode(canonical(payload)));
  } catch { return false; }
}

export async function signEnvelope(identity, envelope) {
  const { auth, ...unsigned } = envelope;
  const key = await nonExtractablePrivateKey(identity.signingPrivateKey, { name: "Ed25519" }, ["sign"]);
  const signature = await crypto.subtle.sign("Ed25519", key, enc.encode(canonical(unsigned)));
  return { ...unsigned, auth: { algorithm: "Ed25519", signature: b64(signature) } };
}
export async function verifyEnvelope(envelope, signingPublicKey) {
  try {
    if (envelope?.auth?.algorithm !== "Ed25519" || !envelope.auth.signature || !signingPublicKey) return false;
    const jwk = { ...signingPublicKey }; delete jwk.d;
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "Ed25519" }, false, ["verify"]);
    const { auth, ...unsigned } = envelope;
    return await crypto.subtle.verify("Ed25519", key, unb64(auth.signature), enc.encode(canonical(unsigned)));
  } catch { return false; }
}
export async function fingerprint(publicJwk, signingPublicJwk = null) {
  const clean = { ecdh: { crv: publicJwk.crv, kty: publicJwk.kty, x: publicJwk.x, y: publicJwk.y }, signing: signingPublicJwk ? { crv: signingPublicJwk.crv, kty: signingPublicJwk.kty, x: signingPublicJwk.x } : null };
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(canonical(clean))))]
    .map(x => x.toString(16).padStart(2, "0")).join("").match(/.{1,4}/g).join(" ");
}
async function deriveAesKey(privateJwk, peerJwk, conversationId) {
  if (!privateJwk) throw new Error("Private identity key is missing");
  const ownPrivate = await nonExtractablePrivateKey(privateJwk, { name: "ECDH", namedCurve: "P-256" }, ["deriveBits"]);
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

function sessionTranscript(offer, answer) {
  return canonical({ protocol: "SUCP-SESSION-1", offer, answer });
}
async function signBytes(identity, bytes) {
  const key = await nonExtractablePrivateKey(identity.signingPrivateKey, { name: "Ed25519" }, ["sign"]);
  return b64(await crypto.subtle.sign("Ed25519", key, bytes));
}
async function verifyBytes(publicJwk, bytes, signature) {
  const jwk = { ...publicJwk }; delete jwk.d;
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "Ed25519" }, false, ["verify"]);
  return crypto.subtle.verify("Ed25519", key, unb64(signature), bytes);
}
async function deriveSessionMaterial(privateKey, peerPublicKey, transcript) {
  const own = await nonExtractablePrivateKey(privateKey, { name: "ECDH", namedCurve: "P-256" }, ["deriveBits"]);
  const peer = await importPeerPublic(peerPublicKey);
  const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: peer }, own, 256);
  const material = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey", "deriveBits"]);
  const salt = await crypto.subtle.digest("SHA-256", enc.encode(transcript));
  const deriveTraffic = (label) => crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info: enc.encode("SUCP/SESSION/1/" + label) }, material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const [aToB, bToA] = await Promise.all([deriveTraffic("A_TO_B"), deriveTraffic("B_TO_A")]);
  const confirmKey = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info: enc.encode("SUCP/SESSION/1/CONFIRM") }, material, { name: "HMAC", hash: "SHA-256", length: 256 }, false, ["sign", "verify"]);
  return { aToB, bToA, confirmKey, transcriptHash: b64(salt) };
}
export async function createSessionOffer(identity, context) {
  const ephemeral = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const offer = { protocol: "SUCP-SESSION-1", sessionId: b64(crypto.getRandomValues(new Uint8Array(24))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, ""), nonce: b64(crypto.getRandomValues(new Uint8Array(32))), context, ephemeralPublicKey: await crypto.subtle.exportKey("jwk", ephemeral.publicKey), signingPublicKey: identity.signingPublicKey };
  return { offer, signature: await signBytes(identity, enc.encode(canonical(offer))), ephemeralPrivateKey: ephemeral.privateKey };
}
export async function acceptSessionOffer(identity, trustedSigningKey, signedOffer) {
  const { offer } = signedOffer || {};
  if (!offer || offer.protocol !== "SUCP-SESSION-1" || canonical(offer.signingPublicKey) !== canonical(trustedSigningKey) || !(await verifyBytes(trustedSigningKey, enc.encode(canonical(offer)), signedOffer.signature))) throw new Error("Unauthenticated SUCP session offer");
  const ephemeral = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const answer = { protocol: "SUCP-SESSION-1", sessionId: offer.sessionId, offerNonce: offer.nonce, nonce: b64(crypto.getRandomValues(new Uint8Array(32))), ephemeralPublicKey: await crypto.subtle.exportKey("jwk", ephemeral.publicKey), signingPublicKey: identity.signingPublicKey };
  const transcript = sessionTranscript(offer, answer);
  const material = await deriveSessionMaterial(ephemeral.privateKey, offer.ephemeralPublicKey, transcript);
  const confirmation = b64(await crypto.subtle.sign("HMAC", material.confirmKey, enc.encode("responder|" + material.transcriptHash)));
  return { signedAnswer: { answer, signature: await signBytes(identity, enc.encode(canonical({ offer, answer }))) }, session: { ...material, sessionId: offer.sessionId, role: "responder", txKey: material.bToA, rxKey: material.aToB, txSeq: 0, rxSeen: new Set() }, confirmation };
}
export async function finishSessionOffer(identity, trustedSigningKey, localOffer, signedAnswer, confirmation) {
  const { offer, ephemeralPrivateKey } = localOffer;
  const { answer } = signedAnswer || {};
  if (!answer || answer.protocol !== "SUCP-SESSION-1" || answer.sessionId !== offer.sessionId || answer.offerNonce !== offer.nonce || canonical(answer.signingPublicKey) !== canonical(trustedSigningKey) || !(await verifyBytes(trustedSigningKey, enc.encode(canonical({ offer, answer })), signedAnswer.signature))) throw new Error("Unauthenticated SUCP session answer");
  const transcript = sessionTranscript(offer, answer);
  const material = await deriveSessionMaterial(ephemeralPrivateKey, answer.ephemeralPublicKey, transcript);
  const valid = await crypto.subtle.verify("HMAC", material.confirmKey, unb64(confirmation), enc.encode("responder|" + material.transcriptHash));
  if (!valid) throw new Error("SUCP session key confirmation failed");
  const initiatorConfirmation = b64(await crypto.subtle.sign("HMAC", material.confirmKey, enc.encode("initiator|" + material.transcriptHash)));
  return { session: { ...material, sessionId: offer.sessionId, role: "initiator", txKey: material.aToB, rxKey: material.bToA, txSeq: 0, rxSeen: new Set() }, confirmation: initiatorConfirmation };
}

const sessionNonce = async (sessionId, seq) => {
  if (!Number.isSafeInteger(seq) || seq < 0 || seq > 0xffffffff) throw new Error("SUCP sequence exhausted; re-handshake required");
  const nonce = new Uint8Array(12);
  const prefix = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(sessionId)));
  nonce.set(prefix.subarray(0,8),0);
  new DataView(nonce.buffer).setUint32(8, seq, false);
  return nonce;
};
export async function encryptSessionRecord(session, metadata, plaintext) {
  if (!session?.txKey || !session.sessionId) throw new Error("SUCP session is not active");
  const seq = session.txSeq++;
  const header = { protocol:"sucp-session", version:1, session_id:session.sessionId, epoch:0, direction:session.role==="initiator"?"a2b":"b2a", sequence:seq, ...metadata, metadata };
  const nonce = await sessionNonce(session.sessionId,seq);
  const bytes = typeof plaintext === "string" ? enc.encode(plaintext) : enc.encode(JSON.stringify(plaintext));
  const ciphertext = await crypto.subtle.encrypt({name:"AES-GCM",iv:nonce,additionalData:enc.encode(canonical(header)),tagLength:128},session.txKey,bytes);
  return {...header,nonce:b64(nonce),ciphertext:b64(ciphertext)};
}
export async function decryptSessionRecord(session, record, { allowExactReplay = false, deferReplayCommit = false } = {}) {
  if (!session?.rxKey || !record || record.protocol!=="sucp-session" || record.version!==1 || record.session_id!==session.sessionId || record.epoch!==0) throw new Error("Wrong SUCP session/epoch");
  const expectedDirection=session.role==="initiator"?"b2a":"a2b";
  if(record.direction!==expectedDirection || !Number.isSafeInteger(record.sequence) || record.sequence<0 || record.sequence>0xffffffff) throw new Error("Invalid SUCP direction/sequence");
  // A caller may opt into re-authenticating a byte-identical envelope only
  // after proving it already exists in the durable inbox. Never relax nonce,
  // direction, session, or AES-GCM authentication checks.
  if(session.rxSeen.has(record.sequence) && !allowExactReplay) throw new Error("SUCP replay rejected");
  const nonce=await sessionNonce(session.sessionId,record.sequence);
  if(b64(nonce)!==record.nonce) throw new Error("SUCP nonce/sequence mismatch");
  const {nonce:ignored,ciphertext,...header}=record;
  const plaintext=await crypto.subtle.decrypt({name:"AES-GCM",iv:nonce,additionalData:enc.encode(canonical(header)),tagLength:128},session.rxKey,unb64(record.ciphertext));
  if (!deferReplayCommit) session.rxSeen.add(record.sequence);
  return dec.decode(plaintext);
}

export async function verifySessionConfirmation(session, confirmation) {
  return crypto.subtle.verify("HMAC", session.confirmKey, unb64(confirmation), enc.encode("initiator|" + session.transcriptHash));
}

export async function createSessionFinishAck(session) {
  if (!session?.confirmKey || session.role !== "responder") throw new Error("Only the responder can acknowledge FINISH");
  return b64(await crypto.subtle.sign("HMAC", session.confirmKey, enc.encode("finish-ack|responder|" + session.transcriptHash)));
}
export async function verifySessionFinishAck(session, acknowledgement) {
  if (!session?.confirmKey || session.role !== "initiator" || typeof acknowledgement !== "string") return false;
  try {
    return await crypto.subtle.verify("HMAC", session.confirmKey, unb64(acknowledgement), enc.encode("finish-ack|responder|" + session.transcriptHash));
  } catch { return false; }
}

export const securityStatus = Object.freeze({
  status: "experimental",
  forwardSecrecy: false,
  authenticatedIdentity: true,
  authenticatedMessages: true,
  sessionHandshake: "experimental-ephemeral-p256-ed25519-hmac-confirmation",
  directionalTrafficKeys: true,
  fingerprintVerificationRequired: true,
  note: "Signed ephemeral P-256 session handshake; no ratchet, epoch update or PSK-DHE resumption. Browser key zeroization is not deterministic; not production-ready."
});
