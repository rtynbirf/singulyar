import json, tempfile, unittest, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))
from genesis_engine import execute, load_manifest, PipelineError

class EngineTests(unittest.TestCase):
    def manifest(self, root, tasks):
        p = root / "pipeline.json"
        p.write_text(json.dumps({"name":"test","tasks":tasks}), encoding="utf-8")
        return p
    def test_dependency_order_and_artifact_hash(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d)
            tasks=[
              {"id":"source","command":[sys.executable,"-c","from pathlib import Path; Path('a.txt').write_text('hello')"],"outputs":{"source":"a.txt"}},
              {"id":"consume","depends_on":["source"],"command":[sys.executable,"-c","from pathlib import Path; Path('b.txt').write_text(Path('a.txt').read_text()+' world')"],"outputs":{"movie":"b.txt"}}
            ]
            report=execute(self.manifest(root,tasks),root/"work")
            self.assertEqual(report["status"],"SUCCEEDED")
            self.assertEqual((root/"work/b.txt").read_text(),"hello world")
            self.assertEqual(len(report["tasks"][1]["outputs"]["movie"]["sha256"]),64)
    def test_failure_blocks_dependants(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d)
            tasks=[
              {"id":"bad","command":[sys.executable,"-c","raise SystemExit(7)"]},
              {"id":"downstream","depends_on":["bad"],"command":[sys.executable,"-c","pass"]}
            ]
            report=execute(self.manifest(root,tasks),root/"work")
            self.assertEqual(report["status"],"FAILED")
            self.assertEqual(report["tasks"][1]["status"],"BLOCKED")
    def test_cycle_rejected(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d)
            p=self.manifest(root,[{"id":"a","depends_on":["b"],"command":["true"]},{"id":"b","depends_on":["a"],"command":["true"]}])
            with self.assertRaises(PipelineError): load_manifest(p)

if __name__ == "__main__": unittest.main()
