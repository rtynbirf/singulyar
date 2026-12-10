# SUCP production-readiness acceptance plan

**Baseline:** `dded7b513a504a91a56aeecacb616bcedac04640` (PR #175 head, 2026-12-10)  
**Audit branch:** `audit/sucp-production-readiness-2026-12-10`  
**Status:** audit baseline; no production approval implied.

This checklist separates implementation evidence from release claims. A green CI job closes only the behavior it actually exercises. Every item must be linked to a commit SHA, test/run, artifact, review, or operational record. "Not evidenced" is not counted as complete.

## Scoring model

Weighted readiness is the sum of each pillar's verified completion fraction multiplied by its weight. A criterion is complete only when its acceptance evidence exists on the candidate SHA. Partial credit is allowed only for independently testable subcriteria; a test that exercises a fallback does not close the primary-path criterion.

| Pillar | Weight | Baseline evidence | Open acceptance gates |
|---|---:|---|---|
| 1. Protocol and Rust/JS core | 14% | Rust SUCP Core workflow passes; JS/Rust compatibility vectors are in CI; authenticated handshake and encrypted records described in PR #175 | Freeze wire profile/versioning; fuzz parser/state machine; compatibility matrix across released clients; protocol spec and downgrade/unknown-field behavior reviewed |
| 2. Cryptography and security | 18% | Ed25519 identity signatures, P-256 ECDH, HKDF-SHA-256, AES-256-GCM; epoch derivation primitive exists; fingerprint comparison is implemented | At baseline SHA, browser `LocalVault` stores identity private JWKs in IndexedDB without application-layer at-rest encryption; a remediation is now committed to PR head `3176208189488df87c4d9662f1092a019802a286` to migrate identity and ephemeral private keys to non-extractable CryptoKeys (CI pending); product security metadata still reports `forwardSecrecy:false`; independent crypto audit; threat model; deployable FS/ratchet profile; authenticated epoch/group-key distribution and durable epoch recovery; dependency/SBOM, fuzzing and abuse/rate-limit controls |
| 3. P2P, signaling and TURN | 12% | Browser Chromium/Firefox P2P; `sucp-link-peer` owns a native `WebRtcDataChannel`, exchanges SDP/ICE over authenticated LINK signaling, and sends SUCP ciphertext; Rust↔JS TURN-only E2E and six crash-boundary jobs passed | Native Rust WSS support has been implemented in PR candidate `09863d9a13ef020a10f3c1f4825c5efe27b56913` by enabling tungstenite rustls/WebPKI roots and preserving the nonblocking socket pump for TLS streams; the first Rust Core compile exposed an API mismatch in the TLS stream timeout accessor (`get_ref()` returns the TCP stream directly); this was corrected in follow-up commit `07f3972eb87398328e930bcbb0952e66691f2c27`. The next compile then identified tungstenite's non-exhaustive stream enum; a wildcard arm was added in `0d274f21d610bd551a32f2c192f281469fe17fcc`. Fresh Rust Core and SUCP integration runs are pending on the latest SHA. Still prove an actual authenticated WSS handshake against a TLS endpoint, native↔browser direct-ICE, ICE restart, NAT/network handover, TURN credential rotation/expiry, allocation failure and reconnect fault tests; WebKit P2P if in supported scope |
| 4. Real-time media and calling | 15% | Browser 1:1 audio/video and screen-share implementation/tests exist in the branch; basic browser P2P media evidence in Chromium/Firefox | Supported browser/device 1:1 matrix; device switching and recovery; SFU for group scale; simulcast/SVC and congestion control; media E2EE/SFrame design, group membership/rekey/replay tests; constrained-network quality targets |
| 5. Durability, delivery and recovery | 12% | SQLite WAL with synchronous=FULL in the native client; transactional inbox/replay ledger; logical outbox; stable event_id + fresh-session re-encryption; process-kill recovery and six TURN-only crash boundaries. Server relay mailbox persistence is opt-in (`SUCP_STORE_PATH` defaults to null/memory-only) | Production now refuses to start without `SUCP_STORE_PATH`, has per-connection SUCP publish/sync rate limits (20 per 10 seconds), and enforces global conversation/event/ciphertext quotas (code committed; CI pending); still protect snapshot file at rest; add backup/restore and corruption recovery; multi-process contention and disk-full behavior; downstream sink idempotency contract; do not claim end-to-end exactly-once without sink cooperation |
| 6. Browser, device and accessibility compatibility | 8% | Chromium and Firefox pass tested two-client flows; WebKit Relay fallback passes | WebKit P2P is not proven by current fallback job; Safari/iOS/Android and real camera/mic hardware matrix; permission denial, device loss, background/resume, localization and accessibility |
| 7. Scale and performance | 7% | No production-scale evidence established by the reviewed baseline | Load/soak tests; concurrency and fan-out targets; latency/jitter/loss budgets; CPU/memory/network profiles; SFU capacity and autoscaling; overload/backpressure behavior |
| 8. Deployment, operations and observability | 7% | Runtime persistence variables documented: stable identity seed, journal key and persistent SQLite path | Reproducible production deployment; mandatory durable relay store and encrypted backups; TLS termination/WSS enforcement (production CSP now allows WSS only and HSTS is set, but the Node server itself is HTTP); secrets/KMS lifecycle and rotation; global mailbox quotas/TTL; TURN/SFU HA; health/readiness; metrics/traces/log redaction; SLOs/alerts; incident runbooks; restore drills; data retention/deletion controls |
| 9. QA, supply chain and release governance | 7% | Exact-head CI evidence exists for Rust core, Chromium, Firefox, WebKit fallback and crash/restart suite | One immutable release candidate SHA with all required workflows; real-device and load evidence; SBOM and vulnerability policy; signed artifacts/provenance; release/rollback procedure; all critical issues closed and review approvals recorded |

### Criterion-level point allocation (100 points total)

Each criterion below is scored `0`, `0.5` or `1.0` of its point value. A half score is allowed only when a criterion has multiple explicitly testable subparts and the passing evidence is linked. No points are awarded for code existence alone when the criterion requires an operational or security proof.

| Pillar | Criterion | Points |
|---|---|---:|
| Protocol/core | Frozen protocol specification, version negotiation and compatibility contract | 3 |
| Protocol/core | Rust/JS/native byte-level compatibility vectors on candidate SHA | 4 |
| Protocol/core | Parser/state-machine fuzzing and malformed-input bounds | 3 |
| Protocol/core | Downgrade, unknown-field and replay semantics reviewed | 2 |
| Protocol/core | Released-client compatibility matrix | 2 |
| Security | Reviewed threat model and trust boundaries | 2 |
| Security | Independent cryptographic audit; critical/high findings closed | 4 |
| Security | Production forward secrecy and ratchet/key lifecycle | 4 |
| Security | Authenticated group epoch distribution and crash-safe recovery | 3 |
| Security | Private-key storage and identity revocation/recovery | 2 |
| Security | CSP/XSS, dependency, fuzz and abuse/rate-limit controls | 3 |
| P2P/TURN | Native↔browser direct-ICE DataChannel proof | 3 |
| P2P/TURN | Native↔browser TURN relay proof | 3 |
| P2P/TURN | Chromium/Firefox browser P2P compatibility | 2 |
| P2P/TURN | ICE restart, handover, credential expiry/rotation and failure recovery | 2 |
| P2P/TURN | Authenticated WSS/TLS signaling, including invalid-certificate rejection | 2 |
| Media | Real-device 1:1 audio/video | 3 |
| Media | Screen share, camera/mic switching and device-loss recovery | 2 |
| Media | Application-layer media E2EE and rekey | 4 |
| Media | SFU group calling | 3 |
| Media | Simulcast/SVC and congestion control | 2 |
| Media | Constrained-network media quality/fault tests | 1 |
| Durability | Three crash boundaries and durable inbox/outbox replay | 4 |
| Durability | Disk-full, corruption and multi-process behavior | 2 |
| Durability | Backup/restore and recovery drill | 2 |
| Durability | Retention, compaction, TTL and global storage quotas | 2 |
| Durability | Downstream sink idempotency/transaction boundary | 2 |
| Compatibility | Chromium/Firefox/WebKit declared feature matrix | 2 |
| Compatibility | iOS/Android and mobile browser coverage | 2 |
| Compatibility | Real camera/mic hardware, permissions and device changes | 2 |
| Compatibility | Background/resume, localization and accessibility | 2 |
| Scale | Load and soak test at declared concurrency | 2 |
| Scale | Latency/jitter/loss targets under load | 2 |
| Scale | CPU/memory/network profile and capacity model | 1 |
| Scale | Overload, backpressure and graceful degradation | 1 |
| Scale | SFU capacity and autoscaling proof | 1 |
| Operations | Reproducible production deployment and secret lifecycle | 2 |
| Operations | Metrics, logs, traces, SLOs and alerting | 2 |
| Operations | TLS edge, TURN/SFU high availability | 1 |
| Operations | Backup/restore and key-rotation drills | 1 |
| Operations | Incident, rollback and compromise runbooks | 1 |
| QA/release | All required workflows green on one immutable candidate SHA | 2 |
| QA/release | SBOM and vulnerability/dependency scan | 1 |
| QA/release | Signed build artifacts and provenance | 1 |
| QA/release | Release and rollback procedure | 1 |
| QA/release | Critical/high issues closed and review approvals recorded | 2 |
| **Total** |  | **100** |

## Latest candidate evidence (2026-12-10)

Candidate PR head: `29ade73b470b04b04369994585dac9cedd5c3d73`

- [SUCP two-client integration run #217](https://github.com/rtynbirf/singulyar/actions/runs/48588817869): **10/10 jobs passed** on this exact SHA, including Chromium, Firefox, WebKit Relay fallback, all six Rust↔browser TURN-only crash boundaries, and production Docker image/lock-release smoke test.
- [Rust SUCP Core run #189](https://github.com/rtynbirf/singulyar/actions/runs/48588818273): **39 Rust tests passed** plus JavaScript/Rust compatibility vectors on the same SHA.
- Chromium and Firefox each passed **72/72 Node tests**. Both logs explicitly show the backup-generation retention test and the offline mailbox-key rotation test passing. WebKit's E2E remains Relay fallback only; do not count it as P2P.
- The six TURN-only crash jobs cover pre-send, post-send/pre-receive and post-receive/pre-ACK in Chromium and Firefox. These tests prove the tested client inbox/outbox replay behavior, not exactly-once side effects in arbitrary external sinks.
- Relay persistence requires a durable store path and encryption key in production; global quotas, TTL pruning, rollback-safe persistence, encrypted snapshots and a single-writer lock are implemented. The Docker smoke test verifies graceful SIGTERM releases the lock. After SIGKILL, stale-lock recovery remains a documented manual operator action.
- Encrypted local backup/restore and timestamped backup rotation are tested. Offline `sucp:rekey` re-encrypts the live server mailbox snapshot under a new at-rest key, rejects a wrong old key, refuses an active writer lock, and preserves mailbox events. It does not rotate SUCP session/group keys, browser identity keys, TURN credentials or KMS keys. Backup generations created before rekey remain under the old key.
- Current score remains **30.5/100**. The rekey primitive is tested on this SHA, but no managed KMS, monitored scheduler, offsite replication or independent restore/key-rotation drill has been completed.

## Verified baseline evidence at audit start

Candidate SHA: `dded7b513a504a91a56aeecacb616bcedac04640`

- [PR #175](https://github.com/rtynbirf/singulyar/pull/175) is open, Draft, unmerged; it is not a production release.
- [SUCP two-client E2E run](https://github.com/rtynbirf/singulyar/actions/runs/48557019790): 9 jobs succeeded: Chromium, Firefox, WebKit fallback, plus three crash boundaries each on Chromium and Firefox.
- [Rust SUCP Core run](https://github.com/rtynbirf/singulyar/actions/runs/48557019962): succeeded.
- Chromium and Firefox jobs exercise bidirectional P2P media/DataChannel flows. The WebKit job exercises authenticated Relay fallback when ICE/DataChannel cannot be established; it is not evidence of WebKit P2P.
- Crash tests cover pre-send, post-send/pre-receive, and post-receive/pre-ACK boundaries on Chromium and Firefox. Logs report durable state recovery, stable logical event identity, fresh-session ciphertext/nonce, and deduplication.
- The six crash tests do not establish exactly-once effects in arbitrary external systems. The application sink must enforce `event_id` idempotency or share a transaction.
- The PR description contains a stale remaining-work paragraph saying native WebRTC wiring/native↔browser P2P are open. The audited source at this SHA contradicts that paragraph: `sucp-link-peer.rs` constructs `WebRtcDataChannel`, exchanges SDP and trickled ICE through LINK, sends encrypted SUCP records over DataChannel, and handles durable inbox/ACK. The TURN-only Rust↔JS E2E workflow builds this binary. Treat the source + exact run logs as current evidence; correct the stale PR description before release.
- At baseline SHA, `sucp-client.js` `LocalVault` stored the browser identity object in IndexedDB; `sucp-crypto.js` `createIdentity()` exported both ECDH and Ed25519 private keys as JWKs, with no application-layer protection around `vault.put("identity:local", this.identity)`. A hardening change is committed to PR head `3176208189488df87c4d9662f1092a019802a286`: convert private JWKs to non-extractable WebCrypto CryptoKeys, migrate legacy stored JWKs at startup, and assert the stored CryptoKeys remain non-extractable in the browser E2E suite. First CI attempt on `3176208189488df87c4d9662f1092a019802a286` confirmed non-extractable CryptoKeys persisted in Chromium, Firefox and WebKit, but exposed a missed JWK-to-CryptoKey conversion in the session-signature helper; the handshake E2E consequently timed out. The helper was corrected in follow-up commit `7439ae1de18220b8fe67a4a6cec46e78b2ec39d3`. On corrected SHA `7439ae1de18220b8fe67a4a6cec46e78b2ec39d3`, Chromium, Firefox and WebKit browser jobs pass; Chromium and Firefox exercise bidirectional P2P media, while WebKit remains Relay fallback only. All six native Rust↔JS TURN-only crash jobs subsequently passed: both browsers at pre-send, post-send/pre-receive and post-receive/pre-ACK. The complete [SUCP two-client integration run #175](https://github.com/rtynbirf/singulyar/actions/runs/48562429333) is green (9/9 jobs) on this exact SHA. This closes the browser key-storage regression and the six tested crash boundaries for this candidate; it does not close independent crypto review, forward secrecy/ratchet, TLS/WSS, media E2EE, SFU, device matrix or operations. Non-extractable CryptoKeys prevent ordinary WebCrypto API export from application code, but do not prove encryption of the raw IndexedDB file and do not protect against same-origin XSS or OS/profile compromise; at-rest protection must be separately established.
- `sucp-crypto.js` exports `securityStatus` with `forwardSecrecy: false`; its legacy `deriveAesKey()` path derives a long-lived key from static identity ECDH. The newer `SUCP-SESSION-1` handshake uses ephemeral P-256 keys, but the product-level security status remains explicitly non-production and no reviewed ratchet/recovery profile is established.
- Native `sucp-link-peer` currently connects using `tungstenite::connect`; the Cargo dependency has no TLS feature enabled and the socket timeout code only handles `MaybeTlsStream::Plain`. Production native signaling therefore still needs an authenticated TLS/WSS transport or a formally specified trusted local TLS proxy.
- Other open gates evidenced by source/PR scope: authenticated group epoch-control distribution and durable recovery, independent cryptographic audit, SFU/group scaling, media E2EE/SFrame, real-device matrix, reconnect/resume, packaged native/WASM release artifacts, operational hardening.


- `createSUCPStore()` defaults to `filePath = null`; `createApp()` defaults `SUCP_STORE_PATH` to null. The production relay mailbox is therefore memory-only unless explicitly configured. The optional snapshot contains ciphertext envelopes plus routing metadata in a JSON file (mode 0600 temp file), without application-layer at-rest encryption, global conversation/byte quotas or TTL. This is a release blocker for durable production messaging.
- `server/index.mjs` uses `http.createServer`; browser WebSocket becomes WSS only when TLS is terminated by an external proxy. The code sets basic security headers but no HSTS. Production deployment must enforce HTTPS/WSS at the edge and reject plaintext external access.
- The WebSocket server has a 512 KiB frame cap and a generic per-connection limit of 400 messages/10 seconds, but SUCP publish/sync do not have their own tighter quotas. The mailbox has a per-conversation event cap, but no global bound across conversations. Add targeted rate limits and global storage quotas.

## Dependency graph and release blockers

1. **Protocol + cryptographic design** precede client interoperability and media E2EE. Freeze reviewed protocol/key lifecycle before claiming production security.
2. **Native WebRTC path** is already wired in `sucp-link-peer` and is exercised by the Rust↔JS TURN-only E2E. Remaining transport proof is direct-ICE native↔browser plus lifecycle faults (ICE restart, handover, TURN credential expiry/rotation) on a pinned candidate SHA.
3. **TURN/ICE lifecycle** underpins cross-network P2P and reconnect; test credential rotation, expiry and ICE restart before device-matrix sign-off.
4. **Media E2EE and group epoch control** depend on identity/session/key distribution. SFU transport does not itself provide media confidentiality.
5. **Durable delivery** can provide crash-safe logical replay, but external side effects require sink idempotency. Exactly-once is an end-to-end contract, not a SQLite-only property.
6. **Scale testing** depends on the selected group topology (SFU vs mesh), media encryption, congestion control and operational telemetry.
7. **Production deployment** depends on stable secret management, persistent storage, observability, SLOs, backup/restore and incident procedures.
8. **Release approval** depends on a single immutable candidate SHA that passes protocol, security, native/browser, media, durability, load, device and operational gates.

## Acceptance checklist

### Protocol and core
- [ ] Protocol specification, version negotiation, downgrade policy and compatibility vectors reviewed and frozen.
- [ ] Parser/state-machine fuzzing and malformed-input tests meet documented coverage/exit criteria.
- [ ] Rust, JS, native and packaged clients pass byte-for-byte compatibility on the same candidate SHA.

### Security
- [ ] Threat model and trust boundaries reviewed.
- [ ] Independent cryptographic review completed; findings triaged and critical/high findings closed.
- [ ] Production profile provides reviewed forward secrecy and key rotation/recovery; legacy static-ECDH profile is either removed or explicitly prohibited for sensitive use.
- [ ] Group epoch changes are authenticated, persisted and crash-recoverable.
- [x] Browser identity private JWKs are migrated to non-extractable WebCrypto CryptoKeys and browser E2E confirms persistence (API-level non-exportability only; this does not prove raw IndexedDB/profile encryption or XSS resistance).
- [ ] Identity pinning, identity-change warnings, key rotation and revocation are tested.
- [ ] SBOM, dependency scanning, fuzzing and abuse/rate-limit controls meet release policy.

### Transport and media
- [x] Native Rust peer ↔ browser peer P2P over TURN relay is evidenced by the Rust↔JS mixed-runtime E2E and crash-boundary runs at the baseline SHA.
- [ ] Native Rust peer ↔ browser peer P2P over direct ICE is separately evidenced on the same candidate SHA.
- [ ] Chromium, Firefox, WebKit and supported mobile targets pass the declared feature matrix; unsupported combinations are explicit.
- [ ] ICE restart, network handover, reconnect/resume and TURN credential rotation/expiry pass fault tests.
- [ ] 1:1 audio/video, screen share, camera/mic switching and device loss/recovery pass on real hardware.
- [ ] SFU group calling, congestion control and capacity limits pass load tests.
- [ ] Media E2EE design and implementation are independently reviewed; group membership/rekey/replay tests pass.

### Durability and effects
- [ ] Pre-send, post-send/pre-receive, post-receive/pre-ACK, disk-full, corruption and restore cases pass.
- [ ] Pending events preserve event_id while using fresh session keys/nonces/ciphertext after restart.
- [ ] External effect sink enforces event_id idempotency; exactly-once wording matches the actual transaction boundary.
- [ ] Retention, compaction, backup and restore are documented and exercised.

### Operations and release
- [ ] Native signaling uses authenticated TLS/WSS; rustls support is committed, but a live certificate-validated WSS handshake and negative certificate tests are still required.
- [ ] `SUCP_STORE_PATH` production guard and image build passed in SUCP run #186; the newer `SUCP_STORE_KEY` mandatory guard and AES-256-GCM snapshot encryption are implemented but await exact-head CI. Durable-volume restart, encrypted backup/restore and corruption recovery remain unproven.
- [ ] Relay mailbox global conversation/event/ciphertext quotas, rollback-safe eviction, per-connection publish/sync limits, and 30-day default TTL pruning are implemented in code; exact-head CI is pending. Backup/restore, corruption recovery and multi-process behavior remain open.
- [ ] Public traffic is HTTPS/WSS only behind a correctly configured TLS proxy (production CSP WSS-only and HSTS implemented; CI pending); plaintext external HTTP/WebSocket is rejected at the edge.
- [ ] Production infrastructure is reproducible and secrets are managed/rotated outside source control.
- [ ] Health checks, SLOs, dashboards, alerts and privacy-safe observability are operational.
- [ ] Incident response, rollback, restore and key-compromise runbooks are rehearsed.
- [ ] Load/soak and real-device matrix pass against declared service targets.
- [ ] SBOM/provenance and release artifacts are generated and verified.
- [ ] All required workflows pass on one immutable release candidate SHA; no critical/high blockers remain.
- [ ] Release owner signs the acceptance record; Draft PR is not treated as approval.

## Scoring record

Do not publish a single production-readiness percentage until each pillar has criterion-level evidence and a reviewer has assigned completion fractions. Record:
- candidate SHA;
- criterion IDs and evidence links;
- pillar completion fractions;
- weighted total;
- unresolved blockers and accepted risks;
- reviewer and timestamp.

A hard blocker (plaintext browser identity-key persistence, unreviewed cryptography, absent forward secrecy/ratchet for the promised profile, missing media E2EE where promised, or absent operational recovery) prevents a production-ready verdict regardless of arithmetic score.


## Evidence-weighted production score (last fully green candidate)

**Scored SHA:** `29ade73b470b04b04369994585dac9cedd5c3d73`  
**Evidence:** [SUCP integration run #217](https://github.com/rtynbirf/singulyar/actions/runs/48588817869), 10/10 jobs green; [Rust Core run #189](https://github.com/rtynbirf/singulyar/actions/runs/48588818273), 39 Rust tests plus JS compatibility vectors passed on the same SHA. Chromium and Firefox unit suites each passed 72/72, including backup rotation and offline mailbox-key re-encryption.  
**Score:** **30.5 / 100 = 30.5% production readiness**. The score remains unchanged: the tested rekey command rotates only the server snapshot-at-rest key; there is still no managed KMS lifecycle, automated/offsite backup operation, monitored scheduler, independent restore drill or proven disaster-recovery RTO/RPO. This is a conservative acceptance score, not a feature-count estimate.

| Pillar | Weight | Awarded | Evidence basis / why points remain open |
|---|---:|---:|---|
| Protocol and Rust/JS core | 14 | 6.5 | Versioned envelopes/schema and JS↔Rust compatibility vectors; no parser fuzzing, frozen downgrade contract or released-client compatibility proof. |
| Cryptography and security | 18 | 3.5 | Draft threat model, non-extractable browser CryptoKeys and partial CSP/rate-limit controls; no independent audit, production ratchet/forward secrecy or reviewed group epoch lifecycle. |
| P2P, signaling and TURN | 12 | 5.0 | TURN-only native↔browser delivery and Chromium/Firefox P2P pass; native direct ICE, WSS certificate matrix and ICE restart/handover remain unproven. |
| Real-time media and calling | 15 | 2.5 | Synthetic 1:1 media, adaptive bitrate and fallback/recovery tests; no real-device certification, media E2EE/SFrame or SFU/group calling. |
| Durability, delivery and recovery | 12 | 7.5 | All six TURN-only crash/restart/replay boundaries pass; rollback after failed durable writes is tested; global quotas and TTL pruning pass; encrypted local backup/restore, timestamped rotation/retention and offline snapshot-key re-encryption are tested; exclusive single-writer lock and SIGTERM lock release pass. No independent restore drill, offsite copy, disk-full/corruption recovery, distributed locking or downstream sink idempotency proof. |
| Browser, device and accessibility compatibility | 8 | 2.0 | Explicit Chromium/Firefox P2P and WebKit Relay-fallback matrix; no iOS/Android, hardware-device, background/resume or accessibility certification. |
| Scale and performance | 7 | 0.0 | No load/soak, SLO, capacity or SFU autoscaling evidence. |
| Deployment, operations and observability | 7 | 1.5 | Explicit production image builds, mandatory persistent path/key, encrypted snapshots, verified local backup/restore, timestamped backup rotation and an offline atomic snapshot-at-rest rekey command are tested. Actual scheduler installation/monitoring, offsite replication, managed KMS/secret lifecycle, rehearsed recovery, telemetry/SLOs, HA and incident runbooks remain open. |
| QA, supply chain and release governance | 7 | 2.0 | SUCP integration 10/10 and Rust Core 39/39 plus JS compatibility vectors passed on the same immutable SHA; no SBOM/signing/provenance, independent audit or release approval. |
| **Total** | **100** | **30.5** | |

### Scoring discipline

- A green test receives credit only for the path it actually exercises. WebKit Relay fallback does not earn WebKit P2P points.
- Implemented code without passing exact-candidate tests does not receive acceptance points.
- A draft threat model is not an independent audit; non-extractable CryptoKeys are not proof of profile-at-rest encryption or XSS resistance.
- The scored candidate includes the room-binding rollback fix, aligned Rust Core/SUCP workflow triggers, verified encrypted local backup/restore, timestamped backup rotation with retention tests, offline snapshot-at-rest key re-encryption with failure/lock tests, WebKit startup-timeout diagnostic, exclusive single-writer lock and Docker SIGTERM lock-release proof. Both required core workflows passed on the same SHA. Repository PWA-shell workflow `ПАЛАТА-ПРОВЕРОК-0.1` is separate from the SUCP live-transport gate and is not included in this score.
- The prototype's messaging and TURN crash-recovery paths are substantially more mature than the production score suggests; the low score reflects missing production security, media, scale and operations evidence, not a claim that the prototype does not work.
