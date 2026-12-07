# Semantic preservation kernel v0.1

## Mission
Build an executable, evidence-preserving audit path for text transformations across languages and modalities. The kernel is part of the Semantic Core device, not a standalone translator or a score aggregator.

## Best-practice design constraints (PID0 / external foundations)
- Preserve source and output bytes; hash bytes before decoding (SHA-256).
- Keep immutable artifact references and transformation/run identifiers.
- Use explicit half-open spans into decoded text and explicit proposition annotations.
- Separate observations, measurements, contradictions, unknowns and human decisions.
- Keep provenance compatible with W3C PROV concepts (Entity / Activity / Agent); do not claim formal PROV conformance yet.
- Make the comparator deterministic and testable; do not make an LLM the verdict authority.
- Treat COMET/MetricX as measurements, never as proof of meaning preservation.
- Preserve unknowns and competing annotations; human review resolves contested cases.

## PID1 implementation in this commit
`БИБЛИОТЕКИ/semantic-core/semantic-preservation.mjs` implements a deterministic structural comparator over supplied annotations. It hashes exact UTF-8 byte arrays, validates UTF-8 decoding, records source/output spans, detects proposition additions/omissions and field mismatches for predicate, participants, relations, polarity, modality, quantity and time. Missing fields yield UNKNOWN.

## Scope boundary
This v0.1 does **not** extract propositions automatically, establish truth, infer equivalence from matching labels, call production translators, or run COMET/MetricX. Those are explicit future adapters and must emit versioned evidence. The kernel's positive verdict is deliberately named `NO_STRUCTURAL_MISMATCH_FOUND`, not PASS or semantic equivalence.

## Run tests
```sh
node --test БИБЛИОТЕКИ/semantic-core/test-semantic-preservation.mjs
```

## Acceptance criteria
1. Exact byte hashes and byte lengths are retained before decoding.
2. Invalid UTF-8 is rejected rather than silently normalized.
3. Proposition additions and omissions are surfaced.
4. Participant/relation/polarity/modality/quantity/time/predicate mismatches are surfaced.
5. Missing annotations remain UNKNOWN.
6. No metric score can override a contradiction or UNKNOWN.
7. Every finding carries the relevant source/output span and run identity.
