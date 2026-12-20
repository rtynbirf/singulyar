#!/usr/bin/env python3
"""Приёмка приключения GENESIS по контракту genesis-adventure/0.1.

Запуск из корня склада:
    python3 GENESIS/tools/adventure_contract_acceptance.py GENESIS/adventures/adv-001-rainbow.json

Проверяет: схему, резолв всех ID (атлас, фундаменты, сценарий, блоки «След
познания», выходы), канон статусов, научное ядро с источниками, безопасность,
доступность, качество. Приёмка автоматическая; ручные врата перечислены в
quality_loop.manual_gates.
"""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

ALLOWED_STATUS_IDS = {s["id"] for s in json.load(open(ROOT / "GENESIS" / "knowledge_statuses.json", encoding="utf-8"))["statuses"]}
BANNED_LEXICS = ["неправильно", "неверно", "ошибка ребёнка", "тест", "оценка ребёнка",
                 "балл", "рейтинг", "правильный ответ"]
PLACEHOLDER_PATTERNS = ["TODO", "XXX", "【", "undefined", "NaN", "待补充"]

REQUIRED = ["id", "schema", "version", "title", "status", "age", "language", "big_wonder",
            "entry_node", "atlas_nodes", "foundations", "scenario", "inquiry_blocks",
            "editorial_source", "media_manifest", "science_core", "story", "safety",
            "accessibility", "outputs", "quality_loop", "next_door"]

