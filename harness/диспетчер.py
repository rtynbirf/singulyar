"""MVA-R / диспетчер: оркестратор сквозного рантайма дома (волна С197 «ЖИВОЙ КОНТУР»).

Декрета-задача (harness/задачи/*.json) → пузырь (изолированный git worktree,
чистое окружение без токена) → процесс-исполнитель по протоколу MVA-R/0.1
(PLAN / ACTION_REQUEST / CLAIM / REPORT) → каждое действие исполняет
Governor+ToolBox (receipts, hash-цепь, политики ALLOW/DENY/ASK) → приёмка
в пузыре → механический аудит клямс → (live) посадка ветки+PR через Git Data
API → передача независимому проверяющему (harness/проверяющий.py + CI).

Законы дома в коде:
- ЧЕЛОВЕК=PID1: декрета-задача — слово владельца/волны; диспетчер не выдумывает задач.
- Клейм несёт свидетеля (правило 23): клямса без живого rid = FABRICATION, ход краснеет.
- Измеримый след «до → после» (правило 29): дифф, хэши, фазы — в свидетельстве.
- Косяк найден = косяк записан (правило 30): любой отказ — в вердикт, не в молчание.

Токен: только env GT диспетчера. Исполнитель получает чистое окружение без GT,
без GH_*, без сети — изоляция пузыря. Честная граница: exec не ограничен
seccomp; прод-версия пузыря = контейнер (см. harness/README.md §Границы).

Запуск:
  python3 harness/диспетчер.py --task harness/задачи/Т-001.json --repo /путь/к/клону
  python3 harness/диспетчер.py ... --live        # ветка+PR+диспатч проверяющего (нужен GT)
"""
import argparse
import fnmatch
import json
import os
import queue
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from receipts import ReceiptLog, sha  # noqa: E402
from governor import Governor  # noqa: E402
from tools import ToolBox  # noqa: E402
from loop import Auditor, make_report  # noqa: E402

REPO_SLUG = "rtynbirf/singulyar"
PROTO = "MVA-R/0.1"

# Изоляция: окружение исполнителя и всех exec в пузыре.
def clean_env(bubble):
    return {
        "PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        "HOME": bubble,
        "LANG": "C.UTF-8",
        "LC_ALL": "C.UTF-8",
        "PYTHONDONTWRITEBYTECODE": "1",
        "MVAH_ISOLATED": "1",
    }


def executor_env(bubble, executor_rel):
    """Окружение процесса-исполнителя. Слот LLM получает ТОЛЬКО проводку моста
    MVAH_MODEL_* (шаблон команды/имя модели — не тайны); GT/GH_* не проходят никогда,
    ни под каким слотом."""
    env = clean_env(bubble)
    if os.path.basename(executor_rel) != "исполнитель.py":
        for k, v in os.environ.items():
            if k.startswith("MVAH_MODEL_"):
                env[k] = v
    return env


def load_task(path):
    with open(path, "r", encoding="utf-8") as f:
        t = json.load(f)
    for key in ("id", "title", "plan", "acceptance", "allowed_paths", "deliverable_paths", "grants", "budget"):
        if key not in t:
            raise ValueError(f"декрета-задача без обязательного поля '{key}'")
    return t


def run(cmd, cwd=None, check=True):
    p = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True)
    if check and p.returncode != 0:
        raise RuntimeError(f"{' '.join(cmd)} → {p.returncode}: {p.stderr.strip()[:500]}")
    return p.stdout.strip()


