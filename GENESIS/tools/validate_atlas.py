#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Валидатор карты GENESIS (atlas.json) — v2 «стабилизация».

Версия v1 (такт s34) проверяла: структуру JSON, идентификаторы, двусторонность
сети, покрытие дверей типизированными связями, существование фундаментов и
приключений на диске, минимальную степень узла, связность, покрытие routes.json.

v2 добавляет пять обязательных контролей качества (ревизия РУМУ 2026-12-16,
ТЗ «Дорожная карта стабилизации» P0/P1, раздел 4) и инвариант единого
источника данных:

  C1 связность         — BFS от navigation.entry: недостижимых тем нет;
  C2 достоверность     — типы связей в контролируемом словаре; границы аналогии
                         (relation) у каждого узла непусты; ребро типа
                         documented_biomimicry обязано нести source, пока
                         источники не собраны — тип в сеть не пускать;
  C3 природа → человек — в nature_to_technology.json у каждого случая есть
                         review_status; случай со статусом confirmed/approved/
                         published без источников — провал (неподтверждённую
                         историю заимствования нельзя выдавать за проверенную);
                         draft-статусы не скрываются, а считаются честно;
  C4 педагогика        — у каждого узла непусты child (вопрос ребёнка),
                         story (наблюдение) и try (самостоятельное действие);
  C5 безопасность      — try, содержащий рискованную лексику (резать, жечь,
                         нагревать, смешивать, ножницы, огонь, кислота и т.п.),
                         обязан содержать маркер взрослого («взросл»); в
                         labs.json у каждой лабы обязано быть adult_supervision;
  C6 единый источник   — atlas.json объявлен каноном: обязательный
                         schema_version; все atlas_nodes каталогов разрешаются
                         в узлы без дублей; встроенная офлайн-копия (embed) в
                         GENESIS/atlas.html, если присутствует, обязана
                         совпадать с atlas.json по содержанию (версия, узлы,
                         рёбра, каталоги) — ручные независимые копии запрещены,
                         офлайн-копия генерируется из того же источника.

