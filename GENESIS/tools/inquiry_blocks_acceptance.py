#!/usr/bin/env python3
"""Мини-приёмка inquiry_blocks.json по чек-листу COGNITIVE_CYCLE_STANDARD.md §8.

Версия для ветки GENESIS: пути относительные, запускается из корня склада:
    python3 GENESIS/tools/inquiry_blocks_acceptance.py
Словарь статусов — канонический GENESIS/knowledge_statuses.json (СПМ · В).
Дополнительно проверяет, что все СВЯЗИ резолвятся (узлы atlas.json / файлы ветки).
"""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CATALOG = ROOT / "GENESIS" / "inquiry_blocks.json"
STATUSES = ROOT / "GENESIS" / "knowledge_statuses.json"

ALLOWED_STATUS_IDS = {s["id"] for s in json.load(open(STATUSES, encoding="utf-8"))["statuses"]}

REQUIRED_FIELDS = ["id", "title", "foundation", "atlas_nodes", "age", "context",
                   "question", "see", "hypotheses", "how_people_knew",
                   "check_yourself", "connections", "my_understanding"]
BANNED_LEXICS = ["неправильно", "неверно", "ошибка ребёнка", "тест", "оценка ребёнка",
                 "балл", "рейтинг", "правильный ответ"]
PLACEHOLDER_PATTERNS = ["TODO", "XXX", "【", "undefined", "NaN", "待补充"]

def main() -> int:
    data = json.load(open(CATALOG, encoding="utf-8"))
    checks = []

    def check(name: str, ok: bool, detail: str = "") -> None:
        checks.append((name, ok, detail))

    check("JSON валиден", True, f"{len(data['blocks'])} блока(ов), версия {data['version']}")
    check("statuses_source указан", data["statuses_source"] == "knowledge_statuses.json v1.0.0 (СПМ · В)")

    atlas = json.load(open(ROOT / "GENESIS" / "atlas.json", encoding="utf-8"))
    node_ids = {n["id"] for n in atlas["nodes"]}

    for block in data["blocks"]:
        bid = block.get("id", "?")
        missing = [f for f in REQUIRED_FIELDS if f not in block or block[f] in (None, "", [])]
        check(f"[{bid}] все обязательные поля", not missing, ", ".join(missing) if missing else "9 полей + паспорт")
        check(f"[{bid}] id блока", bool(re.fullmatch(r"inq-\d{2}-[a-z0-9\-]+", bid)))

        # Статусы: только из канонического словаря; блок без статусов не принимается
        sts = [s.get("status") for s in block.get("see", []) + block.get("how_people_knew", [])]
        bad = [s for s in sts if s not in ALLOWED_STATUS_IDS]
        check(f"[{bid}] статусы из словаря СПМ (блок без статусов не принимается)",
              len(sts) > 0 and not bad, f"{len(sts)} утверждений" + (f"; невалидные: {bad}" if bad else ""))

        # ВОПРОС без ответа: вопрос заканчивается «?»
        q = block["question"]
        check(f"[{bid}] ВОПРОС — вопрос", q.strip().endswith("?"))

        # Гипотезы равноправны: 2-3, без пометок верности
        hyps = block["hypotheses"]
        marked = [h for h in hyps if re.search(r"\(верн|неверн|правильн", h.lower())]
        check(f"[{bid}] гипотезы: 2-3, равноправны", 2 <= len(hyps) <= 3 and not marked,
              f"{len(hyps)} шт.")

        # ПРОВЕРЬ САМ: activity + limits оба честные
        cy = block["check_yourself"]
        check(f"[{bid}] ПРОВЕРЬ САМ: activity + limits",
              len(cy.get("activity", "")) > 40 and "перепровер" in cy.get("limits", ""))

        # СВЯЗИ: каждая с «почему», не пустые, и все резолвятся (узлы/файлы ветки)
        conns = block["connections"]
        check(f"[{bid}] СВЯЗИ с обоснованием", len(conns) >= 1 and all(c.get("why") for c in conns),
              f"{len(conns)} связи(ей)")
        broken = []
        for c in conns:
            to = c.get("to", "")
            if to.startswith("atlas: "):
                if to.split("atlas: ")[1] not in node_ids:
                    broken.append(to)
                continue
            if not (ROOT / "GENESIS" / to.split(" §")[0]).exists():
                broken.append(to)
        check(f"[{bid}] СВЯЗИ резолвятся на ветке", not broken, ", ".join(broken) if broken else "все цели существуют")

        # МОЁ ПОНИМАНИЕ: приглашение, не вывод
        mu = block["my_understanding"]
        check(f"[{bid}] МОЁ ПОНИМАНИЕ — приглашение",
              "не заполняет" in mu.get("rule", "") and mu.get("prompt", "").strip().endswith("?"))

        # Запрещённая лексика (красные линии §7)
        text = json.dumps(block, ensure_ascii=False).lower()
        banned = [w for w in BANNED_LEXICS if w in text]
        check(f"[{bid}] запрещённая лексика отсутствует", not banned, ", ".join(banned) if banned else "чисто")

        # Заглушки/плейсхолдеры
        ph = [p for p in PLACEHOLDER_PATTERNS if p in text]
        check(f"[{bid}] плейсхолдеров нет", not ph, ", ".join(ph) if ph else "чисто")

    width = max(len(n) for n, _, _ in checks)
    failed = 0
    for name, ok, detail in checks:
        print(f"{'PASS' if ok else 'FAIL'}  {name.ljust(width)}  {detail}")
        failed += (not ok)
    print(f"\nИтог: {len(checks) - failed}/{len(checks)} PASS")
    return 1 if failed else 0

if __name__ == "__main__":
    sys.exit(main())