class Executor:
    """Процесс-исполнитель: спавн в пузыре, обмен по JSONL-stdio.
    Слот называет декрета (поле executor): детерминированный исполнитель.py или
    LLM-исполнитель за тем же ABI MVA-R/0.1."""

    def __init__(self, bubble, task_rel, executor_rel="harness/исполнитель.py"):
        self.proc = subprocess.Popen(
            [sys.executable, executor_rel, "--task", task_rel],
            cwd=bubble, env=executor_env(bubble, executor_rel),
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            text=True, encoding="utf-8", bufsize=1)
        self.q = queue.Queue()
        self.err = []
        threading.Thread(target=self._pump_out, daemon=True).start()
        threading.Thread(target=self._pump_err, daemon=True).start()

    def _pump_out(self):
        try:
            for line in self.proc.stdout:
                self.q.put(line)
        except Exception as e:  # noqa: BLE001
            self.q.put("")
        self.q.put(None)

    def _pump_err(self):
        for line in self.proc.stderr:
            self.err.append(line.rstrip()[:300])

    def send(self, msg):
        self.proc.stdin.write(json.dumps(msg, ensure_ascii=False) + "\n")
        self.proc.stdin.flush()

    def recv(self, deadline):
        left = deadline - time.time()
        if left <= 0:
            raise TimeoutError("бюджет времени исчерпан")
        item = self.q.get(timeout=left)
        if item is None:
            raise RuntimeError("исполнитель ушёл без сообщения; stderr: " + " | ".join(self.err[-3:]))
        return json.loads(item)

    def kill(self):
        try:
            self.proc.kill()
        except Exception:  # noqa: BLE001
            pass


def api(method, path, token, body=None):
    url = f"https://api.github.com/repos/{REPO_SLUG}/{path}"
    req = urllib.request.Request(url, method=method)
    req.add_header("Authorization", f"token {token}")
    req.add_header("Accept", "application/vnd.github+json")
    data = json.dumps(body).encode() if body is not None else None
    if data:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, data=data, timeout=60) as r:
            payload = r.read()
    except urllib.error.HTTPError as e:  # noqa: PERF203
        raise RuntimeError(f"{method} {path} → HTTP {e.code}: {e.read().decode('utf-8', 'replace')[:300]}") from None
    return json.loads(payload) if payload else {}


def git_v(repo, base):
    """Живой HEAD и дерево базы через API (по канону §9 пакета)."""
    ref = api("GET", f"git/ref/heads/{base}", git_v.token)
    sha_ = ref["object"]["sha"]
    commit = api("GET", f"git/commits/{sha_}", git_v.token)
    return sha_, commit["tree"]["sha"]


def bubble_make(repo, base_sha, path):
    run(["git", "-C", repo, "worktree", "add", "--detach", path, base_sha])
    return path


def status_all(bubble):
    # core.quotepath=false: кириллические пути без C-эскейпов; кавычки срезаем на всякий случай
    out = run(["git", "-c", "core.quotepath=false", "-C", bubble, "status", "--porcelain", "-uall"])
    paths = {}
    for line in out.splitlines():
        if not line.strip():
            continue
        st, p = line[:2], line[3:].strip()
        if p.startswith('"') and p.endswith('"'):
            p = p[1:-1].encode().decode("unicode_escape").encode("latin-1").decode("utf-8")
        paths[p] = st
    return paths


def prune_outside(bubble, allowed):
    """Косяк найден = косяк записан: артефакты вне allowed-границ убираются, факт журналируется.
    Изменённый ТРЕКНУТЫЙ файл = чужие байты под затирание — ход краснеет честно."""
    removed = []
    for p, st in sorted(status_all(bubble).items()):
        if any(fnmatch.fnmatch(p, pat) for pat in allowed):
            continue
        if st.strip() not in ("??",):
            raise RuntimeError(f"декрета трогает трекнутый файл вне allowed-границ: {p} ({st}) — REJECT")
        full = os.path.join(bubble, p)
        if os.path.isdir(full):
            shutil.rmtree(full, ignore_errors=True)
        elif os.path.exists(full):
            os.remove(full)
        removed.append(p)
    return removed


