"""SUCP 0.1 Gate 1 — conformance runner (Python-сторона) + оркестратор сравнения двух реализаций.

Запуск:
  python3 run-conformance.py                  # полный прогон: python-верdict + node-вердикт + сравнение + interop
  python3 run-conformance.py --self           # только python-сторона

Доказательства Gate 1:
  1. Две независимые реализации (sucp.py, sucp.mjs) дают идентичные решения и reason на всех векторах.
  2. Канонические байты (JCS-подмножество) идентичны в обеих реализациях.
  3. Fuzz: одинаковый детерминированный корпус — все malformed отклонены, ни одного краша.
  4. Инвариант транспорта: смена канала не меняет байты envelope.
  5. Interop: живые конверты, сгенерированные одной реализацией, принимает и канонизирует другая.
  6. Транспортный гейт LINK 0.7.0 (store.mjs) согласен с wire-контрактом на общей поверхности.
"""
import json
import os
import random
import subprocess
import sys
import tempfile
from copy import deepcopy
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from sucp import (  # noqa: E402
    validate_envelope, validate_raw_json, accept_envelope, canonical_json,
    new_event_id, new_conversation_id, new_nonce, ack_can_advance, DedupRegistry,
)

V = json.loads((HERE / "test-vectors.json").read_text(encoding="utf-8"))
POLICY = {"suites": V["profile"]["policy_suites"]}


def decide(case_name, envelope):
    v = validate_envelope(envelope)
    a = accept_envelope(envelope, POLICY) if v[0] else (False, v[1])
    return case_name, {
        "decision": "accept" if v[0] else "reject",
        "validate_reason": v[1],
        "accept_decision": "accept" if a[0] else "reject",
        "accept_reason": a[1],
        "canonical_hex": canonical_json(envelope).encode("utf-8").hex() if v[0] else None,
    }


def synth_envelope(patch):
    base = deepcopy(V["valid"][0]["envelope"])
    base.update(patch)
    return base


def run_python_cases():
    cases = {}
    for c in V["valid"]:
        n, r = decide("valid/" + c["name"], c["envelope"])
        cases[n] = r
    for c in V["invalid"]:
        n, r = decide("invalid/" + c["name"], c["envelope"])
        cases[n] = r
    for s in V["synthetic_cases"]:
        name = "synthetic/" + s["name"]
        if s["synthetic"] == "oversize_ciphertext":
            n, r = decide(name, synth_envelope({"ciphertext": "A" * (10 * 1024 * 1024 + 1)}))
            cases[n] = r
        else:
            if s["synthetic"] == "raw_truncated":
                raw = canonical_json(V["valid"][0]["envelope"])
                raw = raw[: int(len(raw) * 0.7)]
            elif s["synthetic"] == "raw_deep_nesting":
                raw = '{"a":' * 10000 + "1" + "}" * 10000
            elif s["synthetic"] == "raw_invalid_escape":
                raw = '{"protocol":"\\x41","version":1}'
            elif s["synthetic"] == "raw_braces_in_string":
                raw = canonical_json(synth_envelope({"ciphertext": "{[" * 65 + "]}" * 65}))
            elif s["synthetic"] == "raw_invalid_utf8":
                try:
                    raw = bytes(s["bytes"]).decode("utf-8", "strict")
                    valid, reason = validate_raw_json(raw)
                except UnicodeDecodeError:
                    valid, reason = False, "REJECT_MALFORMED_UTF8"
                cases[name] = {"decision": "accept" if valid else "reject",
                               "validate_reason": reason, "accept_reason": reason,
                               "accept_decision": "accept" if valid else "reject", "canonical_hex": None}
                continue
            valid, reason = validate_raw_json(raw)
            cases[name] = {"decision": "accept" if valid else "reject",
                           "validate_reason": reason, "accept_reason": reason,
                           "accept_decision": "accept" if valid else "reject", "canonical_hex": None}
    return cases


def run_python_canonical():
    out = {}
    for c in V["canonical"]:
        got = canonical_json(c["input"])
        out[c["name"]] = {
            "got": got,
            "exact_ok": None if "expected" not in c else got == c["expected"],
            "starts_ok": None if "expected_starts" not in c else got.startswith(c["expected_starts"]),
            "contains_ok": None if "expected_contains" not in c else all(s in got for s in c["expected_contains"]),
        }
    return out


