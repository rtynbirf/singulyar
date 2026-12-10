# Unified SUCP Prototype Acceptance Checklist

This defines required evidence, not current completion. Track every AC-ID in EVIDENCE/evidence-ledger.json. Prototype acceptance and production approval are separate.

## WP-01 Protocol
- [ ] AC-PROTO-01 Versioned wire messages, limits and state transitions documented.
- [ ] AC-PROTO-02 Rust/JS compatibility vectors pass on same candidate SHA.
- [ ] AC-PROTO-03 Malformed, truncated, oversized and unknown-version inputs fail safely.
- [ ] AC-PROTO-04 Reproducible property/fuzz tests and corpus retained.

## WP-02 Security
- [ ] AC-SEC-01 Threat model, assets, actors, boundaries and abuse cases reviewed.
- [ ] AC-SEC-02 Identity binding, change and revocation behavior tested.
- [ ] AC-SEC-03 Handshake transcript/session binding and downgrade behavior tested.
- [ ] AC-SEC-04 Nonce uniqueness, key separation and replay rejection tested.
- [ ] AC-SEC-05 Browser key-storage and XSS limitations documented.
- [ ] AC-SEC-06 Independent review scope/findings recorded; no unresolved critical issue.

## WP-03 Transport
- [ ] AC-NET-01 Authenticated signaling positive/negative tests pass.
- [ ] AC-NET-02 Native WSS accepts trusted cert and rejects expired, wrong-host and untrusted certs.
- [ ] AC-NET-03 P2P payload delivered in both directions.
- [ ] AC-NET-04 TURN-only uses nominated relay pair and real bidirectional DataChannel payload.
- [ ] AC-NET-05 Relay fallback and recovery verified.
- [ ] AC-NET-06 ICE restart, reconnect and credential lifecycle tested/documented.

## WP-04 Media
- [ ] AC-MEDIA-01 Both peers receive audio/video after stable negotiation.
- [ ] AC-MEDIA-02 Renegotiation, track add/remove, mute and screen share tested.
- [ ] AC-MEDIA-03 Device loss/switch and network interruption recovery tested.
- [ ] AC-MEDIA-04 Synthetic and physical device evidence explicitly separated.

## WP-05 Delivery
- [ ] AC-DUR-01 Outbox/inbox transaction and ACK state machine documented.
- [ ] AC-DUR-02 Crash before send tested.
- [ ] AC-DUR-03 Crash after send before durable receiver commit tested.
- [ ] AC-DUR-04 Crash after commit before ACK tested.
- [ ] AC-DUR-05 Replay preserves logical event_id with valid fresh-session crypto material.
- [ ] AC-DUR-06 Duplicate logical delivery suppressed.
- [ ] AC-DUR-07 External side effects require sink idempotency/shared transaction; guarantee accurately stated.

## WP-06 Storage
- [ ] AC-STORE-01 Quotas, TTL, eviction and rollback tested.
- [ ] AC-STORE-02 Encrypted snapshot authentication and wrong-key rejection tested.
- [ ] AC-STORE-03 Backup/restore including interrupted/corrupt backup tested.
- [ ] AC-STORE-04 Rekey and historical-backup key retention documented/tested.
- [ ] AC-STORE-05 Disk-full, interruption, lock and concurrency tested.
- [ ] AC-STORE-06 Independent restore drill recorded.

## WP-07 Compatibility
- [ ] AC-COMPAT-01 Browser/version/path support matrix backed by evidence.
- [ ] AC-COMPAT-02 Permission denial, offline and lifecycle tested.
- [ ] AC-COMPAT-03 Mobile/device claims backed by real-device tests or marked unsupported.
- [ ] AC-COMPAT-04 Accessibility and degraded UX limitations documented.

## WP-08 Performance
- [ ] AC-PERF-01 Owner-approved workload and budgets exist.
- [ ] AC-PERF-02 Reproducible load/soak report includes p50/p95/p99 and resources.
- [ ] AC-PERF-03 Backpressure, overload, reconnect storms and recovery tested.
- [ ] AC-PERF-04 Regression thresholds and raw artifacts retained.

## WP-09 Operations
- [ ] AC-OPS-01 Required workflows run on exact candidate SHA.
- [ ] AC-OPS-02 Path filters cannot silently skip required gates.
- [ ] AC-OPS-03 SBOM, vulnerability and provenance artifacts retained.
- [ ] AC-OPS-04 Deployment, health, monitoring and incident runbooks documented.
- [ ] AC-OPS-05 Backup, restore and rollback rehearsed.
- [ ] AC-OPS-06 Release limitations and known risks published.

## Candidate gate
- [ ] All mandatory prototype criteria independently ACCEPTED.
- [ ] Full integration matrix green on one immutable SHA.
- [ ] No unresolved P0/P1 blocker; limitations explicit; owner accepts prototype.

## Separate production gates
Independent crypto/security audit, mature key lifecycle, media E2EE/SFrame and group/SFU design where applicable, real-device and scale validation, monitored offsite DR, incident response, operational SLOs and signed release provenance.
