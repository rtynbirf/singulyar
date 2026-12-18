import importlib.util
import os
import tempfile
import unittest
from pathlib import Path

MODULE_PATH = Path(__file__).resolve().parents[1] / "genesis_pack.py"
SPEC = importlib.util.spec_from_file_location("genesis_pack", MODULE_PATH)
genesis_pack = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(genesis_pack)


class ManifestPathSafetyTests(unittest.TestCase):
    def entry(self, path="canonical/script.md", digest="a" * 64, size=10):
        return {"path": path, "sha256": digest, "bytes": size, "role": "canonical"}

    def test_accepts_portable_relative_path(self):
        result = genesis_pack.validate_manifest_entries([self.entry()])
        self.assertIn("canonical/script.md", result)

    def test_rejects_traversal_and_absolute_paths(self):
        for path in ("../secret", "canonical/../../secret", "/etc/passwd", "C:/secret", "canonical\\\\script.md"):
            with self.subTest(path=path), self.assertRaises(ValueError):
                genesis_pack.validate_manifest_entries([self.entry(path=path)])

    def test_rejects_duplicate_paths(self):
        with self.assertRaisesRegex(ValueError, "повтор пути"):
            genesis_pack.validate_manifest_entries([self.entry(), self.entry()])

    def test_rejects_bad_hash_and_size(self):
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            genesis_pack.validate_manifest_entries([self.entry(digest="not-a-hash")])
        with self.assertRaisesRegex(ValueError, "размер"):
            genesis_pack.validate_manifest_entries([self.entry(size=-1)])

    def test_rejects_symlink_file(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp) / "package"
            root.mkdir()
            outside = Path(temp) / "outside.txt"
            outside.write_text("must not be packaged", encoding="utf-8")
            link = root / "linked.txt"
            try:
                link.symlink_to(outside)
            except (OSError, NotImplementedError):
                self.skipTest("symlinks unavailable on this platform")
            with self.assertRaisesRegex(ValueError, "символьная ссылка"):
                genesis_pack.walk_files(str(root))

    def test_rejects_symlink_directory(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp) / "package"
            root.mkdir()
            outside = Path(temp) / "outside"
            outside.mkdir()
            (outside / "secret.txt").write_text("secret", encoding="utf-8")
            link = root / "linked"
            try:
                link.symlink_to(outside, target_is_directory=True)
            except (OSError, NotImplementedError):
                self.skipTest("symlinks unavailable on this platform")
            with self.assertRaisesRegex(ValueError, "символьная ссылка"):
                genesis_pack.walk_files(str(root))


if __name__ == "__main__":
    unittest.main()
