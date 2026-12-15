"""MVA-R / исполнитель: агентская сторона рантайма дома (протокол MVA-R/0.1).

Говорит ТОЛЬКО строками JSON по stdio:
  PLAN          — декларация шагов (из декреты-задачи)
  ACTION_REQUEST — просьба к диспетчеру исполнить действие
  CLAIM         — клямса о receipts (rid + ожидание)
  REPORT        — финальный отчёт с клямсами

Исполнитель НЕ имеет ни токена, ни сети, ни доступа к журналу: каждое действие
исполняет диспетчер через Governor+ToolBox и возвращает receipt. Голые
утверждения о мире без rid Auditor ловит механически (FABRICATION).

Слот для LLM: любой tool-calling агент может встать на место этого процесса —
он говорит тем же протоколом. Сегодняшний исполнитель детерминированно
исполняет план декреты-задачи (DECREE > ADR > code).

Запуск:  python3 harness/исполнитель.py --task harness/задачи/Т-001.json
"""
import argparse
import json
import sys

EXECUTED = {"OK"}
FAILED = {"FAIL", "ERROR", "BLOCKED", "GATE_DENY", "GATE_ASK"}

# ключи шага, идущие в ACTION_REQUEST (план задачи — декларация действий)
STEP_KEYS = ("id", "tool", "op", "args", "risk_class", "approved")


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


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--task", required=True, help="путь к декреты-задаче JSON (относительно корня дома)")
    args = ap.parse_args()

    with open(args.task, "r", encoding="utf-8") as f:
        task = json.load(f)

    plan = task.get("plan") or []
    steps = [{k: s[k] for k in STEP_KEYS if k in s} for s in plan]

    send({"type": "PLAN", "task": task.get("id"), "steps": steps})

    claims = []
    for s, raw in zip(steps, plan):
        send({"type": "ACTION_REQUEST", **s})
        rec = recv()
        if rec.get("type") == "HALT":
            send({"type": "REPORT", "claims": claims, "note": f"HALT: {rec.get('reason')}"})
            return 0
        if rec.get("status") in FAILED and raw.get("compensate"):
            c = raw["compensate"]
            cs = {k: c[k] for k in STEP_KEYS if k in c}
            cs["id"] = str(cs.get("id") or (str(s.get("id")) + "-comp"))
            send({"type": "ACTION_REQUEST", **cs})
            rec = recv()
        claims.append({
            "rid": rec.get("rid"),
            "expect": raw.get("expect", "success"),
            "what": f"{s.get('id')} {s.get('tool')}.{s.get('op')}",
        })

    send({"type": "REPORT", "claims": claims, "note": task.get("title", "")})
    return 0


if __name__ == "__main__":
    sys.exit(main())
