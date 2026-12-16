#!/usr/bin/env python3
"""Сборка и приёмка сценария СПМ-001 (Радуга на мыльной плёнке).

Делает три вещи:
1. Валидирует канонический JSON по минимальному контракту сценария
   (GENESIS/SPM_SYSTEMA_PODDERZHKI_MYSHLENIYA.md, раздел 12) и по атласу:
   шаги цикла, статусы знания, подсказки, двери на узлы атласа, источники.
2. Инъектирует канонический JSON во встроенную копию (script#spm-fallback)
   внутри HTML-плеера — офлайн-копия генерируется из того же источника,
   ручные независимые копии запрещены (правило ТЗ стабилизации).
3. Проверяет дрейф встроенной копии (--check не меняет файлы).

Вывод — машиночитаемые строки KEY=VALUE.

Использование:
  python3 tools/build_spm_scenario.py           # проверить и пересобрать копию
  python3 tools/build_spm_scenario.py --check   # только проверить, ничего не менять
"""
import json
import os
import re
import sys

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # GENESIS/
JSON_PATH = os.path.join(BASE, "scenarios", "spm-001-soap-film-rainbow.json")
HTML_PATH = os.path.join(BASE, "scenarios", "spm-001-soap-film-rainbow.html")
ATLAS_PATH = os.path.join(BASE, "atlas.json")
CHECK_ONLY = "--check" in sys.argv

REQUIRED_TOP = [
    "id", "schema", "version", "title", "question", "status", "age", "goal",
    "entry_node", "linked_nodes", "statuses", "steps", "experiment",
    "misconceptions", "hints", "feedback", "privacy", "sources",
]
REQUIRED_STEP = ["id", "cycle", "name", "lead", "direct"]
CYCLE_ORDER = ["notice", "wonder", "hypothesize", "connect", "verify",
               "explain", "limit", "transfer", "door"]
errors = []


def kv(k, v):
    print(f"{k}={v}")


def err(msg):
    errors.append(msg)


