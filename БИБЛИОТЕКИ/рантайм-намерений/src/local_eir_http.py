"""Loopback HTTP ingress for browser SNG -> the existing EIR Agent-Message bridge.

Run from this package directory:
  python -m local_eir_http --db .eir-local.sqlite3 --host 127.0.0.1 --port 8765

Only binds loopback by default. A route proposal is stored and postcondition-checked;
it is NOT execution of the selected SINGULAR door. Independent audit remains pending.
"""
from __future__ import annotations
import argparse
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import threading
from pathlib import Path
from typing import Iterable
from agent_message_bridge import dispatch, validate_message
from singulyar_runtime import Capability, Policy, Runtime, SQLiteEffectAdapter
from sqlite_ledger import SQLiteEvidenceLedger

MAX_BODY_BYTES = 65536
ROUTE_CAPABILITY = Capability(
    capability_id="singulyar.intent.route.v1",
    operation="route_intent",
    adapter_id="singulyar.route-proposal",
    risk_ceiling="low",
    offline=True,
    idempotent=True,
    local_only=True,
    priority=10,
)


def create_runtime(db_path: str | Path):
    adapter = SQLiteEffectAdapter(db_path, adapter_id=ROUTE_CAPABILITY.adapter_id)
    ledger_path = str(db_path) + ".evidence.sqlite3"
    ledger = SQLiteEvidenceLedger(ledger_path)
    runtime = Runtime(
        [ROUTE_CAPABILITY], [adapter], Policy({"route_intent"}), ledger=ledger,
        redaction_key=b"singulyar-local-route-proposal-v1",
    )
    return runtime, adapter


def make_server(runtime: Runtime, host="127.0.0.1", port=8765,
                allowed_origins: Iterable[str] = ()):
    allowed = frozenset(allowed_origins)
    dispatch_lock = threading.RLock()

    class Handler(BaseHTTPRequestHandler):
        server_version = "SINGULYAR-EIR-LOCAL/0.1"

        def _json(self, status, value):
            raw = json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Vary", "Origin")
            origin = self.headers.get("Origin")
            if origin and origin in allowed:
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
                self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.end_headers()
            self.wfile.write(raw)

        def do_OPTIONS(self):
            origin = self.headers.get("Origin", "")
            if origin not in allowed:
                self._json(403, {"status": "REFUSED", "reason": "origin is not allowed"})
                return
            self.send_response(204)
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Access-Control-Max-Age", "300")
            self.send_header("Vary", "Origin")
            self.send_header("Content-Length", "0")
            self.end_headers()

        def do_GET(self):
            if self.path != "/health":
                self._json(404, {"status": "NOT_FOUND"})
                return
            self._json(200, {"status": "READY", "service": "singulyar-eir-local",
                             "schema_version": "agent-message/0.1",
                             "capability_id": ROUTE_CAPABILITY.capability_id,
                             "effect": "route proposal only", "evidence_ledger": "durable SQLite hash chain"})

        def do_POST(self):
            if self.path != "/v1/agent-messages":
                self._json(404, {"status": "NOT_FOUND"})
                return
            origin = self.headers.get("Origin")
            if origin and origin not in allowed:
                self._json(403, {"status": "REFUSED", "reason": "origin is not allowed"})
                return
            try:
                size = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                self._json(400, {"status": "REJECTED", "reason": "invalid Content-Length"})
                return
            if size < 1 or size > MAX_BODY_BYTES:
                self._json(413, {"status": "REJECTED", "reason": "body size outside limit"})
                return
            try:
                message = json.loads(self.rfile.read(size).decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                self._json(400, {"status": "REJECTED", "reason": "body must be UTF-8 JSON"})
                return
            errors = validate_message(message)
            if errors:
                self._json(422, {"status": "REJECTED", "errors": errors})
                return
            if message.get("capability_id") != ROUTE_CAPABILITY.capability_id:
                self._json(403, {"status": "BLOCKED", "reason": "capability is not exposed by this local endpoint"})
                return
            try:
                with dispatch_lock:
                    result = dispatch(runtime, message)
            except Exception as exc:
                self._json(422, {"status": "REJECTED", "reason": type(exc).__name__, "detail": str(exc)[:512]})
                return
            self._json(202 if result.status == "PARTIAL" else 200, {
                "transport_state": "accepted_by_eir",
                "status": result.status,
                "runtime_state": result.runtime_state,
                "task_id": result.task_id,
                "capability_id": result.capability_id,
                "agent_id": result.agent_id,
                "evidence_ref": result.evidence_ref,
                "unknowns": result.unknowns,
                "limitations": result.limitations,
            })

        def log_message(self, fmt, *args):
            # Keep request bodies and user text out of console logs.
            return

    return ThreadingHTTPServer((host, int(port)), Handler)


def main():
    parser = argparse.ArgumentParser(description="Local SINGULYAR EIR route-proposal endpoint")
    parser.add_argument("--db", default=".eir-local.sqlite3")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--allow-origin", action="append", default=[
        "https://rtynbirf.github.io", "http://127.0.0.1:8000", "http://localhost:8000"
    ])
    args = parser.parse_args()
    runtime, adapter = create_runtime(args.db)
    server = make_server(runtime, args.host, args.port, args.allow_origin)
    print(f"SINGULYAR EIR local endpoint listening on http://{args.host}:{args.port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        adapter.close()
        runtime.ledger.close()


if __name__ == "__main__":
    main()
