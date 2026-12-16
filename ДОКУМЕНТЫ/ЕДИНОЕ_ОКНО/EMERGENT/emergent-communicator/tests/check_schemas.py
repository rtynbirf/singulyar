"""Release gate v3.3: все JSON пакета проходят синтаксическую проверку;
каждый внешний $ref разрешается в $id одного из файлов schemas/.
Локальные ($ref: "#/...") проверяются на наличие соответствующих $defs-ключей.
"""
import json, os, sys

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCHEMA_DIR = os.path.join(BASE, "schemas")
EXAMPLE_DIR = os.path.join(BASE, "examples")

ids, docs = {}, {}
for fn in sorted(os.listdir(SCHEMA_DIR)):
    if not fn.endswith(".json"):
        continue
    with open(os.path.join(SCHEMA_DIR, fn), encoding="utf-8") as f:
        d = json.load(f)                      # синтаксическая проверка
    sid = d.get("$id")
    assert sid, f"{fn}: отсутствует $id"
    assert sid not in ids, f"дубликат $id: {sid}"
    ids[sid], docs[fn] = fn, d

def check_ref(ref: str, fn: str):
    if ref.startswith("#"):                   # локальная ссылка вида "#/$defs/Name/..."
        parts = ref.lstrip("#/").split("/")
        assert parts[0] == "$defs" and len(parts) >= 2, f"{fn}: локальный $ref {ref} вне $defs"
        assert parts[1] in docs[fn]["$defs"], f"{fn}: локальный $ref {ref} не разрешается"
    else:
        assert ref in ids, f"{fn}: $ref «{ref}» не разрешается в $id пакета"

def walk(node, fn):
    if isinstance(node, dict):
        ref = node.get("$ref")
        if isinstance(ref, str):
            check_ref(ref, fn)
        for v in node.values():
            walk(v, fn)
    elif isinstance(node, list):
        for v in node:
            walk(v, fn)

for fn, d in docs.items():
    walk(d, fn)

# примеры — тоже валидный JSON
for fn in sorted(os.listdir(EXAMPLE_DIR)):
    if fn.endswith(".json"):
        with open(os.path.join(EXAMPLE_DIR, fn), encoding="utf-8") as f:
            json.load(f)

print(f"OK schemas: {len(docs)} схем, {len(ids)} $id, все $ref разрешаются; примеры синтаксически корректны")