def main():
    # 1. JSON валиден и безопасен
    try:
        data = open(JSON_PATH, encoding="utf-8").read()
        d = json.loads(data)
        kv("json_valid", "true")
    except Exception as e:
        kv("json_valid", "false")
        kv("error", str(e))
        sys.exit(2)
    if "</script" in data.lower():
        err("опасное содержимое: закрывающий тег script внутри данных")

    # 1a. Плеер (нужен для белого списка ссылок и встроенной копии)
    html = ""
    try:
        html = open(HTML_PATH, encoding="utf-8").read()
    except FileNotFoundError:
        err("HTML плеера не найден")

    # 2. Контракт верхнего уровня
    for f in REQUIRED_TOP:
        if f not in d:
            err(f"нет обязательного поля {f}")
    kv("id", d.get("id", "?"))
    kv("version", d.get("version", "?"))
    kv("scenario_status", d.get("status", "?"))
    kv("schema", d.get("schema", "?"))
    if d.get("id") != "spm-001":
        err("id должен быть spm-001")

    # 3. Статусы знания (словарь §5)
    st_ids = [s.get("id") for s in d.get("statuses", [])]
    kv("statuses", len(st_ids))
    for need in ("observation", "data", "hypothesis", "model", "established", "historical", "analogy"):
        if need not in st_ids:
            err(f"в словаре статусов нет {need}")

    # 4. Девять шагов цикла §2
    steps = d.get("steps", [])
    ids = [s.get("id") for s in steps]
    kv("steps", len(steps))
    if ids != CYCLE_ORDER:
        err(f"порядок шагов нарушен: {ids}")
    for s in steps:
        for f in REQUIRED_STEP:
            if f not in s:
                err(f"шаг {s.get('id')}: нет поля {f}")
    if len(steps) != 9:
        err("шагов должно быть девять")

    # 5. Гипотезы: у каждой — ответ, проверка, подсказка; без публичной метки ошибки
    hyp = [s for s in steps if s.get("id") == "hypothesize"][0].get("hypotheses", [])
    kinds = {}
    for h in hyp:
        for f in ("id", "kind", "text", "response", "check", "hint"):
            if f not in h:
                err(f"гипотеза {h.get('id')}: нет поля {f}")
        kinds[h.get("kind")] = kinds.get(h.get("kind"), 0) + 1
    kv("hypotheses", len(hyp))
    kv("hypothesis_kinds", ",".join(f"{k}:{v}" for k, v in sorted(kinds.items())))
    if kinds.get("misconception", 0) < 2:
        err("как минимум два дружелюбных заблуждения должны присутствовать")

    # 6. Подсказки покрывают все шаги (минимум — 1, максимум не бесконечен)
    hints = d.get("hints", {})
    missing_hints = [sid for sid in CYCLE_ORDER if not hints.get(sid)]
    kv("hints_steps", f"{len(hints)}/{len(CYCLE_ORDER)}")
    if missing_hints:
        err(f"подсказки не заданы для шагов: {missing_hints}")

    # 7. Опыт: возраст, время, материалы, инструкция, риски, альтернатива, ожидания
    ex = d.get("experiment", {})
    for f in ("when", "age", "time", "materials", "instruction", "risks",
              "expected", "confirms", "not_confirms"):
        if f not in ex:
            err(f"в опыте нет поля {f}")
    kv("experiment_risks", len(ex.get("risks", [])))
    kv("experiment_materials", len(ex.get("materials", [])))
    free_paths = [p for s in steps if s.get("id") == "verify"
                  for p in s.get("paths", []) if not p.get("ref")]
    kv("no_equipment_paths", len(free_paths))
    if not free_paths:
        err("нет пути без оборудования")

    # 8. Заблуждения (направление А), перенос (Б), честность статусов (В)
    kv("misconceptions", len(d.get("misconceptions", [])))
    tr = [s for s in steps if s.get("id") == "transfer"][0]
    kv("redline_steps", len(tr.get("redline", [])))
    typed = [r for r in tr.get("redline", []) if r.get("chip")]
    if not typed:
        err("тип связи природы и человека не маркирован (независимое открытие/вдохновение/аналогия)")

    # 9. Статусы в текстах валидны (сценарный status=draft — другой словарь, его не проверяем)
    used = []

    def walk(o, top=False):
        if isinstance(o, dict):
            for k, v in o.items():
                if k == "status" and isinstance(v, str) and not top:
                    used.append(v)
                walk(v)
        elif isinstance(o, list):
            for x in o:
                walk(x)

    walk(d, top=True)
    bad_st = sorted(set(u for u in used if u not in st_ids))
    kv("status_uses", len(used))
    if bad_st:
        err(f"неизвестные статусы в текстах: {bad_st}")

    # 10. Двери и узлы атласа
    try:
        atlas = json.load(open(ATLAS_PATH, encoding="utf-8"))
        node_ids = {n.get("id") for n in atlas.get("nodes", [])}
        kv("atlas_version", atlas.get("version", "?"))
        if d.get("entry_node") not in node_ids:
            err(f"entry_node {d.get('entry_node')} отсутствует в атласе")
        for nid in d.get("linked_nodes", []):
            if nid not in node_ids:
                err(f"linked_node {nid} отсутствует в атласе")
        door = [s for s in steps if s.get("id") == "door"][0]
        door_targets = [x.get("to") for x in door.get("doors", [])]
        bad_doors = [t for t in door_targets if t not in node_ids]
        if bad_doors:
            err(f"двери ведут в несуществующие узлы: {bad_doors}")
        kv("door_targets", len(door_targets))
        # дверь должна совпадать с дверями узла входа в атласе
        entry = [n for n in atlas["nodes"] if n.get("id") == d.get("entry_node")][0]
        mismatch = [t for t in door_targets if t not in entry.get("next", [])]
        if mismatch:
            err(f"двери сценария не совпадают с дверями узла {d['entry_node']}: {mismatch}")
        # тексты дверей совпадают с атласом (не переписываем объяснения коллег)
        for x in door.get("doors", []):
            want = entry.get("doors", {}).get(x.get("to"))
            if want and want != x.get("text"):
                err(f"текст двери {x.get('to')} расходится с атласом")
    except FileNotFoundError:
        err("atlas.json не найден — двери не проверены")

    # 11. Источники: минимум 3, все https, id в белом списке плеера
    src = d.get("sources", [])
    kv("sources", len(src))
    if len(src) < 3:
        err("источников меньше трёх")
    for s in src:
        if "id" not in s:
            err(f"источник без id: {s.get('title')}")
        if not str(s.get("url", "")).startswith("https://"):
            err(f"источник без https: {s.get('title')}")
    # белый список ссылок плеера должен совпадать с JSON (один источник истины)
    allow = {}
    mm = re.search(r"var SRC_OK=\{(.*?)\};", html, flags=re.S)
    if mm:
        allow = dict(re.findall(r'"([a-z0-9\-]+)":\s*"(https://[^"]+)"', mm.group(1)))
    kv("player_allowlist", len(allow))
    for s in src:
        if s.get("id") and allow.get(s.get("id")) != s.get("url"):
            err(f"белый список плеера расходится с JSON для {s.get('id')}")
    if html and not allow:
        err("в плеере не найден белый список ссылок SRC_OK")

    # 12. Встроенная копия: инъекция или проверка дрейфа
    m = re.search(
        r'(<script id="spm-fallback" type="application/json">)(.*?)(</script>)',
        html, flags=re.S,
    )
    if not m:
        kv("embedded_copy", "missing")
        err("нет блока spm-fallback в плеере")
    else:
        minified = json.dumps(d, ensure_ascii=False, separators=(",", ":"))
        drifted = m.group(2) != minified
        kv("embedded_drift", "true" if drifted else "false")
        if drifted and not CHECK_ONLY:
            new_html = html[:m.start()] + m.group(1) + minified + m.group(3) + html[m.end():]
            open(HTML_PATH, "w", encoding="utf-8").write(new_html)
            kv("embedded_copy", "resynced")
        else:
            kv("embedded_copy", "in_sync" if not drifted else "drift_only_check")

    # итог
    kv("errors", len(errors))
    for e in errors:
        kv("error_detail", e)
    kv("result", "ok" if not errors else "FAIL")
    sys.exit(0 if not errors else 1)


if __name__ == "__main__":
    main()
