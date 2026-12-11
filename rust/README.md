# SINGULYAR Rust Core

Shared transport-neutral SUCP primitives and the first native Rust peer for
the existing JavaScript `SUCP-SESSION-1` profile.

## Implemented

- Ed25519 signatures and verification; P-256 ECDH, HKDF-SHA-256 and AES-256-GCM.
- Verification of signed `SUCP-IDENTITY-1` packages against an independently
  supplied, complete JS-compatible SHA-256 identity fingerprint.
- `SUCP-SESSION-1` offer/answer/finish/finish-ack handshake with matching
  WebCrypto JWK metadata, canonical transcript bytes, signature inputs,
  HKDF labels and HMAC confirmations.
- LINK signaling adapter for `payload.sucpHandshake` (`hello`, `answer`,
  `finish`, `finish-ack`).
- JS-compatible encrypted session records: canonical AAD, AES-256-GCM,
  directional keys, sequence-derived nonce, and in-session replay rejection.
- SQLite delivery journal in `store.rs`: FULL-synchronous WAL transactions,
  durable inbox/outbox, persistent replay identities, monotonic sequence
  reservation, idempotent ACKs, and unique session/key-fingerprint registration.
- A subprocess restart test that commits inbox/outbox and sequence state in one
  process, exits, then reopens the same database in another process.
- Native `sucp-link-peer` integration peer. It joins the real LINK WebSocket
  relay, publishes a signed Rust identity package, verifies a pinned JS peer,
  completes the handshake, and exchanges encrypted records.
- WP03 live signaling gate (`signaling_transport.rs`): WSS with full rustls
  certificate-chain and hostname validation (the ring crypto provider is
  selected explicitly — tungstenite's rustls feature selects none), bounded
  connect and handshake timeouts, an operator-supplied private CA
  (`SUCP_TLS_CA`) that extends the trust anchor set without ever weakening
  validation, and typed errors for TLS rejection vs timeout vs protocol
  failure. Unit tests mint real certificates (rcgen) and prove on live
  sockets that a valid certificate completes the handshake while self-signed,
  expired and wrong-host certificates are refused.
- WP03 reconnect/backoff (`signaling_backoff.rs`): deterministic full-jitter
  exponential backoff with an attempt budget, wired into `sucp-link-peer` —
  a lost signaling socket now reconnects with bounded retries instead of
  dying, and the SUCP session resumes from the durable journal via `sucp:sync`.
- WP03 TURN credential lifecycle (`turn.rs`): coturn `use-auth-secret` REST
  credentials (expiry-username + HMAC-SHA1 signature), issuance, constant-time
  verification, expiry and rotation windows, TTL policy bounds. The scheme is
  pinned byte-identically with the JS server by a shared cross-language vector.
  The peer derives ephemeral ICE credentials from `SUCP_TURN_SECRET` and
  refuses to install expired or out-of-policy credentials.
- Shared JavaScript/Rust golden vectors for canonical JSON, Ed25519, P-256
  ECDH, identity fingerprints, HKDF, confirmation HMACs and AES-GCM records.

## Verification

The CI pipeline runs `cargo test --workspace`, JS WebCrypto compatibility
vectors, and a Playwright integration test with one browser JS client and one
native Rust process connected to the same in-process LINK server/Relay. The
existing two-browser suite separately tests WebRTC DataChannel, Relay fallback
and browser reconnect delivery.

WP03 additions: the TLS gate tests (live handshakes against locally minted
certificates), the reconnect/backoff policy tests, the TURN credential
lifecycle tests, the LINK unit suite including `tests/turn-credentials.test.mjs`,
the live WSS gate `tests/sucp-wss-tls.e2e.mjs` (Node client and native peer
against a real TLS server: positive + three negative certificates), and the
two-browser suite now also proves ICE restart and network handover with real
candidate pairs labeled P2P/RELAY from `getStats()`.

## Explicit non-claims and remaining integration work

This is **not a production-ready or fully audited E2EE implementation**.
The native Rust peer is currently an integration-test client, not a packaged
end-user application. The mixed-runtime test exercises LINK signaling and
encrypted records over Relay; it does not yet implement Rust WebRTC DataChannel.

The SQLite journal is an available durable storage primitive; the current
`sucp-link-peer` still uses its in-memory `HashSet` and `LinkSession`
counters. Production send/receive paths must be wired to reserve sequence
numbers before encryption, persist ciphertext before network send, and commit
inbox/replay state before applying plaintext. Session keys are deliberately
not persisted: after a process restart the peer must establish a fresh
authenticated session with a fresh session ID and fresh traffic keys. The
journal rejects reuse of a session ID or traffic-key fingerprint in its
database; it does not implement key ratcheting or key rotation.

The current JS session profile has epoch 0 and no forward secrecy; the Rust
implementation preserves that v1 behavior rather than claiming stronger
properties. An independent cryptographic audit remains outstanding.

WP03 boundaries stated honestly: ICE restart and network handover are proven
on the Chromium browser path; webrtc-rs 0.11 has no `restart_ice`, so the
native peer recovers transport loss by reconnecting (session-layer reconnect
is tested, not a literal ICE restart inside webrtc-rs). TURN rotation is
proven by the shared vector and unit tests, not against a live coturn
instance. The TLS gate validates certificate chains and host names; it is
not a substitute for an independent TLS/transport audit.
