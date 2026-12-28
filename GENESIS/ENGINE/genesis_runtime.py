#!/usr/bin/env python3
"""GENESIS production runtime: manifest -> DAG -> artifacts -> verified delivery.

Python 3.10+, standard library only. External media tools are adapters invoked
without a shell; the runtime owns dependency scheduling, provenance and gates.
"""
from __future__ import annotations

import argparse
import concurrent.futures as cf
import hashlib
import json
import os
import shutil
import subprocess
import sys
import time
import uuid
from dataclasses import dataclass
from pathlib import Path, PureWindowsPath
from typing import Any


class JobError(RuntimeError):
    pass


TERMINAL = {"SUCCEEDED", "FAILED", "BLOCKED"}


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def safe_path(root: Path, raw: str) -> Path:
    p = (root / raw).resolve()
    if p != root and root not in p.parents:
        raise JobError(f"path escapes workspace: {raw}")
    return p


def validate_relative_path(raw: str, owner: str) -> str:
    normalized_raw = raw.replace(chr(92), "/")
    posix = Path(normalized_raw)
    windows = PureWindowsPath(raw)
    if posix.is_absolute() or windows.is_absolute() or windows.drive:
        raise JobError(f"{owner}: paths must be workspace-relative: {raw}")
    if ".." in posix.parts or ".." in windows.parts:
        raise JobError(f"{owner}: parent traversal is not allowed: {raw}")
    normalized = posix.as_posix()
    if normalized in {"", "."}:
        raise JobError(f"{owner}: path must name a file: {raw}")
    return normalized


