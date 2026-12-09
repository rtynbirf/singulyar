import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { webcrypto } from "node:crypto";
import { canonicalize, fingerprint, encryptSessionRecord, decryptSessionRecord } from "../public/sucp-crypto.js";

if (!globalThis.crypto) globalThis.crypto = webcrypto;
const fixtureUrl = new URL("./fixtures/sucp-js-v1.json", import.meta.url);
const fixture = JSON.parse(await readFile(fixtureUrl, "utf8"));
assert.equal(fixture.profile, "SUCP-JS-COMPAT-1");
for (const vector of fixture.canonical_json) {
  assert.equal(canonicalize(vector.value), vector.canonical, vector.name);
}

// Fixed P-256 private/public JWK pair. WebCrypto must produce the same raw
// 32-byte ECDH secret as RustCrypto for these exact curve points.
const hexBytes = hex => Uint8Array.from(hex.match(/../g), b => parseInt(b, 16));
const b64url = bytes => Buffer.from(bytes).toString("base64url");
const gx = "6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296";
const gy = "4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5";
const peerX = fixture.session_crypto.ecdh.peer_public_x_hex;
const peerY = fixture.session_crypto.ecdh.peer_public_y_hex;
const localPrivate = await crypto.subtle.importKey("jwk", {
  kty:"EC", crv:"P-256", x:b64url(hexBytes(gx)), y:b64url(hexBytes(gy)),
  d:b64url(hexBytes("0000000000000000000000000000000000000000000000000000000000000001"))
}, {name:"ECDH",namedCurve:"P-256"}, false, ["deriveBits"]);
const peerPublic = await crypto.subtle.importKey("jwk", {
  kty:"EC", crv:"P-256", x:b64url(hexBytes(peerX)), y:b64url(hexBytes(peerY))
}, {name:"ECDH",namedCurve:"P-256"}, false, []);
const shared = new Uint8Array(await crypto.subtle.deriveBits({name:"ECDH",public:peerPublic},localPrivate,256));
assert.equal(Buffer.from(shared).toString("hex"),fixture.session_crypto.ecdh.shared_secret_hex);

// SUCP-SESSION-1 HKDF salt is SHA-256(UTF8(canonical transcript)); info is
// the exact "SUCP/SESSION/1/<label>" byte string.
const transcript = fixture.canonical_json.find(v=>v.name===fixture.session_crypto.transcript_vector).canonical;
const salt = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(transcript));
assert.equal(Buffer.from(salt).toString("hex"),fixture.session_crypto.hkdf.transcript_sha256_hex);
const ikm = await crypto.subtle.importKey("raw",hexBytes(fixture.session_crypto.hkdf.ikm_hex),"HKDF",false,["deriveBits"]);
for (const [label, expected] of [
  ["A_TO_B",fixture.session_crypto.hkdf.a_to_b_hex],
  ["B_TO_A",fixture.session_crypto.hkdf.b_to_a_hex],
  ["CONFIRM",fixture.session_crypto.hkdf.confirm_hex]
]) {
  const actual = new Uint8Array(await crypto.subtle.deriveBits({
    name:"HKDF",hash:"SHA-256",salt,info:new TextEncoder().encode("SUCP/SESSION/1/"+label)
  },ikm,256));
  assert.equal(Buffer.from(actual).toString("hex"),expected,label);
}
assert.equal(await fingerprint(fixture.identity_fingerprint.ecdh,fixture.identity_fingerprint.signing),fixture.identity_fingerprint.expected);

const confirmKey = await crypto.subtle.importKey("raw",hexBytes(fixture.session_crypto.hkdf.confirm_hex),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
const transcriptHash = Buffer.from(hexBytes(fixture.session_crypto.hkdf.transcript_sha256_hex)).toString("base64");
for (const [message, expected] of [
  ["responder|"+transcriptHash,fixture.session_crypto.confirmations.responder_hex],
  ["initiator|"+transcriptHash,fixture.session_crypto.confirmations.initiator_hex],
  ["finish-ack|responder|"+transcriptHash,fixture.session_crypto.confirmations.finish_ack_hex]
]) {
  const actual = new Uint8Array(await crypto.subtle.sign("HMAC",confirmKey,new TextEncoder().encode(message)));
  assert.equal(Buffer.from(actual).toString("hex"),expected,message);
}

const ed = fixture.session_crypto.ed25519;
const edPrivate = await crypto.subtle.importKey("jwk",{
  kty:"OKP",crv:"Ed25519",x:ed.public_key_base64url,d:ed.seed_base64url
},{name:"Ed25519"},false,["sign"]);
const edSignature = new Uint8Array(await crypto.subtle.sign("Ed25519",edPrivate,new TextEncoder().encode(ed.message_utf8)));
assert.equal(Buffer.from(edSignature).toString("base64"),ed.signature_base64);
console.log(`SUCP JS/Rust compatibility vectors: ${fixture.canonical_json.length} canonical + Ed25519 + P-256 ECDH + identity fingerprint + HKDF + HMAC confirmation + AES-GCM session-record vectors passed`);

const recordVector = fixture.session_record;
const recordKey = await crypto.subtle.importKey("raw",hexBytes(recordVector.key_hex),{name:"AES-GCM"},false,["encrypt","decrypt"]);
const generatedRecord = await encryptSessionRecord({
  txKey:recordKey, sessionId:recordVector.session_id, role:"initiator", txSeq:recordVector.sequence
},recordVector.metadata,recordVector.plaintext);
assert.deepEqual(generatedRecord,recordVector.record,"JS session-record encryption must match the shared Rust vector");
const openedRecord = await decryptSessionRecord({
  rxKey:recordKey, sessionId:recordVector.session_id, role:"responder", rxSeen:new Set()
},recordVector.record);
assert.equal(openedRecord,recordVector.plaintext,"JS must decrypt the shared Rust-compatible session record");
