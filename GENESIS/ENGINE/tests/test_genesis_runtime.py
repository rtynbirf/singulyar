import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from genesis_runtime import JobError, Runtime, topo_waves, validate_manifest


class RuntimeTests(unittest.TestCase):
    def test_parallel_waves_and_dependencies(self):
        tasks = [
            {"id": "a", "kind": "write_text", "outputs": {"x": "a.txt"}, "content": "A"},
            {"id": "b", "kind": "write_text", "outputs": {"x": "b.txt"}, "content": "B"},
            {"id": "c", "kind": "concat", "needs": ["a", "b"],
             "inputs": {"a": "a.txt", "b": "b.txt"}, "outputs": {"movie": "out.txt"}},
        ]
        self.assertEqual(topo_waves(tasks), [["a", "b"], ["c"]])

    def test_generated_inputs_require_dependency_order(self):
        producer = {
            "id": "producer", "kind": "write_text",
            "outputs": {"file": "shared/result.txt"}, "content": "ready"
        }
        consumer = {
            "id": "consumer", "kind": "copy",
            "inputs": {"source": "shared/result.txt"},
            "outputs": {"copy": "delivery/result.txt"}
        }
        with self.assertRaisesRegex(JobError, "declare that producer in needs"):
            validate_manifest({"schema": "genesis.job.v1", "tasks": [producer, consumer]})
        consumer["needs"] = ["producer"]
        self.assertEqual(validate_manifest({"schema": "genesis.job.v1", "tasks": [producer, consumer]}), None)

    def test_task_cannot_overwrite_its_own_input(self):
        task = {
            "id": "rewrite", "kind": "copy",
            "inputs": {"source": "same.txt"},
            "outputs": {"target": "same.txt"}
        }
        with self.assertRaisesRegex(JobError, "must not overwrite one of its own inputs"):
            validate_manifest({"schema": "genesis.job.v1", "tasks": [task]})

    def test_cycle_rejected(self):
        with self.assertRaises(JobError):
            topo_waves([{"id": "a", "needs": ["b"]}, {"id": "b", "needs": ["a"]}])

    def test_path_traversal_rejected(self):
        with tempfile.TemporaryDirectory() as d:
            manifest = {
                "schema": "genesis.job.v1",
                "workspace": "work",
                "tasks": [
                    {"id": "valid", "kind": "write_text", "outputs": {"x": "ok.txt"}, "content": "ok"}
                ]
            }
            runtime = Runtime(manifest, Path(d) / "job.json")
            with self.assertRaises(JobError):
                runtime._execute_once({"id": "x", "kind": "write_text",
                                       "outputs": {"x": "../escape"}, "content": "bad"})

    def test_manifest_rejects_empty_graph_unknown_tools_and_duplicate_outputs(self):
        base = {"schema": "genesis.job.v1", "tasks": [
            {"id": "a", "kind": "write_text", "outputs": {"x": "same.txt"}, "content": "A"},
            {"id": "b", "kind": "write_text", "outputs": {"x": "same.txt"}, "content": "B"}
        ]}
        with self.assertRaisesRegex(JobError, "duplicate output path"):
            validate_manifest(base)
        with self.assertRaisesRegex(JobError, "non-empty array"):
            validate_manifest({"schema": "genesis.job.v1", "tasks": []})
        with self.assertRaisesRegex(JobError, "not registered"):
            validate_manifest({"schema": "genesis.job.v1", "toolchain": {},
                "tasks": [{"id": "cmd", "kind": "command", "tool": "missing"}]})

    def test_private_intent_is_hashed_not_copied_to_reports(self):
        with tempfile.TemporaryDirectory() as d:
            sentinel = "private-intent-sentinel-456"
            manifest = {
                "schema": "genesis.job.v1",
                "workspace": "work",
                "intent": sentinel,
                "tasks": [{
                    "id": "write",
                    "kind": "write_text",
                    "outputs": {"file": "result.txt"},
                    "content": "ok"
                }],
                "deliverables": ["result.txt"]
            }
            runtime = Runtime(manifest, Path(d) / "job.json")
            report = runtime.run()
            audit = runtime.audit_path.read_text(encoding="utf-8")
            report_text = (runtime.root / "delivery-report.json").read_text(encoding="utf-8")
            self.assertNotIn(sentinel, audit)
            self.assertNotIn(sentinel, report_text)
            self.assertEqual(len(report["intent_sha256"]), 64)

    def test_command_audit_does_not_store_arguments_or_output(self):
        with tempfile.TemporaryDirectory() as d:
            manifest = {
                "schema": "genesis.job.v1",
                "workspace": "work",
                "toolchain": {"python": {"executable": sys.executable}},
                "tasks": [{
                    "id": "secret-output",
                    "kind": "command",
                    "tool": "python",
                    "args": ["-c", "print('private-sentinel-123')"],
                    "outputs": {}
                }]
            }
            runtime = Runtime(manifest, Path(d) / "job.json")
            result = runtime.execute_task(manifest["tasks"][0])
            self.assertEqual(result.status, "SUCCEEDED")
            audit = runtime.audit_path.read_text(encoding="utf-8")
            self.assertNotIn("private-sentinel-123", audit)
            self.assertNotIn(sys.executable, audit)
            self.assertIn('"stdout_bytes"', audit)

    def test_manifest_rejects_runtime_metadata_overwrite_and_path_aliases(self):
        for path in ("run.jsonl", "folder/../run.jsonl", ".\\run.jsonl"):
            with self.subTest(path=path):
                with self.assertRaises(JobError):
                    validate_manifest({"schema": "genesis.job.v1", "tasks": [
                        {"id": "overwrite", "kind": "write_text",
                         "outputs": {"log": path}, "content": "not a log"}
                    ]})

    def test_full_job_and_hash_manifest(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "job.json"
            manifest = {
                "schema": "genesis.job.v1", "job_id": "test-1", "workspace": "work",
                "intent": "produce deterministic test artifact", "max_workers": 2,
                "tasks": [
                    {"id": "script", "kind": "write_text", "outputs": {"file": "script.txt"},
                     "content": "story\\n"},
                    {"id": "render", "kind": "copy", "needs": ["script"],
                     "inputs": {"source": "script.txt"}, "outputs": {"video": "render.mp4"}}
                ],
                "deliverables": ["render.mp4"]
            }
            p.write_text(json.dumps(manifest), encoding="utf-8")
            report = Runtime(manifest, p).run()
            self.assertEqual(report["status"], "SUCCEEDED")
            self.assertEqual(report["tasks"]["render"]["status"], "SUCCEEDED")
            self.assertEqual(len(report["deliverables"][0]["sha256"]), 64)


if __name__ == "__main__":
    unittest.main()
