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
| 2. Cryptography and security | 18% | Ed25519 identity signatures, P-256 ECDH, HKDF-SHA-256, AES-256-GCM; key rotation primitive exists | Independent cryptographic audit; threat model; forward secrecy for deployed profile; authenticated epoch/group-key distribution and durable epoch recovery; identity pinning/change UX; dependency/SBOM, fuzzing, abuse/rate-limit controls |
| 3. P2P, signaling and TURN | 12% | Chromium and Firefox two-client P2P; TURN-only relay path and real DataChannel tested; six crash-boundary jobs passed | Wire native WebRTC substrate into long-running native peer; native↔browser P2P E2E; ICE restart, NAT/network handover, TURN credential rotation/expiry and allocation failure tests; WebKit P2P path if in supported scope |
| 4. Real-time media and calling | 15% | Browser 1:1 audio/video and screen-share implementation/tests exist in the branch; basic browser P2P media evidence in Chromium/Firefox | Supported browser/device 1:1 matrix; device switching and recovery; SFU for group scale; simulcast/SVC and congestion control; media E2EE/SFrame design, group membership/rekey/replay tests; constrained-network quality targets |
| 5. Durability, delivery and recovery | 12% | SQLite WAL with synchronous=FULL; transactional inbox/replay ledger; logical outbox; stable event_id + fresh-session re-encryption; process-kill recovery and six TURN-only crash boundaries | Prove backup/restore and corruption recovery; retention/compaction policy; multi-process contention and disk-full behavior; downstream sink idempotency contract; do not claim end-to-end exactly-once without sink cooperation |
| 6. Browser, device and accessibility compatibility | 8% | Chromium and Firefox pass tested two-client flows; WebKit Relay fallback passes | WebKit P2P is not proven by current fallback job; Safari/iOS/Android and real camera/mic hardware matrix; permission denial, device loss, background/resume, localization and accessibility |
| 7. Scale and performance | 7% | No production-scale evidence established by the reviewed baseline | Load/soak tests; concurrency and fan-out targets; latency/jitter/loss budgets; CPU/memory/network profiles; SFU capacity and autoscaling; overload/backpressure behavior |
| 8. Deployment, operations and observability | 7% | Runtime persistence variables documented: stable identity seed, journal key and persistent SQLite path | Reproducible production deployment; secrets/KMS lifecycle and rotation; TURN/SFU HA; health/readiness; metrics/traces/log redaction; SLOs/alerts; incident runbooks; restore drills; data retention/deletion controls |
| 9. QA, supply chain and release governance | 7% | Exact-head CI evidence exists for Rust core, Chromium, Firefox, WebKit fallback and crash/restart suite | One immutable release candidate SHA with all required workflows; real-device and load evidence; SBOM and vulnerability policy; signed artifacts/provenance; release/rollback procedure; all critical issues closed and review approvals recorded |

## Verified baseline evidence at audit start

Candidate SHA: `dded7b513a504a91a56aeecacb616bcedac04640`

- [PR #175](https://github.com/rtynbirf/singulyar/pull/175) is open, Draft, unmerged; it is not a production release.
- [SUCP two-client E2E run](https://github.com/rtynbirf/singulyar/actions/runs/48557019790): 9 jobs succeeded: Chromium, Firefox, WebKit fallback, plus three crash boundaries each on Chromium and Firefox.
- [Rust SUCP Core run](https://github.com/rtynbirf/singulyar/actions/runs/48557019962): succeeded.
- Chromium and Firefox jobs exercise bidirectional P2P media/DataChannel flows. The WebKit job exercises authenticated Relay fallback when ICE/DataChannel cannot be established; it is not evidence of WebKit P2P.
- Crash tests cover pre-send, post-send/pre-receive, and post-receive/pre-ACK boundaries on Chromium and Firefox. Logs report durable state recovery, stable logical event identity, fresh-session ciphertext/nonce, and deduplication.
- The six crash tests do not establish exactly-once effects in arbitrary external systems. The application sink must enforce `event_id` idempotency or share a transaction.
- PR description explicitly identifies open gates: native WebRTC integration into `sucp-link-peer`, native↔browser P2P, authenticated group epoch control and recovery, forward secrecy for the current JS epoch-0 profile, packaged native/WASM clients, independent crypto audit, SFU/group scaling, media E2EE/SFrame, device selection, reconnect/resume and broad browser/device coverage.

## Dependency graph and release blockers

1. **Protocol + cryptographic design** precede client interoperability and media E2EE. Freeze reviewed protocol/key lifecycle before claiming production security.
2. **Native WebRTC integration** depends on the existing signaling/session APIs; native↔browser E2E must pass before treating the native P2P path as shipped.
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
- [ ] Forward secrecy and key rotation/recovery are implemented and tested for actual deployed profiles.
- [ ] Group epoch changes are authenticated, persisted and crash-recoverable.
- [ ] Identity pinning, identity-change warnings, key storage, rotation and revocation are tested.
- [ ] SBOM, dependency scanning, fuzzing and abuse/rate-limit controls meet release policy.

### Transport and media
- [ ] Native Rust peer ↔ browser peer P2P succeeds over direct ICE and TURN relay.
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

A hard blocker (unreviewed cryptography, no real native↔browser path where required, missing media E2EE where product promises it, or absent operational recovery) prevents a production-ready verdict regardless of arithmetic score.
