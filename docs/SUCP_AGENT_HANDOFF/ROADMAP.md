# SUCP Prototype Roadmap

Owner-supplied planning estimate: 33% complete / 67% remaining. The weights below allocate 67 planning points, not subsystem readiness scores. Rebalance only after source-backed audit and record rationale.

| WP | Workstream | Points | Dependency |
|---|---|---:|---|
| WP-01 | Protocol and Rust/JS interoperability | 7 | Shared contract |
| WP-02 | Cryptography and security | 10 | WP-01 |
| WP-03 | Signaling, WSS, ICE/TURN | 9 | WP-01/02 |
| WP-04 | Media and renegotiation | 8 | WP-03 |
| WP-05 | Durable delivery and crash recovery | 8 | WP-01/02/03 |
| WP-06 | Relay persistence and backup | 7 | WP-05 |
| WP-07 | Browser/device compatibility | 6 | WP-03/04/05 |
| WP-08 | Performance and resilience | 6 | WP-03..07 |
| WP-09 | CI, deployment and docs | 6 | All; starts immediately |
| **Total** | | **67** | |

## Waves
0. Baseline inventory by all WP leads; WP-09 starts evidence ledger.
1. Parallel audits: protocol, crypto/threat model, transport/TLS/ICE, delivery state, storage/backup, browser matrix, CI; media baseline and workload model concurrently.
2. Freeze shared contracts through ADRs; implement in isolated branches.
3. Cross-component integration: Rust↔JS, native↔browser, TURN-only, Relay fallback, media, crash/restart, backup/restore, browser matrix on same SHA.
4. Independent prototype acceptance and documented limitations.

WP-09 is continuous. Production gates remain separate: independent crypto audit, forward secrecy/ratchet and group key lifecycle, media E2EE/SFrame, SFU/group scale, live WSS certificate tests, KMS/secret lifecycle, real devices/load, monitored offsite DR, incident response and signed provenance where not already evidenced.