def validate_manifest(manifest: dict[str, Any]) -> None:
    if not isinstance(manifest, dict) or manifest.get("schema") != "genesis.job.v1":
        raise JobError("manifest schema must be genesis.job.v1")
    tasks = manifest.get("tasks")
    if not isinstance(tasks, list) or not tasks:
        raise JobError("manifest.tasks must be a non-empty array")
    workers = manifest.get("max_workers", os.cpu_count() or 2)
    if isinstance(workers, bool) or not isinstance(workers, int) or workers < 1:
        raise JobError("max_workers must be a positive integer")
    toolchain = manifest.get("toolchain", {})
    if not isinstance(toolchain, dict):
        raise JobError("toolchain must be an object")
    for name, spec in toolchain.items():
        if not isinstance(name, str) or not name or not isinstance(spec, dict):
            raise JobError("toolchain entries must be named objects")
        if not isinstance(spec.get("executable"), str) or not spec["executable"]:
            raise JobError(f"tool {name} requires a non-empty executable")
        if not isinstance(spec.get("args_prefix", []), list) or not isinstance(spec.get("env", {}), dict):
            raise JobError(f"tool {name} has invalid args_prefix or env")
    ids = []
    output_paths = set()
    reserved = {"run.jsonl", "run-state.json", "delivery-report.json"}
    for task in tasks:
        if not isinstance(task, dict):
            raise JobError("each task must be an object")
        tid = task.get("id")
        if not isinstance(tid, str) or not tid.strip():
            raise JobError("each task requires a non-empty string id")
        ids.append(tid)
        kind = task.get("kind")
        if kind not in {"write_text", "copy", "concat", "command"}:
            raise JobError(f"{tid}: unsupported task kind: {kind}")
        needs = task.get("needs", [])
        if not isinstance(needs, list) or any(not isinstance(x, str) for x in needs):
            raise JobError(f"{tid}: needs must be an array of task IDs")
        for field in ("inputs", "outputs"):
            values = task.get(field, {})
            if not isinstance(values, dict) or any(
                not isinstance(k, str) or not k or not isinstance(v, str) or not v
                for k, v in values.items()
            ):
                raise JobError(f"{tid}: {field} must map names to non-empty relative paths")
            for path in values.values():
                validate_relative_path(path, f"{tid}.{field}")
        for path in task.get("outputs", {}).values():
            normalized = validate_relative_path(path, f"{tid}.outputs")
            if normalized in reserved:
                raise JobError(f"{tid}: output path is reserved for runtime metadata: {path}")
            if normalized in output_paths:
                raise JobError(f"{tid}: duplicate output path: {path}")
            output_paths.add(normalized)
        fallbacks = task.get("fallback_tools", [])
        if not isinstance(fallbacks, list) or any(not isinstance(x, str) or not x for x in fallbacks):
            raise JobError(f"{tid}: fallback_tools must be an array of tool names")
        if kind == "command":
            tool = task.get("tool")
            if not isinstance(tool, str) or tool not in toolchain:
                raise JobError(f"{tid}: command tool is not registered: {tool}")
            unknown = [x for x in fallbacks if x not in toolchain]
            if unknown:
                raise JobError(f"{tid}: fallback tools are not registered: {unknown}")
            if not isinstance(task.get("args", []), list):
                raise JobError(f"{tid}: command args must be an array")
        elif fallbacks:
            raise JobError(f"{tid}: fallback_tools are only valid for command tasks")
        minimum = task.get("min_output_bytes", 1)
        if isinstance(minimum, bool) or not isinstance(minimum, int) or minimum < 0:
            raise JobError(f"{tid}: min_output_bytes must be a non-negative integer")
    if len(ids) != len(set(ids)):
        raise JobError("duplicate task id")
    deliverables = manifest.get("deliverables", [])
    if not isinstance(deliverables, list) or any(not isinstance(x, str) or not x for x in deliverables):
        raise JobError("deliverables must be an array of non-empty relative paths")
    for path in deliverables:
        validate_relative_path(path, "deliverables")
    # A generated input must be consumed only after its producer completes.
    # Otherwise parallel tasks can race on the same workspace path.
    producer_by_path = {
        validate_relative_path(path, f"{task['id']}.outputs"): task["id"]
        for task in tasks for path in task.get("outputs", {}).values()
    }
    dependencies = {task["id"]: set(task.get("needs", [])) for task in tasks}
    ancestors = {}
    for task in tasks:
        tid = task["id"]
        seen = set()
        pending = list(dependencies[tid])
        while pending:
            dep = pending.pop()
            if dep in seen:
                continue
            seen.add(dep)
            pending.extend(dependencies.get(dep, ()))
        ancestors[tid] = seen
        for path in task.get("inputs", {}).values():
            normalized = validate_relative_path(path, f"{tid}.inputs")
            producer = producer_by_path.get(normalized)
            if producer and producer != tid and producer not in seen:
                raise JobError(
                    f"{tid}: input {path} is produced by {producer}; "
                    "declare that producer in needs (directly or transitively)"
                )
        for path in task.get("outputs", {}).values():
            normalized = validate_relative_path(path, f"{tid}.outputs")
            if normalized in {
                validate_relative_path(p, f"{tid}.inputs")
                for p in task.get("inputs", {}).values()
            }:
                raise JobError(f"{tid}: output must not overwrite one of its own inputs: {path}")
    topo_waves(tasks)


def topo_waves(tasks: list[dict[str, Any]]) -> list[list[str]]:
    by_id = {t["id"]: t for t in tasks}
    if len(by_id) != len(tasks):
        raise JobError("duplicate task id")
    for t in tasks:
        for dep in t.get("needs", []):
            if dep not in by_id:
                raise JobError(f"{t['id']} depends on unknown task {dep}")
            if dep == t["id"]:
                raise JobError(f"{t['id']} depends on itself")
    remaining = set(by_id)
    done: set[str] = set()
    waves = []
    while remaining:
        wave = sorted(k for k in remaining if set(by_id[k].get("needs", [])) <= done)
        if not wave:
            raise JobError("dependency cycle detected")
        waves.append(wave)
        done.update(wave)
        remaining.difference_update(wave)
    return waves


@dataclass
class TaskResult:
    task_id: str
    status: str
    artifacts: dict[str, dict[str, Any]]
    attempts: int
    error: str | None = None


