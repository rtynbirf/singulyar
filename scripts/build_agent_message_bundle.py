#!/usr/bin/env python3
"""Build a deterministic, checksummed Agent Message ↔ EIR integration bundle."""
from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import zipfile
from pathlib import Path


ACTION_PIN = "c669beaf1455669fa023e88038318251ddaeeee9"
UPLOAD_ARTIFACT_PIN = "cf430e030ddbb5b0abf93d22962f4752f3646cd9"
PREFIX = "agent-message-eir-bundle"

PINNED_RUNTIME_FILES = [
    ".github/actions/agent-message-validate/action.yml",
    ".github/actions/agent-message-validate/build-agent-message.cjs",
    ".github/actions/eir-agent-message-dispatch/action.yml",
    ".github/actions/eir-agent-message-dispatch/dispatch_eir.py",
    "js/agent-message.js",
    "БИБЛИОТЕКИ/рантайм-намерений/src/agent_message_bridge.py",
    "БИБЛИОТЕКИ/рантайм-намерений/src/github_issue_adapter.py",
    "БИБЛИОТЕКИ/рантайм-намерений/src/singulyar_runtime.py",
    "БИБЛИОТЕКИ/рантайм-намерений/src/sqlite_ledger.py",
    "БИБЛИОТЕКИ/рантайм-намерений/src/schema_validate.py",
]

SINGULAR_FILES = [
    ".github/actions/agent-message-validate/action.yml",
    ".github/actions/agent-message-validate/build-agent-message.cjs",
    ".github/actions/eir-agent-message-dispatch/action.yml",
    ".github/actions/eir-agent-message-dispatch/dispatch_eir.py",
    "js/agent-message.js",
    "docs/agent-message-0.1.schema.json",
    "docs/agent-message-0.1.md",
    "docs/ТЗ-agent-message-eir.md",
    "docs/roadmap-agent-message-eir.md",
    "ДОКУМЕНТЫ/ТРАНСПОРТ/ADR-001-agent-message-eir-bridge.md",
    "БИБЛИОТЕКИ/рантайм-намерений/README.md",
    "БИБЛИОТЕКИ/рантайм-намерений/schemas/intent.schema.json",
    "БИБЛИОТЕКИ/рантайм-намерений/src/agent_message_bridge.py",
    "БИБЛИОТЕКИ/рантайм-намерений/src/github_issue_adapter.py",
    "БИБЛИОТЕКИ/рантайм-намерений/src/singulyar_runtime.py",
    "БИБЛИОТЕКИ/рантайм-намерений/src/sqlite_ledger.py",
    "БИБЛИОТЕКИ/рантайм-намерений/src/schema_validate.py",
    "БИБЛИОТЕКИ/рантайм-намерений/tests/test_agent_message_bridge.py",
    "БИБЛИОТЕКИ/рантайм-намерений/tests/test_github_issue_adapter.py",
    "БИБЛИОТЕКИ/рантайм-намерений/tests/test_dispatch_eir.py",
    "БИБЛИОТЕКИ/рантайм-намерений/tests/test_eir_github_integration.py",
    "ИНСТРУМЕНТЫ/test_agent_message.mjs",
    "ИНСТРУМЕНТЫ/test_agent_message_action.mjs",
    "scripts/build_agent_message_bundle.py",
]


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def read_required(root: Path, paths: list[str]) -> dict[str, bytes]:
    result = {}
    missing = []
    for rel in paths:
        path = root / rel
        if not path.is_file():
            missing.append(rel)
        else:
            result[rel] = path.read_bytes()
    if missing:
        raise FileNotFoundError("Required bundle files missing: " + ", ".join(missing))
    return result


def verify_pinned_runtime_snapshot(root: Path) -> None:
    """Refuse a bundle whose runtime files differ from the exact caller action pin."""
    for rel in PINNED_RUNTIME_FILES:
        pinned = subprocess.run(
            ["git", "show", f"{ACTION_PIN}:{rel}"],
            cwd=root,
            check=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        ).stdout
        current = (root / rel).read_bytes()
        if current != pinned:
            raise ValueError(f"Bundle runtime file differs from pinned action source: {rel}")


