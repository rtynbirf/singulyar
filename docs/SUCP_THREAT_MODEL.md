# SUCP threat model (working draft)

**Baseline under review:** PR #175, candidate `7439ae1de18220b8fe67a4a6cec46e78b2ec39d3`; native TLS changes are separately under CI at `09863d9a13ef020a10f3c1f4825c5efe27b56913`.  
**Status:** engineering draft for review, not an independent security audit or production approval.

## Security objectives

1. Only the intended, independently verified peer identity can establish an authenticated SUCP session.
2. Relays and TURN infrastructure transport ciphertext and cannot decrypt SUCP application records.
3. Message integrity, direction, session binding and replay checks are enforced.
4. A process crash does not silently lose an acknowledged durable event or apply a replayed event twice inside the tested local inbox boundary.
5. Private identity and session keys are not persisted as extractable JWK material after the key-hardening change.
6. Media confidentiality, availability, and production operational security must be separately specified; transport encryption alone is not equivalent to end-to-end media encryption.

## Assets and security impact

| Asset | Impact if compromised |
|---|---|
| Ed25519 identity signing private key | Peer impersonation and forged identity/session messages |
| P-256 identity ECDH private key | Legacy static-ECDH traffic confidentiality compromised |
| Ephemeral ECDH private key and session traffic keys | Current session confidentiality and integrity compromised |
| Message plaintext and local inbox/outbox | User privacy and message integrity compromised |
| Relay snapshot and mailbox metadata | Conversation graph, timing, identities and event history exposed; storage exhaustion |
| Event IDs, sender/device IDs, conversation metadata | Correlation, replay and privacy leakage |
| Rust identity seed and SQLite journal key | Device impersonation or local durable-store disclosure |
| TURN credentials and signaling session | Relay abuse, resource exhaustion or connection manipulation |
| Media tracks and group membership state | Audio/video privacy and unauthorized participant access |

## Trust boundaries

- **Browser application origin:** JavaScript, dependencies, service worker, DOM and browser extensions share a powerful execution boundary. Same-origin XSS can use non-extractable CryptoKeys even when it cannot export them.
- **Browser IndexedDB:** persistent storage can be copied or modified outside the live origin. Non-extractable CryptoKey persistence prevents ordinary WebCrypto API export, but does not prove that a copied raw IndexedDB/profile is encrypted and is not a defense against a compromised runtime.
- **LINK signaling/Relay service:** treated as an untrusted message carrier for application confidentiality. It may observe routing metadata, timing, sizes and connection relationships. The server binds a `conversation_id` to a LINK room and validates envelope shape, but it does not authenticate the claimed sender account/device or verify the SUCP signature itself; peers perform cryptographic verification. A malicious room member may still consume mailbox resources or inject invalid envelopes that honest peers must reject. Current code candidate requires `SUCP_STORE_PATH` and a stable 32-byte `SUCP_STORE_KEY` in production; snapshots use AES-256-GCM with authenticated metadata and legacy plaintext snapshots are migrated when the key is supplied. Global conversation/event/ciphertext quotas, rollback-safe eviction and configurable 30-day default TTL pruning are implemented but await exact-head CI. KMS/key rotation, remote backup/restore, durable-volume proof, multi-process locking and corruption recovery remain open.
- **TURN server:** forwards encrypted WebRTC packets. It must not be trusted with SUCP application plaintext; TURN credentials require rotation, quotas and abuse controls.
- **Peer device:** the peer is not trusted until its identity fingerprint is verified through an independent channel. A fingerprint received only through the same relay is not independent verification.
- **Native process and host:** environment variables, process memory, SQLite files, backups and logs are sensitive trust boundaries; production key management must not rely on ad-hoc plaintext environment handling.
- **WebRTC media plane:** DTLS-SRTP protects transport hops, but an SFU or media intermediary can terminate media transport unless application-layer media E2EE is added.
- **HTTP/TLS edge:** the Node app creates a plain HTTP server. Production HTTPS/WSS depends on a correctly configured external TLS terminator; direct external plaintext access must be blocked.

## Current controls evidenced in source/tests

- Ed25519 identity package and handshake signatures.
- P-256 ECDH, HKDF-SHA-256 and AES-256-GCM for SUCP session records.
- Signed transcript, mutual key confirmation and FINISH_ACK before the initiator marks the session active.
- Directional traffic keys, session-bound sequence nonce, authenticated metadata and replay rejection.
- Durable Rust inbox/outbox/replay journal and SIGKILL tests at pre-send, post-send/pre-receive and post-receive/pre-ACK boundaries.
- Relay tests assert ciphertext-only envelopes and deduplicate by stable event_id.
- Browser identity key hardening on PR candidate `7439ae1...`: migrate legacy JWKs to non-extractable WebCrypto private CryptoKeys; Chromium, Firefox and WebKit E2E verify IndexedDB persistence.
- Native Rust↔browser DataChannel delivery over relay-only ICE, including bidirectional records and restart/replay, passed in the candidate's 9/9 integration workflow.