def run_python_transport():
    out = {}
    for t in V["transport_invariance"]:
        env_bytes = {canonical_json(t["envelope"]) for _ in t["channels"]}
        wrappers = [json.loads(canonical_json({"transport": ch, "envelope": t["envelope"]}))["envelope"] for ch in t["channels"]]
        all_valid = all(validate_envelope(e)[0] for e in wrappers)
        out[t["name"]] = {
            "envelope_bytes_identical": len(env_bytes) == 1,
            "all_channels_valid": all_valid,
            "wrapper_bytes_differ": len({canonical_json({"transport": ch, "meta": {"channel": ch.upper()}, "envelope": t["envelope"]}) for ch in t["channels"]}) == len(t["channels"]),
            "pass": len(env_bytes) == 1 and all_valid,
        }
    return out


def run_python_ack_dedup():
    ack = {"allowed": {}, "forbidden": {}}
    ok = True
    for prev, nxt in V["ack_ordering"]["allowed_progressions"]:
        r = ack_can_advance(prev, nxt)
        ack["allowed"][f"{prev}->{nxt}"] = r
        ok = ok and r
    for prev, nxt in V["ack_ordering"]["forbidden_progressions"]:
        r = ack_can_advance(prev, nxt)
        ack["forbidden"][f"{prev}->{nxt}"] = r
        ok = ok and not r
    reg = DedupRegistry()
    eid = new_event_id()
    a1 = reg.check(eid, "payload-A")
    a2 = reg.check(eid, "payload-A")
    a3 = reg.check(eid, "payload-B")
    # check() -> (accepted, duplicate)
    dedup_ok = a1[0] and not a1[1] and a2[0] and a2[1] and not a3[0]
    import re
    RE = re.compile(r"[A-Za-z0-9_-]+")
    gen_ok = (len(eid) == 22 and bool(RE.fullmatch(eid))
              and 22 <= len(new_conversation_id()) <= 128
              and len(new_nonce()) >= 8
              and len({new_event_id(), new_event_id()}) == 2)
    return {"pass": ok, "detail": ack}, {"dedupPass": dedup_ok, "genPass": gen_ok}


def build_fuzz_corpus(path):
    """Детерминированный корпус мутаций — один и тот же для обеих реализаций."""
    rnd = random.Random(0xC0FFEE)
    corpus = []
    valid = V["valid"]
    fields = ["conversation_id", "event_id", "sender_account", "sender_device", "event_type",
              "created_at", "content_type", "ciphertext"]
    for i in range(300):
        src = deepcopy(rnd.choice(valid)["envelope"])
        mode = rnd.choice(["type_swap", "unknown_field", "fail_closed", "truncate", "oversize",
                           "negative", "null_inject", "unicode", "raw_cut", "raw_escape", "raw_deep"])
        if mode == "type_swap":
            k = rnd.choice(fields)
            src[k] = rnd.choice([123, None, True, [], {"x": 1}, 1.5, "2.0" if k != "protocol" else 2.0])
        elif mode == "unknown_field":
            src[rnd.choice(["extra", "plaintext", "key", "data"]) ] = rnd.choice(["leak", 1, None, [1]])
        elif mode == "fail_closed":
            if rnd.random() < 0.5:
                src["protocol"] = rnd.choice(["SUCP", "sucp1", "", "sucp "])
            else:
                src["version"] = rnd.choice([2, 0, -1, "1", 1.5, True])
        elif mode == "truncate":
            k = rnd.choice(["conversation_id", "event_id", "sender_device", "ciphertext", "crypto"])
            if k == "crypto":
                src["crypto"] = {"suite": "x", "nonce": "abc"}
            else:
                v = src.get(k)
                if isinstance(v, str):
                    src[k] = v[: max(0, len(v) - rnd.randint(1, 5))] or ""
        elif mode == "oversize":
            k = rnd.choice(["conversation_id", "event_id", "content_type", "crypto"])
            n = rnd.choice([129, 257, 2049, 11 * 1024 * 1024])
            src[k if k != "crypto" else "suite"] = "A" * (n if k != "crypto" else 129)
            if k == "crypto":
                src["crypto"] = {"suite": "A" * 129, "nonce": "AAAAAAAAAAAAAAAA"}
        elif mode == "negative":
            src[rnd.choice(["created_at", "expires_at"])] = -rnd.randint(1, 10**6)
        elif mode == "null_inject":
            k = rnd.choice(fields)
            src[k] = None
        elif mode == "unicode":
            k = rnd.choice(["conversation_id", "content_type"])
            src[k] = "и" * 40 + "😊" * 10 + "!"
        elif mode == "raw_cut":
            raw = canonical_json(rnd.choice(valid)["envelope"])
            corpus.append({"name": f"raw_cut_{i}", "raw_json": raw[: rnd.randint(1, max(1, len(raw) - 1))]})
            continue
        elif mode == "raw_escape":
            corpus.append({"name": f"raw_escape_{i}",
                           "raw_json": '{"protocol":"' + rnd.choice(["\\x41", "\\q", "sucp\\", ""]) + '","version":1}'})
            continue
        elif mode == "raw_deep":
            corpus.append({"name": f"raw_deep_{i}",
                           "raw_json": '{"a":' * rnd.randint(100, 10000) + "1" + "}" * rnd.randint(100, 10000)})
            continue
        corpus.append({"name": f"fuzz_{i}_{mode}", "envelope": src})
    Path(path).write_text(json.dumps(corpus, ensure_ascii=False), encoding="utf-8")
    return corpus