def build_bundle(singulyar_root: Path, caller_root: Path, output: Path,
                 singulyar_commit: str, caller_commit: str) -> dict:
    verify_pinned_runtime_snapshot(singulyar_root)
    singular = read_required(singulyar_root, SINGULAR_FILES)
    caller_rel = ".github/workflows/triage-agent.yml"
    caller_path = caller_root / caller_rel
    if not caller_path.is_file():
        raise FileNotFoundError("Caller workflow missing: " + str(caller_path))
    caller_text = caller_path.read_text(encoding="utf-8")
    expected_receipt = f"rtynbirf/singulyar/.github/actions/agent-message-validate@{ACTION_PIN}"
    expected_eir = f"rtynbirf/singulyar/.github/actions/eir-agent-message-dispatch@{ACTION_PIN}"
    if caller_text.count(expected_receipt) != 1 or caller_text.count(expected_eir) != 1:
        raise ValueError("Caller workflow does not pin both Singulyar actions to the expected full SHA")
    if f"actions/upload-artifact@{UPLOAD_ARTIFACT_PIN}" not in caller_text:
        raise ValueError("Caller workflow does not pin upload-artifact to the expected full SHA")

    payloads = dict(singular)
    payloads["caller/" + caller_rel] = caller_path.read_bytes()
    readme = f"""# Agent Message ↔ EIR GitHub issue integration

Status: DRAFT / NOT LIVE END-TO-END

- Singulyar source commit: {singulyar_commit}
- Singulyar composite-action pin used by caller: {ACTION_PIN}
- Polymat-Hive caller commit: {caller_commit}
- Pull requests: https://github.com/rtynbirf/singulyar/pull/100 and https://github.com/rtynbirf/polymat-hive/pull/16

## Execution path

Existing Polymat-Hive triage result → Agent Message v0.1 receipt → EIR bridge → explicitly scoped GitHub Issues capability → GitHubIssueAdapter → remote readback → SQLite evidence ledger → JSONL/checkpoint artifact.

The EIR adapter verifies the issue labels and exactly one task marker comment by reading GitHub state back. A matching result fingerprint is idempotent across runs; a changed result under the same task ID fails closed. A transport timeout is recovered by readback. An unavailable readback remains UNKNOWN.

## Verification commands

- `node --test ИНСТРУМЕНТЫ/test_agent_message.mjs ИНСТРУМЕНТЫ/test_agent_message_action.mjs`
- `cd БИБЛИОТЕКИ/рантайм-намерений && python3 -m unittest discover -s tests -v`
- `cd БИБЛИОТЕКИ/рантайм-намерений && python3 scripts/check.py`

## Boundaries

- The caller PR is draft and has not been merged or run against a live test issue.
- EIR CONFIRMED verifies the GitHub side effect, not the truth of the model's triage. The Agent Message remains PARTIAL/PENDING until an independent auditor is connected.
- The SQLite ledger is run-scoped. JSONL and checkpoint are uploaded as a GitHub Actions artifact with 30-day retention; this is not yet a persistent cross-run Nemoy Svidetel ledger.
- Comment lookup is bounded to 2,000 comments. Exceeding the bound yields UNAVAILABLE and blocks blind retry.
- Browser Adapter OS and Python EIR registries remain separate.
"""
    payloads["README.md"] = readme.encode("utf-8")

    manifest = {
        "bundle_version": "0.1.0-draft",
        "status": "DRAFT_NOT_LIVE_E2E",
        "singulyar_source_commit": singulyar_commit,
        "singulyar_actions_pinned_commit": ACTION_PIN,
        "polymat_hive_caller_commit": caller_commit,
        "upload_artifact_pinned_commit": UPLOAD_ARTIFACT_PIN,
        "files": [
            {"path": name, "sha256": sha256(data)}
            for name, data in sorted(payloads.items())
        ],
        "limitations": [
            "No live test-issue execution has been performed.",
            "No independent auditor is connected; protocol result remains PARTIAL/PENDING.",
            "SQLite evidence ledger is run-scoped; artifact retention is 30 days.",
            "Comment marker search is bounded to 2,000 comments.",
            "Browser Adapter OS and Python EIR registries remain separate.",
        ],
    }
    payloads["manifest.json"] = (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    sums = "".join(f"{sha256(data)}  {name}\n" for name, data in sorted(payloads.items()))
    payloads["SHA256SUMS"] = sums.encode("utf-8")

    output.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for name, data in sorted(payloads.items()):
            info = zipfile.ZipInfo(f"{PREFIX}/{name}", date_time=(2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            archive.writestr(info, data)

    with zipfile.ZipFile(output, "r") as archive:
        if archive.testzip() is not None:
            raise RuntimeError("ZIP CRC verification failed")
        for line in archive.read(f"{PREFIX}/SHA256SUMS").decode("utf-8").splitlines():
            expected, rel = line.split("  ", 1)
            actual = sha256(archive.read(f"{PREFIX}/{rel}"))
            if actual != expected:
                raise RuntimeError("SHA256 verification failed for " + rel)

    return {
        "output": str(output),
        "sha256": sha256(output.read_bytes()),
        "files": len(payloads),
        "manifest": manifest,
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--singulyar-root", type=Path, default=Path("."))
    parser.add_argument("--caller-root", type=Path, required=True)
    parser.add_argument("--output", type=Path, default=Path("dist/agent-message-eir-integration.zip"))
    parser.add_argument("--singulyar-commit", required=True)
    parser.add_argument("--caller-commit", required=True)
    args = parser.parse_args()
    result = build_bundle(
        args.singulyar_root.resolve(),
        args.caller_root.resolve(),
        args.output.resolve(),
        args.singulyar_commit,
        args.caller_commit,
    )
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
