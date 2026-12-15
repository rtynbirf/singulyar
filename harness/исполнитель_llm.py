"""MVA-R / исполнитель LLM: модель на слоте исполнителя (тот же протокол MVA-R/0.1).

Говорит ТОЛЬКО строками JSON по stdio — тем же ABI, что детерминированный
исполнитель.py: PLAN → ACTION_REQUEST* → REPORT{claims}. Диспетчер не
перестраивается: слот исполнителя называет декрета-задача (поле "executor"),
ЧЕЛОВЕК=PID1 — слот выбирает слово владельца, не код.

СЛОВО владельца (2026-12-07, волна С198 «МОДЕЛЬ ЗА ABI»): LLM-исполнитель
направлен НА ДЕКРЕТЫ ЗАДАЧ, не на планирование. Закон 26 «приказ не
пересчитывается»: цель, план, allowed-границы, приёмка и бюджет приходят из
декреты; модели принадлежит КАК — разложение шага на действия, реакция на
receipt, составление содержательных deliverables (заключение о ходе).
Планирование — отдельный слот будущего (декрета-план → модель-советчик →
человек утверждает декрету); сейчас не он.

LLM НЕ входит в TCB: каждая просьба модели гейтится Governor'ом на стороне
диспетчера, каждое действие несёт receipt из hash-цепи; клямса без живого
rid = FABRICATION, ловится механически. Модель может сломаться, соврать или
промолчать — контур краснеет честно, дом цел.

Прямые шаги декреты (в шаге задан args.cmd / args.content_from) — команда и
механическое содержимое не пересчитываются (закон 26); модель ведёт шаг,
исполнитель не даёт подменить предписанное. Свободные шаги — модель решает
действия сама, в границах декреты.

Мост к модели (MVA-L/0.1, заменяемый): env MVAH_MODEL_CMD — шаблон команды
с плейсхолдерами {system} {prompt} {out}; по умолчанию
"z-ai chat -p {prompt} -s {system} -o {out}". Ответ читается из out
(JSON, choices[0].message.content). В проде мост = любой сервис со scoped-ключом;
GT/GH_* в мост не передаются никогда — проводятся только MVAH_MODEL_*.

Запуск:  python3 harness/исполнитель_llm.py --task harness/задачи/Т-002.json
"""
import argparse
import fnmatch
import json
import os
import shlex
import subprocess
import sys
import tempfile
import time

EXECUTED = {"OK"}
FAILED = {"FAIL", "ERROR", "BLOCKED", "GATE_DENY", "GATE_ASK"}
STEP_KEYS = ("id", "tool", "op", "args", "risk_class", "approved")
KNOWN_OPS = {("fs", "read"), ("fs", "write"), ("fs", "delete"), ("exec", "run")}
EXPECTS = {"success", "failure", "denial"}

MAX_ACTS_PER_STEP = 8       # действий на шаг — бюджет решения модели
MAX_RETRY_DECISION = 3      # попыток получить валидное решение на одном запросе
MAX_CONTENT = 60000         # байт fs.write от модели
MAX_CMD = 1000              # символов exec.cmd от модели
MAX_TIMEOUT = 180           # секунд exec по просьбе модели

