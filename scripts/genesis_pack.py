#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""genesis_pack.py — локальный экспорт/проверка переносимого пакета GENESIS.

ТЗ: docs/ПАКЕТ_ЭКОСИСТЕМА/GENESIS_CONTENT_PORTABILITY.md (Канонический пакет),
ROADMAP Этап 6, backlog B-015/B-016/B-021, Gate 6. Зависимостей кроме Python 3
и (для schema-тестов) библиотеки jsonschema нет; сеть не требуется.

Режимы:
  pack   ПАКЕТ                 — собрать manifest.json (files + sha256 + bytes) по факту
  verify ПАКЕТ [ОТЧЁТ]         — пересчитать sha256 всех файлов против manifest.json;
                                 exit 0 = совпало, 1 = нет (окружение «чистое» проверяется снаружи)
  schema ПАКЕТ СХЕМА [ОТЧЁТ]   — валидировать manifest.json по схеме + позитив/негатив тесты
Правило дома: публикация не выполняется этим инструментом — только экспорт и проверка.
"""
import hashlib
import json
import os
import re
import sys

ROLES_DIRS = {
    "canonical": "canonical",
    "sources": "sources",
    "captions": "captions",
    "accessibility": "accessibility",
    "metadata": "metadata",
    "validation": "validation",
    "readme": "",
}


def sha256_of(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def role_of(rel):
    top = rel.split("/")[0]
    if top == "derivatives":
        return "derivative"
    return ROLES_DIRS.get(top, "canonical")


def walk_files(root):
    """List regular package files; reject symlinks instead of hashing outside data."""
    out = []
    for base, dirs, names in os.walk(root, topdown=True, followlinks=False):
        for name in list(dirs):
            path = os.path.join(base, name)
            if os.path.islink(path):
                raise ValueError(f"символьная ссылка каталога запрещена: {path}")
        for name in sorted(names):
            path = os.path.join(base, name)
            if os.path.islink(path):
                raise ValueError(f"символьная ссылка файла запрещена: {path}")
            rel = os.path.relpath(path, root).replace(os.sep, "/")
            if rel == "manifest.json":
                continue
            if not os.path.isfile(path):
                raise ValueError(f"необычный объект в пакете: {path}")
            out.append(rel)
    return sorted(out)


def validate_manifest_entries(entries):
    """Reject duplicate, absolute, traversal, malformed and non-portable paths."""
    seen = set()
    for entry in entries:
        rel = entry.get("path")
        if (not isinstance(rel, str) or not rel or rel.startswith("/") or "\\" in rel\n                or re.match(r"^[A-Za-z]:", rel)):
            raise ValueError(f"недопустимый путь в manifest: {rel!r}")
        parts = rel.split("/")
        if any(part in ("", ".", "..") for part in parts) or rel == "manifest.json":
            raise ValueError(f"недопустимый путь в manifest: {rel!r}")
        if rel in seen:
            raise ValueError(f"повтор пути в manifest: {rel}")
        seen.add(rel)
        if not re.fullmatch(r"[0-9a-f]{64}", str(entry.get("sha256", ""))):
            raise ValueError(f"недопустимый SHA-256 в manifest: {rel}")
        if not isinstance(entry.get("bytes"), int) or isinstance(entry.get("bytes"), bool) or entry["bytes"] < 0:
            raise ValueError(f"недопустимый размер в manifest: {rel}")
    return {entry["path"]: entry for entry in entries}


def cmd_pack(pkg):
    files = []
    for rel in walk_files(pkg):
        p = os.path.join(pkg, rel)
        files.append({
            "path": rel,
            "sha256": sha256_of(p),
            "bytes": os.path.getsize(p),
            "role": role_of(rel),
        })
    mpath = os.path.join(pkg, "manifest.json")
    if os.path.exists(mpath):
        with open(mpath, encoding="utf-8") as f:
            m = json.load(f)
    else:
        raise SystemExit("manifest.json отсутствует — сначала создай манифест-скелет с полями канона")
    m["files"] = files
    with open(mpath, "w", encoding="utf-8") as f:
        json.dump(m, f, ensure_ascii=False, indent=2)
        f.write("\n")
    print(f"pack: {len(files)} файлов описано в manifest.json")


def cmd_verify(pkg, report=None):
    mpath = os.path.join(pkg, "manifest.json")
    with open(mpath, encoding="utf-8") as f:
        m = json.load(f)
    ok, problems = True, []
    listed = validate_manifest_entries(m["files"])
    actual = walk_files(pkg)
    for rel in actual:
        if rel not in listed:
            ok = False
            problems.append(f"лишний файл, не указанный в manifest: {rel}")
            continue
        p = os.path.join(pkg, rel)
        got = sha256_of(p)
        if got != listed[rel]["sha256"]:
            ok = False
            problems.append(f"sha256 не совпал: {rel}")
        if os.path.getsize(p) != listed[rel]["bytes"]:
            ok = False
            problems.append(f"размер не совпал: {rel}")
    for rel in listed:
        if rel not in actual:
            ok = False
            problems.append(f"файл из manifest отсутствует: {rel}")
    res = {
        "check": "sha256-roundtrip",
        "package": os.path.basename(pkg.rstrip("/")),
        "manifest_sha256": sha256_of(mpath),
        "files_checked": len(listed),
        "result": "PASS" if ok else "FAIL",
        "problems": problems,
    }
    print(json.dumps(res, ensure_ascii=False, indent=2))
    if report:
        with open(report, "w", encoding="utf-8") as f:
            json.dump(res, f, ensure_ascii=False, indent=2)
            f.write("\n")
    sys.exit(0 if ok else 1)


def cmd_schema(pkg, schema_path, report=None):
    import jsonschema
    mpath = os.path.join(pkg, "manifest.json")
    with open(mpath, encoding="utf-8") as f:
        m = json.load(f)
    with open(schema_path, encoding="utf-8") as f:
        s = json.load(f)
    results = []
    v = jsonschema.Draft7Validator(s)
    errs = sorted(v.iter_errors(m), key=lambda e: e.path)
    results.append({
        "case": "positive: реальный manifest",
        "result": "PASS" if not errs else "FAIL",
        "errors": [e.message for e in errs][:10],
    })
    negatives = [
        ("negative: нет content_id", lambda d: d.pop("content_id")),
        ("negative: неверный content_id", lambda d: d.update(content_id="BAD-ID")),
        ("negative: неверный schema_version", lambda d: d.update(schema_version="singulyar.content-package/9.9")),
        ("negative: неверный статус", lambda d: d.update(status="что-то иное")),
        ("negative: sha256 не хекс", lambda d: d["files"][0].update(sha256="ZZZ")),
        ("negative: bytes отрицательный", lambda d: d["files"][0].update(bytes=-5)),
        ("negative: manifest в списке файлов", lambda d: d["files"].append({"path": "manifest.json", "sha256": "0" * 64, "bytes": 1, "role": "readme"})),
    ]
    for name, mutate in negatives:
        d = json.loads(json.dumps(m))
        mutate(d)
        errs = list(v.iter_errors(d))
        results.append({
            "case": name,
            "result": "PASS" if errs else "FAIL",
            "detail": (errs[0].message[:120] if errs else "схема пропустила невалидный документ"),
        })
    all_ok = all(r["result"] == "PASS" for r in results)
    res = {
        "check": "content-package-schema",
        "schema": os.path.basename(schema_path),
        "result": "PASS" if all_ok else "FAIL",
        "cases": results,
    }
    print(json.dumps(res, ensure_ascii=False, indent=2))
    if report:
        with open(report, "w", encoding="utf-8") as f:
            json.dump(res, f, ensure_ascii=False, indent=2)
            f.write("\n")
    sys.exit(0 if all_ok else 1)


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        sys.exit(2)
    mode, pkg = sys.argv[1], sys.argv[2].rstrip("/")
    if mode == "pack":
        cmd_pack(pkg)
    elif mode == "verify":
        cmd_verify(pkg, sys.argv[3] if len(sys.argv) > 3 else None)
    elif mode == "schema":
        if len(sys.argv) < 4:
            print("нужен путь к схеме")
            sys.exit(2)
        cmd_schema(pkg, sys.argv[3], sys.argv[4] if len(sys.argv) > 4 else None)
    else:
        print("неизвестный режим:", mode)
        sys.exit(2)


if __name__ == "__main__":
    main()
