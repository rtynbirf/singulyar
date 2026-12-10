# SUCP wire contract decision — WP01

Status: **draft implementation contract; acceptance is not yet granted**.
Baseline: `e840bd3354320f2b2e0b1cee3e7b6ee8ac21d8ec`.
Work branch: `work/wp01-protocol-interoperability`.

## 1. There are two distinct wire layers

The repository currently contains two protocols which must not be conflated:

1. **SUCP envelope 0.1 / logical event** — `СВЯЗЬ/SUCP-0.1/envelope.schema.json`, `test-vectors.json`, and the independent JS/Python validators. This is the application event envelope transported by Relay or P2P.
2. **SUCP-SESSION-1 / session establishment and encrypted record** — `СВЯЗЬ/SINGULYAR-LINK-0.7.0/public/sucp-crypto.js` and `rust/crates/sucp-core/src/session.rs`. This establishes traffic keys and protects records; it is not the 0.1 logical envelope schema.

A transport wrapper (LINK signaling, WebSocket, WebRTC DataChannel, TURN relay) MUST NOT silently alter the logical event identity or canonical envelope bytes. Transport metadata belongs outside the authenticated logical envelope unless a future version explicitly specifies otherwise.

## 2. Normative envelope 0.1 profile

The schema and the independent JS/Python implementations are the current source of truth for the envelope layer:

- `protocol` is exactly `"sucp"`; `version` is exactly integer `1`. Unknown protocol/version fails closed.
- Top-level, `scope`, `crypto`, and `delivery` objects reject unknown properties.
- Required top-level fields are exactly those in `envelope.schema.json`.
- Scope is exactly one of `device`, `account`, or `group`; each variant admits only its schema-defined fields.
- String length is measured in UTF-16 code units (ECMAScript `.length` semantics), not UTF-8 bytes or Unicode scalar values.
- Integer values are finite, integral, non-boolean, and exactly representable in the interoperable JS safe-integer range (absolute value less than `2^53`). Non-negative constraints follow the schema.
- Canonical JSON is the repository's documented RFC 8785-compatible subset: UTF-16 code-unit key ordering, compact separators, minimal JSON string escaping, and integer-only numeric values. Do not claim full RFC 8785 conformance beyond this subset.
- `crypto.suite` is shape-validated by the envelope validator and allow-listed by the separate accept/policy layer. Shape validity is not cryptographic authenticity.
- `ciphertext` is opaque encoded ciphertext; envelope validation does not decrypt it or verify signatures.
- ACK progression is monotonic: `queued < relay_accepted < device_delivered < read`.
- `event_id` is the stable logical event identity across retransmission, transport fallback, and fresh-session re-encryption. Ciphertext/nonce/session identifiers may change when a fresh authenticated session is established.

## 3. Rust integration boundary

`rust/crates/sucp-core/src/lib.rs::validate_sucp_v1_envelope` currently performs only a **partial framing check**. It is not yet equivalent to the schema or the JS/Python validators: among other things, it does not enforce the complete property allow-lists, all scope variants and their exact fields, all length/pattern/range constraints, delivery semantics, or the allow-listed suite policy.

The Rust `canonical_json` currently sorts object keys by UTF-16 code units, but returns `serde_json::Number::to_string()` for all numbers. This must be constrained to the agreed integer-only safe-number subset and tested against the shared vectors before Rust can claim envelope canonicalization parity.

The Rust `SUCP-SESSION-1` canonical transcript implementation is a separate profile and must retain its existing JS compatibility vectors. Do not change handshake transcript bytes as part of envelope 0.1 work without a separately reviewed protocol-version decision.

## 4. Required conformance gates

WP01 is accepted only when all of the following are true on one candidate SHA:

1. Rust accepts/rejects every applicable `test-vectors.json` case consistently with JS and Python.
2. Rejection reasons are stable and mapped to documented error codes; if an implementation cannot provide a reason, the gate must report that limitation rather than silently normalizing it.
3. Rust canonical bytes match the JS/Python canonical byte output for every canonical vector, including UTF-16 key ordering, escaping, integer boundaries, and rejected non-integer/unsafe numbers.
4. Unknown fields are rejected at every schema-defined object boundary.
5. Malformed raw JSON, deep nesting, oversized ciphertext, wrong types, invalid scope variants, invalid identifiers, and unknown versions are rejected without panic.
6. Cross-transport invariance is tested on the same logical envelope bytes.
7. JS, Python, Rust and LINK store compatibility gates run from the same commit SHA; their commands, versions, exit codes, and artifact links are recorded.

## 5. Explicit non-claims

- This document does not certify that Rust currently passes envelope 0.1 conformance.
- Passing shape/schema checks does not prove sender authentication, key agreement, E2EE, replay protection across restart, or durable delivery.
- Passing SUCP-SESSION-1 cryptographic vectors does not imply the separate envelope 0.1 schema is implemented.
- This is not a production security approval or an independent cryptographic audit.

## 6. Work remaining in WP01

- Implement strict Rust envelope validation with stable reason codes matching the established vector corpus.
- Implement/restrict canonical JSON to the declared safe integer profile and add boundary vectors.
- Add a Rust conformance runner over the shared `test-vectors.json` corpus.
- Add cross-implementation verdict comparison (JS, Python, Rust; LINK store where `store_compat` applies).
- Run the full gate on one SHA and attach machine-readable verdict artifacts.