Выход: PASS + честные счётчики (exit 0) или FAIL с причиной (exit 1).
"""
import json, os, re, sys

HERE = os.path.dirname(os.path.abspath(__file__))
GENESIS = os.path.dirname(HERE)
ATLAS = os.path.join(GENESIS, "atlas.json")

# рискованная лексика для C5 (граница честности: лексикон консервативный,
# покрывает явную физическую активность; чистое наблюдение не требует взрослого)
RISK_LEXICON = re.compile(
    r"\b(разрез\w+|поджеч\w*|поджиг\w*|нагре\w+|смеша\w+|разобра\w+|вскры\w+|"
    r"прокол\w+|укол\w+|прикле\w+|разби\w+|слома\w+|ножниц\w*|огн\w+|"
    r"спиртовк\w+|кислот\w+|уксус\w+|сод\w+)\b", re.I)
ADULT_MARKER = re.compile(r"взросл", re.I)

CONFIRMED_STATUSES = {"confirmed", "approved", "published"}

def fail(msg):
    print("FAIL:", msg)
    sys.exit(1)

def load_json(path, what):
    if not os.path.isfile(path):
        return None
    try:
        return json.load(open(path, encoding="utf-8"))
    except Exception as e:
        fail(f"{what} не разбирается: {e}")

def diff_structure(a, b, path=""):
    """Пойманная разница структуры двух значений (для C6 embed-sync)."""
    out = []
    if isinstance(a, dict) and isinstance(b, dict):
        for k in sorted(set(a) | set(b)):
            if k not in a:
                out.append(f"{path}.{k}: есть в копии, нет в каноне")
            elif k not in b:
                out.append(f"{path}.{k}: есть в каноне, нет в копии")
            else:
                out += diff_structure(a[k], b[k], f"{path}.{k}")
    elif isinstance(a, list) and isinstance(b, list):
        if len(a) != len(b):
            out.append(f"{path}: длина канона {len(a)} vs копии {len(b)}")
        else:
            for i, (x, y) in enumerate(zip(a, b)):
                out += diff_structure(x, y, f"{path}[{i}]")
    elif a != b:
        out.append(f"{path}: канон {str(a)[:60]} vs копия {str(b)[:60]}")
    return out

def main():
    if not os.path.isfile(ATLAS):
        fail(f"нет файла {ATLAS}")
    a = load_json(ATLAS, "atlas.json")

    for key in ("version", "title", "principle", "clusters", "nodes", "edges", "methodology", "navigation"):
        if key not in a:
            fail(f"нет обязательного поля {key}")

    # --- C6a: версия схемы зафиксирована ---
    schema = a.get("schema_version")
    if not schema:
        fail("нет schema_version — версия схемы данных не зафиксирована (ТЗ P0)")
    if schema != "1.0":
        fail(f"schema_version {schema}: валидатор знает схему 1.0; нужна миграция валидатора")

    nodes = a["nodes"]
    ids = [n["id"] for n in nodes]
    idset = set(ids)
    if len(ids) != len(idset):
        fail("дубликаты id узлов")

    # обязательные честные поля узла
    for n in nodes:
        for f in ("id", "name", "child", "cluster", "note", "human", "relation", "foundation", "next"):
            if f not in n:
                fail(f"узел {n.get('id','?')}: нет поля {f}")
        if not n["child"] or not n["note"]:
            fail(f"узел {n['id']}: пустые детские/научные слои")

    # --- C4 педагогика: вопрос, наблюдение, действие ---
    ped_missing = []
    for n in nodes:
        if not (n.get("story") or "").strip():
            ped_missing.append(f"{n['id']}:story")
        if not (n.get("try") or "").strip():
            ped_missing.append(f"{n['id']}:try")
    if ped_missing:
        fail("педагогика: пустые story/try у узлов: " + ", ".join(ped_missing))

    # --- C2 достоверность: границы аналогии непусты ---
    empty_rel = [n["id"] for n in nodes if not (n.get("relation") or "").strip()]
    if empty_rel:
        fail("достоверность: пустые relation (границы аналогии): " + ", ".join(empty_rel))

    # кластеры
    clusters = {c["id"] for c in a["clusters"]}
    for n in nodes:
        if n["cluster"] not in clusters:
            fail(f"узел {n['id']}: неизвестный кластер {n['cluster']}")
    used = {n["cluster"] for n in nodes}
    if used != clusters:
        fail(f"пустые кластеры: {clusters - used}")

    # --- C2: рёбра — парные, типы допустимы, биомимикрия с источником ---
    types = set(a["methodology"]["relation_types"])
    und = {}
    bio_wo_source = []
    for e in a["edges"]:
        for k in ("from", "to", "type"):
            if k not in e:
                fail(f"ребро без поля {k}: {e}")
        if e["from"] not in idset or e["to"] not in idset:
            fail(f"ребро с неизвестными узлами: {e['from']}-{e['to']}")
        if e["type"] not in types:
            fail(f"ребро {e['from']}-{e['to']}: тип {e['type']} не в relation_types")
        if e["type"] == "documented_biomimicry" and not (e.get("source") or "").strip():
            bio_wo_source.append(f"{e['from']}-{e['to']}")
        key = frozenset((e["from"], e["to"]))
        und.setdefault(key, []).append(e)
    if bio_wo_source:
        fail("documented_biomimicry без source (неподтверждённое заимствование): "
             + ", ".join(bio_wo_source))
    for key, es in und.items():
        dirs = {e["from"] for e in es}
        x, y = tuple(key)
        if dirs != {x, y}:
            fail(f"сеть не двусторонняя: {x}-{y}")
        if len({e["type"] for e in es}) != 1:
            fail(f"пара {x}-{y}: типы различаются между направлениями")

    # next: покрытие сетью + двери с подписями
    doors_total = 0
    for n in nodes:
        for t in n["next"]:
            if t not in idset:
                fail(f"{n['id']} -> {t}: нет узла")
            if frozenset((n["id"], t)) not in und:
                fail(f"next-пара без типизированной связи: {n['id']}->{t}")
        for t, d in n.get("doors", {}).items():
            if t not in idset or frozenset((n["id"], t)) not in und:
                fail(f"дверь без связи: {n['id']}->{t}")
            if not d:
                fail(f"пустая подпись двери {n['id']}->{t}")
        doors_total += len(n.get("doors", {}))

    # --- C1 связность: минимальная степень, вход, next >= 2, BFS ---
    deg = {i: 0 for i in ids}
    for key in und:
        for v in key:
            deg[v] += 1
    low = [i for i, d in deg.items() if d < 2]
    if low:
        fail(f"узлы со связями < 2: {low}")
    for n in nodes:
        if len(n["next"]) < 2:
            fail(f"{n['id']}: меньше 2 дверей next (правило навигации)")
    entry = a["navigation"].get("entry")
    if entry not in idset:
        fail(f"entry {entry} не существует")

    adj = {i: set() for i in ids}
    for key in und:
        x, y = tuple(key)
        adj[x].add(y); adj[y].add(x)
    seen, stack = {entry}, [entry]
    while stack:
        v = stack.pop()
        for u in adj[v]:
            if u not in seen:
                seen.add(u); stack.append(u)
    unreachable = sorted(idset - seen)
    if unreachable:
        fail(f"C1 связность: сеть не связна, недостижимы: {unreachable}")

    # фундаменты и приключения на диске
    scen_ids = set()
    scen_all = []  # все блоки СПМ-сцен по узлам (у узла может быть несколько)
    for n in nodes:
        if not os.path.isfile(os.path.join(GENESIS, n["foundation"])):
            fail(f"{n['id']}: фундамент отсутствует {n['foundation']}")
        for s in n.get("see_also", []):
            if not os.path.isfile(os.path.join(GENESIS, s)):
                fail(f"{n['id']}: see_also отсутствует {s}")
        for ad in n.get("adventures", []):
            if not os.path.isfile(os.path.join(GENESIS, ad["path"])):
                fail(f"{n['id']}: приключение отсутствует {ad['path']}")
            for f in ("id", "title", "path", "status", "connection_type"):
                if f not in ad:
                    fail(f"{n['id']}: приключение без поля {f}")
        # сценарии СПМ у узла: блок или список блоков; файл на диске, честные
        # поля, сходство с каноном. У узла может быть несколько СПМ-сцен.
        raw_scen = n.get("scenario")
        scen_blocks = raw_scen if isinstance(raw_scen, list) else ([raw_scen] if raw_scen else [])
        scen_all += scen_blocks
        scen_ids.add(n["id"])
        if scen_blocks:
            blk_ids = [b.get("id") for b in scen_blocks]
            if len(blk_ids) != len(set(blk_ids)):
                fail(f"{n['id']}: дублирующиеся блоки сценария: {blk_ids}")
        for sc in scen_blocks:
            for f in ("id", "title", "path", "status"):
                if f not in sc or not str(sc.get(f)).strip():
                    fail(f"{n['id']}: сценарий без поля {f}")
            if not sc["path"].startswith("scenarios/"):
                fail(f"{n['id']}: сценарий вне scenarios/: {sc['path']}")
            if not os.path.isfile(os.path.join(GENESIS, sc["path"])):
                fail(f"{n['id']}: сценарий отсутствует {sc['path']}")
            scen_json_path = os.path.join(GENESIS, "scenarios",
                                          os.path.basename(sc["path"]).replace(".html", ".json"))
            sd = load_json(scen_json_path, f"{sc['path']} → JSON")
            if sd is not None:
                if sd.get("id") != sc["id"]:
                    fail(f"{n['id']}: id сценария {sd.get('id')} расходится с атласом {sc['id']}")
                if sd.get("entry_node") != n["id"]:
                    fail(f"{n['id']}: entry_node сценария {sd.get('entry_node')} расходится с узлом {n['id']}")
                if sc["status"] == "ready" and sd.get("status") not in ("ready", "accepted"):
                    fail(f"{n['id']}: атлас заявляет сценарий ready, JSON говорит {sd.get('status')}")

    engines = a.get("engines", [])
    for e in engines:
        if not os.path.isfile(os.path.join(GENESIS, e["file"])):
            fail(f"двигатель отсутствует: {e['file']}")

    catalogs = a.get("catalogs", [])
    for c in catalogs:
        if not os.path.isfile(os.path.join(GENESIS, c["file"])):
            fail(f"каталог отсутствует: {c['file']}")

    # --- C3 природа → человек: review_status и источники случаев ---
    ntt_path = os.path.join(GENESIS, "nature_to_technology.json")
    ntt_draft = ntt_conf = 0
    ntt = load_json(ntt_path, "nature_to_technology.json")
    if ntt is not None:
        for case in ntt.get("cases", []):
            rs = case.get("review_status")
            if not rs:
                fail(f"природа→человек: случай {case.get('id','?')} без review_status")
            if rs in CONFIRMED_STATUSES and not (case.get("sources") or []):
                fail(f"природа→человек: случай {case.get('id')} заявлен {rs} без источников — "
                     "неподтверждённое заимствование нельзя выдавать за проверенное")
            if rs in CONFIRMED_STATUSES:
                ntt_conf += 1
            else:
                ntt_draft += 1
        ntt_nodes_bad = []
        for case in ntt.get("cases", []):
            for nid in case.get("atlas_nodes", []):
                if nid not in idset:
                    ntt_nodes_bad.append(f"{case.get('id')}:{nid}")
        if ntt_nodes_bad:
            fail("природа→человек: ссылки на неизвестные узлы: " + ", ".join(ntt_nodes_bad))

    # --- C5 безопасность: взрослая страховка в рискованных try; ворота лаб ---
    risk_wo_adult = []
    for n in nodes:
        t = n.get("try") or ""
        if RISK_LEXICON.search(t) and not ADULT_MARKER.search(t):
            risk_wo_adult.append(f"{n['id']}: {t[:60]}…")
    if risk_wo_adult:
        fail("безопасность: рискованный опыт без взрослого: " + " | ".join(risk_wo_adult))
    labs_total = 0
    labs_wo_gate = []
    labs = load_json(os.path.join(GENESIS, "labs.json"), "labs.json")
    if labs is not None:
        for lab in labs.get("labs", []):
            labs_total += 1
            if not (lab.get("adult_supervision") or "").strip():
                labs_wo_gate.append(lab.get("lab_id", "?"))
            for nid in lab.get("atlas_nodes", []):
                if nid not in idset:
                    fail(f"labs.json: ссылка на неизвестный узел {nid}")
        if labs_wo_gate:
            fail("безопасность: лабы без adult_supervision: " + ", ".join(labs_wo_gate))

    # --- C6b: atlas_nodes каталогов разрешаются и не дублируются ---
    cat_items = cat_bad = cat_dups = 0
    for c in catalogs:
        data = load_json(os.path.join(GENESIS, c["file"]), c["file"])
        if data is None:
            continue
        items = data.get("entries") or data.get("cases") or data.get("labs") or data.get("journeys") or []
        for it in items:
            refs = it.get("atlas_nodes") or []
            cat_items += 1
            seen_ref = set()
            for nid in refs:
                if nid not in idset:
                    cat_bad += 1
                if nid in seen_ref:
                    cat_dups += 1
                seen_ref.add(nid)
    if cat_bad:
        fail(f"каталоги: {cat_bad} ссылок на неизвестные узлы атласа")
    if cat_dups:
        fail(f"каталоги: {cat_dups} повторяющихся ссылок на узел в одной записи")

    # --- routes.json: рекомендации покрыты сетью ---
    routes_cov = ""
    rp = os.path.join(GENESIS, "routes.json")
    if os.path.isfile(rp):
        routes = load_json(rp, "routes.json")
        miss, tot = 0, 0
        for rec in routes.get("recommendations", []):
            f = rec.get("from")
            if f not in idset:
                miss += 1; continue
            for o in rec.get("options", []):
                tot += 1
                if frozenset((f, o.get("to"))) not in und:
                    miss += 1
        if miss:
            fail(f"routes.json не покрыт сетью: {miss} из {tot}")
        routes_cov = f"routes.json {tot} вариантов подхвачены сетью"

    # --- C6c: офлайн-копия (embed) в atlas.html == канон ---
    embed_note = ""
    html_path = os.path.join(GENESIS, "atlas.html")
    if os.path.isfile(html_path):
        html = open(html_path, encoding="utf-8").read()
        m = re.search(r'<script id="atlas-fallback"[^>]*>(.*?)</script>', html, re.S)
        if m:
            try:
                embed = json.loads(m.group(1))
            except Exception as e:
                fail(f"встроенная офлайн-копия не разбирается: {e}")
            diffs = diff_structure(a, embed)
            if diffs:
                fail("офлайн-копия расходится с каноном atlas.json (ручные независимые "
                     "копии запрещены — генерируйте копию из того же источника): "
                     + " | ".join(diffs[:8]) + (" …" if len(diffs) > 8 else ""))
            embed_note = f"офлайн-копия atlas.html совпадает с каноном (v{embed.get('version')})"

    adult_tries = sum(1 for n in nodes if ADULT_MARKER.search(n.get("try") or ""))
    print("PASS: atlas.json структура, сеть, двери, фундаменты, связность + 5 контролей качества")
    print(f"  версия: {a['version']} (схема {schema}) | узлов: {len(nodes)} | кластеров: {len(clusters)} "
          f"| пар связей: {len(und)} | рёбер: {len(a['edges'])} | подписанных дверей: {doors_total} "
          f"| сценариев СПМ: {len(scen_all)}")
    print(f"  степень сети: min {min(deg.values())}, max {max(deg.values())} | вход: {entry} | недостижимых: 0")
    print(f"  двигателей производства: {len(engines)} | каталогов: {len(catalogs)} "
          f"({cat_items} записей, ссылки на узлы честные){' | ' + routes_cov if routes_cov else ''} | все фундаменты на диске")
    print(f"  C2 достоверность: relation непусты у {len(nodes)}/{len(nodes)}; биомиметических заимствований в сети: "
          f"{sum(1 for e in a['edges'] if e['type']=='documented_biomimicry')}")
    print(f"  C3 природа→человек: случаев {ntt_draft + ntt_conf} (draft: {ntt_draft}, подтверждено с источниками: {ntt_conf})")
    print(f"  C4 педагогика: child/story/try непусты у {len(nodes)}/{len(nodes)}; try со взрослым: {adult_tries}/{len(nodes)} (остальное — чистое наблюдение)")
    print(f"  C5 безопасность: рискованных опытов без взрослого: 0 | лаб: {labs_total}, все с adult_supervision")
    if embed_note:
        print(f"  C6 единый источник: {embed_note}")
    sys.exit(0)

if __name__ == "__main__":
    main()