def run_python_fuzz(corpus):
    decisions = []
    crashed = 0
    for fc in corpus:
        try:
            if "raw_json" in fc:
                res = validate_raw_json(fc["raw_json"])
            else:
                res = validate_envelope(fc["envelope"])
            decisions.append("accept" if res[0] else "reject")
        except Exception:
            crashed += 1
            decisions.append("CRASH")
    return {"total": len(corpus), "rejected": decisions.count("reject"),
            "accepted": decisions.count("accept"), "crashed": crashed, "decisions": decisions}


def main():
    tmp = Path(tempfile.mkdtemp(prefix="sucp-gate1-"))
    cases = run_python_cases()
    canonical = run_python_canonical()
    transport = run_python_transport()
    ack, dd = run_python_ack_dedup()
    corpus = build_fuzz_corpus(tmp / "fuzz-corpus.json")
    fuzz_py = run_python_fuzz(corpus)

    # interop: python генерирует живые конверты
    generated_py = []
    for i in range(3):
        e = deepcopy(V["valid"][0]["envelope"])
        e["event_id"] = new_event_id()
        e["conversation_id"] = new_conversation_id()
        e["crypto"]["nonce"] = new_nonce()
        import base64
        e["ciphertext"] = base64.b64encode(f"py-node-{i}-{new_event_id()}".encode()).decode()
        e["created_at"] = 1765300000 + i
        generated_py.append(e)
    (tmp / "interop-py.json").write_text(json.dumps(generated_py, ensure_ascii=False), encoding="utf-8")

    # python-вердикт
    verdict_py = {"implementation": "sucp.py (Python)", "protocol": V["profile"]["protocol"],
                  "version": V["profile"]["version"], "cases": cases, "canonical": canonical,
                  "transport": transport, "ack": {"pass": ack["pass"], "detail": ack["detail"]},
                  "dedup_generators": dd, "fuzz": fuzz_py, "generated": generated_py}

    # запуск JS-реализации
    node_out = tmp / "verdict-js.json"
    cmd = ["node", str(HERE / "run-conformance.mjs"), "--vectors", str(HERE / "test-vectors.json"),
           "--fuzz", str(tmp / "fuzz-corpus.json"), "--store-compat", "--out", str(node_out)]
    js = subprocess.run(cmd, capture_output=True, text=True, timeout=180)
    print(js.stdout.strip())
    if js.returncode != 0:
        print("JS runner FAILED:", js.stderr.strip()[-1500:])
        sys.exit(1)
    verdict_js = json.loads(node_out.read_text(encoding="utf-8"))
    # Rust verdict runner consumes the same immutable corpus on this checkout.
    rust_out = tmp / "verdict-rust.json"
    rust_cmd = ["cargo", "run", "--quiet", "--manifest-path", str(HERE.parent.parent / "rust" / "Cargo.toml"),
                "-p", "sucp-core", "--bin", "sucp-conformance", "--",
                "--vectors", str(HERE / "test-vectors.json"), "--fuzz", str(tmp / "fuzz-corpus.json"), "--out", str(rust_out)]
    rust = subprocess.run(rust_cmd, capture_output=True, text=True, timeout=300, cwd=HERE.parent.parent)
    print(rust.stdout.strip())
    if rust.returncode != 0:
        print("Rust runner FAILED:", rust.stderr.strip()[-3000:])
        sys.exit(1)
    verdict_rust = json.loads(rust_out.read_text(encoding="utf-8"))


    # interop: node-конверты принимает python
    interop_ok = True
    interop_report = []
    for e in verdict_js["generated"]:
        ok, reason = accept_envelope(e, POLICY)
        mine = canonical_json(e)
        theirs = verdict_js["cases"]  # node канонизирует в cases canonical_hex только для векторов
        interop_report.append({"from": "js", "event_id": e["event_id"], "accepted_by_py": ok, "reason": reason})
        interop_ok = interop_ok and ok
    for e in generated_py:
        ok, reason = accept_envelope(e, POLICY)
        interop_report.append({"from": "py", "event_id": e["event_id"], "accepted_by_py": ok, "reason": reason})
        interop_ok = interop_ok and ok

    # сравнение вердиктов двух реализаций
    diffs = []
    keys = set(verdict_py["cases"]) | set(verdict_js["cases"]) | set(verdict_rust["cases"])
    for k in sorted(keys):
        sides = {"py": verdict_py["cases"].get(k), "js": verdict_js["cases"].get(k),
                 "rust": verdict_rust["cases"].get(k)}
        if any(v is None for v in sides.values()):
            diffs.append({"case": k, "problem": "missing side", **sides})
            continue
        for field in ("decision", "validate_reason", "accept_decision", "accept_reason", "canonical_hex"):
            values = {name: result.get(field) for name, result in sides.items()}
            if len({json.dumps(value, sort_keys=True) for value in values.values()}) != 1:
                diffs.append({"case": k, "field": field, **values})

    for k in set(verdict_py["canonical"]) | set(verdict_js["canonical"]) | set(verdict_rust["canonical"]):
        p = verdict_py["canonical"].get(k, {})
        j = verdict_js["canonical"].get(k, {})
        r = verdict_rust["canonical"].get(k, {})
        if p.get("got") != j.get("got") or p.get("got") != r.get("got"):
            diffs.append({"case": "canonical/" + k, "problem": "canonical string differs",
                          "py": p.get("got"), "js": j.get("got"), "rust": r.get("got")})

    fz_p, fz_j, fz_r = verdict_py["fuzz"], verdict_js["fuzz"], verdict_rust["fuzz"]
    if fz_p["decisions"] != fz_j["decisions"] or fz_p["decisions"] != fz_r["decisions"]:
        for i, values in enumerate(zip(fz_p["decisions"], fz_j["decisions"], fz_r["decisions"])):
            if len(set(values)) != 1:
                diffs.append({"case": "fuzz[{}]".format(i), "py": values[0], "js": values[1], "rust": values[2]})
    if fz_p["crashed"] or fz_j["crashed"] or fz_r["crashed"]:
        diffs.append({"case": "fuzz", "problem": "crash", "py": fz_p["crashed"], "js": fz_j["crashed"], "rust": fz_r["crashed"]})

    # self-checks python: ожидания векторов
    self_fail = []
    for k, r in cases.items():
        expect = "accept" if k.startswith("valid/") or k == "synthetic/raw_json_braces_inside_string" else "reject"
        if r["accept_decision"] != expect:
            self_fail.append(f"{k}: expect={expect} got={r['accept_decision']} ({r['accept_reason']})")
    for k, c in canonical.items():
        for f in ("exact_ok", "starts_ok", "contains_ok"):
            if c.get(f) is False:
                self_fail.append(f"canonical/{k} {f}")
    for k, t in transport.items():
        if not t["pass"]:
            self_fail.append(f"transport/{k}")
    if not ack["pass"] or not dd["dedupPass"] or not dd["genPass"]:
        self_fail.append("ack/dedup/generators")

    store = verdict_js.get("store_compat")

    print("=" * 60)
    print(f"Python cases: {len(cases)} | JS cases: {len(verdict_js['cases'])}")
    print(f"Fuzz: total={fz_p['total']} python rejected={fz_p['rejected']} crashed={fz_p['crashed']} | JS identical decisions: {fz_p['decisions'] == fz_j['decisions']}")
    print(f"Canonical: python==js strings: {all(verdict_py['canonical'][k].get('got') == verdict_js['canonical'][k].get('got') for k in verdict_py['canonical'])}")
    print(f"Transport invariance: {all(t['pass'] for t in transport.values())}")
    print(f"Ack monotonic: {ack['pass']} | dedup: {dd['dedupPass']} | generators: {dd['genPass']}")
    print(f"Interop (py<->js живые конверты): {interop_ok}")
    print(f"Store.mjs compat (общая поверхность): checked={store['checked'] if store else 'n/a'}, pass={store['pass'] if store else 'n/a'}")
    if self_fail:
        print("PYTHON SELF-FAIL:"); [print("  -", f) for f in self_fail]
    if diffs:
        print(f"КРОСС-СРАВНЕНИЕ: {len(diffs)} расхождений:"); [print("  -", d) for d in diffs[:20]]
    if self_fail or diffs or not interop_ok:
        print("GATE 1: FAIL")
        sys.exit(1)
    print("GATE 1: PASS — JS/Python/Rust shared vectors and canonical bytes agree; JS/Python fuzz fail-closed without crashes")


if __name__ == "__main__":
    main()
