#!/usr/bin/env python3
"""Общий сборщик и приёмка сценариев СПМ (spm-001 и spm-002).

Делает три вещи:
1. Валидирует канонический JSON каждого сценария по минимальному контракту
   (GENESIS/SPM_SYSTEMA_PODDERZHKI_MYSHLENIYA.md, раздел 12) и по атласу:
   шаги цикла, статусы знания, подсказки, двери на узлы атласа, источники.
   Один и тот же код для всех сценариев — отдельные ветки логики запрещены.
2. Инъектирует канонический JSON во встроенную копию (script#spm-fallback)
   внутри HTML-плеера — офлайн-копия генерируется из того же источника,
   ручные независимые копии запрещены (правило ТЗ стабилизации).
3. Проверяет дрейф встроенной копии (--check не меняет файлы).

Канон статусов: базовый словарь §5 обязателен; мир может объявить расширения
(например, «след» и «реконструкция» глубокого времени), они регистрируются
отдельно и не смешиваются с каноном интерфейса (пять статусов СПМ).

Вывод — машиночитаемые строки KEY=VALUE.

Использование:
  python3 tools/build_spm_scenario.py              # проверить и пересобрать копии
  python3 tools/build_spm_scenario.py --check      # только проверить
  python3 tools/build_spm_scenario.py --only spm-002
"""
import json
import os
import re
import sys

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # GENESIS/
ATLAS_PATH = os.path.join(BASE, "atlas.json")
CHECK_ONLY = "--only" in sys.argv and False  # placeholder, см. ниже

SCENARIOS = [
    {"id": "spm-001", "file": "spm-001-soap-film-rainbow"},
    {"id": "spm-002", "file": "spm-002-deep-time-traces"},
    {"id": "spm-003", "file": "spm-003-vanishing-colors"},
    {"id": "spm-004", "file": "spm-004-blue-sky"},
]

REQUIRED_TOP = [
    "id", "schema", "version", "title", "question", "status", "age", "goal",
    "entry_node", "linked_nodes", "statuses", "steps", "experiment",
    "misconceptions", "hints", "feedback", "privacy", "sources",
]
REQUIRED_STEP = ["id", "cycle", "name", "lead", "direct"]
CYCLE_ORDER = ["notice", "wonder", "hypothesize", "connect", "verify",
               "explain", "limit", "transfer", "door"]
BASE_STATUSES = ("observation", "data", "hypothesis", "model",
                 "established", "historical", "analogy")

ONLY = None
args = list(sys.argv[1:])
if "--only" in args:
    ONLY = args[args.index("--only") + 1]


def kv(k, v):
    print(f"{k}={v}")


