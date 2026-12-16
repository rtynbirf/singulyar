#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Вертикальный прогон GENESIS: один маршрут через всю систему (контрольная точка).

Проверяет полный маршрут узла атласа по восьми шагам исследования:

  1. замечает        — узел атласа: детский вопрос и наблюдение (story);
  2. спрашивает      — вопрос сформулирован как детский, а не как тема урока;
  3. предполагает    — СПМ-сцена узла: шаг гипотез с уважительными версиями;
  4. научное знание  — фундамент на диске + научное ядро раскадровки + взрослый слой;
  5. безопасный опыт — опыт/наблюдение: материалы, риски, добровольность;
  6. связи           — двери узла в атласе и в СПМ-сцене совпадают байт-в-байт;
  7. следующая дверь — сценарий подключён к карте, валидатор карты PASS;
  8. новое приключение — формат-покрытие узла: раскадровка, СПМ-плеер,
                         самостоятельная страница; кандидаты фабрики из дверей.

Каждый шаг опирается на существующие канонические инструменты (validate_atlas.py,
build_spm_scenario.py, build_adventure_page.py) — новых стандартов не вводит.

Использование:
  python3 tools/vertical_run.py                 # узел первого приключения (light)
  python3 tools/vertical_run.py --node time     # произвольный узел
