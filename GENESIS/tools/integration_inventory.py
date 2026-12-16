#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Этап 0 интеграции GENESIS: архитектурная инвентаризация (Issue #263, этап 1 ТЗ).

Прогоняет существующие валидаторы (validate_atlas.py, build_spm_scenario.py --check)
и добавляет кросс-слойные проверки, которых нет ни в одном из них:

  I1 реестр сценариев  — каждый scenarios/*.json ↔ блок scenario в атласе у
                         узла входа (id, entry_node, status, linked_nodes);
  I2 словарь статусов  — у всех сценариев тот же базовый словарь §5 СПМ; подписи
                         одного id сравниваются между сценариями (дрейф имён);
  I3 наследование      — источники сценария ≡ источники раскадровки приключения;
  I4 словарь связей    — adventures[].connection_type ∈ словаря ADVENTURE_FACTORY;
                         рёбра атласа проверяет validate_atlas (здесь только сводка);
  I5 имена файлов      — scenarios/<id>-*.json ≡ id; adventures/*.md ≡ id записи;
  I6 формат-покрытие   — какие пользовательские форматы уже есть у узла
                         (фундамент, раскадровка, СПМ-плеер, отдельная страница);
  I7 фундаменты        — наличие карточки утверждений и слоя безопасности (сводка).

Вывод — машиночитаемые строки KEY=VALUE. Exit 0 — расхождений нет.

Использование: python3 tools/integration_inventory.py [--fix-report]
"""
import json, os, re, subprocess, sys

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # GENESIS/
TOOLS = os.path.join(BASE, "tools")

def kv(k, v):
    print(f"{k}={v}")

def run(cmd):
    r = subprocess.run(cmd, capture_output=True, text=True, cwd=BASE)
    return r.returncode, (r.stdout + r.stderr).strip()

atlas = json.load(open(os.path.join(BASE, "atlas.json"), encoding="utf-8"))
nodes = atlas["nodes"]
byid = {n["id"]: n for n in nodes}
kv("atlas_version", atlas.get("version"))
kv("updated", atlas.get("updated"))
kv("nodes", len(nodes))
kv("edges", len(atlas["edges"]))
kv("edge_pairs", len({frozenset((e["from"], e["to"])) for e in atlas["edges"]}))
kv("clusters", len(atlas["clusters"]))
kv("catalogs", len(atlas.get("catalogs", [])))
kv("engines", len(atlas.get("engines", [])))

fail = []

# --- существующие валидаторы как первая линия приёмки ---
code, out = run([sys.executable, os.path.join(TOOLS, "validate_atlas.py")])
kv("validate_atlas", "PASS" if code == 0 else "FAIL")
if code != 0:
    fail.append("validate_atlas: FAIL")
    kv("validate_atlas_out", out[:400])
for line in out.splitlines():
    m = re.match(r"\s+версия: .* \| узлов: (\d+) .*рёбер: (\d+) \| подписанных дверей: (\d+)", line)
    if m:
        kv("validator_counts", f"nodes={m.group(1)},edges={m.group(2)},doors={m.group(3)}")

code, out = run([sys.executable, os.path.join(TOOLS, "build_spm_scenario.py"), "--check"])
kv("build_spm_scenario_check", "ok" if code == 0 else "FAIL")
if code != 0:
    fail.append("build_spm_scenario --check: FAIL")
    kv("build_spm_out", out[:600])

# --- I1: реестр сценариев ↔ атлас ---
scenario_files = sorted(f[:-5] for f in os.listdir(os.path.join(BASE, "scenarios"))
                        if f.endswith(".json") and not f.endswith("-acceptance.json"))
kv("scenario_files", ",".join(scenario_files))
atlas_scen = {}
for n in nodes:
    raw_sc = n.get("scenario")
    sc_blocks = raw_sc if isinstance(raw_sc, list) else ([raw_sc] if raw_sc else [])
    for blk in sc_blocks:
        atlas_scen[blk["id"]] = {"node": n["id"], "status": blk.get("status"), "path": blk["path"]}
kv("atlas_scenario_blocks", ",".join(sorted(atlas_scen)) or "-")
for stem in scenario_files:
    d = json.load(open(os.path.join(BASE, "scenarios", f"{stem}.json"), encoding="utf-8"))
    sid = d.get("id")
    if f"{sid}-" not in stem + "-":
        fail.append(f"I5: файл {stem}.json не начинается с id {sid}")
    block = atlas_scen.get(sid)
    if not block:
        fail.append(f"I1: сценарий {sid} есть на диске, но нет блока scenario в атласе")
        continue
    if block["node"] != d.get("entry_node"):
        fail.append(f"I1: {sid}: entry_node {d.get('entry_node')} != узел блока {block['node']}")
    if block["status"] != d.get("status"):
        fail.append(f"I1: {sid}: status {d.get('status')} != {block['status']}")
    if os.path.basename(block["path"]) != f"{stem}.html":
        fail.append(f"I1: {sid}: путь блока {block['path']} не совпадает с файлом {stem}.html")
    missing = [nid for nid in d.get("linked_nodes", []) if nid not in byid]
    if missing:
        fail.append(f"I1: {sid}: linked_nodes вне атласа: {missing}")
kv("I1_registry", "ok" if not any(x.startswith("I1") for x in fail) else "FAIL")

# --- I2: словарь статусов §5 и дрейф подписей ---
BASE_STATUSES = {"observation", "data", "hypothesis", "model",
                 "established", "historical", "analogy"}
labels = {}
for stem in scenario_files:
    d = json.load(open(os.path.join(BASE, "scenarios", f"{stem}.json"), encoding="utf-8"))
    st = {s.get("id"): s.get("label") for s in d.get("statuses", [])}
    miss = BASE_STATUSES - set(st)
    if miss:
        fail.append(f"I2: {d.get('id')}: в словаре статусов нет {sorted(miss)}")
    for sid_, lab in st.items():
        labels.setdefault(sid_, {})[d.get("id")] = lab
drift = {k: v for k, v in labels.items() if len(set(v.values())) > 1}
kv("I2_status_labels", json.dumps(labels, ensure_ascii=False))
kv("I2_label_drift", json.dumps(drift, ensure_ascii=False) if drift else "-")

# --- I3: источники сценария ≡ источники раскадровки ---
for stem in scenario_files:
    d = json.load(open(os.path.join(BASE, "scenarios", f"{stem}.json"), encoding="utf-8"))
    entry = byid.get(d.get("entry_node"), {})
    story_paths = [a["path"] for a in entry.get("adventures", [])]
    scen_urls = sorted(s.get("url") for s in d.get("sources", []))
    story_urls = []
    for sp in story_paths:
        txt = open(os.path.join(BASE, sp), encoding="utf-8").read()
        story_urls += re.findall(r"https://[^\s\)\>]+", txt)
    story_urls = sorted(set(u.rstrip('.') for u in story_urls))
    kv(f"I3[{d.get('id')}] sources_scen", len(scen_urls))
    kv(f"I3[{d.get('id')}] sources_story", len(story_urls))
    only_scen = [u for u in scen_urls if u not in story_urls]
    only_story = [u for u in story_urls if u not in scen_urls]
    kv(f"I3[{d.get('id')}] drift", "-" if not (only_scen or only_story)
       else f"scen_only={only_scen};story_only={only_story}")

# --- I4: словарь connection_type у приключений (ADVENTURE_FACTORY.md) ---
FACTORY_TYPES = {"documented_biomimicry", "shared_principle",
                 "independent_similarity", "research_application"}
used_ct = {}
for n in nodes:
    for a in n.get("adventures", []):
        ct = a.get("connection_type")
        used_ct.setdefault(ct, []).append(a.get("id"))
bad_ct = {k: v for k, v in used_ct.items() if k not in FACTORY_TYPES}
kv("I4_connection_types", json.dumps(used_ct, ensure_ascii=False))
if bad_ct:
    fail.append(f"I4: connection_type вне словаря фабрики: {bad_ct}")

# --- I5: имена файлов приключений ---
for n in nodes:
    for a in n.get("adventures", []):
        stem = os.path.splitext(os.path.basename(a["path"]))[0]
        if stem != a.get("id"):
            fail.append(f"I5: приключение {a.get('id')}: имя файла {stem}.md != id")

# --- I6: формат-покрытие по узлам ---
cov = {"foundation": 0, "storyboard": 0, "player": 0, "standalone_page": 0}
page_stems = {f[:-5] for f in os.listdir(os.path.join(BASE, "adventures")) if f.endswith(".html")}
for n in nodes:
    if os.path.isfile(os.path.join(BASE, n["foundation"])):
        cov["foundation"] += 1
    if n.get("adventures"):
        cov["storyboard"] += 1
for n in nodes:
    raw_sc = n.get("scenario")
    if raw_sc:
        cov["player"] += len(raw_sc) if isinstance(raw_sc, list) else 1
kv("I6_formats", json.dumps(cov))
kv("I6_standalone_pages", ",".join(sorted(page_stems)) or "-")

# --- I7: фундаменты — карточка и безопасность (сводка, информационная) ---
no_card = [n["id"] for n in nodes
           if "карточк" not in open(os.path.join(BASE, n["foundation"]), encoding="utf-8").read().lower()]
kv("I7_foundations_without_claim_card", ",".join(no_card) or "-")

kv("errors", len(fail))
for e in fail:
    kv("error_detail", e)
kv("result", "ok" if not fail else "FAIL")
sys.exit(0 if not fail else 1)