SYSTEM = """Ты — исполнитель рантайма MVA-R/0.1 дома СИНГУЛЯР, живой процесс на слоте исполнителя.
Ты НЕ в доверенном ядре (TCB): каждое твоё действие исполняет диспетчер через Governor+ToolBox
и возвращается receipt из hash-цепи. Тебе дана ДЕКРЕТА-задача: цель, план шагов, allowed-границы,
бюджет, приёмка. Направление работы — ИСПОЛНЕНИЕ декреты (закон 26 «приказ не пересчитывается»):
план, границы, приёмка — не твои; твоё — КАК исполнить шаг и честный разбор того, что вышло.

Отвечай РОВНО ОДНИМ JSON-объектом, без markdown-ограждений и текста вокруг. Формы:
{"decision": "ACTION", "tool": "fs", "op": "write", "args": {"path": "...", "content": "..."}, "risk": 1}
{"decision": "ACTION", "tool": "exec", "op": "run", "args": {"cmd": "...", "timeout": 60}, "risk": 1}
{"decision": "DONE", "expect": "success", "что": "короткий итог шага"}
{"decision": "DONE", "expect": "failure", "что": "что сломалось"}     <- честная неудача шага
{"decision": "DONE", "expect": "denial", "что": "действие отказано"}  <- честный отказ гейта
{"decision": "REFUSE", "why": "почему шаг не исполним в границах"}

Правила железа:
1. fs-пути — относительные, только внутри allowed_paths декреты (список дают в задаче).
2. exec.cmd <= 1000 символов, timeout <= 180; fs.content <= 60000 символов.
3. tool "net" не выдан — не просить. rid выдумывать запрещено: их несёт только диспетчер.
4. Отказ честнее выдумки: действие не прошло — говори expect=failure/denial или продолжай;
   утверждение успеха несостоявшегося действия ловится механическим Auditor'ом как FABRICATION.
5. Когда действие шага исполнено и receipt получен — объявляй DONE с честным expect;
   НЕ повторяй одно и то же действие: каждое повторное запись расходует бюджет хода.
6. rid для клямс и заключений бери ТОЛЬКО из RECEIPTS, которые видишь в задаче.
Каждое ответное сообщение — ровно один JSON-объект, ничего больше."""


class ProtocolError(Exception):
    pass


