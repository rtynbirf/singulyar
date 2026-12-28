import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from genesis_runtime import JobError, Runtime, topo_waves


class RuntimeTests(unittest.TestCase):
    def test_parallel_waves_and_dependencies(self):
        tasks = [
            {"id": "a", "kind": "write_text", "outputs": {"x": "a.txt"}, "content": "A"},
            {"id": "b", "kind": "write_text", "outputs": {"x": "b.txt"}, "content": "B"},
            {"id": "c", "kind": "concat", "needs": ["a", "b"],
             "inputs": {"a": "a.txt", "b": "b.txt"}, "outputs": {"movie": "out.txt"}},
        ]
        self.assertEqual(topo_waves(tasks), [["a", "b"], ["c"]])

    def test_cycle_rejected(self):
        with self.assertRaises(JobError):
            topo_waves([{"id": "a", "needs": ["b"]}, {"id": "b", "needs": ["a"]}])

    def test_path_traversal_rejected(self):
        with tempfile.TemporaryDirectory() as d:
            manifest = {"schema": "genesis.job.v1", "workspace": "work", "tasks": []}
            runtime = Runtime(manifest, Path(d) / "job.json")
            with self.assertRaises(JobError):
                runtime._execute_once({"id": "x", "kind": "write_text",
                                       "outputs": {"x": "../escape"}, "content": "bad"})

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