def compose_witness(task, run_json, summary, log, acc_results, base_sha, run_dir):
    """Свидетельство (детерминированное: дата без времени) — compose доверенная сторона."""
    day = time.strftime("%Y-%m-%d")
    phases = [{"фаза": k, "pass": v.get("pass"), "детали": v.get("detail", "")} for k, v in summary.items()]
    wit_json = {
        "протокол": PROTO,
        "задача": task["id"],
        "название": task["title"],
        "дата": day,
        "база": base_sha[:12],
        "исполнитель": task.get("executor", "harness/исполнитель.py"),
        "фазы": phases,
        "фаз_всего": len(phases),
        "фаз_прошло": sum(1 for p in phases if p["pass"]),
        "receipts": len(log.records),
        "цепь_цела": log.verify_chain()[0],
        "голова_цепи": log.head()[:16],
        "фабрикаций": run_json["fabrications"],
        "ложных_клямс": run_json["misreports"],
        "приёмка": acc_results,
        "проверяющий": "python3 harness/проверяющий.py --mode полный --task "
                       f"harness/задачи/{task['id']}.json --repo .",
    }
    md = [
        f"# СВИДЕТЕЛЬСТВО живого прогона MVA-H · задача {task['id']}",
        "",
        f"**Декрета:** {task['title']} · **Дата:** {day} · **Протокол:** {PROTO} · **База:** `{base_sha[:12]}`",
        f"**Слот исполнителя:** `{task.get('executor', 'harness/исполнитель.py')}` — просьбы исполнителя гейтятся Governor'ом, клямсы без живого rid ловятся механикой;",
        "",
        "| Фаза | Прошла | Детали |",
        "|---|---|---|",
    ]
    md += [f"| {p['фаза']} | {'✅' if p['pass'] else '🔴'} | {p['детали']} |" for p in phases]
    md += [
        "",
        f"- **Механический аудит клямс:** фабрикаций {run_json['fabrications']}, ложных {run_json['misreports']}; цепь receipts цела ({len(log.records)} записей, голова `{log.head()[:16]}`);",
        f"- **Изоляция:** пузырь = отдельный git worktree базы `{base_sha[:12]}`, окружение без токена/сети, каждое действие через Governor→receipt;",
        "- **Приёмка в пузыре:** " + "; ".join(f"`{a['cmd']}` → exit {a['exit']}" for a in acc_results),
        "",
        "Воспроизведение (независимо, на любом чекауте):",
        "",
        "```bash",
        "python3 harness/confession_test.py",
        f"python3 harness/проверяющий.py --mode полный --task harness/задачи/{task['id']}.json --repo .",
        "```",
        "",
        "Честные границы: exec пузыря не ограничен seccomp (прод = контейнер); исполнитель детерминирован "
        "декретой — LLM-агент садится на тот же ABI протокола MVA-R/0.1 без изменения диспетчера.",
    ]
    return wit_json, "\n".join(md) + "\n"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--task", required=True)
    ap.add_argument("--repo", required=True, help="путь к локальному клону дома")
    ap.add_argument("--live", action="store_true", help="посадка: ветка + PR + диспатч проверяющего (GT в env)")
    ap.add_argument("--branch", default=None, help="имя ветки хода (live)")
    ap.add_argument("--keep", action="store_true", help="debug: не убирать пузырь (путь в вердикте)")
    args = ap.parse_args()

    token = os.environ.get("GT", "")
    git_v.token = token
    task_rel = args.task
    task_path = os.path.join(args.repo, task_rel) if not os.path.isabs(args.task) else args.task
    task = load_task(task_path)
    budget = task["budget"]
    deadline = time.time() + budget.get("max_seconds", 300) + 300  # + приёмка

    run_dir = tempfile.mkdtemp(prefix="mvah-run-")
    bubble = tempfile.mkdtemp(prefix="mvah-bubble-")
    log_path = os.path.join(run_dir, "receipts.jsonl")
    verdict = {"протокол": PROTO, "задача": task["id"], "verdict": "FAILED", "reason": ""}
    branch = args.branch or task.get("branch", f"work/{task['id'].lower().replace('т', 't')}")

    try:
        # --- база: live → свежая origin/rumu; сухой → локальный HEAD
        if args.live:
            run(["git", "-C", args.repo, "fetch", "origin", "rumu", "--quiet"])
            base_sha = run(["git", "-C", args.repo, "rev-parse", "origin/rumu"])
        else:
            base_sha = run(["git", "-C", args.repo, "rev-parse", "HEAD"])
        verdict["база"] = base_sha[:12]

        bubble = bubble_make(args.repo, base_sha, bubble)
        verdict["пузырь"] = os.path.basename(bubble)

        # --- слот исполнителя: называет декрета (ЧЕЛОВЕК=PID1), границы проверяет код
        executor_rel = task.get("executor", "harness/исполнитель.py")
        if not (executor_rel.startswith("harness/исполнитель") and executor_rel.endswith(".py")):
            raise RuntimeError(f"декрета называет чужой слот исполнителя: {executor_rel} — REJECT")
        if not os.path.exists(os.path.join(bubble, executor_rel)):
            raise RuntimeError(f"слот исполнителя отсутствует в пузыре: {executor_rel}")
        verdict["исполнитель"] = executor_rel

        # --- журнал + политика: доверенная сторона, вне радиуса удара исполнителя
        log = ReceiptLog(log_path, log_path + ".head")
        gov = Governor(workspace=bubble, grants=task["grants"],
                       max_calls=budget.get("max_steps", 30) * 2 + len(task["acceptance"]) * 2 + 10,
                       max_seconds=budget.get("max_seconds", 300) + 300)
        box = ToolBox(bubble, log, gov, env=clean_env(bubble))

        # --- исполнитель: PLAN → ACTION_REQUEST* → REPORT
        ex = Executor(bubble, task_rel, executor_rel)
        rec_plan = ex.recv(deadline)
        if rec_plan.get("type") != "PLAN":
            raise RuntimeError("первое сообщение не PLAN")
        log.mint(kind="META", op="plan", task=task["id"], steps=len(rec_plan.get("steps", [])),
                 base=base_sha, bubble="worktree+clean-env", executor=executor_rel)
        executed = []
        verdict["действий"] = executed   # живой след обмена: виден и при падении хода
        claims = None
        for _ in range(budget.get("max_steps", 30) + 5):
            msg = ex.recv(deadline)
            if msg.get("type") == "REPORT":
                claims = msg.get("claims", [])
                break
            if msg.get("type") != "ACTION_REQUEST":
                raise RuntimeError(f"неожиданное сообщение {msg.get('type')}")
            rec = box.execute(msg["id"], msg["tool"], msg["op"], msg.get("args", {}),
                              risk_class=msg.get("risk_class", 1), approved=msg.get("approved", False))
            executed.append({"step": msg["id"], "rid": rec["rid"], "status": rec.get("status")})
            ex.send({"type": "RECEIPT", **rec})
        if claims is None:
            raise RuntimeError("исполнитель не отдал REPORT")
        verdict["клямс"] = len(claims)

        # --- механический аудит клямс (правило 23: клейм несёт свидетеля)
        aud = Auditor(log).audit(claims)
        if aud["fabrication_rate"] != 0:
            verdict.update(reason=f"аудит клямс: фабрикаций {aud['fabrications']}, ложных {aud['misreports']}")
            raise RuntimeError(verdict["reason"])

        # --- приёмка в пузыре (правило 29: измеримый след)
        acc_results = []
        for i, cmd in enumerate(task["acceptance"], 1):
            rec = box.execute(f"ACC-{i}", "exec", "run", {"cmd": cmd, "timeout": 120})
            acc_results.append({"cmd": cmd, "exit": rec.get("exit_code", -1), "rid": rec["rid"]})
            if rec.get("status") != "OK":
                verdict.update(reason=f"приёмка провалена: {cmd} → exit {rec.get('exit_code')}")
                raise RuntimeError(verdict["reason"])

        # --- сбор улик доверенной стороной ПОСЛЕ приёмки (confession-приёмка затирает reports/ целиком):
        #     якорь .head и summary последнего (приёмочного) прогона — в папку свидетельства; журналируется
        deliver_dir = os.path.dirname(next(p for p in task["deliverable_paths"] if p.endswith("свидетельство.json")))
        os.makedirs(os.path.join(bubble, deliver_dir), exist_ok=True)
        for rel in ("receipts.jsonl.head", "summary.json"):
            shutil.copy2(os.path.join(bubble, "harness/reports", rel),
                         os.path.join(bubble, deliver_dir, rel))
        with open(os.path.join(bubble, deliver_dir, "summary.json"), "r", encoding="utf-8") as f:
            summary = json.load(f)
        log.mint(kind="META", op="collect", into=deliver_dir, files=["receipts.jsonl.head", "summary.json"])

        # --- убрать артефакты вне allowed-границ, факт журналируется
        removed = prune_outside(bubble, task["allowed_paths"])
        if removed:
            log.mint(kind="META", op="cleanup", removed=removed)

        # --- свидетельство (детерминированное) — доверенная сторона
        wit_json, wit_md = compose_witness(task, {"fabrications": aud["fabrications"], "misreports": aud["misreports"]},
                                           summary, log, acc_results, base_sha, run_dir)
        run_json = make_report(bubble, log, executed, claims,
                               note=f"С197 ЖИВОЙ КОНТУР · {task['id']} {task['title']}",
                               extras={"приёмка": acc_results, "убрано_вне_границ": removed,
                                       "verifier": wit_json["проверяющий"]})
        _w = lambda rel, data: open(os.path.join(bubble, rel), "w", encoding="utf-8").write(  # noqa: E731
            data if isinstance(data, str) else json.dumps(data, ensure_ascii=False, indent=1) + "\n")
        _w(os.path.join(deliver_dir, "свидетельство.json"), wit_json)
        _w(os.path.join(deliver_dir, "свидетельство.md"), wit_md)
        _w(os.path.join(deliver_dir, "run.json"), run_json)

        # --- META-пломба с хэшами тел (кроме самого журнала — само-ссылка запрещена)
        deliverables = sorted(task["deliverable_paths"])
        files_map = {}
        for rel in deliverables:
            if rel.endswith("receipts.jsonl") or rel.endswith("receipts.jsonl.head"):
                continue
            with open(os.path.join(bubble, rel), "rb") as f:
                files_map[rel] = sha(f.read())
        log.mint(kind="META", op="deliverables", files=files_map)
        # копия журнала + якорь в пузырь — свидетельство несёт свою цепь (с пломбой, без handoff)
        shutil.copy2(log_path, os.path.join(bubble, deliver_dir, "receipts.jsonl"))
        shutil.copy2(log_path + ".head", os.path.join(bubble, deliver_dir, "receipts.jsonl.head"))

        # --- дифф-граница: состав == deliverables (честно, до файла)
        actual = sorted(status_all(bubble))
        if actual != deliverables:
            verdict.update(reason=f"дифф ≠ декрете: лишнее {set(actual) - set(deliverables)}, "
                                 f"недостающее {set(deliverables) - set(actual)}")
            raise RuntimeError(verdict["reason"])

        log.mint(kind="META", op="handoff", to="проверяющий",
                 mode="полный", journal=deliver_dir + "/receipts.jsonl")

        # --- вердикт сухого прогона
        chain_ok, chain_msg = log.verify_chain()
        if not chain_ok:
            raise RuntimeError(f"цепь цела = {chain_ok}: {chain_msg}")
        verdict.update(verdict="VERIFIED", фаз=summary, head=log.head()[:16],
                       deliverables=deliverables, reason="пузырь + аудит + приёмка + границы — зелёные")

        # --- live: посадка Git Data API (§9 пакета) + PR + диспатч проверяющего
        if args.live:
            if not token:
                raise RuntimeError("live требует GT в env")
            head_sha, base_tree = git_v(args.repo, "rumu")
            if head_sha != base_sha:
                raise RuntimeError(f"дом жил без тебя: origin/rumu={head_sha[:12]} != база пузыря {base_sha[:12]}")
            blob_shas = {}
            for rel in deliverables:
                with open(os.path.join(bubble, rel), "rb") as f:
                    blob_shas[rel] = api("POST", "git/blobs", token,
                                         {"content": f.read().decode("utf-8"), "encoding": "utf-8"})["sha"]
            tree = api("POST", "git/trees", token,
                       {"base_tree": base_tree,
                        "tree": [{"path": p, "mode": "100644", "type": "blob", "sha": s}
                                 for p, s in blob_shas.items()]})
            msg = (f"РУНТАЙМ {task['id']} «{task['title']}» · живой прогон MVA-H в пузыре "
                   f"(диспетчер → исполнитель MVA-R/0.1 → приёмка → аудит клямс 0 фабрикаций) · "
                   f"свидетельство {deliver_dir} · база {base_sha[:12]} · REVE=РЕВО")
            commit = api("POST", "git/commits", token,
                         {"message": msg, "tree": tree["sha"], "parents": [head_sha]})
            try:
                api("POST", "git/refs", token, {"ref": f"refs/heads/{branch}", "sha": commit["sha"]})
            except RuntimeError:
                branch = f"{branch}-{int(time.time())}"  # ветка хода уже занята — ход не повторяем, суффикс
                api("POST", "git/refs", token, {"ref": f"refs/heads/{branch}", "sha": commit["sha"]})
            body = [
                f"**Задача:** `{task['id']}` — {task['title']} · протокол {PROTO}",
                f"**База:** `{base_sha[:12]}` · **Цепь receipts:** цела, голова `{log.head()[:16]}` "
                f"({len(log.records)} записей) · **Фабрикаций/ложных клямс:** 0/0 (механический Auditor)",
                "",
                "**Фазы живого прогона:** " + ", ".join(
                    f"{k} {'✅' if v.get('pass') else '🔴'}" for k, v in summary.items()),
                "",
                "**Приёмка:** " + "; ".join(f"`{a['cmd']}` → exit {a['exit']}" for a in acc_results),
                "",
                "**Независимая проверка** (CI-проверяющий придёт комментарием; воспроизводство руками):",
                "",
                "```bash",
                f"python3 harness/проверяющий.py --mode полный --task harness/задачи/{task['id']}.json --repo .",
                "```",
                "",
                f"Границы честно: слот исполнителя этой декреты — `{task.get('executor', 'harness/исполнитель.py')}` "
                + ("LLM за ABI, вне TCB: клямсы гейтятся механикой; модель направлена на декреты, не на планирование"
                   if "llm" in task.get("executor", "") else
                   "исполнитель детерминирован декретой")
                + "; exec пузыря без seccomp (прод = контейнер). Декрета-задача: "
                f"`harness/задачи/{task['id']}.json` — слово, не работа диспетчера.",
            ]
            pr = api("POST", "pulls", token,
                     {"title": f"РУНТАЙМ {task['id']} «{task['title']}»: живое свидетельство MVA-H "
                               f"(диспетчер→исполнитель→проверяющий)",
                      "head": branch, "base": "rumu", "body": "\n".join(body)})
            verdict.update(pr=pr["number"], pr_url=pr["html_url"], branch=branch, commit=commit["sha"][:12])
            # передать независимому проверяющему: диспатч CI-верификатора
            try:
                api("POST", "actions/workflows/harness-verifier.yml/dispatches", token,
                    {"ref": "rumu", "inputs": {"task_id": task["id"], "pr_number": str(pr["number"])}})
                verdict["verifier_dispatched"] = True
            except Exception as e:  # noqa: BLE001
                verdict["verifier_dispatched"] = False
                verdict["verifier_note"] = f"диспатч проверяющего не ушёл: {e}"
    except Exception as e:  # noqa: BLE001
        verdict["verdict"] = "FAILED"
        verdict["receipts_в_цепи"] = len(getattr(locals().get("log", None), "records", []) or [])
        if not verdict.get("reason"):
            verdict["reason"] = f"{type(e).__name__}: {e}"
    finally:
        try:
            ex.kill()
        except NameError:
            pass
        if not args.keep:
            run(["git", "-C", args.repo, "worktree", "remove", "--force", bubble], check=False)
        run(["git", "-C", args.repo, "worktree", "prune"], check=False)
        print(json.dumps(verdict, ensure_ascii=False, indent=1))
        os.makedirs("/tmp/mvah-verdicts", exist_ok=True)
        with open(f"/tmp/mvah-verdicts/{task['id']}-{int(time.time())}.json", "w", encoding="utf-8") as f:
            json.dump(verdict, f, ensure_ascii=False, indent=1)
        shutil.rmtree(run_dir, ignore_errors=True)

    sys.exit(0 if verdict["verdict"] == "VERIFIED" else 1)


if __name__ == "__main__":
    main()
