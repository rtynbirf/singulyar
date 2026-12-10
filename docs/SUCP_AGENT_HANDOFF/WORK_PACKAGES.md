# Work Package Registry

Weights allocate the 67-point planning remainder only. Every lead first maps criteria to real source paths, tests and evidence; do not duplicate verified functionality.

## WP-01 Protocol/interoperability — 7
Inventory wire profile, versioning, state machine, Rust/JS vectors; add malformed, truncated, oversized, unknown-version, property/fuzz tests. Deliver protocol spec, transition diagrams and compatibility report. Accept on byte-level compatibility and safe rejection of invalid input.

## WP-02 Crypto/security — 10
Threat model; inventory Ed25519/P-256/HKDF/AES-GCM call sites; verify transcript binding, nonce uniqueness, replay defense, identity changes, key lifecycle, browser storage/XSS boundaries and secrets. Deliver security invariants, negative tests and independent review remediation. No unresolved critical/high findings; do not call internal review an independent audit.

## WP-03 Signaling/WSS/ICE/TURN — 9
Verify authenticated signaling, native WSS certificate validation, SDP/ICE, P2P, nominated TURN relay pair, real bidirectional DataChannel payload, Relay fallback, ICE restart, reconnect, network handover and credential lifecycle. Include invalid/expired/wrong-host certificate tests. Candidate gathering is not delivery proof.

## WP-04 Media — 8
Verify 1:1 bidirectional audio/video, stable SDP renegotiation, track add/remove, mute, screen share, device switching, ICE restart and degraded-network recovery. Separate synthetic from physical device evidence. SFU/group scale and media E2EE are separate gates unless owner expands prototype scope.

## WP-05 Durable delivery — 8
Document logical outbox/inbox states, ACK boundary, replay, event_id, session re-encryption and downstream idempotency. Test crash before send, after send/before commit, after commit/before ACK, process restart, duplicate suppression. External exactly-once requires sink cooperation.

## WP-06 Relay storage/backup — 7
Verify quotas, TTL, eviction rollback, encrypted snapshots, backup/restore, wrong key, corruption, disk-full, interrupted write, rekey, lock/concurrency and offsite DR. Deliver restore drill and key custody/retention runbook. Local backup is not offsite DR.

## WP-07 Browser/device — 6
Build versioned Chromium/Firefox/WebKit/Safari/iOS/Android/desktop matrix. Test transport path separately, permissions, offline, background/resume, device loss and accessibility. Every support claim must map to tested versions/devices; mark unsupported combinations.

## WP-08 Performance/resilience — 6
Obtain owner-approved workload and budgets; build reproducible load/soak tests; measure p50/p95/p99, throughput, CPU/memory/disk/network; test backpressure, reconnect storms, overload and recovery. Do not invent scale targets.

## WP-09 CI/operations/docs — 6
Map workflows and path filters; run gates on exact candidate SHA; pin dependencies/actions; retain SBOM, vulnerability and provenance artifacts; document setup, deployment, health, monitoring, backup, restore, rollback and incident runbooks. Start immediately and continuously.
