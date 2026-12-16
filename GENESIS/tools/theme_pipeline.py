#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Поток тем фабрики приключений GENESIS (ADVENTURE_FACTORY.md, конвейер шаг 1).

Рождает кандидатов приключений из того, что уже есть, без ручных списков тем:

  1. Двери атласа. Узел, у которого есть приключение и/или СПМ-сцена, — уже
     «живой». Каждая его подписанная дверь в соседний узел — содержательно
     обоснованный кандидат (Curiosity Engine): текст двери объясняет, почему
     переход может удивить. Цель уже покрыта — тема «covered», нет — «candidate».
  2. Открытые двери данных. У данных приключения (genesis-adventure/0.1) есть
     next_door с обоснованным ref. Если приключение, отвечающее на этот вопрос,
     уже существует (та же фундамент-основа у другого приключения) — тема
     «taken», иначе «open».

Тип связи кандидата берётся из типа ребра атласа по таблице соответствия
§5.2 контракта; сетевые типы (nature_observation, scientific_explanation,
domain_bridge) не типизируют связь приключения — помечается честно.

Выход: GENESIS/factory_themes.json (schema genesis-themes/0.1) — файл
ГЕНЕРИРУЕТСЯ этим инструментом; ручные правки запрещены (приёмка сверяет
байт-в-байт). Никаких данных о детях инструмент не читает и не пишет.

Использование:
  python3 GENESIS/tools/theme_pipeline.py            # построить и записать
  python3 GENESIS/tools/theme_pipeline.py --stdout   # только показать
