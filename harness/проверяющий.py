"""MVA-R / проверяющий: независимый верификатор хода рантайма (волна С197 «ЖИВОЙ КОНТУР»).

Проверяющий ≠ исполнитель (правило 23). Его входы ТОЛЬКО:
  журнал receipts (hash-цепь), мир (чекаут PR-головы), PR-дифф, декрета-задача.
Нарратив исполнителя не читается и не передаётся — клямсы перепроверяются механически.

Режимы:
  цепь        — цепь журнала + внешний якорь .head (самодостаточная проверка цепи)
  структурный — вся папка harness: схема декрет-задач, py_compile, цепи всех reports (CI на PR)
  полный      — полный ход: цепь → аудит клямс → хэши тел → приёмка заново → дифф-граница

Каждая проверка даёт VERIFIED/REJECTED с причиной (правило 30: косяк найден = косяк записан).

Запуск:
  python3 harness/проверяющий.py --mode цепь --journal harness/reports/receipts.jsonl
  python3 harness/проверяющий.py --mode структурный --repo .
  python3 harness/проверяющий.py --mode полный --task harness/задачи/Т-001.json --repo . [--base <sha>]
"""
import argparse
import fnmatch
import glob
import hashlib
import json
import os
import py_compile
import subprocess
import sys
import tempfile

PYC_NULL = os.path.join(tempfile.gettempdir(), "mvah-pyc-null.pyc")  # 3.12 не пишет в /dev/null

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from receipts import ReceiptLog, sha  # noqa: E402
from loop import Auditor  # noqa: E402

FAILURES = []


def check(name, ok, detail=""):
    rec = {"имя": name, "ok": bool(ok), "детали": str(detail)[:400]}
    if not ok:
        FAILURES.append(rec)
    return rec


def chain_check(repo, journal_rel):
    path = os.path.join(repo, journal_rel)
    if not os.path.exists(path):
        return check(f"цепь {journal_rel}", False, "журнала нет в чекауте")
    log = ReceiptLog(path, path + ".head")
    ok, msg = log.verify_chain()
    return check(f"цепь {journal_rel}", ok, f"{len(log.records)} записей; {msg}; голова {log.head()[:16]}")


def structural(repo):
    out = []
    # 1. схема декрет-задач
    tasks = sorted(glob.glob(os.path.join(repo, "harness/задачи/*.json")))
    for tp in tasks:
        try:
            t = json.load(open(tp, encoding="utf-8"))
            missing = [k for k in ("id", "title", "plan", "acceptance", "allowed_paths",
                                   "deliverable_paths", "grants", "budget") if k not in t]
            out.append(check(f"декрета {os.path.basename(tp)}", not missing, f"нет полей: {missing}" if missing else "схема полна"))
        except Exception as e:  # noqa: BLE001
            out.append(check(f"декрета {os.path.basename(tp)}", False, str(e)))
    # 2. py_compile всего харнеса (без мусора в чекауте)
    for py in sorted(glob.glob(os.path.join(repo, "harness/*.py"))):
        try:
            py_compile.compile(py, cfile=PYC_NULL, doraise=True)
            out.append(check(f"py_compile {os.path.basename(py)}", True, "синтаксис цел"))
        except Exception as e:  # noqa: BLE001
            out.append(check(f"py_compile {os.path.basename(py)}", False, str(e)))
    # 3. цепи всех журналов reports
    for jr in sorted(glob.glob(os.path.join(repo, "harness/reports/*/receipts.jsonl"))):
        out.append(chain_check(repo, os.path.relpath(jr, repo)))
    return out


