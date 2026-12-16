#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Валидатор карты GENESIS (atlas.json) — честная проверка сети знаний.

Проверяет: структуру JSON, идентификаторы, двусторонность сети, покрытие
дверей типизированными связями, существование фундаментов и приключений
на диске, минимальную степень узла, связность сети, минимальность next.
Выход: PASS + счётчики (exit 0) или FAIL с причиной (exit 1).
"""
import json, os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
GENESIS = os.path.dirname(HERE)
ATLAS = os.path.join(GENESIS, "atlas.json")

def fail(msg):
    print("FAIL:", msg)
    sys.exit(1)

def main():
    if not os.path.isfile(ATLAS):
        fail(f"нет файла {ATLAS}")
    try:
        a = json.load(open(ATLAS, encoding="utf-8"))
    except Exception as e:
        fail(f"JSON не разбирается: {e}")

    for key in ("version", "title", "principle", "clusters", "nodes", "edges", "methodology", "navigation"):
        if key not in a:
            fail(f"нет обязательного поля {key}")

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

    # кластеры
    clusters = {c["id"] for c in a["clusters"]}
    for n in nodes:
        if n["cluster"] not in clusters:
            fail(f"узел {n['id']}: неизвестный кластер {n['cluster']}")
    used = {n["cluster"] for n in nodes}
    if used != clusters:
        fail(f"пустые кластеры: {clusters - used}")

    # рёбра: парные, типы допустимы
    types = set(a["methodology"]["relation_types"])
    und = {}
    for e in a["edges"]:
        for k in ("from", "to", "type"):
            if k not in e:
                fail(f"ребро без поля {k}: {e}")
        if e["from"] not in idset or e["to"] not in idset:
            fail(f"ребро с неизвестными узлами: {e['from']}-{e['to']}")
        if e["type"] not in types:
            fail(f"ребро {e['from']}-{e['to']}: тип {e['type']} не в relation_types")
        key = frozenset((e["from"], e["to"]))
        und.setdefault(key, []).append(e)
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

    # навигация: минимальная степень, вход, next >= 2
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

    # связность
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
    if seen != idset:
        fail(f"сеть не связна, недостижимы: {sorted(idset - seen)}")

    # фундаменты и приключения на диске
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

    engines = a.get("engines", [])
    for e in engines:
        if not os.path.isfile(os.path.join(GENESIS, e["file"])):
            fail(f"двигатель отсутствует: {e['file']}")

    catalogs = a.get("catalogs", [])
    for c in catalogs:
        if not os.path.isfile(os.path.join(GENESIS, c["file"])):
            fail(f"каталог отсутствует: {c['file']}")
    routes_cov = ""
    rp = os.path.join(GENESIS, "routes.json")
    if os.path.isfile(rp):
        try:
            routes = json.load(open(rp, encoding="utf-8"))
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
            routes_cov = f" | routes.json: {tot} вариантов подхвачены сетью"
        except json.JSONDecodeError as e:
            fail(f"routes.json не разбирается: {e}")

    print("PASS: atlas.json структура, сеть, двери, фундаменты, связность")
    print(f"  версия: {a['version']} | узлов: {len(nodes)} | кластеров: {len(clusters)} "
          f"| пар связей: {len(und)} | рёбер: {len(a['edges'])} | подписанных дверей: {doors_total}")
    print(f"  степень сети: min {min(deg.values())}, max {max(deg.values())} | вход: {entry}")
    print(f"  двигателей производства: {len(engines)} | каталогов: {len(catalogs)}{routes_cov} | все фундаменты на диске")
    sys.exit(0)

if __name__ == "__main__":
    main()
