# Architecture Map — Working Baseline

Discovery map only; WP leads must update actual source paths from current tree before design decisions.

## Components described by PR #175
- Rust SUCP core: identity/session/crypto primitives, protocol adapter and compatibility tests.
- JavaScript/browser SUCP: existing SUCP-SESSION-1 wire profile and WebCrypto integration.
- Native LINK peer: signaling adapter, native WebRTC DataChannel and logical outbox/replay.
- Browser LINK client: browser peer connection, DataChannel and Relay fallback.
- Relay service: mailbox, persistence, quota/TTL, encrypted snapshot and backup tooling.
- SQLite WAL journal: durable inbox/outbox, replay ledger, ciphertext attempts and worker effect leases.
- CI: Rust core, browser/two-client integration, TURN-only crash/replay, container/deployment and supply-chain workflows.

## Logical layers
1. Identity/trust: long-term identity, peer authentication, key-change policy.
2. Session/protocol: handshake, transcript, versioning, key schedule, encrypted records.
3. Signaling: authenticated LINK signaling, SDP and ICE exchange.
4. Transport: DataChannel direct P2P, TURN relay, application Relay fallback.
5. Delivery: logical event IDs, durable outbox/inbox, ACK, replay and deduplication.
6. Media: tracks, SDP renegotiation, device lifecycle and screen share.
7. Persistence: journal, mailbox snapshot, backup, restore and key custody.
8. Operations: CI, deployment, observability, security response and release.

## Cross-layer invariants
- Signaling authentication does not prove media/data confidentiality.
- Session encryption and media frame encryption are separate properties.
- Logical event identity differs from per-session ciphertext and transport attempts.
- ACK follows the documented durable acceptance boundary.
- Relay at-rest encryption is not end-to-end encryption.
- Non-extractable browser CryptoKey does not defend against same-origin XSS or OS/profile compromise.
- ICE connected does not prove application payload delivery.
- Local journal cannot guarantee exactly-once external side effects without sink idempotency/shared transaction.

Required artifacts: source-linked component/dependency diagram, handshake/message/ACK/replay sequences, data/key lifecycle, failure-boundary map and ADRs for cross-WP decisions.
