import json
from concurrent.futures import ThreadPoolExecutor
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path
SRC = Path(__file__).resolve().parents[1] / "src"
sys.path.insert(0, str(SRC))
from local_eir_http import create_runtime, make_server


def message(task_id="browser-task-1"):
    return {
        "schema_version": "agent-message/0.1",
        "task_id": task_id,
        "parent_task_id": None,
        "intent": "Route the human request to the selected existing SINGULAR door",
        "context_refs": ["SNG.intent-router/v1"],
        "constraints": {
            "payload": {"module_id": "s21", "file": "СИНГУЛЯР_21_ОБЩЕНИЕ.html"},
            "expected": {"module_id": "s21"},
            "offline": True,
            "local_only": True
        },
        "requested_output": "route proposal",
        "capability_id": "singulyar.intent.route.v1",
        "agent_id": "singulyar.intent-router",
        "permissions": ["route_intent"],
        "risk_class": "low",
        "consent_ref": None,
        "status": "ASSIGNED",
        "draft_artifacts": [],
        "critique_refs": [],
        "verdict": {"status": "PENDING"},
        "evidence_refs": [],
        "unknowns": [],
        "limitations": ["Routing proposal only; destination task is not executed"],
        "created_at": "2026-12-04T20:00:00Z",
        "updated_at": "2026-12-04T20:00:00Z",
        "trace_id": task_id
    }


class LocalEIRHTTPTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.runtime, self.adapter = create_runtime(Path(self.temp.name) / "effects.sqlite3")
        self.server = make_server(self.runtime, port=0,
                                  allowed_origins=["https://rtynbirf.github.io"])
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base = "http://127.0.0.1:" + str(self.server.server_address[1])

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.adapter.close()
        self.runtime.ledger.close()
        self.temp.cleanup()

    def request(self, path, body=None, origin=None):
        data = None if body is None else json.dumps(body, ensure_ascii=False).encode("utf-8")
        headers = {}
        if data is not None:
            headers["Content-Type"] = "application/json"
        if origin:
            headers["Origin"] = origin
        req = urllib.request.Request(self.base + path, data=data, headers=headers)
        return urllib.request.urlopen(req)

    def request_diagnostic(self, path, body=None, origin=None):
        try:
            return self.request(path, body, origin)
        except urllib.error.HTTPError as error:
            detail = error.read().decode("utf-8", errors="replace")
            raise AssertionError(f"HTTP {error.code}: {detail}") from error

    def test_health_is_live(self):
        with self.request("/health") as response:
            payload = json.loads(response.read())
        self.assertEqual(payload["status"], "READY")
        self.assertEqual(payload["capability_id"], "singulyar.intent.route.v1")
        self.assertEqual(payload["evidence_ledger"], "durable SQLite hash chain")

    def test_browser_message_reaches_eir_and_is_postcondition_checked(self):
        with self.request_diagnostic("/v1/agent-messages", message(), "https://rtynbirf.github.io") as response:
            payload = json.loads(response.read())
            self.assertEqual(response.status, 202)
            self.assertEqual(response.headers.get("Access-Control-Allow-Origin"), "https://rtynbirf.github.io")
        self.assertEqual(payload["transport_state"], "accepted_by_eir")
        self.assertEqual(payload["status"], "PARTIAL")
        self.assertEqual(payload["runtime_state"], "CONFIRMED")
        self.assertTrue(payload["evidence_ref"])
        self.assertEqual(self.adapter.effect_count(), 1)
        self.assertIn("Independent auditor verdict is pending", payload["unknowns"][0])

    def test_concurrent_duplicate_task_id_does_not_repeat_effect(self):
        def send_once(_):
            with self.request_diagnostic("/v1/agent-messages", message()) as response:
                return json.loads(response.read())
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(send_once, range(4)))
        self.assertEqual(len(results), 4)
        self.assertEqual(self.adapter.effect_count(), 1)
        self.assertTrue(all(x["runtime_state"] == "CONFIRMED" for x in results))

    def test_browser_cors_preflight_is_explicitly_allowed(self):
        req = urllib.request.Request(
            self.base + "/v1/agent-messages", method="OPTIONS",
            headers={"Origin": "https://rtynbirf.github.io",
                     "Access-Control-Request-Method": "POST",
                     "Access-Control-Request-Headers": "content-type"})
        with urllib.request.urlopen(req) as response:
            self.assertEqual(response.status, 204)
            self.assertEqual(response.headers.get("Access-Control-Allow-Origin"), "https://rtynbirf.github.io")
            self.assertIn("POST", response.headers.get("Access-Control-Allow-Methods", ""))

    def test_unknown_origin_is_refused(self):
        with self.assertRaises(urllib.error.HTTPError) as caught:
            self.request("/v1/agent-messages", message(), "https://untrusted.example")
        self.assertEqual(caught.exception.code, 403)

    def test_unknown_capability_is_not_exposed(self):
        bad = message()
        bad["capability_id"] = "other.capability"
        with self.assertRaises(urllib.error.HTTPError) as caught:
            self.request("/v1/agent-messages", bad)
        self.assertEqual(caught.exception.code, 403)


    def test_evidence_ledger_survives_service_restart(self):
        first_ledger_path = self.runtime.ledger.path
        db_path = Path(self.temp.name) / "effects.sqlite3"
        with self.request_diagnostic("/v1/agent-messages", message("restart-proof"),
                                     "https://rtynbirf.github.io") as response:
            payload = json.loads(response.read())
        self.assertEqual(payload["runtime_state"], "CONFIRMED")
        first_head = self.runtime.ledger.head
        first_count = len(self.runtime.ledger.events)
        self.server.shutdown()
        self.server.server_close()
        self.adapter.close()
        self.runtime.ledger.close()

        self.runtime, self.adapter = create_runtime(db_path)
        self.assertTrue(self.runtime.ledger.verify())
        self.assertEqual(len(self.runtime.ledger.events), first_count)
        self.assertEqual(self.runtime.ledger.head, first_head)
        event_types = [event["type"] for event in self.runtime.ledger.events]
        self.assertIn("AGENT_MESSAGE_ACCEPTED", event_types)
        self.assertIn("AGENT_MESSAGE_RESULT", event_types)
        self.assertEqual(self.adapter.effect_count(), 1)
        self.assertEqual(self.runtime.ledger.path, first_ledger_path)


if __name__ == "__main__":
    unittest.main()
