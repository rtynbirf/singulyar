# SUCP JavaScript ↔ Rust compatibility contract (working draft)

This document records the wire contract implemented by the existing
`СВЯЗЬ/SINGULYAR-LINK-0.7.0/public/sucp-client.js` and `sucp-crypto.js`, and
the corresponding Rust session and LINK signaling adapter. Shared golden
vectors are executed by both JavaScript WebCrypto and RustCrypto tests. A
native Rust peer is being exercised against the browser JavaScript client over
the real LINK WebSocket Relay. Rust WebRTC DataChannel interoperability and
production-ready E2EE are not claimed.

## 1. Relay control messages

The current browser client sends JSON WebSocket control objects:

- `{ "type": "join", "room": ..., "name": ..., "needs": {} }`
- `{ "type": "sucp:sync", "conversation_id": ..., "after": <cursor>, "limit": 100 }`
- `{ "type": "sucp:publish", "envelope": <SUCP envelope> }`
- `{ "type": "signal", "to": <LINK peer id>, "payload": { "sucpHandshake": ... } }`
- `{ "type": "signal", "to": <LINK peer id>, "payload": { "sucpRtc": ... } }`

Server responses consumed by the client include `joined`, `signal`,
`sucp:event`, `sucp:sync-result`, `sucp:accepted`, `sucp:error`, and
`error`. The LINK peer identifier is a signaling address, not a SUCP identity.

## 2. Identity package envelope

The client publishes a signed public identity package using the event envelope
below. The package is signed with Ed25519; it is not encrypted. The current
implementation uses the literal marker `key-package-nonce` and suite
`public-key-package-v1` for this special event.

Required common fields observed in the client:

- `protocol`: `"sucp"`
- `version`: integer `1`
- `conversation_id`: stable conversation identifier
- `event_id`: `evt_` plus random URL-safe text
- `sender_account`, `sender_device`
- `scope`: `{ kind: "group", group_id: conversation_id, epoch: 0 }`
- `event_type`: `"key-package"` or `"message"`
- `content_type`
- `crypto`: `{ suite, nonce }`
- `ciphertext`: base64 bytes

For `key-package`, ciphertext contains UTF-8 JSON `{ payload, proof }`, where
payload includes account, device, display name, ECDH public JWK, Ed25519 public
JWK, fingerprint, issue time and protocol marker `SUCP-IDENTITY-1`.

## 3. Session handshake observed

Handshake messages are sent inside LINK signaling payload
`sucpHandshake` and have four kinds:

1. `hello`: `signedOffer: { offer, signature }`
2. `answer`: `signedAnswer: { answer, signature }` plus responder
   `confirmation`
3. `finish`: initiator `confirmation`
4. `finish-ack`: responder `acknowledgement`

The offer uses protocol `SUCP-SESSION-1`, a 24-byte random session ID, a
32-byte random nonce, context (conversation and ordered device IDs), ephemeral
P-256 ECDH public JWK, and Ed25519 signing public JWK. The answer binds the
session ID and offer nonce, adds its own 32-byte nonce and ephemeral P-256
public JWK, and is signed over canonical `{ offer, answer }`.

The current JS implementation derives distinct A→B and B→A AES-256-GCM keys
and an HMAC confirmation key using HKDF-SHA-256 over ephemeral P-256 ECDH.
The transcript is canonical JSON of `{ protocol, offer, answer }`. The responder
confirms first; the initiator confirms in FINISH; responder authenticates
FINISH_ACK. The client activates message sending only after the ACK verifies
at the initiator.

## 4. Encrypted session record

The existing session record header is:

- `protocol: "sucp-session"`, `version: 1`
- `session_id`, `epoch: 0`
- `direction: "a2b" | "b2a"`
- `sequence` (safe integer, current implementation caps at 2^32−1)
- event metadata spread at top level and repeated as `metadata`
- `nonce`: base64 12-byte nonce (currently 4 zero bytes + big-endian u64 seq)
- `ciphertext`: base64 AES-GCM ciphertext including tag

The canonicalized header excluding nonce and ciphertext is AES-GCM AAD.
Sequence is allocated by incrementing the session transmit counter.

## 5. Rust compatibility implementation and verified vectors

`rust/crates/sucp-core/src/session.rs` implements the same four-message SUCP-SESSION-1 profile: the JWK wire shapes, base64/base64url encodings, Ed25519 signature inputs, canonical `{ protocol, offer, answer }` transcript, HKDF labels, responder/initiator confirmation strings and responder FINISH_ACK. Rust's `TrustedIdentity::from_signed_key_package` verifies the Ed25519-signed SUCP-IDENTITY-1 key package and requires the complete JS-compatible SHA-256 fingerprint supplied out of band. It rejects a package with a changed fingerprint or invalid signature.

`rust/crates/sucp-core/src/link.rs` maps the Rust session to the existing LINK `sucpHandshake` signal names and fields and exposes encrypted record send/receive. The native `sucp-link-peer` test client connects to the actual LINK WebSocket endpoint, publishes a signed Rust key package, validates a pinned JS key package, completes the four-message handshake, and exchanges records over Relay. The adapter also models Relay/P2P switching and transport suspension/reconnect; the native peer does not yet negotiate WebRTC.

Shared vectors in `tests/fixtures/sucp-js-v1.json` are consumed by both JS and Rust tests. They cover canonical transcript bytes, a fixed Ed25519 signature and P-256 ECDH results, identity fingerprint, transcript SHA-256, all three HKDF outputs, responder/initiator/FINISH_ACK HMACs, and an exact AES-256-GCM session-record ciphertext/header/AAD/nonce result. The CI job runs the JS WebCrypto side and `cargo test --workspace` against the same fixture. A separate Playwright job runs the mixed native Rust ↔ browser JS flow against a real local LINK server, including duplicate event publication and sync replay suppression.

## 6. Known gaps / interoperability blockers

These are visible in the current JS implementation and must not be papered over
by a Rust parser:

1. The session implementation has only epoch 0; no key update or PSK-DHE
   resumption is present.
2. Receive replay tracking is an in-memory `Set`; durable replay protection
   across restart is not present in the session crypto module.
3. The current P-256 ephemeral private JWK is exported into the offer object
   returned to the caller. It must remain local and must never be serialized
   into LINK signaling or logs.
4. The 96-bit nonce construction has a fixed zero prefix and a 32-bit effective
   sequence ceiling. A new protocol version should define a per-direction,
   per-epoch nonce construction and explicit exhaustion behavior.
5. The client currently sends the same event to P2P and Relay. Exactly-once
   application therefore depends on shared durable event-ID deduplication at
   the receiver and relay cursor/inbox transaction boundary; the current Rust
   in-memory helper alone cannot provide this.
6. The current browser implementation is the compatibility reference, not a
   formal normative specification. Canonicalization, field constraints, limits,
   error behavior and version negotiation need frozen cross-language vectors.

## 7. Rust implementation rule

Do not silently reinterpret, normalize, or "improve" version 1 while claiming
wire compatibility. The shared non-secret JS/Rust vectors now cover canonicalization, Ed25519, P-256 ECDH, identity fingerprints, HKDF, HMAC confirmations and encrypted session-record bytes. Extend them for every new wire field and crypto operation before changing the profile. Security upgrades
that alter transcript, nonce, event or key derivation rules require an explicit
protocol version / suite negotiation and migration plan.
