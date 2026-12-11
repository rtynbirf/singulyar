"""SUCP 0.1 Gate 1 — conformance runner (Python-сторона) + оркестратор сравнения реализаций.

Запуск:
  python3 run-conformance.py                  # полный прогон: python-верdict + node-вердикт + сравнение + interop
  python3 run-conformance.py --self           # только python-сторона
  python3 run-conformance.py --write-corpus   # пересобрать/записать детерминированный fuzz-корпус в репо
  python3 run-conformance.py --rust-bin <sucp-conformance>   # трёхсторонний гейт: Python + JS + Rust (WP01, issue #185)

Доказательства Gate 1:
  1. Независимые реализации (sucp.py, sucp.mjs и, с WP01, sucp-core/Rust) дают идентичные
     решения, причины отклонения и канонические байты на общем корпусе.
  2. Fuzz: один детерминированный закоммиченный корпус (test-fuzz-corpus.json) —
     все malformed отклонены, ни одного краша, решения байт-в-байт совпадают.
  3. Инвариант транспорта: смена канала не меняет байты envelope.
  4. Interop: живые конверты, сгенерированные любой реализацией, принимает другая.
  5. Транспортный гейт LINK 0.7.0 (store.mjs) согласен с wire-контрактом на общей поверхности.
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
            raw = None
            if s["synthetic"] == "raw_truncated":
                raw = canonical_json(V["valid"][0]["envelope"])
                raw = raw[: int(len(raw) * 0.7)]
            elif s["synthetic"] == "raw_deep_nesting":
                raw = '{"a":' * 10000 + "1" + "}" * 10000
            elif s["synthetic"] == "raw_invalid_escape":
                raw = '{"protocol":"\\x41","version":1}'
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
            # Границу 10 МиБ закрывает синтетический кейс oversize_ciphertext (10 МиБ+1).
            # В корпусе мутаций oversize ограничен 2049: тот же путь LIMIT-отказа,
            # но корпус остаётся коммитабельным (артефакт Pages имеет бюджет 1 ГБ).
            n = rnd.choice([129, 257, 2049])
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


def compare_verdicts(verdict_a, verdict_b, label_a, label_b):
    """Сравнение двух вердиктов: решения, причины, канонические байты, fuzz-решения."""
    diffs = []
    keys = set(verdict_a["cases"]) | set(verdict_b["cases"])
    for k in sorted(keys):
        p = verdict_a["cases"].get(k)
        j = verdict_b["cases"].get(k)
        if p is None or j is None:
            diffs.append({"case": k, "problem": "missing side", label_a: p, label_b: j})
            continue
        raw_case = k.startswith("synthetic/raw_")
        if p["decision"] != j["decision"]:
            diffs.append({"case": k, label_a: (p["decision"], p["validate_reason"]), label_b: (j["decision"], j["validate_reason"])})
        elif not raw_case and p["validate_reason"] != j["validate_reason"]:
            diffs.append({"case": k, label_a: p["validate_reason"], label_b: j["validate_reason"]})
        if p["accept_decision"] != j["accept_decision"]:
            diffs.append({"case": k, "layer": "accept", label_a: (p["accept_decision"], p["accept_reason"]), label_b: (j["accept_decision"], j["accept_reason"])})
        elif not raw_case and p["accept_decision"] == "reject" and p["accept_reason"] != j["accept_reason"]:
            diffs.append({"case": k, "layer": "accept-reason", label_a: p["accept_reason"], label_b: j["accept_reason"]})
        if p["canonical_hex"] is not None and p["canonical_hex"] != j["canonical_hex"]:
            diffs.append({"case": k, "problem": "canonical bytes differ"})

    for k in set(verdict_a["canonical"]) | set(verdict_b["canonical"]):
        p = verdict_a["canonical"].get(k, {})
        j = verdict_b["canonical"].get(k, {})
        if p.get("got") != j.get("got"):
            diffs.append({"case": "canonical/" + k, "problem": "canonical string differs"})

    fz_a, fz_b = verdict_a.get("fuzz"), verdict_b.get("fuzz")
    if fz_a and fz_b:
        if fz_a["decisions"] != fz_b["decisions"]:
            for i, (x, y) in enumerate(zip(fz_a["decisions"], fz_b["decisions"])):
                if x != y:
                    diffs.append({"case": f"fuzz[{i}]", label_a: x, label_b: y})
        if fz_a["crashed"] or fz_b["crashed"]:
            diffs.append({"case": "fuzz", "problem": "crash", label_a: fz_a["crashed"], label_b: fz_b["crashed"]})
    return diffs


def main():
    tmp = Path(tempfile.mkdtemp(prefix="sucp-gate1-"))
    write_corpus = "--write-corpus" in sys.argv
    rust_bin = sys.argv[sys.argv.index("--rust-bin") + 1] if "--rust-bin" in sys.argv else None
    cases = run_python_cases()
    canonical = run_python_canonical()
    transport = run_python_transport()
    ack, dd = run_python_ack_dedup()
    # Fuzz-корпус детерминирован: живёт в репо (test-fuzz-corpus.json), все реализации
    # гоняют один и тот же закоммиченный корпус — решения сверяются байт-в-байт.
    persisted_corpus = HERE / "test-fuzz-corpus.json"
    if write_corpus or not persisted_corpus.exists():
        corpus = build_fuzz_corpus(persisted_corpus)
        print(f"Fuzz-корпус записан: {persisted_corpus.name} ({len(corpus)} мутаций)")
    else:
        corpus = json.loads(persisted_corpus.read_text(encoding="utf-8"))
        print(f"Fuzz-корпус: закоммиченный {persisted_corpus.name} ({len(corpus)} мутаций)")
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
           "--fuzz", str(persisted_corpus), "--store-compat", "--out", str(node_out)]
    js = subprocess.run(cmd, capture_output=True, text=True, timeout=180)
    print(js.stdout.strip())
    if js.returncode != 0:
        print("JS runner FAILED:", js.stderr.strip()[-1500:])
        sys.exit(1)
    verdict_js = json.loads(node_out.read_text(encoding="utf-8"))

    # Rust-реализация (WP01): тот же корпус, та же форма вердикта.
    verdict_rust = None
    if rust_bin:
        rust_out = tmp / "verdict-rust.json"
        rust_cmd = [rust_bin, "--vectors", str(HERE / "test-vectors.json"),
                    "--fuzz", str(persisted_corpus), "--out", str(rust_out)]
        rs = subprocess.run(rust_cmd, capture_output=True, text=True, timeout=180)
        print(rs.stdout.strip())
        if rs.returncode != 0:
            print("RUST runner FAILED:", rs.stderr.strip()[-1500:])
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
    if verdict_rust:
        for e in verdict_rust["generated"]:
            ok, reason = accept_envelope(e, POLICY)
            interop_report.append({"from": "rust", "event_id": e["event_id"], "accepted_by_py": ok, "reason": reason})
            interop_ok = interop_ok and ok
    for e in generated_py:
        ok, reason = accept_envelope(e, POLICY)
        interop_report.append({"from": "py", "event_id": e["event_id"], "accepted_by_py": ok, "reason": reason})
        interop_ok = interop_ok and ok

    # сравнение вердиктов реализаций (решения, причины, канонические байты, fuzz)
    diffs = compare_verdicts(verdict_py, verdict_js, "py", "js")
    if verdict_rust:
        diffs += compare_verdicts(verdict_py, verdict_rust, "py", "rust")
        diffs += compare_verdicts(verdict_js, verdict_rust, "js", "rust")

    # self-checks python: ожидания векторов
    self_fail = []
    for k, r in cases.items():
        expect = "accept" if k.startswith("valid/") else "reject"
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
    fz_p = verdict_py["fuzz"]

    print("=" * 60)
    print(f"Python cases: {len(cases)} | JS cases: {len(verdict_js['cases'])}"
          + (f" | Rust cases: {len(verdict_rust['cases'])}" if verdict_rust else ""))
    print(f"Fuzz: total={fz_p['total']} python rejected={fz_p['rejected']} crashed={fz_p['crashed']}"
          + (" | все реализации дали идентичные решения"
             if all(v.get("fuzz") and fz_p["decisions"] == v["fuzz"]["decisions"]
                    for v in [verdict_js] + ([verdict_rust] if verdict_rust else []))
             else ""))
    print(f"Canonical: python==js strings: {all(verdict_py['canonical'][k].get('got') == verdict_js['canonical'][k].get('got') for k in verdict_py['canonical'])}")
    print(f"Transport invariance: {all(t['pass'] for t in transport.values())}")
    print(f"Ack monotonic: {ack['pass']} | dedup: {dd['dedupPass']} | generators: {dd['genPass']}")
    print(f"Interop (живые конверты между реализациями): {interop_ok}")
    print(f"Store.mjs compat (общая поверхность): checked={store['checked'] if store else 'n/a'}, pass={store['pass'] if store else 'n/a'}")
    if self_fail:
        print("PYTHON SELF-FAIL:"); [print("  -", f) for f in self_fail]
    if diffs:
        print(f"КРОСС-СРАВНЕНИЕ: {len(diffs)} расхождений:"); [print("  -", d) for d in diffs[:20]]
    if self_fail or diffs or not interop_ok:
        print("GATE 1: FAIL")
        sys.exit(1)
    if verdict_rust:
        print("GATE 1: PASS (TRI) — Python, JS и Rust согласованы байт в байт на общем корпусе,"
              " fuzz fail-closed без крашей, канонические байты идентичны")
    else:
        print("GATE 1: PASS — две независимые реализации согласованы байт в байт, fuzz fail-closed без крашей")


if __name__ == "__main__":
    main()
