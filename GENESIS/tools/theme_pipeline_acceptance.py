#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Приёмка потока тем фабрики (factory_themes.json, schema genesis-themes/0.1).

Проверяет:
  T1 файл существует, схема и версия честные;
  T2 перегенерация инструментом воспроизводит файл байт-в-байт
     (ручные независимые копии запрещены — как офлайн-копия карты);
  T3 каждая дверь-тема: узлы существуют, текст двери совпадает с атласом
     байт-в-байт, тип ребра совпадает с атласом, connection_type либо из
     словаря фабрики, либо None с честной пометкой сетевого типа (§5.2);
  T4 готовность честная: флаги readiness пересчитываются из атласа,
     фундаментов и каталога «Следа познания»;
  T5 открытые/закрытые двери данных: ref резолвится, taken_by существует,
     статусы только open/taken/blocked;
  T6 статистика сходится, плейсхолдеров нет.

Использование:
  python3 GENESIS/tools/theme_pipeline_acceptance.py
"""
import importlib.util
import json
import os
import re
import sys
from pathlib import Path

BASE = Path(__file__).resolve().parents[1]          # GENESIS/
ROOT = BASE.parent                                   # корень склада
PIPELINE = BASE / "tools" / "theme_pipeline.py"
THEMES = BASE / "factory_themes.json"

PLACEHOLDER_PATTERNS = ["TODO", "XXX", "【", "undefined", "NaN", "待补充"]


def main() -> int:
    checks = []

    def check(name, ok, detail=""):
        checks.append((name, ok, detail))

    def t(name, ok, detail=""):
        check(f"T{name}", ok, detail)

    t(1, THEMES.is_file(), f"{os.path.relpath(THEMES, ROOT)}" if THEMES.is_file() else "файла нет")
    if not THEMES.is_file():
        _report(checks)
        return 1
    committed_raw = THEMES.read_text(encoding="utf-8")
    try:
        themes = json.loads(committed_raw)
        t(1, True, f"{themes.get('stats', {})}")
    except Exception as e:
        t(1, False, f"json не читается: {e}")
        _report(checks)
        return 1

    t(1, themes.get("schema") == "genesis-themes/0.1", themes.get("schema", "-"))
    t(1, bool(themes.get("version")), str(themes.get("version")))
    t(1, themes.get("tool") == "tools/theme_pipeline.py", themes.get("tool", "-"))

    # T2 — байт-в-байт воспроизводимость перегенерацией
    spec = importlib.util.spec_from_file_location("theme_pipeline", PIPELINE)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    rebuilt = mod.build()
    rebuilt_bytes = json.dumps(rebuilt, ensure_ascii=False, indent=2) + "\n"
    t(2, rebuilt_bytes == committed_raw, "перегенерация = закоммиченный файл" if
      rebuilt_bytes == committed_raw else "файл расходится с перегенерацией")

    atlas = json.load(open(BASE / "atlas.json", encoding="utf-8"))
    byid = {n["id"]: n for n in atlas["nodes"]}
    edge_map = {}
    for e in atlas["edges"]:
        edge_map.setdefault((e["from"], e["to"]), []).append(e["type"])
    factory_types = {"documented_biomimicry", "shared_principle",
                     "independent_similarity", "research_application"}

    bad = []
    seen = set()
    for th in themes.get("door_themes", []):
        tid = th.get("theme_id", "?")
        seen.add(tid)
        f, to = th.get("from"), th.get("to")
        if f not in byid or to not in byid or to not in byid[f].get("next", []):
            bad.append(f"{tid}: узлы/дверь не в атласе")
            continue
        if th.get("door") != byid[f].get("doors", {}).get(to):
            bad.append(f"{tid}: текст двери расходится с атласом")
        et = edge_map.get((f, to))
        if not et or th.get("edge_type") not in et:
            bad.append(f"{tid}: тип ребра {th.get('edge_type')} не в атласе {et}")
        ct = th.get("connection_type")
        if ct is not None and ct not in factory_types:
            bad.append(f"{tid}: connection_type вне словаря фабрики: {ct}")
        if ct is None and not th.get("connection_type_note"):
            bad.append(f"{tid}: сетевой тип без честной пометки")
        if th.get("to_foundation") != byid[to].get("foundation"):
            bad.append(f"{tid}: to_foundation не совпадает с атласом")
        card = "карточк" in (BASE / byid[to]["foundation"]).read_text(encoding="utf-8").lower()
        sc = byid[to].get("scenario")
        sc_count = len(sc) if isinstance(sc, list) else (1 if sc else 0)
        r = th.get("readiness", {})
        if r.get("claim_card") is not card or r.get("spm_scenarios") != sc_count \
                or r.get("adventures") != len(byid[to].get("adventures", [])):
            bad.append(f"{tid}: readiness не сходится с материалами")
        if th.get("status") not in ("candidate", "covered"):
            bad.append(f"{tid}: статус {th.get('status')}")
        target_covered = bool(byid[to].get("adventures")) or bool(byid[to].get("scenario"))
        if th.get("status") != ("covered" if target_covered else "candidate"):
            bad.append(f"{tid}: статус не соответствует покрытию цели")
    t(3, not bad, "; ".join(bad[:4]) if bad else f"{len(seen)} дверей-тем резолвятся")
    t(3, len(seen) == len(themes.get("door_themes", [])), "theme_id уникальны")

    catalog = json.load(open(BASE / "inquiry_blocks.json", encoding="utf-8"))
    blocks_by_f = {}
    for b in catalog["blocks"]:
        blocks_by_f.setdefault(b.get("foundation"), []).append(b["id"])

    bad4 = []
    for th in themes.get("door_themes", []):
        if th.get("readiness", {}).get("inquiry_blocks") != \
                blocks_by_f.get(th.get("to_foundation"), []):
            bad4.append(th.get("theme_id"))
    t(4, not bad4, "блоки «Следа познания» сходятся" if not bad4 else f"; расходятся: {bad4[:4]}")

    adv_dir = BASE / "adventures"
    data_ids = {}
    for f in sorted(adv_dir.glob("adv-*.json")):
        d = json.loads(f.read_text(encoding="utf-8"))
        data_ids[d["id"]] = d
    bad5 = []
    for entry in themes.get("data_next_doors", []):
        adv = entry.get("adventure")
        if adv not in data_ids:
            bad5.append(f"{adv}: данных нет")
            continue
        ref_file = entry.get("ref", "").split(" §")[0]
        st = entry.get("status")
        if st not in ("open", "taken", "blocked"):
            bad5.append(f"{adv}: статус {st}")
        if st == "blocked" and (BASE / ref_file).is_file():
            bad5.append(f"{adv}: blocked при существующем ref")
        if st in ("open", "taken") and not (BASE / ref_file).is_file():
            bad5.append(f"{adv}: ref не существует")
        if st == "taken":
            takers = [x for x in entry.get("taken_by", "").split(",") if x]
            if not takers or any(x not in data_ids or x == adv for x in takers):
                bad5.append(f"{adv}: taken_by не резолвится")
            else:
                for x in takers:
                    if ref_file not in (data_ids[x].get("foundations") or []):
                        bad5.append(f"{adv}: {x} не основан на {ref_file}")
    t(5, not bad5, "; ".join(bad5[:4]) if bad5 else
      f"{len(themes.get('data_next_doors', []))} дверей данных честные")

    s = themes.get("stats", {})
    doors = themes.get("door_themes", [])
    nds = themes.get("data_next_doors", [])
    ok_stats = (
        s.get("door_themes") == len(doors)
        and s.get("candidates") == sum(1 for x in doors if x["status"] == "candidate")
        and s.get("covered") == sum(1 for x in doors if x["status"] == "covered")
        and s.get("next_doors_open") == sum(1 for x in nds if x["status"] == "open")
        and s.get("next_doors_taken") == sum(1 for x in nds if x["status"] == "taken")
        and s.get("covered_nodes") == len(themes.get("covered_nodes", []))
    )
    t(6, ok_stats, json.dumps(s, ensure_ascii=False))
    raw = committed_raw
    ph = [p for p in PLACEHOLDER_PATTERNS if p in raw]
    t(6, not ph, ", ".join(ph) if ph else "плейсхолдеров нет")

    return _report(checks)


def _report(checks):
    width = max((len(n) for n, _, _ in checks), default=0)
    failed = 0
    for name, ok, detail in checks:
        print(f"{'PASS' if ok else 'FAIL'}  {name.ljust(width)}  {detail}")
        failed += (not ok)
    print(f"\nИтог: {len(checks) - failed}/{len(checks)} PASS")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