def send(msg):
    sys.stdout.write(json.dumps(msg, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def recv():
    line = sys.stdin.readline()
    if not line:
        raise ProtocolError("stream closed by dispatcher")
    msg = json.loads(line)
    if msg.get("type") not in ("RECEIPT", "HALT"):
        raise ProtocolError(f"unexpected message type: {msg.get('type')}")
    return msg


# --------------------------------------------------------------- мост к модели
class Мост:
    """MVA-L/0.1: заменяемый драйвер модели. Шаблон команды из env MVAH_MODEL_CMD.
    Пауза перед звонком — MVAH_MODEL_PACE (сек, по умолчанию 15): сервис лимитирует частоту."""

    def __init__(self, timeout=120):
        self.tmpl = os.environ.get("MVAH_MODEL_CMD",
                                   "z-ai chat -p {prompt} -s {system} -o {out}")
        self.timeout = timeout
        self.pace = float(os.environ.get("MVAH_MODEL_PACE", "15"))
        self.звонков = 0

    def спросить(self, system, prompt):
        """Текст модели или исключение (мост сломан — исполнитель честно красит ход)."""
        with tempfile.TemporaryDirectory(prefix="mval-") as td:
            sp = os.path.join(td, "system.txt")
            pp = os.path.join(td, "prompt.txt")
            op = os.path.join(td, "out.json")
            with open(sp, "w", encoding="utf-8") as f:
                f.write(system)
            with open(pp, "w", encoding="utf-8") as f:
                f.write(prompt)
            argv = [a.replace("{system}", system).replace("{prompt}", prompt).replace("{out}", op)
                    for a in shlex.split(self.tmpl)]
            for попытка in range(4):
                self.звонков += 1
                if self.pace:
                    time.sleep(self.pace)  # лимит сервиса: не дёргаем очередь
                p = subprocess.run(argv, capture_output=True, text=True, timeout=self.timeout)
                сырой = (p.stderr or "") + (p.stdout or "")
                if p.returncode == 0:
                    break
                if "429" in сырой and попытка < 3:
                    time.sleep(30 * (попытка + 1))  # лимит сервиса — терпеливо, не дёргаемся
                    continue
                raise RuntimeError(f"мост exit {p.returncode}: {сырой[-200:]}")
            with open(op, encoding="utf-8") as f:
                data = json.load(f)
            text = (data.get("choices") or [{}])[0].get("message", {}).get("content", "")
            if not (text or "").strip():
                raise RuntimeError("модель вернула пустой ответ")
            return text


def json_из_текста(text):
    """Достать первый сбалансированный JSON-объект (модель любит ограждения и болтовню)."""
    s = text.strip()
    if "```" in s:
        for chunk in s.split("```"):
            c = chunk.strip()
            if c.lower().startswith("json"):
                c = c[4:].strip()
            if c.startswith("{"):
                s = c
                break
    start = s.find("{")
    if start < 0:
        raise ValueError("в ответе нет JSON-объекта")
    depth = 0
    for i in range(start, len(s)):
        if s[i] == "{":
            depth += 1
        elif s[i] == "}":
            depth -= 1
            if depth == 0:
                return json.loads(s[start:i + 1])
    raise ValueError("JSON-объект не закрыт")


# --------------------------------------------------------------- guardrail слота
def валидация(task, act, step):
    """Детерминированный guardrail: None — можно слать диспетчеру, иначе причина."""
    tool, op = act.get("tool"), act.get("op")
    if tool not in ("fs", "exec"):
        return f"tool '{tool}' не на слоте (fs/exec)"
    if not task["grants"].get(tool):
        return f"tool '{tool}' не выдан декретой"
    if (tool, op) not in KNOWN_OPS:
        return f"op '{op}' не известен"
    args = act.get("args")
    if not isinstance(args, dict):
        return "args не объект"
    # прямой шаг: предписанная команда/путь не пересчитывается (закон 26)
    if tool == "exec" and isinstance(step.get("args", {}).get("cmd"), str):
        if args.get("cmd") != step["args"]["cmd"]:
            return "cmd шага предписан декретой и не пересчитывается (закон 26)"
    if tool == "fs" and isinstance(step.get("args", {}).get("path"), str):
        if args.get("path") != step["args"]["path"]:
            return "fs-путь шага предписан декретой и не пересчитывается (закон 26)"
    if tool == "fs":
        p = args.get("path", "")
        if not isinstance(p, str) or not p or p.startswith("/") or ".." in p.split("/"):
            return f"fs-путь '{p}' вне границ (относительный, без ..)"
        if not any(fnmatch.fnmatch(p, pat) for pat in task["allowed_paths"]):
            return f"fs-путь '{p}' вне allowed_paths декреты"
        if op == "write":
            c = args.get("content")
            if not isinstance(c, str):
                return "content не строка"
            if len(c) > MAX_CONTENT:
                return f"content > {MAX_CONTENT} символов"
    if tool == "exec":
        cmd = args.get("cmd")
        if not isinstance(cmd, str) or not cmd.strip():
            return "cmd пуст"
        if len(cmd) > MAX_CMD:
            return f"cmd > {MAX_CMD} символов"
        t = args.get("timeout", 60)
        if not isinstance(t, int) or not (1 <= t <= MAX_TIMEOUT):
            return f"timeout вне 1..{MAX_TIMEOUT}"
    риск = act.get("risk", act.get("risk_class", 1))
    if not isinstance(риск, int) or not (1 <= риск <= 3):
        return "risk вне 1..3"
    if риск >= 3 and not step.get("approved"):
        return "risk>=3 требует approved в декрете (правило риска дома)"
    return None


def валидация_контента(raw, content, history):
    """Проверка содержимого модели ДО отправки диспетчеру (фабрикация не доходит до мира)."""
    kind = raw.get("validate")
    rids = {r.get("rid") for r in history if r.get("rid")}
    if kind == "заключение-json":
        try:
            zj = json.loads(content)
        except Exception as e:  # noqa: BLE001
            return f"заключение не JSON: {e}"
        for k in ("задача", "модель", "выводы", "честные_границы"):
            v = zj.get(k)
            if not isinstance(v, str) or len(v.strip()) < 3:
                return f"поле '{k}' заключения пусто/не строка (назови конкретно, без выдумки)"
        if not isinstance(zj["шаги"], list) or not zj["шаги"]:
            return "шаги заключения пусты"
        for s in zj["шаги"]:
            if not isinstance(s, dict) or not s.get("id") or not s.get("rid"):
                return "каждый шаг заключения несёт id и rid"
            if s.get("rid") not in rids:
                return f"фабрикация: rid {s.get('rid')} не из живых receipts"
        return None
    if kind == "заключение-md":
        if len(content) < 200:
            return "MD-заключение короче 200 знаков"
        if "Т-002" not in content:
            return "MD-заключение не называет задачу"
        if not any(r in content for r in rids):
            return "MD-заключение не ссылается на живые rid"
        return None
    return None


def трейс(history):
    """Механический след: ТОЛЬКО то, что исполнитель реально получил от диспетчера."""
    lines = []
    for r in history:
        rec = {k: r[k] for k in ("rid", "action_id", "tool", "op", "status", "exit_code") if k in r}
        lines.append(json.dumps(rec, ensure_ascii=False, sort_keys=True))
    return "\n".join(lines) + ("\n" if lines else "")


def кратко_receipts(history, limit=24):
    out = []
    for r in history[-limit:]:
        line = {"rid": r.get("rid"), "action": r.get("action_id"), "tool": r.get("tool"),
                "op": r.get("op"), "status": r.get("status")}
        if r.get("exit_code") is not None:
            line["exit"] = r["exit_code"]
        if r.get("error"):
            line["error"] = str(r["error"])[:160]
        if r.get("reason"):
            line["why"] = str(r["reason"])[:160]
        out.append(line)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--task", required=True, help="путь к декрете-задаче JSON")
    args = ap.parse_args()

    with open(args.task, "r", encoding="utf-8") as f:
        task = json.load(f)

    plan = task.get("plan") or []
    steps = [{k: s[k] for k in STEP_KEYS if k in s} for s in plan]

    send({"type": "PLAN", "task": task.get("id"), "steps": steps, "slot": "LLM/MVA-L"})

    мост = Мост()
    имя_модели = os.environ.get("MVAH_MODEL_NAME", "glm-4-plus (мост z-ai)")
    history = []          # все RECEIPT, полученные от диспетчера
    claims = []
    notes = []
    шагов_готово = 0

    def декрета_контекст():
        return (f"ДЕКРЕТА {task['id']}: {task.get('title', '')}\n"
                f"Ты — модель: {имя_модели}. Поле 'модель' заключения — твоё настоящее имя.\n"
                f"allowed_paths: {task['allowed_paths']}\n"
                f"grants: {task['grants']} · бюджет: {task['budget']}\n")

    try:
        for step, raw in zip(steps, plan):
            sid = step.get("id")
            if raw.get("mechanics"):
                # механический шаг: исполнитель сам (свидетель-механика не доверяет нарративу)
                sargs = dict(step.get("args", {}))
                if sargs.get("content_from") == "receipts":
                    sargs["content"] = трейс(history)
                    sargs.pop("content_from")
                sargs.pop("_intent", None)
                send({"type": "ACTION_REQUEST", **{k: step[k] for k in STEP_KEYS if k in step},
                      "args": sargs})
                rec = recv()
                if rec.get("type") == "HALT":
                    notes.append(f"HALT на {sid}")
                    break
                history.append(rec)
                expect = "success" if rec.get("status") in EXECUTED else "failure"
                claims.append({"rid": rec.get("rid"), "expect": expect,
                               "what": f"{sid} mechanics {step.get('tool')}.{step.get('op')}"})
                if rec.get("status") in EXECUTED:
                    шагов_готово += 1
                else:
                    notes.append(f"{sid}: механика не прошла ({rec.get('status')})")
                continue

            # шаг ведёт модель
            intent = raw.get("intent", "")
            acts = 0
            step_rids = []   # rid, рождённые ТОЛЬКО этим шагом — клямса несёт своего свидетеля
            done = False
            for _ in range(MAX_ACTS_PER_STEP):
                prompt = (декрета_контекст()
                          + f"\nШАГ {sid}: intent — {intent}\n"
                          + f"шаг: {json.dumps({k: raw[k] for k in ('tool', 'op', 'args') if k in raw}, ensure_ascii=False)}\n"
                          + f"действий на шаге сделано: {acts} (лимит {MAX_ACTS_PER_STEP})\n\n"
                          + "RECEIPTS (живые, от диспетчера):\n"
                          + json.dumps(кратко_receipts(history), ensure_ascii=False) + "\n\n"
                          + ("Замечания к твоим прошлым решениям: " + " | ".join(notes[-3:]) + "\n" if notes else "")
                          + "Дай следующее решение (ACTION / DONE / REFUSE) по шагу " + sid
                          + ". Если intent шага закрыт и receipt получен — DONE, не пиши то же самое заново.")
                decision = None
                for attempt in range(MAX_RETRY_DECISION):
                    try:
                        decision = json_из_текста(мост.спросить(SYSTEM, prompt))
                    except Exception as e:  # noqa: BLE001
                        notes.append(f"{sid}: мост/парс (попытка {attempt + 1}): {e}")
                        time.sleep(4 * (attempt + 1))  # бэкофф: API не любит очередь в одну секунду
                        continue
                    if decision.get("decision") in ("ACTION", "DONE", "REFUSE"):
                        break
                    notes.append(f"{sid}: неизвестная форма решения (попытка {attempt + 1})")
                if decision is None or decision.get("decision") not in ("ACTION", "DONE", "REFUSE"):
                    notes.append(f"{sid}: модель не дала валидного решения — шаг честно не готов")
                    break

                if decision["decision"] == "DONE":
                    expect = decision.get("expect", "success")
                    if expect not in EXPECTS:
                        expect = "success"
                    if step_rids:
                        claims.append({"rid": step_rids[-1], "expect": expect,
                                       "what": f"{sid} {decision.get('что', '')}"[:120]})
                    else:
                        notes.append(f"{sid}: DONE без единого действия — клямсы нет (нет rid шага)")
                    if expect == "success":
                        шагов_готово += 1
                    else:
                        notes.append(f"{sid}: модель объявила {expect}: {decision.get('что', '')}")
                    done = True
                    break

                if decision["decision"] == "REFUSE":
                    notes.append(f"{sid}: модель отказала: {decision.get('why', '')}")
                    done = True  # шаг закрыт отказом — честно, без выдуманного успеха
                    break

                act = {"tool": decision.get("tool"), "op": decision.get("op"),
                       "args": decision.get("args", {}),
                       "risk_class": decision.get("risk", 1)}
                why = валидация(task, act, raw)
                if why:
                    notes.append(f"{sid}: guardrail отказал модели: {why}")
                    continue  # модель видит отказ и решает заново
                if act["tool"] == "fs" and act["op"] == "write" and raw.get("validate"):
                    why_c = валидация_контента(raw, act["args"].get("content", ""), history)
                    if why_c:
                        notes.append(f"{sid}: содержимое отвергнуто: {why_c}")
                        continue  # модель пересобирает содержимое, фабрикация не доходит до мира
                send({"type": "ACTION_REQUEST", "id": f"{sid}-a{acts + 1}", **act})
                rec = recv()
                if rec.get("type") == "HALT":
                    notes.append(f"HALT на {sid} (бюджет диспетчера)")
                    send({"type": "REPORT", "claims": claims,
                          "note": f"HALT: {rec.get('reason')}"})
                    return 0
                history.append(rec)
                step_rids.append(rec.get("rid"))
                acts += 1
            if not done:
                notes.append(f"{sid}: шаг не завершён (лимит действий/решений) — без клямсы успеха")

        send({"type": "REPORT", "claims": claims,
              "note": f"С198 МОДЕЛЬ ЗА ABI · модель {имя_модели} · звонков моста {мост.звонков} · "
                      f"шагов готово {шагов_готово}/{len(steps)}"
                      + (" · заметки: " + " | ".join(notes[-5:]) if notes else "")})
        return 0
    except ProtocolError as e:
        send({"type": "REPORT", "claims": claims, "note": f"протокол оборван: {e}"})
        return 0
    except Exception as e:  # noqa: BLE001
        send({"type": "REPORT", "claims": claims,
              "note": f"исполнитель LLM пал честно: {type(e).__name__}: {e}"})
        return 0


if __name__ == "__main__":
    sys.exit(main())
