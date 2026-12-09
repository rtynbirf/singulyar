#!/usr/bin/env python3
"""Contract tests: healthy payload passes; stale, wrong-SHA and empty-relay payloads fail."""
import datetime, json, os, pathlib, subprocess, tempfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
VERIFIER = ROOT / "ИНСТРУМЕНТЫ" / "verify_dislocation.mjs"
SHA = "a" * 40
NOW = datetime.datetime.now(datetime.timezone.utc)

def payload(**overrides):
    data = {
        "схема": 1,
        "генерация": NOW.isoformat(),
        "источник_sha": SHA,
        "run_id": "48324146876",
        "релеи": [{"url": "wss://example.invalid", "жив": True, "мс": 12}],
    }
    data.update(overrides)
    return data

def run(data, expected=SHA, max_age="3600"):
    with tempfile.TemporaryDirectory() as d:
        path = pathlib.Path(d) / "probe.json"
        path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        return subprocess.run(
            ["node", str(VERIFIER), "--file", str(path),
             "--expected-sha", expected, "--max-age-seconds", max_age],
            text=True, capture_output=True, check=False,
        )

cases = [
    ("healthy payload", payload(), SHA, True),
    ("stale payload", payload(генерация=(NOW-datetime.timedelta(hours=2)).isoformat()), SHA, False),
    ("wrong producer SHA", payload(), "b"*40, False),
    ("empty relay inventory", payload(релеи=[]), SHA, False),
    ("missing run provenance", payload(run_id=None), SHA, False),
]
failed = []
for name, data, expected, should_pass in cases:
    result = run(data, expected)
    passed = result.returncode == 0
    ok = passed == should_pass
    print(("PASS " if ok else "FAIL ") + name)
    if not ok:
        print(result.stdout, result.stderr)
        failed.append(name)
if failed:
    raise SystemExit("contract test failures: " + ", ".join(failed))
print("DISLOCATION_CONTRACT_TESTS=5/5")