"""
import json
import os
import sys

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # GENESIS/
OUT_PATH = os.path.join(BASE, "factory_themes.json")

# §5.2 контракта: ребро атласа → тип связи фабрики приключений
EDGE_TO_FACTORY = {
    "documented_biomimicry": "documented_biomimicry",
    "shared_physical_principle": "shared_principle",
    "independent_similarity": "independent_similarity",
    "scientific_application": "research_application",
}
FACTORY_TYPES = set(EDGE_TO_FACTORY.values())


def kv(k, v):
    print(f"{k}={v}")


def foundation_has_claim_card(path):
    """Тот же признак, что I7 инвентаризации: наличие карточки утверждений."""
    try:
        return "карточк" in open(path, encoding="utf-8").read().lower()
    except OSError:
        return False


def build():
    atlas = json.load(open(os.path.join(BASE, "atlas.json"), encoding="utf-8"))
    nodes = atlas["nodes"]
    byid = {n["id"]: n for n in nodes}
    edges = {}
    for e in atlas["edges"]:
        edges.setdefault((e["from"], e["to"]), []).append(e["type"])

    catalog = json.load(open(os.path.join(BASE, "inquiry_blocks.json"), encoding="utf-8"))
    blocks_by_foundation = {}
    for b in catalog["blocks"]:
        blocks_by_foundation.setdefault(b.get("foundation"), []).append(b["id"])

    adv_dir = os.path.join(BASE, "adventures")
    data_files = sorted(f for f in os.listdir(adv_dir) if f.startswith("adv-") and f.endswith(".json"))
    data_advs = {json.load(open(os.path.join(adv_dir, f), encoding="utf-8"))["id"]:
                 json.load(open(os.path.join(adv_dir, f), encoding="utf-8"))
                 for f in data_files}

    def node_covered(n):
        return bool(n.get("adventures")) or bool(n.get("scenario"))

    def scenario_count(n):
        sc = n.get("scenario")
        if isinstance(sc, list):
            return len(sc)
        return 1 if sc else 0

    door_themes = []
    for n in nodes:
        if not node_covered(n):
            continue
        for target in n.get("next", []):
            t = byid[target]
            edge_types = edges.get((n["id"], target), [])
            edge_type = edge_types[0] if len(edge_types) == 1 else "|".join(sorted(edge_types)) or None
            connection_type = EDGE_TO_FACTORY.get(edge_type)
            door_themes.append({
                "theme_id": f"theme-{n['id']}-{target}",
                "from": n["id"],
                "to": target,
                "door": n.get("doors", {}).get(target, ""),
                "edge_type": edge_type,
                "connection_type": connection_type,
                "connection_type_note": None if connection_type else
                    f"сетевой тип {edge_type} — не типизирует связь приключения (§5.2 контракта)",
                "to_foundation": t.get("foundation"),
                "to_child_question": t.get("child"),
                "readiness": {
                    "claim_card": foundation_has_claim_card(os.path.join(BASE, t["foundation"])),
                    "spm_scenarios": scenario_count(t),
                    "adventures": len(t.get("adventures", [])),
                    "inquiry_blocks": blocks_by_foundation.get(t.get("foundation"), []),
                },
                "status": "covered" if node_covered(t) else "candidate",
            })

    # --- открытые двери данных приключений ---
    data_next_doors = []
    for adv_id in sorted(data_advs):
        a = data_advs[adv_id]
        nd = a.get("next_door") or {}
        ref = nd.get("ref", "")
        ref_file = ref.split(" §")[0]
        entry = {
            "adventure": adv_id,
            "door_title": nd.get("title", ""),
            "ref": ref,
        }
        if not ref_file or not os.path.isfile(os.path.join(BASE, ref_file)):
            entry["status"] = "blocked"
            entry["reason"] = f"ref не существует на ветке: {ref_file or '-'}"
        else:
            taken_by = sorted(
                other_id for other_id, other in data_advs.items()
                if other_id != adv_id and ref_file in (other.get("foundations") or []))
            if taken_by:
                entry["status"] = "taken"
                entry["taken_by"] = ",".join(taken_by)
                entry["match"] = f"фундамент {ref_file} у данных приключения"
            else:
                entry["status"] = "open"
                entry["match"] = f"приключения с основой {ref_file} пока нет"
        data_next_doors.append(entry)

    covered_nodes = [n["id"] for n in nodes if node_covered(n)]
    themes = {
        "version": "1.0.0",
        "schema": "genesis-themes/0.1",
        "generated": "2026-12-16",
        "tool": "tools/theme_pipeline.py",
        "description": ("Поток тем фабрики приключений: кандидаты рождаются из подписанных "
                        "дверей уже покрытых узлов атласа и из открытых дверей данных "
                        "приключений. Файл генерируется инструментом; ручные правки "
                        "запрещены (theme_pipeline_acceptance.py сверяет байт-в-байт). "
                        "Профилирования ребёнка нет: поток строится только по материалам."),
        "door_themes": door_themes,
        "data_next_doors": data_next_doors,
        "covered_nodes": covered_nodes,
        "stats": {
            "door_themes": len(door_themes),
            "candidates": sum(1 for t in door_themes if t["status"] == "candidate"),
            "covered": sum(1 for t in door_themes if t["status"] == "covered"),
            "next_doors_open": sum(1 for d in data_next_doors if d["status"] == "open"),
            "next_doors_taken": sum(1 for d in data_next_doors if d["status"] == "taken"),
            "next_doors_blocked": sum(1 for d in data_next_doors if d["status"] == "blocked"),
            "covered_nodes": len(covered_nodes),
            "nodes_total": len(nodes),
        },
    }
    return themes


def main():
    themes = build()
    if "--stdout" in sys.argv:
        print(json.dumps(themes, ensure_ascii=False, indent=2))
        return
    with open(OUT_PATH, "w", encoding="utf-8") as f:
        f.write(json.dumps(themes, ensure_ascii=False, indent=2) + "\n")
    s = themes["stats"]
    kv("schema", themes["schema"])
    kv("door_themes", s["door_themes"])
    kv("candidates", s["candidates"])
    kv("covered", s["covered"])
    kv("next_doors_open", s["next_doors_open"])
    kv("next_doors_taken", s["next_doors_taken"])
    kv("covered_nodes", ",".join(themes["covered_nodes"]))
    kv("written", os.path.relpath(OUT_PATH, os.path.dirname(BASE)))
    kv("result", "ok")


if __name__ == "__main__":
    main()