## Threats and open mitigations

| Threat | Existing mitigation | Remaining requirement |
|---|---|---|
| Network observer or active network attacker | AES-GCM authenticated records; ICE/TURN; WSS support now being enabled for native LINK | Validate actual WSS certificate chain and failure behavior; enforce TLS in production config |
| Malicious Relay operator | Relay stores ciphertext envelopes; signatures and AEAD checked by peers | Metadata minimization, abuse limits, retention/deletion policy and independent protocol review |
| Peer impersonation / MITM | Signed identity packages and session transcript; manual fingerprint verification | Trust-on-first-use policy, key-change warnings, revocation/recovery and verified UX |
| Offline IndexedDB extraction | Non-extractable private CryptoKeys after migration | Proves API-level non-exportability only; separately validate raw profile/database at-rest protection, protect local plaintext/message stores, and document OS/device compromise limits |
| Same-origin XSS or malicious dependency | No adequate complete mitigation established by this audit | Strict CSP, Trusted Types where possible, dependency pinning, script inventory, SRI/build provenance and XSS test suite |
| Long-term key compromise / retrospective decryption | Ephemeral P-256 handshake exists in SUCP-SESSION-1 | Product security status still says `forwardSecrecy:false`; legacy static-ECDH path remains. Specify and audit a forward-secret production profile and ratchet; erase ephemeral material |
| Group membership changes and epoch rollback | Epoch derivation primitive exists | Authenticated epoch distribution, membership authorization, persistence, rollback protection and crash recovery |
| Media interception by SFU/intermediary | WebRTC transport encryption | Application-layer media E2EE/SFrame and group rekeying if SFU is in product scope |
| Replay or duplicate logical delivery | Sequence replay checks; durable event_id ledger; crash-boundary tests | External side-effect sink must be idempotent or transactional; do not claim universal exactly-once |
| Resource exhaustion / malicious peer | Input validation, per-connection publish/sync limits (20/10s), global conversation/event/ciphertext quotas and TTL pruning are implemented (new quota/TTL tests await exact-head CI) | Fuzzing, global connection/room limits, bandwidth/backpressure controls, load and overload tests |
| Device loss, disk corruption, backup theft | SQLite WAL and durable inbox/outbox; encrypted local mailbox backup/restore helper with authentication-tag verification and atomic replacement is tested | Offsite backup replication, scheduled generations, restore drills, corruption recovery, retention/compaction and key rotation |
| TURN credential theft / relay abuse | Authenticated TURN test configuration | Short-lived credentials, rotation, quotas, monitoring, abuse detection and production secret storage |
| Relay storage exhaustion / restart loss | Production requires `SUCP_STORE_PATH` + `SUCP_STORE_KEY`; AES-256-GCM snapshot, quotas, rollback-safe eviction and 30-day default TTL are implemented (exact-head CI pending) | Remote backup/restore drills, key rotation/KMS, durable-volume proof, multi-process locking and corruption recovery |

## Release-blocking security gates

- [ ] Independent cryptographic protocol review, including transcript binding, identity verification, key derivation, nonce uniqueness and replay semantics.
- [ ] Production forward-secrecy/ratchet profile; legacy static-ECDH mode disabled or explicitly restricted.
- [ ] Authenticated group-key/epoch distribution, membership changes and rollback/recovery.
- [ ] Browser XSS/CSP/dependency threat review; non-extractable keys are not treated as an XSS defense.
- [ ] Relay store is configured on a durable volume, AES-256-GCM encrypted, globally quota-limited and recoverable; production requires both `SUCP_STORE_PATH` and `SUCP_STORE_KEY` (new encryption/key guard and quota/TTL tests await exact-head CI).
- [ ] Server edge enforces HTTPS/WSS; per-SUCP publish/sync rate limits, global mailbox quotas and TTL retention pass exact-head tests.
- [ ] Rust identity seed, journal key and TURN secrets managed through a production secret manager/KMS with rotation.
- [ ] Authenticated WSS handshake tested with valid, expired, wrong-host and untrusted certificates.
- [ ] Media E2EE/SFrame architecture and tests if group/SFU media is promised.
- [ ] Parser/state-machine fuzzing, resource limits, abuse/rate-limit controls and dependency/SBOM review.
- [ ] Backup/restore, key compromise, revocation and incident-response drills.
- [ ] External sink idempotency contract documented; exactly-once claim bounded to the tested transaction boundary.

## Reviewer questions

1. Is fingerprint verification mandatory before any sensitive record or media is accepted, including reconnect and device replacement?
2. Which session profile is normative for release, and can legacy static-ECDH envelopes be negotiated or downgraded?
3. Where and how are Rust identity seed, journal key, browser local data and backup keys protected in each supported deployment?
4. Is the media threat model 1:1 only, or does it include an SFU and group membership churn?
5. Which metadata may the Relay and TURN operators observe, retain and correlate?
6. Which external effects are transactionally coupled to the durable inbox, and which require idempotency keys?
