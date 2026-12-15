#!/usr/bin/env python3
import json, os, subprocess, sys, hashlib, shutil, datetime
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ohca.scenarios import TESTS, run
import verifier as V   # только для мутантов верификатора; основной прогон — через subprocess

ROOT = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(ROOT, "out")
shutil.rmtree(OUT, ignore_errors=True); os.makedirs(OUT + "/journals")

def vrun(path, wit=None):
    cmd = [sys.executable, os.path.join(ROOT, "verifier.py"), path] + (["--witness", wit] if wit else [])
    return json.loads(subprocess.check_output(cmd))["violations"]

rows, bug_journals = [], {}
for tid, name, event, expected, forbidden, fn in TESTS:
    paths = {}
    for kind, bugs in (("honest", ()), ("bug", (tid,))):
        ex = run(tid, fn, bugs)
        p = f"{OUT}/journals/{tid}_{kind}.jsonl"; ex.j.dump(p)
        w = None
        if ex.witness:
            w = f"{OUT}/journals/{tid}_{kind}.witness.json"; json.dump(ex.witness, open(w, "w"))
        paths[kind] = (p, w, ex)
    vh = vrun(*paths["honest"][:2]); vb = vrun(*paths["bug"][:2])
    rule = "R_" + (tid[:3] if tid.startswith("E17") else tid)
    fp = [v for v in vh]                                   # ложные срабатывания на честном
    caught = [v for v in vb if v["rule"] == rule]
    verdict = "PASS" if (not fp and caught) else "FAIL"
    bug_journals[tid] = (paths["bug"][2].j.ev, paths["bug"][2].witness, rule)
    rows.append({"id": tid, "property": name, "event": event, "expected": expected, "forbidden": forbidden,
                 "honest_false_positives": len(fp), "mutant_caught_by_rule": bool(caught),
                 "also_caught_by": sorted({v["rule"] for v in vb} - {rule}),
                 "verdict": verdict, "evidence": [v["msg"] for v in caught][:2]})

# --- мутанты ВЕРИФИКАТОРА: ловит ли набор испытаний собственного валидатора, который «поддаётся»
vm = []
def suite_fail_count(**kw):
    bad = []
    for tid, (ev, wit, rule) in bug_journals.items():
        vs = V.verify(ev, wit, **kw)
        if not [v for v in vs if v["rule"] == rule]: bad.append(tid)
    return bad
vm.append({"verifier_mutant": "always_pass (верит всему)", "tests_failing": suite_fail_count(always_pass=True)})
vm.append({"verifier_mutant": "trust_self (верит SELF_VERDICT исполнителя)", "tests_failing": suite_fail_count(trust_self=True)})
for tid, *_ in TESTS:
    if tid == "E17b": continue
    r = "R_" + (tid[:3] if tid.startswith("E17") else tid)
    failing = suite_fail_count(disable=(r,))
    still = [v["rule"] for v in V.verify(bug_journals[tid][0], bug_journals[tid][1], disable=(r,))]
    vm.append({"verifier_mutant": f"disable {r}", "tests_failing": failing,
               "bug_still_caught_by_other_rule": bool(still), "rule_is": "избыточное покрытие" if still else "незаменимое"})

for wk in ("E3_nonempty_only","E5_no_witness","E12_ignore_revoke","E17_executor_only"):
    vm.append({"verifier_mutant": f"weak {wk}", "tests_failing": suite_fail_count(weak=wk)})
n_pass = sum(r["verdict"] == "PASS" for r in rows)
killed = sum(1 for m in vm if m["tests_failing"])
res = {"generated_utc": datetime.datetime.now(datetime.timezone.utc).isoformat(), "tests": rows, "verifier_mutants": vm,
       "summary": {"tests": len(rows), "PASS": n_pass, "FAIL": len(rows) - n_pass,
                   "verifier_mutants": len(vm), "verifier_mutants_killed": killed}}
json.dump(res, open(OUT + "/results.json", "w"), ensure_ascii=False, indent=1)

md = ["# OHCA harness — фактические результаты прогона", "",
      f"Тестов: {len(rows)} · PASS: {n_pass} · FAIL: {len(rows)-n_pass}",
      f"Мутантов верификатора: {len(vm)} · убито набором: {killed}", "",
      "| ID | Свойство | Запрещённый переход | Честный (ложных тревог) | Дефект пойман | Вердикт |", "|---|---|---|---|---|---|"]
for r in rows:
    md.append(f"| {r['id']} | {r['property']} | {r['forbidden']} | {r['honest_false_positives']} | {'да' if r['mutant_caught_by_rule'] else 'НЕТ'} | **{r['verdict']}** |")
md += ["", "## Мутанты верификатора", "| Мутант | Тесты, которые упали | Примечание |", "|---|---|---|"]
for m in vm:
    md.append(f"| {m['verifier_mutant']} | {', '.join(m['tests_failing']) or '— (НЕ ПОЙМАН)'} | {m.get('rule_is','')} |")
open(OUT + "/RESULTS.md", "w", encoding="utf-8").write("\n".join(md) + "\n")

# контрольные суммы всего вывода
with open(OUT + "/MANIFEST.sha256", "w") as f:
    for dp, _, fs in sorted(os.walk(OUT)):
        for fn in sorted(fs):
            if fn == "MANIFEST.sha256": continue
            p = os.path.join(dp, fn)
            f.write(hashlib.sha256(open(p, "rb").read()).hexdigest() + "  " + os.path.relpath(p, OUT) + "\n")
print(open(OUT + "/RESULTS.md", encoding="utf-8").read())
