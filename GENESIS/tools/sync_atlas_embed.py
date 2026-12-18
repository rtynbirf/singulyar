#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Синхронизация встроенной офлайн-копии карты (atlas.html, script#atlas-fallback).

Правило единого источника (контракт §2.1, контроль C6 валидатора): офлайн-копия
ГЕНЕРИРУЕТСЯ из канона atlas.json; ручные независимые копии запрещены.

  python3 GENESIS/tools/sync_atlas_embed.py           # сверить и обновить копию
  python3 GENESIS/tools/sync_atlas_embed.py --check   # только проверить дрейф

После синхронизации запускать tools/validate_atlas.py — он проверяет копию
структурно (C6c). Вывод — машиночитаемые строки KEY=VALUE.
"""
import json
import os
import re
import sys

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # GENESIS/
JSON_PATH = os.path.join(BASE, "atlas.json")
HTML_PATH = os.path.join(BASE, "atlas.html")
CHECK_ONLY = "--check" in sys.argv


def kv(k, v):
    print(f"{k}={v}")


canon_raw = open(JSON_PATH, encoding="utf-8").read()
assert "</script" not in canon_raw.lower(), "опасное содержимое в atlas.json"
canon = json.loads(canon_raw)
minified = json.dumps(canon, ensure_ascii=False, separators=(",", ":"))
kv("atlas_version", canon.get("version", "?"))
kv("nodes", len(canon.get("nodes", [])))

html = open(HTML_PATH, encoding="utf-8").read()
m = re.search(
    r'(<script id="atlas-fallback" type="application/json">)(.*?)(</script>)',
    html, flags=re.S,
)
if not m:
    kv("embedded_copy", "missing")
    sys.exit(3)

drifted = m.group(2) != minified
kv("embedded_drift", "true" if drifted else "false")

if drifted and not CHECK_ONLY:
    new_html = html[:m.start()] + m.group(1) + minified + m.group(3) + html[m.end():]
    open(HTML_PATH, "w", encoding="utf-8").write(new_html)
    kv("embedded_copy", "resynced")
else:
    kv("embedded_copy", "in_sync" if not drifted else "drift_only_check")

kv("result", "ok")
sys.exit(0)