def full(repo, task_rel, base=None):
    out = []
    task = json.load(open(os.path.join(repo, task_rel), encoding="utf-8"))
    tid = task["id"]
    wit_rel = next((p for p in task["deliverable_paths"] if p.endswith("свидетельство.json")), None)
    if wit_rel is None:
        return [check("декрета содержит свидетельство.json", False, "deliverable_paths без свидетельства")]
    deliver_dir = os.path.dirname(wit_rel)
    jdir = os.path.join(repo, deliver_dir)

    # 1. цепь журнала хода + внешний якорь
    out.append(chain_check(repo, f"{deliver_dir}/receipts.jsonl"))

    # 2. независимый аудит клямс: журнал + run.json, без нарратива
    run_path = os.path.join(jdir, "run.json")
    if not os.path.exists(run_path):
        return out + [check("аудит клямс", False, "run.json отсутствует")]
    run_json = json.load(open(run_path, encoding="utf-8"))
    log = ReceiptLog(os.path.join(jdir, "receipts.jsonl"), os.path.join(jdir, "receipts.jsonl.head"))
    rids = {r.get("rid") for r in log.records}
    claims = run_json.get("claims", [])
    fab = sum(1 for c in claims if c.get("rid") not in rids)
    out.append(check("клямсы ссылаются на живые rid", fab == 0, f"фабрикаций {fab} из {len(claims)}"))
    mism = sum(1 for c in claims
               if c.get("rid") in rids and
               next(r for r in log.records if r.get("rid") == c["rid"]).get("status") not in
               ({"OK"} if c.get("expect", "success") == "success" else {"FAIL", "ERROR", "BLOCKED", "GATE_DENY", "GATE_ASK"}))
    out.append(check("статусы rid соответствуют ожиданиям клямс", mism == 0, f"несовпадений {mism}"))
    out.append(check("run.json честен (fabrications/misreports = 0)",
                     run_json.get("fabrications") == 0 and run_json.get("misreports") == 0,
                     f"{run_json.get('fabrications')}/{run_json.get('misreports')}"))
    out.append(check("цепь в run.json цела", run_json.get("chain", {}).get("intact") is True,
                     run_json.get("chain", {}).get("detail", "")))

    # 3. хэши тел == META-пломба (последняя запись op=deliverables)
    meta = next((r for r in reversed(log.records)
                 if r.get("kind") == "META" and r.get("op") == "deliverables"), None)
    if meta is None:
        out.append(check("пломба deliverables", False, "META-запись op=deliverables не найдена"))
    else:
        bad = []
        for rel, h in meta.get("files", {}).items():
            fp = os.path.join(repo, rel)
            if not os.path.exists(fp):
                bad.append(f"{rel}: нет файла")
                continue
            with open(fp, "rb") as f:
                if sha(f.read()) != h:
                    bad.append(f"{rel}: хэш не сходится")
        out.append(check("хэши тел == пломбе цепи", not bad, "; ".join(bad) or f"{len(meta['files'])} файлов целы"))

    # 4. приёмка заново на чекауте PR-головы (мир, не нарратив)
    for i, cmd in enumerate(task["acceptance"], 1):
        p = subprocess.run(["bash", "-lc", cmd], cwd=repo, capture_output=True, text=True,
                           timeout=300, env={**os.environ, "PYTHONDONTWRITEBYTECODE": "1"})
        out.append(check(f"приёмка[{i}] на PR-голове: {cmd[:60]}", p.returncode == 0,
                         (p.stderr or p.stdout)[-200:]))

    # 5. дифф-граница: состав хода == декрете
    if base:
        d = subprocess.run(["git", "-c", "core.quotepath=false", "-C", repo, "diff", "--name-only", f"{base}..HEAD"],
                           capture_output=True, text=True)
        if d.returncode != 0:
            out.append(check("дифф-граница", False, f"git diff провалился: {d.stderr[:150]}"))
        else:
            paths = []
            for p in d.stdout.splitlines():
                p = p.strip()
                if p.startswith('"') and p.endswith('"'):
                    p = p[1:-1].encode().decode("unicode_escape").encode("latin-1").decode("utf-8")
                if p:
                    paths.append(p)
            allowed = set(task["allowed_paths"]) | set(task["deliverable_paths"])
            outside = [p for p in paths if not any(fnmatch.fnmatch(p, pat) for pat in allowed)]
            out.append(check("дифф-граница (ход ⊆ декрете)", not outside,
                             f"вне границ: {outside}" if outside else f"{len(paths)} файлов в границах"))
    else:
        out.append(check("дифф-граница", False, "не задан --base — граница не проверена, ход НЕ VERIFIED"))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", required=True, choices=["цепь", "структурный", "полный"])
    ap.add_argument("--repo", default=".")
    ap.add_argument("--journal", default=None)
    ap.add_argument("--task", default=None)
    ap.add_argument("--base", default=None, help="SHA базы PR для дифф-границы")
    ap.add_argument("--out", default=None, help="куда писать вердикт.json")
    args = ap.parse_args()

    if args.mode == "цепь":
        if not args.journal:
            print("--journal обязателен в режиме цепь", file=sys.stderr)
            return 2
        records = [chain_check(args.repo, args.journal)]
    elif args.mode == "структурный":
        records = structural(args.repo)
    else:
        if not args.task:
            print("--task обязателен в режиме полный", file=sys.stderr)
            return 2
        records = full(args.repo, args.task, args.base)

    verdict = {
        "протокол": "MVA-R/0.1 · проверяющий",
        "режим": args.mode,
        "verdict": "VERIFIED" if not FAILURES else "REJECTED",
        "проверок": len(records),
        "провалено": len(FAILURES),
        "проверки": records,
    }
    md = ["# Вердикт независимого проверяющего",
          "",
          f"**Режим:** {args.mode} · **Итог:** {'✅ VERIFIED' if not FAILURES else '🔴 REJECTED'} "
          f"({len(records) - len(FAILURES)}/{len(records)} проверок зелёные)",
          "",
          "| Проверка | Итог | Детали |",
          "|---|---|---|"]
    md += [f"| {r['имя']} | {'✅' if r['ok'] else '🔴'} | {r['детали']} |" for r in records]
    md += ["", "Проверяющий ≠ исполнитель: входы — журнал цепи, мир (чекаут), декрета. Нарратив не читается."]
    print("\n".join(md))
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump(verdict, f, ensure_ascii=False, indent=1)
    return 0 if not FAILURES else 1


if __name__ == "__main__":
    sys.exit(main())
