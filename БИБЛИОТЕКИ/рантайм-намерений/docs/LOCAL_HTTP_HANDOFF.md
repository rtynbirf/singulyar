# Browser SNG → local EIR handoff (v0.1)

## What is connected

The SINGULAR home page now has an explicit second action below a resolved intent:
**«Передать предложение в локальный EIR»**.

That action:
1. uses the live `SNG.намерение()` result already computed in the browser;
2. creates an `Agent-Message/0.1` envelope with a stable task ID;
3. sends it to the loopback endpoint `http://127.0.0.1:8765/v1/agent-messages`;
4. the Python service validates the envelope and invokes the existing EIR Agent-Message bridge;
5. EIR stores the route proposal in SQLite and reads it back through its postcondition verifier.

The raw human phrase is not sent to Python; the browser sends only the selected module ID and file. No destination door is executed.

## Start the local service

From the repository root:

```bash
PYTHONPATH="БИБЛИОТЕКИ/рантайм-намерений/src" python -m local_eir_http --db "БИБЛИОТЕКИ/рантайм-намерений/.eir-local.sqlite3" --host 127.0.0.1 --port 8765
```

PowerShell:

```powershell
$env:PYTHONPATH = "БИБЛИОТЕКИ/рантайм-намерений/src"
python -m local_eir_http --db "БИБЛИОТЕКИ/рантайм-намерений/.eir-local.sqlite3" --host 127.0.0.1 --port 8765
```

The service binds to loopback by default. It allows the SINGULAR GitHub Pages origin and local development origins; other browser origins are refused. The page CSP permits only the two loopback hostnames on port 8765 for this integration.

Health check:

```bash
curl http://127.0.0.1:8765/health
```

## Meaning of the response

A normal accepted route proposal currently returns:

- HTTP `202`
- `transport_state=accepted_by_eir`
- `runtime_state=CONFIRMED`
- `status=PARTIAL`

This is intentional. `CONFIRMED` means EIR read back the stored route proposal and matched the postcondition. `PARTIAL` means the independent auditor verdict is still pending. It is not proof that the selected door performed the human's task.

## Boundaries still open

- This endpoint accepts only `singulyar.intent.route.v1`; it does not expose arbitrary capabilities.
- The selected SINGULAR door is not invoked. Door-specific execution adapters remain separate work.
- The runtime evidence ledger is currently in memory; the SQLite effect store survives service restarts, but Nemoy Svidetel genealogy and externally anchored audit checkpoints are not yet connected.
- A lost HTTP response is `TRANSPORT_UNKNOWN`; the browser does not blindly retry.
- The endpoint is a local development bridge, not a public production service.


## Durable evidence ledger

The local service uses the existing `sqlite_ledger.SQLiteEvidenceLedger` rather than the in-memory ledger. It persists EIR state transitions, accepted Agent-Messages, execution/readback verification and result events across process restarts. On startup, the complete sequence and hash links are checked; a corrupt chain fails closed. The ledger can be exported as JSONL with `SQLiteEvidenceLedger.export_jsonl(destination)`.

This is durable local evidence, not yet a Nemoy genealogy commit or an independently anchored checkpoint. A valid local hash chain does not establish semantic correctness or prevent an attacker with database write access from rewriting and re-hashing the entire chain.
