#!/usr/bin/env python3
"""GENESIS: manifest-driven, dependency-aware artifact pipeline (stdlib only)."""
from __future__ import annotations
import argparse, concurrent.futures, hashlib, json, os, shlex, subprocess, sys, time
from pathlib import Path
from typing import Any

TERMINAL = {"SUCCEEDED", "FAILED", "BLOCKED"}

class PipelineError(RuntimeError): pass

def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()

def load_manifest(path: Path) -> dict[str, Any]:
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data.get("tasks"), list) or not data["tasks"]:
        raise PipelineError("manifest.tasks must be a non-empty array")
    ids = [t.get("id") for t in data["tasks"]]
    if any(not isinstance(x, str) or not x for x in ids) or len(ids) != len(set(ids)):
        raise PipelineError("task IDs must be unique non-empty strings")
    known = set(ids)
    for task in data["tasks"]:
        deps = task.get("depends_on", [])
        if not isinstance(deps, list) or any(d not in known for d in deps):
            raise PipelineError(f"{task['id']}: unknown or invalid depends_on")
        if task["id"] in deps:
            raise PipelineError(f"{task['id']}: task cannot depend on itself")
        if not isinstance(task.get("command"), list) or not task["command"]:
            raise PipelineError(f"{task['id']}: command must be a non-empty argv array")
        if not isinstance(task.get("outputs", {}), dict):
            raise PipelineError(f"{task['id']}: outputs must be an object")
    # Detect cycles before any process is launched.
    remaining = {t["id"]: set(t.get("depends_on", [])) for t in data["tasks"]}
    done = set()
    while remaining:
        ready = {k for k, v in remaining.items() if v <= done}
        if not ready:
            raise PipelineError("dependency cycle detected")
        done |= ready
        for k in ready: remaining.pop(k)
    return data

def _expand(value: str, root: Path, task: dict, artifacts: dict[str, dict]) -> str:
    out = value.replace("{workdir}", str(root))
    for name, spec in artifacts.items():
        out = out.replace("{artifact:" + name + "}", str(spec["path"]))
    for name, rel in task.get("outputs", {}).items():
        out = out.replace("{output:" + name + "}", str((root / rel).resolve()))
    return out

def run_task(task: dict, root: Path, artifacts: dict[str, dict]) -> dict:
    task_id = task["id"]
    recovery = task.get("recovery_commands", [])
    retry_safe = task.get("retry_safe") is True
    idempotency_key = task.get("idempotency_key")
    # Retry only with an explicit safety declaration and a stable key.
    # The external worker must enforce this key; GENESIS cannot infer that.
    retry_authorized = retry_safe and isinstance(idempotency_key, str) and bool(idempotency_key.strip())
    attempts = [task["command"]]
    if recovery and retry_authorized:
        attempts.extend(recovery)
    last_error = None
    for attempt_no, argv in enumerate(attempts, 1):
        try:
            expanded = [_expand(str(x), root, task, artifacts) for x in argv]
            env = os.environ.copy()
            env.update({str(k): str(v) for k, v in task.get("env", {}).items()})
            if retry_authorized:
                env["GENESIS_IDEMPOTENCY_KEY"] = idempotency_key
            timeout = float(task.get("timeout_seconds", 1800))
            result = subprocess.run(expanded, cwd=root, env=env, text=True,
                                    capture_output=True, timeout=timeout, check=False)
            if result.returncode:
                raise PipelineError(f"exit={result.returncode}; stderr={result.stderr[-3000:]}")
            produced = {}
            for name, rel in task.get("outputs", {}).items():
                p = (root / rel).resolve()
                if root.resolve() not in p.parents and p != root.resolve():
                    raise PipelineError(f"output escapes workdir: {rel}")
                if not p.is_file():
                    raise PipelineError(f"declared output missing: {rel}")
                produced[name] = {"path": str(p), "sha256": sha256(p), "bytes": p.stat().st_size}
            return {"id": task_id, "status": "SUCCEEDED", "attempt": attempt_no,
                    "outputs": produced, "stdout": result.stdout[-3000:]}
        except subprocess.TimeoutExpired as exc:
            return {"id": task_id, "status": "UNKNOWN", "attempt": attempt_no,
                    "error": f"timeout; external effect may have occurred: {exc}"}
        except Exception as exc:
            last_error = str(exc)
            if not retry_authorized or attempt_no == len(attempts):
                break
    return {"id": task_id, "status": "FAILED" if retry_authorized else "UNKNOWN",
            "attempt": min(len(attempts), attempt_no), "error": last_error,
            "reason": "all authorized attempts failed" if retry_authorized
                      else "outcome is not safely repeatable; external effect may have occurred"}

def execute(manifest_path: Path, workdir: Path, max_workers: int = 4) -> dict:
    manifest = load_manifest(manifest_path)
    root = workdir.resolve()
    root.mkdir(parents=True, exist_ok=True)
    tasks = {t["id"]: t for t in manifest["tasks"]}
    pending = set(tasks)
    states: dict[str, dict] = {}
    artifacts: dict[str, dict] = {}
    started = time.time()
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, max_workers)) as pool:
        while pending:
            blocked = {i for i in pending if any(states.get(d, {}).get("status") in {"FAILED", "UNKNOWN", "BLOCKED"} for d in tasks[i].get("depends_on", []))}
            for i in blocked:
                states[i] = {"id": i, "status": "BLOCKED", "error": "dependency failed"}
            pending -= blocked
            ready = [i for i in pending if all(states.get(d, {}).get("status") == "SUCCEEDED" for d in tasks[i].get("depends_on", []))]
            if not ready:
                if pending: raise PipelineError("scheduler deadlock")
                break
            futures = {pool.submit(run_task, tasks[i], root, artifacts.copy()): i for i in ready}
            for future, task_id in futures.items():
                state = future.result()
                states[task_id] = state
                if state["status"] == "SUCCEEDED":
                    artifacts.update(state["outputs"])
                pending.remove(task_id)
    report = {"pipeline": manifest.get("name", manifest_path.stem),
              "status": ("SUCCEEDED" if all(s["status"] == "SUCCEEDED" for s in states.values()) else "UNKNOWN" if any(s["status"] == "UNKNOWN" for s in states.values()) else "FAILED"),
              "started_unix": started, "duration_seconds": round(time.time()-started, 3),
              "tasks": [states[t["id"]] for t in manifest["tasks"]]}
    report_path = root / "genesis-run-report.json"
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2)+"\n", encoding="utf-8")
    return report

def main() -> int:
    p = argparse.ArgumentParser(description="Run a GENESIS intent-to-artifact DAG.")
    p.add_argument("manifest", type=Path)
    p.add_argument("--workdir", type=Path, default=Path("genesis-work"))
    p.add_argument("--workers", type=int, default=4)
    args = p.parse_args()
    try:
        report = execute(args.manifest.resolve(), args.workdir, args.workers)
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return 0 if report["status"] == "SUCCEEDED" else 1
    except Exception as exc:
        print(f"GENESIS ERROR: {exc}", file=sys.stderr)
        return 2

if __name__ == "__main__":
    raise SystemExit(main())