class Runtime:
    def __init__(self, manifest: dict[str, Any], manifest_path: Path):
        validate_manifest(manifest)
        self.manifest = manifest
        self.root = (manifest_path.parent / manifest.get("workspace", "workspace")).resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        self.job_id = manifest.get("job_id") or str(uuid.uuid4())
        self.tasks = manifest.get("tasks", [])
        self.waves = topo_waves(self.tasks)
        self.by_id = {t["id"]: t for t in self.tasks}
        self.tools = manifest.get("toolchain", {})
        self.max_workers = max(1, int(manifest.get("max_workers", os.cpu_count() or 2)))
        self.results: dict[str, TaskResult] = {}
        self.audit_path = self.root / "run.jsonl"
        self.state_path = self.root / "run-state.json"

    def record(self, event: str, data: dict[str, Any]) -> None:
        row = {"ts": time.time(), "job_id": self.job_id, "event": event, **data}
        with self.audit_path.open("a", encoding="utf-8") as f:
            f.write(json.dumps(row, ensure_ascii=False, sort_keys=True) + "\n")

    def save_state(self, status: str) -> None:
        state = {
            "schema": "genesis.run-state.v1",
            "job_id": self.job_id,
            "status": status,
            "tasks": {
                k: {"status": v.status, "attempts": v.attempts,
                    "artifacts": v.artifacts, "error": v.error}
                for k, v in sorted(self.results.items())
            },
        }
        tmp = self.state_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(self.state_path)

    def _render(self, value: str, inputs: dict[str, Path], outputs: dict[str, Path]) -> str:
        out = value.replace("${workspace}", str(self.root))
        for key, path in inputs.items():
            out = out.replace("${input:" + key + "}", str(path))
        for key, path in outputs.items():
            out = out.replace("${output:" + key + "}", str(path))
        return out

    def _execute_once(self, task: dict[str, Any], tool_override: str | None = None) -> dict[str, dict[str, Any]]:
        tid = task["id"]
        inputs = {k: safe_path(self.root, v) for k, v in task.get("inputs", {}).items()}
        outputs = {k: safe_path(self.root, v) for k, v in task.get("outputs", {}).items()}
        for name, path in inputs.items():
            if not path.is_file():
                raise JobError(f"input {name} missing: {path}")
        for path in outputs.values():
            path.parent.mkdir(parents=True, exist_ok=True)

        kind = task["kind"]
        if kind == "write_text":
            if len(outputs) != 1:
                raise JobError("write_text requires exactly one output")
            content = task.get("content", "")
            outputs[next(iter(outputs))].write_text(content, encoding="utf-8")
        elif kind == "copy":
            if len(inputs) != 1 or len(outputs) != 1:
                raise JobError("copy requires exactly one input and one output")
            shutil.copy2(next(iter(inputs.values())), next(iter(outputs.values())))
        elif kind == "concat":
            if not inputs or len(outputs) != 1:
                raise JobError("concat requires inputs and exactly one output")
            target = outputs[next(iter(outputs))]
            with target.open("wb") as dst:
                for name in sorted(inputs):
                    with inputs[name].open("rb") as src:
                        shutil.copyfileobj(src, dst)
        elif kind == "command":
            tool_name = tool_override or task.get("tool")
            if tool_name not in self.tools:
                raise JobError(f"tool not registered: {tool_name}")
            spec = self.tools[tool_name]
            executable = spec.get("executable")
            if not executable:
                raise JobError(f"tool {tool_name} has no executable")
            argv = [str(executable)]
            argv.extend(str(x) for x in spec.get("args_prefix", []))
            argv.extend(self._render(str(x), inputs, outputs) for x in task.get("args", []))
            env = os.environ.copy()
            env.update({str(k): str(v) for k, v in spec.get("env", {}).items()})
            timeout = float(task.get("timeout_sec", spec.get("timeout_sec", 900)))
            proc = subprocess.run(argv, cwd=self.root, env=env, shell=False,
                                  capture_output=True, text=True, timeout=timeout)
            # Keep credentials and private prompts out of the append-only audit log.
            # Adapters may echo argv values or environment-derived secrets to either stream.
            self.record("command", {"task": tid, "tool": tool_name,
                                    "returncode": proc.returncode,
                                    "stdout_bytes": len(proc.stdout.encode("utf-8")),
                                    "stderr_bytes": len(proc.stderr.encode("utf-8"))})
            if proc.returncode != 0:
                raise JobError(
                    f"{tool_name} exited {proc.returncode}; command output omitted from audit "
                    "to prevent credential disclosure"
                )
        else:
            raise JobError(f"unsupported task kind: {kind}")

        artifacts = {}
        for name, path in outputs.items():
            if not path.is_file():
                raise JobError(f"declared output {name} was not created: {path}")
            size = path.stat().st_size
            if size < int(task.get("min_output_bytes", 1)):
                raise JobError(f"output {name} too small: {size} bytes")
            artifacts[name] = {"path": str(path.relative_to(self.root)),
                               "size": size, "sha256": sha256_file(path)}
        return artifacts

    def execute_task(self, task: dict[str, Any]) -> TaskResult:
        tid = task["id"]
        fallbacks = list(task.get("fallback_tools", []))
        candidates = [None] + fallbacks
        errors = []
        for attempt, fallback in enumerate(candidates, start=1):
            try:
                artifacts = self._execute_once(task, fallback)
                self.record("task_succeeded", {"task": tid, "attempt": attempt,
                                               "fallback": fallback, "artifacts": artifacts})
                return TaskResult(tid, "SUCCEEDED", artifacts, attempt)
            except Exception as exc:
                errors.append(f"attempt {attempt} ({fallback or 'primary'}): {exc}")
                self.record("task_attempt_failed", {"task": tid, "attempt": attempt,
                                                    "fallback": fallback, "error": str(exc)})
        return TaskResult(tid, "FAILED", {}, len(candidates), "\n".join(errors))

    def run(self) -> dict[str, Any]:
        intent = str(self.manifest.get("intent", ""))
        intent_sha256 = hashlib.sha256(intent.encode("utf-8")).hexdigest()
        self.record("job_started", {"intent_sha256": intent_sha256,
                                    "intent_chars": len(intent),
                                    "task_count": len(self.tasks)})
        self.save_state("RUNNING")
        with cf.ThreadPoolExecutor(max_workers=self.max_workers) as pool:
            for wave in self.waves:
                runnable = []
                for tid in wave:
                    task = self.by_id[tid]
                    failed = [d for d in task.get("needs", [])
                              if self.results[d].status != "SUCCEEDED"]
                    if failed:
                        self.results[tid] = TaskResult(tid, "BLOCKED", {}, 0,
                                                       "blocked by: " + ", ".join(failed))
                        self.record("task_blocked", {"task": tid, "dependencies": failed})
                    else:
                        runnable.append(task)
                futures = {pool.submit(self.execute_task, t): t["id"] for t in runnable}
                for future in cf.as_completed(futures):
                    self.results[futures[future]] = future.result()
                self.save_state("RUNNING")
        failed = [k for k, v in self.results.items() if v.status != "SUCCEEDED"]
        deliverables = self.manifest.get("deliverables", [])
        delivery = []
        for item in deliverables:
            path = safe_path(self.root, item)
            delivery.append({"path": item, "exists": path.is_file(),
                             "sha256": sha256_file(path) if path.is_file() else None,
                             "size": path.stat().st_size if path.is_file() else 0})
            if not path.is_file():
                failed.append("deliverable:" + item)
        status = "FAILED" if failed else "SUCCEEDED"
        report = {"schema": "genesis.delivery.v1", "job_id": self.job_id,
                  "status": status, "intent_sha256": intent_sha256,
                  "tasks": {k: {"status": v.status, "attempts": v.attempts,
                                "artifacts": v.artifacts, "error": v.error}
                            for k, v in sorted(self.results.items())},
                  "deliverables": delivery}
        report_path = self.root / "delivery-report.json"
        report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        self.save_state(status)
        self.record("job_finished", {"status": status, "failed": failed,
                                     "report": str(report_path)})
        return report


def main() -> int:
    parser = argparse.ArgumentParser(description="GENESIS production runtime")
    parser.add_argument("manifest", type=Path)
    args = parser.parse_args()
    try:
        manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
        validate_manifest(manifest)
        report = Runtime(manifest, args.manifest.resolve()).run()
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return 0 if report["status"] == "SUCCEEDED" else 2
    except Exception as exc:
        print(f"GENESIS ERROR: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
