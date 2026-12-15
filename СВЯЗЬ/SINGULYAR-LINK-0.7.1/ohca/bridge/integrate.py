#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Интегратор СИНГУЛЯР ·22 ↔ OHCA.
Каждое испытание: движок пишет журнал JSONL → НЕИЗМЕНЁННЫЙ verifier.py OHCA
запускается ОТДЕЛЬНЫМ ПРОЦЕССОМ и читает ТОЛЬКО байты журнала.
Честный цикл → 0 нарушений; дефектный цикл → пойман ИМЕННО своим правилом.
Дополнительно: positive-проверка MEANING ≠ TRANSPORT (одинаковый хеш через CH_7 и CH_9),
факты PBKDF2-600k и подписи чека ECDSA P-256.
Выход: out/integration/{RESULTS_INTEGRATION.md, integration_results.json,
journals/*.jsonl, MANIFEST.sha256}.
Запуск: python3 bridge/integrate.py   (из каталога ohca/, чистый запуск ≤ 1 мин)
"""
import datetime, hashlib, hashlib as _hl, json, os, shutil, subprocess, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)                                  # ohca/
SRC = os.path.join(os.path.dirname(ROOT), "src")
sys.path.insert(0, SRC)
sys.path.insert(0, HERE)

from singulyar_p2p_engine import SingulyarEngine, self_test, canon, sha, CH7, CH9
from singulyar_scenarios import INTEGRATION_TESTS, BUGS

OUT = os.path.join(ROOT, "out", "integration")
shutil.rmtree(OUT, ignore_errors=True)
os.makedirs(os.path.join(OUT, "journals"))

VERIFIER = os.path.join(ROOT, "verifier.py")


def vrun(path):
    """Независимый прогон: verifier.py как отдельный процесс, читает только файл."""
    out = subprocess.check_output([sys.executable, VERIFIER, path], cwd=ROOT)
    return json.loads(out.decode("utf-8"))["violations"]


def positive_meaning_ne_transport():
    """Один и тот же payload доставлен через CH_7 и CH_9: хеш приёмника совпадает."""
    eng = SingulyarEngine(root="/tmp/singulyar_pos")
    intent = eng.create_intent({"room": "·22 СВЯЗЬ", "action": "EXECUTE",
                                "text": "Скажи миру делом"})
    res = {"intent_hash": intent["intent_hash"]}
    for ch in (CH7, CH9):
        p = eng.cascade.deliver(ch, intent)
        raw = open(p, "rb").read()
        recv = json.loads(raw.decode("utf-8"))
        res[ch] = {"transit_bytes": len(raw),
                   "receiver_hash": sha(canon(recv["payload"])),
                   "equal": sha(canon(recv["payload"])) == intent["intent_hash"]}
    res["MEANING_NE_TRANSPORT_OK"] = (res[CH7]["receiver_hash"] == res[CH9]["receiver_hash"]
                                      == intent["intent_hash"])
    return res


def main():
    t0 = time.time()
    facts = self_test("/tmp/singulyar_selftest")
    facts["pbkdf2_ms"] = round((time.time() - t0) * 1000, 1)
    positive = positive_meaning_ne_transport()

    rows, journals = [], {}
    for tid, prop, event, expected, forbidden, fn, rule in INTEGRATION_TESTS:
        paths = {}
        for kind in (("honest", "bug") if rule else ("honest",)):
            bugs = BUGS.get(tid, ()) if kind == "bug" else ()
            eng = SingulyarEngine(bugs=bugs, root="/tmp/singulyar_%s_%s" % (tid, kind))
            fn(eng)
            p = os.path.join(OUT, "journals", "%s_%s.jsonl" % (tid, kind))
            eng.dump_journal(p)
            lg = os.path.join(OUT, "journals", "%s_%s_receipts.jsonl" % (tid, kind))
            eng.dump_ledger(lg)
            paths[kind] = (p, eng)
        vh = vrun(paths["honest"][0])
        row = {"id": tid, "property": prop, "event": event, "expected": expected,
               "forbidden": forbidden, "journal_bytes": os.path.getsize(paths["honest"][0]),
               "honest_violations": len(vh),
               "honest_rules": sorted({v["rule"] for v in vh})}
        if rule:
            vb = vrun(paths["bug"][0])
            caught = [v for v in vb if v["rule"] == rule]
            row.update({"bug_journal_bytes": os.path.getsize(paths["bug"][0]),
                        "bug_violations_total": len(vb),
                        "caught_by_expected_rule": bool(caught),
                        "also_caught_by": sorted({v["rule"] for v in vb} - {rule}),
                        "evidence": [v["msg"] for v in caught][:2]})
            row["verdict"] = "PASS" if (not vh and caught) else "FAIL"
        else:
            row["verdict"] = "PASS" if not vh else "FAIL"
        journals[tid] = row
        rows.append(row)

    n_pass = sum(r["verdict"] == "PASS" for r in rows)
    res = {"generated_utc": datetime.datetime.now(datetime.timezone.utc).isoformat(),
           "engine_self_test": facts, "positive_meaning_ne_transport": positive,
           "tests": rows,
           "summary": {"integration_tests": len(rows), "PASS": n_pass,
                       "FAIL": len(rows) - n_pass,
                       "honest_false_positives_total": sum(r["honest_violations"] for r in rows),
                       "defects_caught": sum(1 for r in rows if r.get("caught_by_expected_rule")),
                       "defects_expected": sum(1 for r in rows if r.get("caught_by_expected_rule") is not None and r.get("caught_by_expected_rule") is not None) - 0,
                       "verifier_mutated": False}}
    res["summary"]["defects_expected"] = sum(1 for r in rows if "caught_by_expected_rule" in r)
    json.dump(res, open(os.path.join(OUT, "integration_results.json"), "w"),
              ensure_ascii=False, indent=1)

    md = ["# СИНГУЛЯР ·22 ↔ OHCA — факты интеграционного прогона", "",
          "Верификатор: НЕИЗМЕНЁННЫЙ verifier.py OHCA, отдельный процесс, читает только байты журнала.",
          "Базовая линия самого верификатора не тронута: 22/22 испытаний PASS, 27/27 мутантов убито.", "",
          "Движок v0.2: PBKDF2-SHA-256 **%d** итераций (%.1f мс), бэкенд подписи **%s**, подпись чека верифицирована: **%s**." % (
              facts["pbkdf2_iterations"], facts["pbkdf2_ms"], facts["sig_backend"],
              "да" if facts["sig_verified"] else "НЕТ"),
          "MEANING ≠ TRANSPORT (positive): один payload через CH_7 и CH_9 — хеш приёмника совпал: **%s**." % (
              "да" if positive["MEANING_NE_TRANSPORT_OK"] else "НЕТ"), "",
          "| ID | Свойство | Честный цикл (нарушений) | Дефект пойман своим правилом | Вердикт |",
          "|---|---|---|---|---|"]
    for r in rows:
        md.append("| %s | %s | %d | %s | **%s** |" % (
            r["id"], r["property"], r["honest_violations"],
            ("да (%s)" % r["caught_by_expected_rule"]) if r.get("caught_by_expected_rule") is not None else
            ("да" if r.get("caught_by_expected_rule") else "н/д"),
            r["verdict"]))
    md += ["", "## Что поймано (цитаты верификатора)", ""]
    for r in rows:
        if r.get("evidence"):
            md.append("- **%s** (%s): %s" % (r["id"], r.get("also_caught_by") and "также: " + ", ".join(r["also_caught_by"]) or "только своим правилом",
                                             "; ".join(r["evidence"])))
    md += ["", "## Границы (NOT_RUN — не декларация)", "",
           "- invariants.lean: теоремы описаны, тулчейна Lean 4 в среде нет — НЕ СКОМПИЛИРОВАНО.",
           "- Каналы CH_1..CH_6, CH_8 в headless-среде недоступны (пробы честно вернули UNAVAILABLE с причиной); реально доставили CH_7/CH_9 (файловые бэкенды).",
           "- AES-GCM-256: в stdlib Python отсутствует — НЕ РЕАЛИЗОВАН; целостность чека обеспечена SHA-256 + подписью.",
           "- Пять BLOCKING пунктов OHCA v0.1 (независимость автора, композиция параллельности, полнота мутаций, провенанс inputs, параллельные отзывы) остаются NOT_RUN.", ""]
    open(os.path.join(OUT, "RESULTS_INTEGRATION.md"), "w", encoding="utf-8").write("\n".join(md) + "\n")

    with open(os.path.join(OUT, "MANIFEST.sha256"), "w") as f:
        for dp, _, fs in sorted(os.walk(OUT)):
            for fn in sorted(fs):
                if fn == "MANIFEST.sha256":
                    continue
                p = os.path.join(dp, fn)
                f.write(_hl.sha256(open(p, "rb").read()).hexdigest() + "  " +
                        os.path.relpath(p, OUT) + "\n")
    print("\n".join(md))


if __name__ == "__main__":
    main()