"""
import json, os, re, subprocess, sys

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TOOLS = os.path.join(BASE, "tools")
BASE_STATUSES = {"observation", "data", "hypothesis", "model",
                 "established", "historical", "analogy"}

def kv(k, v):
    print(f"{k}={v}")

def run(cmd):
    return subprocess.run(cmd, capture_output=True, text=True, cwd=BASE)

node_id = "light"
if "--node" in sys.argv:
    node_id = sys.argv[sys.argv.index("--node") + 1]

fail = []
def check(step, cond, msg):
    if not cond:
        fail.append(f"{step}: {msg}")
    kv(step, "ok" if cond else f"FAIL {msg}")
    return cond

atlas = json.load(open(os.path.join(BASE, "atlas.json"), encoding="utf-8"))
byid = {n["id"]: n for n in atlas["nodes"]}
node = byid.get(node_id)

# --- шаг 1-2: узел, вопрос, наблюдение ---
check("s1_node_exists", node is not None, f"узла {node_id} нет в атласе")
if node is None:
    kv("result", "FAIL"); sys.exit(1)
check("s2_child_question", bool(node.get("child", "").strip()) and node["child"].strip().endswith("?"),
      "детский вопрос пуст или не является вопросом")
check("s2_story_observation", bool(node.get("story", "").strip()), "наблюдение (story) пусто")

# --- шаг 4: научное знание — фундамент ---
fpath = os.path.join(BASE, node["foundation"])
check("s4_foundation_exists", os.path.isfile(fpath), f"фундамента нет: {node['foundation']}")
found_txt = open(fpath, encoding="utf-8").read() if os.path.isfile(fpath) else ""
check("s4_foundation_layers", "научн" in found_txt.lower() or "что такое" in found_txt.lower(),
      "в фундаменте нет научного слоя")

# --- приключение и раскадровка ---
records = node.get("adventures", [])
check("s1_adventure_record", bool(records), f"у узла {node_id} нет записи приключения")
kv("adventure_id", records[0]["id"] if records else "-")
story_txt = ""
if records:
    sp = os.path.join(BASE, records[0]["path"])
    ok = os.path.isfile(sp)
    check("s4_storyboard_exists", ok, f"раскадровки нет: {records[0]['path']}")
    story_txt = open(sp, encoding="utf-8").read() if ok else ""
    scenes = re.findall(r"^### ", story_txt, re.M)
    check("s8_storyboard_scenes", 3 <= len(scenes) <= 7,
          f"сцен {len(scenes)}, контракт фабрики: 3–7")
    check("s4_story_core", bool(re.search(r"^## Научное ядро", story_txt, re.M)),
          "нет научного ядра")
    src_urls = sorted(set(u.rstrip('.') for u in re.findall(r"https://[^\s\)\>]+", story_txt)))
    check("s4_storyboard_sources", len(src_urls) >= 3, f"источников {len(src_urls)} < 3")
    check("s5_safety_section", bool(re.search(r"Границы|Добровольное|безопасн", story_txt, re.I)),
          "нет слоя безопасности/добровольности")
    kv("storyboard_sources", len(src_urls))
    kv("storyboard_scenes", len(scenes))

# --- шаг 3 и 6: СПМ-сцены узла (одна или несколько) ---
raw_scen = node.get("scenario")
scen_blocks = raw_scen if isinstance(raw_scen, list) else ([raw_scen] if raw_scen else [])
scen_jsons = []
for blk in scen_blocks:
    jp = os.path.join(BASE, "scenarios",
                      os.path.basename(blk["path"]).replace(".html", ".json"))
    if os.path.isfile(jp):
        scen_jsons.append((blk, json.load(open(jp, encoding="utf-8"))))
check("s3_scenario_attached", bool(scen_jsons), f"у узла {node_id} нет СПМ-сцены")
kv("s3_scenarios", ",".join(s.get("id") for _, s in scen_jsons) or "-")
for blk, scen_json in scen_jsons:
    sid = scen_json.get("id", "?")
    check(f"s3[{sid}]_scenario_entry", scen_json.get("entry_node") == node_id,
          f"entry_node {scen_json.get('entry_node')} != {node_id}")
    st_ids = {s.get("id") for s in scen_json.get("statuses", [])}
    check(f"s3[{sid}]_status_vocabulary", BASE_STATUSES <= st_ids,
          f"в словаре статусов нет {sorted(BASE_STATUSES - st_ids)}")
    hyp_step = next(s for s in scen_json["steps"] if s["id"] == "hypothesize")
    hyps = hyp_step.get("hypotheses", [])
    kinds = [h.get("kind") for h in hyps]
    check(f"s3[{sid}]_hypotheses_respectful", len(hyps) >= 3 and "misconception" in kinds and "working" in kinds,
          "гипотезы не покрывают заблуждение и рабочую версию уважительно")
    door_step = next(s for s in scen_json["steps"] if s["id"] == "door")
    targets = [d.get("to") for d in door_step.get("doors", [])]
    check(f"s6[{sid}]_doors_in_node", all(t in node.get("next", []) for t in targets),
          f"двери сценария вне next узла: {[t for t in targets if t not in node.get('next', [])]}")
    mismatch = [t for t in targets
                if node.get("doors", {}).get(t) and
                node["doors"][t] != next(d.get("text") for d in door_step["doors"] if d.get("to") == t)]
    check(f"s6[{sid}]_door_texts_match_atlas", not mismatch, f"тексты дверей расходятся: {mismatch}")
    ex = scen_json.get("experiment", {})
    check(f"s5[{sid}]_experiment_safety", all(f in ex for f in ("materials", "risks", "age", "time")) and len(ex.get("risks", [])) >= 3,
          "у опыта нет полного слоя безопасности")
    check(f"s5[{sid}]_no_equipment_path", any(not p.get("ref") for s in scen_json["steps"]
                                              if s["id"] == "verify" for p in s.get("paths", [])),
          "нет пути без оборудования")
    # приёмка сборщика: контракт §12 + байт-сверка дверей + офлайн-копия
    r = run([sys.executable, os.path.join(TOOLS, "build_spm_scenario.py"),
             "--only", sid, "--check"])
    check(f"s6[{sid}]_builder_check", r.returncode == 0, f"сборщик: {r.stdout.strip()[-200:]}")

# --- шаг 7: карта ---
r = run([sys.executable, os.path.join(TOOLS, "validate_atlas.py")])
check("s7_atlas_validator", r.returncode == 0, f"валидатор карты: {r.stdout.strip()[-200:]}")

# --- шаг 8: формат-покрытие и кандидаты фабрики ---
stem = records[0]["id"] if records else ""
page_path = os.path.join(BASE, "adventures", f"{stem}.html")
check("s8_standalone_page", os.path.isfile(page_path),
      f"самостоятельной страницы нет: adventures/{stem}.html")
if os.path.isfile(page_path):
    # воспроизводимость: пересборка из тех же источников не меняет страницу
    before = open(page_path, encoding="utf-8").read()
    rb = run([sys.executable, os.path.join(TOOLS, "build_adventure_page.py"), stem])
    after = open(page_path, encoding="utf-8").read()
    check("s8_page_rebuild_stable", rb.returncode == 0 and before == after,
          "пересборка страницы расходится с закоммиченной")
    check("s8_page_static_no_js", "<script" not in after.lower(),
          "страница содержит скрипты — статическая сборка нарушена")
    hrefs = re.findall(r'href="([^"]+)"', after)
    bad = [h for h in hrefs if not (h.startswith("https://") or h.startswith("../") or h.startswith("#"))]
    check("s8_page_hrefs_safe", not bad, f"небезопасные href: {bad}")
    kv("page_hrefs", len(hrefs))

next_with_adventure = [t for t in node.get("next", []) if byid[t].get("adventures")]
next_with_scenario = [t for t in node.get("next", []) if byid[t].get("scenario")]
kv("s8_next_total", len(node.get("next", [])))
kv("s8_next_with_storyboard", ",".join(next_with_adventure) or "-")
kv("s8_next_with_scenario", ",".join(next_with_scenario) or "-")
kv("s8_factory_candidates", ",".join(t for t in node.get("next", []) if t not in next_with_adventure) or "-")

mp = os.path.join(BASE, "media_manifest.json")
if os.path.isfile(mp):
    mf = json.load(open(mp, encoding="utf-8"))
    items = [m for m in mf.get("items", []) if m.get("adventure_id") == stem]
    kv("s8_media_items", len(items))
    kv("s8_media_note", "видео/аудио форматы ещё не производились — честная граница" if not items else "-")
else:
    kv("s8_media_items", "manifest_missing")

kv("errors", len(fail))
for e in fail:
    kv("error_detail", e)
kv("result", "PASS" if not fail else "FAIL")
sys.exit(0 if not fail else 1)