def main() -> int:
    if len(sys.argv) != 2:
        print("использование: adventure_contract_acceptance.py <adventure.json>")
        return 2
    src = Path(sys.argv[1])
    a = json.loads(src.read_text(encoding="utf-8"))
    checks = []

    def check(name, ok, detail=""):
        checks.append((name, ok, detail))

    bid = a.get("id", "?")
    check("JSON валиден, схема genesis-adventure/0.1", a.get("schema") == "genesis-adventure/0.1", a.get("schema", "?"))
    check("id приключения", bool(re.fullmatch(r"adv-\d{3}-[a-z0-9\-]+", bid)))
    missing = [f for f in REQUIRED if f not in a or a[f] in (None, "", [])]
    check("все обязательные поля контракта", not missing, ", ".join(missing) if missing else "22 поля")

    # --- резолв ID ---
    atlas = json.load(open(ROOT / "GENESIS" / "atlas.json", encoding="utf-8"))
    node_ids = {n["id"] for n in atlas["nodes"]}
    bad_nodes = [n for n in [a["entry_node"]] + a["atlas_nodes"] if n not in node_ids]
    check("узлы атласа существуют", not bad_nodes, f"{len(a['atlas_nodes'])}+1 узлов" + (f"; нет: {bad_nodes}" if bad_nodes else ""))
    bad_foundations = [f for f in a["foundations"] if not (ROOT / "GENESIS" / f).exists()]
    check("фундаменты существуют", not bad_foundations, ", ".join(a["foundations"]))
    sc_path = ROOT / "GENESIS" / a["scenario"]
    sc_ok = sc_path.exists()
    sc_data = json.loads(sc_path.read_text(encoding="utf-8")) if sc_ok else {}
    check("СПМ-сценарий существует и читается", sc_ok and str(sc_data.get("id", "")).startswith("spm-"), a["scenario"])
    cat = json.load(open(ROOT / "GENESIS" / "inquiry_blocks.json", encoding="utf-8"))
    block_ids = {b["id"] for b in cat["blocks"]}
    bad_blocks = [b for b in a["inquiry_blocks"] if b not in block_ids]
    check("блоки «След познания» в каталоге", not bad_blocks, ", ".join(a["inquiry_blocks"]) + (f"; нет: {bad_blocks}" if bad_blocks else ""))
    check("редакционный источник существует", (ROOT / "GENESIS" / a["editorial_source"]).exists(), a["editorial_source"])
    mm_path = ROOT / "GENESIS" / a["media_manifest"]
    mm_ok = mm_path.exists()
    mm = json.loads(mm_path.read_text(encoding="utf-8")) if mm_ok else {}
    mm_assets = mm.get("assets", [])
    check("манифест медиа существует и структурен", mm_ok and isinstance(mm_assets, list),
          f"{len(mm_assets)} ассетов" + (", структура media-manifest/0.1" if mm.get("schema") == "media-manifest/0.1" else ""))

    # --- научное ядро ---
    claims = a["science_core"]["claims"]
    cids = [c["id"] for c in claims]
    check("id утверждений уникальны", len(cids) == len(set(cids)) and all(re.fullmatch(r"adv-\d{3}-c\d+", c) for c in cids), f"{len(cids)} утверждений")
    bad_st = [c["id"] for c in claims if c["status"] not in ALLOWED_STATUS_IDS]
    check("статусы утверждений — 5-канон СПМ", not bad_st, f"{len(claims)} шт." + (f"; невалидные: {bad_st}" if bad_st else ""))
    unsourced = [c["id"] for c in claims if not c.get("sources") and not (c.get("sources_pending") and c.get("note"))]
    check("утверждения с источниками или честной пометкой", not unsourced, ", ".join(unsourced) if unsourced else f"{sum(1 for c in claims if c.get('sources_pending'))} с пометкой «фиксируется до публикации»")
    sources = a["science_core"]["sources"]
    sids = [s["id"] for s in sources]
    check("источники: id, ссылка, что подтверждает",
          len(sids) == len(set(sids)) and all((s.get("url") or s.get("doi")) and s.get("confirms") for s in sources),
          f"{len(sources)} источников")
    dangling = sorted({s for c in claims for s in c.get("sources", []) if s not in sids})
    check("ссылки на источники резолвятся", not dangling, ", ".join(dangling) if dangling else "все")
    check("дата научной проверки", bool(a["science_core"].get("checked_date")), a["science_core"].get("checked_date", "-"))

    # --- история ---
    scenes = a["story"]["scenes"]
    sids_scenes = [s["id"] for s in scenes]
    check("сцены: уникальные id, полный набор полей",
          len(sids_scenes) == len(set(sids_scenes)) and all(s.get("title") and s.get("visual") and s.get("voice") and s.get("sound") for s in scenes),
          f"{len(scenes)} сцен")

    # --- безопасность и доступность ---
    check("безопасность: добровольность + правила + запреты",
          a["safety"].get("voluntary") and len(a["safety"]["rules"]) >= 3 and len(a["safety"]["forbidden_depictions"]) >= 3,
          f"{len(a['safety']['rules'])} правил, {len(a['safety']['forbidden_depictions'])} запретов")
    check("правило про Солнце (световые приключения)", any("Солнце" in r for r in a["safety"]["rules"]), "есть")
    check("доступность: без чтения + заметки", a["accessibility"].get("requires_reading") is False and len(a["accessibility"]["notes"]) >= 3,
          f"{len(a['accessibility']['notes'])} заметок")

    # --- выходы (переносимость) ---
    outs = a["outputs"]
    kinds = [v["kind"] for v in outs.values()]
    check("минимум 4 формата из одних данных", len(outs) >= 4 and len(set(kinds)) == len(kinds), ", ".join(kinds))
    bad_outs = [v["id"] for v in outs.values() if not (ROOT / "GENESIS" / v["id"]).exists()]
    check("все выходы существуют (рендер выполнен)", not bad_outs, "; ".join(bad_outs) if bad_outs else "4 файла")
    rendered = [v for k, v in outs.items() if v.get("rendered_by")]
    check("рендерируемые форматы помечены render-скриптом", len(rendered) >= 2 and all((ROOT / "GENESIS" / v["rendered_by"]).exists() for v in rendered),
          ", ".join(v["rendered_by"] for v in rendered))

    # --- качество ---
    ql = a["quality_loop"]
    auto_ok = all((ROOT / "GENESIS" / p).exists() for p in ql.get("automatic", []))
    check("автоматическая приёмка указана и существует", len(ql.get("automatic", [])) >= 2 and auto_ok, ", ".join(ql.get("automatic", [])))
    check("ручные врата + честность", len(ql.get("manual_gates", [])) >= 3 and "готовности" in ql.get("honesty_note", ""), f"{len(ql['manual_gates'])} врат")

    # --- следующая дверь ---
    nd = a["next_door"]
    nd_ref = nd["ref"].split(" §")[0]
    check("следующая дверь с обоснованным ref", bool(nd.get("title")) and (ROOT / "GENESIS" / nd_ref).exists(), nd["ref"])

    # --- лексика и плейсхолдеры ---
    text = json.dumps(a, ensure_ascii=False).lower()
    banned = [w for w in BANNED_LEXICS if w in text]
    check("запрещённая лексика отсутствует", not banned, ", ".join(banned) if banned else "чисто")
    ph = [p for p in PLACEHOLDER_PATTERNS if p in text]
    check("плейсхолдеров нет", not ph, ", ".join(ph) if ph else "чисто")

    width = max(len(n) for n, _, _ in checks)
    failed = 0
    for name, ok, detail in checks:
        print(f"{'PASS' if ok else 'FAIL'}  {name.ljust(width)}  {detail}")
        failed += (not ok)
    print(f"\nИтог: {len(checks) - failed}/{len(checks)} PASS")
    return 1 if failed else 0

if __name__ == "__main__":
    sys.exit(main())
