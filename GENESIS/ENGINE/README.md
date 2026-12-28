# GENESIS Production Runtime MVP

An executable, manifest-driven production engine. A project supplies intent, a task graph,
tool adapters and acceptance outputs. GENESIS schedules independent tasks concurrently,
verifies declared artifacts, records provenance and emits a delivery report.

## Run

Requires Python 3.10+. No Python dependencies.

```bash
python3 GENESIS/ENGINE/genesis_runtime.py GENESIS/ENGINE/examples/minimal-job.json
python3 -m unittest discover -s GENESIS/ENGINE/tests -v
```

## Job contract: genesis.job.v1

- `intent`: human goal; not executable code.
- `tasks[]`: atomic operations with unique `id`, `kind`, `needs`, `inputs`, `outputs`.
- `toolchain`: named executable adapters. Commands run as argv with `shell=False`.
- `fallback_tools`: alternate registered adapters attempted after primary failure.
- `deliverables[]`: required final files. A missing output fails the job.
- All paths are confined to the job workspace. Outputs receive byte size and SHA-256.
- Each task has a terminal state: SUCCEEDED, FAILED or BLOCKED. Failed dependencies block descendants.

Built-in task kinds: `write_text`, `copy`, `concat`, `command`.
Command argument placeholders: `${workspace}`, `${input:name}`, `${output:name}`.
External tools (FFmpeg, Blender, ComfyUI clients, TTS, compositors) are adapters, not hard-coded
assumptions. Configure their executable and arguments in `toolchain`; never use a shell string.

## Runtime outputs

- `run.jsonl`: append-only execution events, command exit status and failure evidence; raw argv/stdout/stderr are omitted to avoid credential leakage.
- `run-state.json`: machine-readable task states.
- `delivery-report.json`: final PASS/FAIL, artifact hashes, required deliverables and a SHA-256 fingerprint of the intent (not the raw intent text).

Exit codes: 0 = SUCCEEDED, 2 = completed but failed acceptance, 1 = invalid job/runtime error.

## Important boundary

This MVP is the production orchestrator, not an image/video model. It can execute configured
media tools and connect their outputs into a verified graph. A fully automatic film requires
real tool adapters, credentials/configuration, and quality gates for picture, sound, timing,
story continuity and rights. The runtime never marks a missing or unverified master as delivered.