def validate(scen, atlas_nodes_by_id, atlas_entry_doors):
    """Полная валидация одного сценария. Возвращает список ошибок."""
    errors = []
    scen_id = scen["id"]
    json_path = os.path.join(BASE, "scenarios", f"{scen['file']}.json")
    html_path = os.path.join(BASE, "scenarios", f"{scen['file']}.html")
    P = lambda k, v: kv(f"[{scen_id}] {k}", v)  # noqa: E731

    # 1. JSON валиден и безопасен
    try:
        data = open(json_path, encoding="utf-8").read()
        d = json.loads(data)
        P("json_valid", "true")
    except Exception as e:
        P("json_valid", "false")
        errors.append(f"json не читается: {e}")
        return errors
    if "</script" in data.lower():
        errors.append("опасное содержимое: закрывающий тег script внутри данных")

    # 1a. Плеер
    html = ""
    try:
        html = open(html_path, encoding="utf-8").read()
    except FileNotFoundError:
        errors.append("HTML плеера не найден")

    # 2. Контракт верхнего уровня
    for f in REQUIRED_TOP:
        if f not in d:
            errors.append(f"нет обязательного поля {f}")
    P("id", d.get("id", "?"))
    P("version", d.get("version", "?"))
    P("scenario_status", d.get("status", "?"))
    P("schema", d.get("schema", "?"))
    if d.get("id") != scen_id:
        errors.append(f"id должен быть {scen_id}")

    # 3. Статусы знания: базовый словарь §5 + объявленные расширения мира
    st_ids = [s.get("id") for s in d.get("statuses", [])]
    P("statuses", len(st_ids))
    for need in BASE_STATUSES:
        if need not in st_ids:
            errors.append(f"в словаре статусов нет {need}")
    extra = [s for s in st_ids if s not in BASE_STATUSES]
    P("statuses_extra", ",".join(extra) if extra else "-")

    # 4. Девять шагов цикла §2
    steps = d.get("steps", [])
    ids = [s.get("id") for s in steps]
    P("steps", len(steps))
    if ids != CYCLE_ORDER:
        errors.append(f"порядок шагов нарушен: {ids}")
    for s in steps:
        for f in REQUIRED_STEP:
            if f not in s:
                errors.append(f"шаг {s.get('id')}: нет поля {f}")
    if len(steps) != 9:
        errors.append("шагов должно быть девять")

    # 5. Гипотезы: у каждой — ответ, проверка, подсказка; без публичной метки ошибки
    hyp = [s for s in steps if s.get("id") == "hypothesize"][0].get("hypotheses", [])
    kinds = {}
    for h in hyp:
        for f in ("id", "kind", "text", "response", "check", "hint"):
            if f not in h:
                errors.append(f"гипотеза {h.get('id')}: нет поля {f}")
        kinds[h.get("kind")] = kinds.get(h.get("kind"), 0) + 1
    P("hypotheses", len(hyp))
    P("hypothesis_kinds", ",".join(f"{k}:{v}" for k, v in sorted(kinds.items())))
    if kinds.get("misconception", 0) < 2:
        errors.append("как минимум два дружелюбных заблуждения должны присутствовать")

    # 6. Подсказки покрывают все шаги
    hints = d.get("hints", {})
    missing_hints = [sid for sid in CYCLE_ORDER if not hints.get(sid)]
    P("hints_steps", f"{len(hints)}/{len(CYCLE_ORDER)}")
    if missing_hints:
        errors.append(f"подсказки не заданы для шагов: {missing_hints}")

    # 7. Опыт: возраст, время, материалы, инструкция, риски, альтернатива, ожидания
    ex = d.get("experiment", {})
    for f in ("when", "age", "time", "materials", "instruction", "risks",
              "expected", "confirms", "not_confirms"):
        if f not in ex:
            errors.append(f"в опыте нет поля {f}")
    P("experiment_risks", len(ex.get("risks", [])))
    P("experiment_materials", len(ex.get("materials", [])))
    free_paths = [p for s in steps if s.get("id") == "verify"
                  for p in s.get("paths", []) if not p.get("ref")]
    P("no_equipment_paths", len(free_paths))
    if not free_paths:
        errors.append("нет пути без оборудования")

    # 8. Заблуждения (А), перенос (Б), честность статусов (В)
    P("misconceptions", len(d.get("misconceptions", [])))
    tr = [s for s in steps if s.get("id") == "transfer"][0]
    P("redline_steps", len(tr.get("redline", [])))
    typed = [r for r in tr.get("redline", []) if r.get("chip")]
    if not typed:
        errors.append("тип связи природы и человека не маркирован")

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
    P("status_uses", len(used))
    if bad_st:
        errors.append(f"неизвестные статусы в текстах: {bad_st}")

    # 10. Двери и узлы атласа
    if atlas_nodes_by_id:
        node_ids = set(atlas_nodes_by_id)
        P("atlas_nodes", len(node_ids))
        if d.get("entry_node") not in node_ids:
            errors.append(f"entry_node {d.get('entry_node')} отсутствует в атласе")
        for nid in d.get("linked_nodes", []):
            if nid not in node_ids:
                errors.append(f"linked_node {nid} отсутствует в атласе")
        door = [s for s in steps if s.get("id") == "door"][0]
        door_targets = [x.get("to") for x in door.get("doors", [])]
        bad_doors = [t for t in door_targets if t not in node_ids]
        if bad_doors:
            errors.append(f"двери ведут в несуществующие узлы: {bad_doors}")
        P("door_targets", len(door_targets))
        entry = atlas_nodes_by_id.get(d.get("entry_node"))
        if entry is not None:
            mismatch = [t for t in door_targets if t not in entry.get("next", [])]
            if mismatch:
                errors.append(f"двери сценария не совпадают с дверями узла {d['entry_node']}: {mismatch}")
            for x in door.get("doors", []):
                want = entry.get("doors", {}).get(x.get("to"))
                if want and want != x.get("text"):
                    errors.append(f"текст двери {x.get('to')} расходится с атласом")
    else:
        errors.append("atlas.json не найден — двери не проверены")

    # 11. Источники: минимум 3, все https, id в белом списке плеера
    src = d.get("sources", [])
    P("sources", len(src))
    if len(src) < 3:
        errors.append("источников меньше трёх")
    for s in src:
        if "id" not in s:
            errors.append(f"источник без id: {s.get('title')}")
        if not str(s.get("url", "")).startswith("https://"):
            errors.append(f"источник без https: {s.get('title')}")
    allow = {}
    mm = re.search(r"var SRC_OK=\{(.*?)\};", html, flags=re.S)
    if mm:
        allow = dict(re.findall(r'"([a-z0-9\-]+)":\s*"(https://[^"]+)"', mm.group(1)))
    P("player_allowlist", len(allow))
    for s in src:
        if s.get("id") and allow.get(s.get("id")) != s.get("url"):
            errors.append(f"белый список плеера расходится с JSON для {s.get('id')}")
    if html and not allow:
        errors.append("в плеере не найден белый список ссылок SRC_OK")

    # 12. Встроенная копия: инъекция или проверка дрейфа
    m = re.search(
        r'(<script id="spm-fallback" type="application/json">)(.*?)(</script>)',
        html, flags=re.S,
    )
    if not m:
        P("embedded_copy", "missing")
        errors.append("нет блока spm-fallback в плеере")
    else:
        minified = json.dumps(d, ensure_ascii=False, separators=(",", ":"))
        drifted = m.group(2) != minified
        P("embedded_drift", "true" if drifted else "false")
        if drifted and "--check" not in sys.argv:
            new_html = html[:m.start()] + m.group(1) + minified + m.group(3) + html[m.end():]
            open(html_path, "w", encoding="utf-8").write(new_html)
            P("embedded_copy", "resynced")
        else:
            P("embedded_copy", "in_sync" if not drifted else "drift_only_check")

    P("errors", len(errors))
    for e in errors:
        kv(f"[{scen_id}] error_detail", e)
    P("result", "ok" if not errors else "FAIL")
    return errors


def main():
    try:
        atlas = json.load(open(ATLAS_PATH, encoding="utf-8"))
        nodes_by_id = {n.get("id"): n for n in atlas.get("nodes", [])}
        kv("atlas_version", atlas.get("version", "?"))
    except FileNotFoundError:
        nodes_by_id = {}
        kv("atlas_version", "missing")

    run = [s for s in SCENARIOS if ONLY is None or s["id"] == ONLY]
    if ONLY and not run:
        kv("error", f"неизвестный сценарий {ONLY}")
        sys.exit(2)
    all_errors = []
    for scen in run:
        all_errors += validate(scen, nodes_by_id, atlas.get("navigation", {}) if nodes_by_id else {})
    kv("scenarios", len(run))
    kv("errors_total", len(all_errors))
    kv("result", "ok" if not all_errors else "FAIL")
    sys.exit(0 if not all_errors else 1)


if __name__ == "__main__":
    main()
